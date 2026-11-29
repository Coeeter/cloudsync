// Rebuilds derived catalog columns in small batches, so no single D1 query runs long. Safe to
// rerun and safe while uploads continue: each step writes values the app keeps current from then
// on (sort keys with every name, counts by triggers, covers after every change).
//
//   bun scripts/backfill-directory-stats.ts --local|--remote [sort-keys] [counts] [covers]
//
// With no steps named, all three run in that order. `covers` recomputes every active folder,
// deepest first, with the same statements the app uses.
import { spawnSync } from "node:child_process"
import { parseArgs } from "node:util"
import { toQuery } from "@cloudsync/db"
import { coverStatements } from "../src/server/persistence/catalog"
import { sortKey } from "../src/server/services/ordering"

type Statement = readonly [string, ...(string | number | null)[]]

const BATCH = 100
// A batch slower than this means a query is not using its index; stop before it hurts uploads.
const SLOW_MS = 2000

export const sortKeyStatement = (rows: ReadonlyArray<{ id: string; name: string }>): Statement => [
  `UPDATE entries SET sortKey=json_extract(c.value,'$[2]')
   FROM json_each(?) c WHERE entries.id=json_extract(c.value,'$[0]')
     AND entries.sortKey IS NULL AND entries.name=json_extract(c.value,'$[1]')`,
  JSON.stringify(rows.map((row) => [row.id, row.name, sortKey(row.name)])),
]

export const countStatement = (ids: ReadonlyArray<string>): Statement => [
  `UPDATE directory_stats SET childCount=(
     SELECT COUNT(*) FROM entries INDEXED BY entries_parent
     WHERE parentId=directory_stats.id AND deletedAt IS NULL AND deleting=0
   ) WHERE id IN (SELECT value FROM json_each(?))`,
  JSON.stringify(ids),
]

export const coverStatementsFor = (ids: ReadonlyArray<string>): Statement[] =>
  coverStatements(ids).map((statement) => {
    const query = toQuery(statement)
    return [query.sql, ...(query.params as (string | number | null)[])]
  })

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
  for (const { id } of folders) {
    const level = depth(id)
    const ids = levels.get(level) ?? []
    ids.push(id)
    levels.set(level, ids)
  }
  return [...levels.entries()].sort(([a], [b]) => b - a).map(([, ids]) => ids)
}

const chunks = <A>(items: ReadonlyArray<A>, size = BATCH) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, i * size + size),
  )

const inline = ([sql, ...values]: Statement) =>
  sql.replace(/\?/g, () => {
    const value = values.shift()
    return value === null || value === undefined
      ? "NULL"
      : typeof value === "number"
        ? String(value)
        : `'${String(value).replaceAll("'", "''")}'`
  })

type Meta = { duration: number; rows_read?: number; rows_written?: number }
type QueryResult = { results: unknown[]; success: boolean; meta: Meta }
const MAX_COMMAND_BYTES = 70 * 1024

// --command uses D1's query endpoint for short batches. --file uses a bulk database import.
function* commands(statements: ReadonlyArray<Statement>) {
  let command = ""
  for (const statement of statements) {
    const next = `${inline(statement)};\n`
    if (Buffer.byteLength(next) > MAX_COMMAND_BYTES) throw new Error("Backfill statement too large")
    if (Buffer.byteLength(command) + Buffer.byteLength(next) > MAX_COMMAND_BYTES) {
      yield command
      command = ""
    }
    command += next
  }
  if (command) yield command
}

function execute(target: string[], command: string): QueryResult[] {
  const result = spawnSync(
    "bunx",
    ["wrangler", "d1", "execute", ...target, "--json", "--command", command],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30_000 },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || "D1 command failed")
  const results = JSON.parse(result.stdout) as QueryResult[]
  if (!results.length || results.some(({ success }) => !success))
    throw new Error("D1 batch did not succeed")
  return results
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      local: { type: "boolean" },
      remote: { type: "boolean" },
      "persist-to": { type: "string" },
    },
  })
  if (!!values.local === !!values.remote || (values.remote && values["persist-to"]))
    throw new Error("Pass exactly one of --local or --remote; --persist-to is local only")
  const target = values.remote
    ? ["cloudsync-prod", "--remote", "--env", "prod"]
    : ["cloudsync", "--local"]
  if (values["persist-to"]) target.push("--persist-to", values["persist-to"])
  const available = ["sort-keys", "counts", "covers"]
  if (positionals.some((step) => !available.includes(step)))
    throw new Error("Unknown backfill step")
  const steps = new Set(positionals.length ? positionals : available)
  const run = (label: string, statements: ReadonlyArray<Statement>) => {
    const results = []
    for (const command of commands(statements)) {
      const batch = execute(target, command)
      const duration = batch.reduce((sum, { meta }) => sum + meta.duration, 0)
      if (duration > SLOW_MS) throw new Error(`${label} took ${Math.round(duration)} ms; stopping`)
      results.push(...batch)
    }
    const total = results.reduce(
      (sum, { meta }) => ({
        duration: sum.duration + meta.duration,
        rowsRead: sum.rowsRead + (meta.rows_read ?? 0),
        rowsWritten: sum.rowsWritten + (meta.rows_written ?? 0),
      }),
      { duration: 0, rowsRead: 0, rowsWritten: 0 },
    )
    console.log(
      `${label}: ${statements.length} statements, ${Math.round(total.duration)} ms, ${total.rowsRead} read, ${total.rowsWritten} written`,
    )
    return results
  }
  if (steps.has("sort-keys"))
    for (let round = 1; ; round++) {
      const [page] = run(`sort keys read ${round}`, [
        [
          "SELECT id,name FROM entries INDEXED BY entries_pending_sort WHERE sortKey IS NULL LIMIT 1000",
        ],
      ])
      const rows = (page?.results ?? []) as { id: string; name: string }[]
      if (!rows.length) break
      run(`sort keys write ${round}`, chunks(rows, 25).map(sortKeyStatement))
    }
  if (!steps.has("counts") && !steps.has("covers")) process.exit(0)
  const [folderPage] = run("folders", [
    [
      "SELECT s.id,e.parentId FROM directory_stats s JOIN entries e ON e.id=s.id WHERE e.deletedAt IS NULL AND e.deleting=0",
    ],
  ])
  const folders = (folderPage?.results ?? []) as { id: string; parentId: string | null }[]
  console.log(`${folders.length} active folders`)
  if (steps.has("counts"))
    for (const [i, ids] of chunks(
      folders.map((folder) => folder.id),
      1000,
    ).entries())
      run(`counts ${i + 1}`, chunks(ids).map(countStatement))
  if (steps.has("covers")) {
    const [pending] = run("check for missing sort keys", [
      ["SELECT 1 FROM entries INDEXED BY entries_pending_sort WHERE sortKey IS NULL LIMIT 1"],
    ])
    if (pending?.results.length) throw new Error("Backfill sort keys before rewriting covers")
    const levels = deepestFirst(folders)
    for (const [depth, level] of levels.entries())
      for (const [i, ids] of chunks(level).entries())
        run(`covers depth ${levels.length - 1 - depth} batch ${i + 1}`, coverStatementsFor(ids))
  }
}
