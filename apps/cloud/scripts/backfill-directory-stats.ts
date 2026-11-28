// Fills directory_stats for folders that existed before migration 0007, in small batches so no
// single D1 query runs long. Safe to rerun and safe while uploads continue: counts are set
// atomically per batch and the triggers keep them exact afterwards; covers are only written
// where none is set yet, deepest folders first, so each parent can take a child folder's cover.
//
//   bun scripts/backfill-directory-stats.ts --local
//   bun scripts/backfill-directory-stats.ts --remote
import { spawnSync } from "node:child_process"

type Statement = readonly [string, ...(string | number | null)[]]

const BATCH = 100
// A batch slower than this means a query is not using its index; stop before it hurts uploads.
const SLOW_MS = 2000

export const countStatement = (ids: ReadonlyArray<string>): Statement => [
  `UPDATE directory_stats SET childCount=(
     SELECT COUNT(*) FROM entries INDEXED BY entries_parent
     WHERE parentId=directory_stats.id AND deletedAt IS NULL AND deleting=0
   ) WHERE id IN (SELECT value FROM json_each(?))`,
  JSON.stringify(ids),
]

// Children of an active folder are active; children of a trashed folder share its trash root.
export const coverStatement = (ids: ReadonlyArray<string>): Statement => [
  `UPDATE directory_stats SET coverId=coalesce(
     (SELECT c.id FROM entries c INDEXED BY entries_parent
      WHERE c.parentId=directory_stats.id AND c.deleting=0 AND c.thumbnailKey IS NOT NULL
      AND c.trashRootId IS (SELECT trashRootId FROM entries WHERE id=directory_stats.id) LIMIT 1),
     (SELECT s.coverId FROM entries c INDEXED BY entries_parent JOIN directory_stats s ON s.id=c.id
      WHERE c.parentId=directory_stats.id AND c.deleting=0 AND s.coverId IS NOT NULL
      AND c.trashRootId IS (SELECT trashRootId FROM entries WHERE id=directory_stats.id) LIMIT 1)
   ) WHERE coverId IS NULL AND id IN (SELECT value FROM json_each(?))`,
  JSON.stringify(ids),
]

/** Groups folder ids by depth, deepest first, from each folder's parent link. */
export function deepestFirst(folders: ReadonlyArray<{ id: string; parentId: string | null }>) {
  const parents = new Map(folders.map((folder) => [folder.id, folder.parentId]))
  const depths = new Map<string, number>()
  const depth = (id: string): number => {
    const known = depths.get(id)
    if (known !== undefined) return known
    const parentId = parents.get(id)
    const value = parentId && parents.has(parentId) ? depth(parentId) + 1 : 0
    depths.set(id, value)
    return value
  }
  const levels = new Map<number, string[]>()
  for (const { id } of folders) levels.set(depth(id), [...(levels.get(depth(id)) ?? []), id])
  return [...levels.entries()].sort(([a], [b]) => b - a).map(([, ids]) => ids)
}

const chunks = <A>(items: ReadonlyArray<A>) =>
  Array.from({ length: Math.ceil(items.length / BATCH) }, (_, i) =>
    items.slice(i * BATCH, i * BATCH + BATCH),
  )

function execute<A>(target: string[], [sql, ...values]: Statement) {
  const inlined = sql.replace(/\?/g, () => {
    const value = values.shift()
    return value === null || value === undefined
      ? "NULL"
      : typeof value === "number"
        ? String(value)
        : `'${String(value).replaceAll("'", "''")}'`
  })
  const result = spawnSync(
    "bunx",
    ["wrangler", "d1", "execute", ...target, "--json", "--command", inlined],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
  if (result.status !== 0) throw new Error(result.stdout || result.stderr)
  const [first] = JSON.parse(result.stdout) as {
    results: A[]
    meta: { duration: number; rows_read: number; rows_written: number }
  }[]
  if (!first) throw new Error("D1 returned no result")
  return first
}

if (import.meta.main) {
  const remote = process.argv.includes("--remote")
  if (!remote && !process.argv.includes("--local")) throw new Error("Pass --local or --remote")
  const target = remote ? ["cloudsync-prod", "--remote", "--env", "prod"] : ["cloudsync", "--local"]
  const run = (label: string, statement: Statement) => {
    const { meta } = execute(target, statement)
    console.log(
      `${label}: ${Math.round(meta.duration)} ms, ${meta.rows_read} rows read, ${meta.rows_written} written`,
    )
    if (meta.duration > SLOW_MS) throw new Error(`${label} took ${meta.duration} ms; stopping`)
  }
  const folders = execute<{ id: string; parentId: string | null }>(target, [
    "SELECT s.id,e.parentId FROM directory_stats s JOIN entries e ON e.id=s.id",
  ]).results
  console.log(`${folders.length} folders`)
  for (const [i, ids] of chunks(folders.map((folder) => folder.id)).entries())
    run(`counts ${i + 1}`, countStatement(ids))
  const levels = deepestFirst(folders)
  for (const [depth, level] of levels.entries())
    for (const [i, ids] of chunks(level).entries())
      run(`covers depth ${levels.length - 1 - depth} batch ${i + 1}`, coverStatement(ids))
}
