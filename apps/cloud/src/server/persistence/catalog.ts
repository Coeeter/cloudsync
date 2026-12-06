import { randomUUID } from "node:crypto"
import { nextAvailableName, numberingBase, sanitizeRelativePath } from "@cloudsync/core"
import { constraintOf, Database, type DatabaseFailure, type EntryRow, entries } from "@cloudsync/db"
import type { BulkAction, CloudSyncError } from "@cloudsync/domain"
import { and, eq, isNull, type SQL, sql } from "drizzle-orm"
import { Effect } from "effect"
import { invalidInput, notFound } from "../errors"
import {
  type Cursor,
  compareEntries,
  compareIds,
  compareListingEntries,
  compareNames,
  encodeCursor,
  kindRank,
  sortKey,
} from "../services/ordering"

export type { EntryRow }

export interface DirectorySummary {
  readonly count: number
  readonly cover: string | null
}

type AncestorRow = Pick<EntryRow, "id" | "parentId" | "name" | "kind" | "deletedAt" | "deleting">
type SelectionRow = AncestorRow &
  Pick<EntryRow, "trashRootId" | "originalParentId" | "objectKey" | "size">

export const now = () => new Date().toISOString().replace(/(\.\d{3})Z$/, "$1000Z")
export const normalize = (name: string) => name.normalize("NFC").toLocaleLowerCase("en")
/** Every column derived from a name; set together wherever a name is written. */
export const named = (name: string) => ({
  name,
  normalizedName: normalize(name),
  sortKey: sortKey(name),
})
export function validName(name: string): string {
  if (!name || name === "." || name === ".." || /[/\\\0]/.test(name))
    throw invalidInput("That name cannot be used")
  return name.normalize("NFC")
}
const checkedName = (name: string) =>
  Effect.try({ try: () => validName(name), catch: (error) => error as CloudSyncError })

const isActive = and(isNull(entries.deletedAt), eq(entries.deleting, 0))
const ids = (values: ReadonlyArray<string>) => JSON.stringify(values)
const subtree = (id: string) =>
  sql`WITH RECURSIVE tree(id) AS (SELECT id FROM entries WHERE id=${id} UNION SELECT e.id FROM entries e JOIN tree t ON e.parentId=t.id)`

const chunks = <A>(items: ReadonlyArray<A>, size = 500) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  )

/** Turns the entries table's constraint failures into the errors users see. */
const asCatalogError = <E>(error: E): E | CloudSyncError => {
  switch (constraintOf(error)) {
    case "parent":
      return notFound("Destination folder not found")
    case "cycle":
      return invalidInput("A folder cannot be moved inside itself")
    default:
      return error
  }
}

/**
 * Folders from these up to the root, ordered so every folder comes after its children on the
 * chains, which is the order their covers must be recomputed in.
 */
export const coverChain = (folderIds: ReadonlyArray<string | null>) =>
  Effect.gen(function* () {
    const folders = [...new Set(folderIds.filter((id): id is string => !!id))]
    if (!folders.length) return []
    const { db } = yield* Database
    const rows = yield* db.all<{ id: string; depth: number }>(sql`WITH RECURSIVE up(id,depth) AS (
        SELECT value,0 FROM json_each(${ids(folders)})
        UNION SELECT e.parentId,u.depth+1 FROM entries e JOIN up u ON e.id=u.id WHERE e.parentId IS NOT NULL
      ) SELECT id,max(depth) AS depth FROM up GROUP BY id ORDER BY depth`)
    return rows.map((found) => found.id)
  })

/**
 * Sets each folder's cover, in the given order: itself if it has its own thumbnail, else its
 * first file with a thumbnail in display order, else the cover of its first subfolder that has
 * one. Each is an indexed lookup that stops at the first match.
 */
export const coverStatements = (folderIds: ReadonlyArray<string>) =>
  folderIds.map(
    (id) => sql`UPDATE directory_stats SET coverId=next.coverId FROM (SELECT CASE
      WHEN (SELECT thumbnailKey FROM entries WHERE id=${id}) IS NOT NULL THEN ${id}
      ELSE coalesce(
        (SELECT c.id FROM entries c INDEXED BY entries_cover
          WHERE c.parentId=${id} AND c.kind='file' AND c.deletedAt IS NULL AND c.deleting=0
          AND c.thumbnailKey IS NOT NULL AND c.sortKey IS NOT NULL ORDER BY c.sortKey,c.id LIMIT 1),
        (SELECT s.coverId FROM entries c INDEXED BY entries_listing JOIN directory_stats s ON s.id=c.id
          WHERE c.parentId=${id} AND c.kind='directory' AND c.deletedAt IS NULL AND c.deleting=0
          AND c.sortKey IS NOT NULL AND s.coverId IS NOT NULL ORDER BY c.sortKey,c.id LIMIT 1)
      ) END AS coverId) AS next WHERE directory_stats.id=${id}
        AND directory_stats.coverId IS NOT next.coverId
        AND NOT EXISTS(SELECT 1 FROM entries INDEXED BY entries_pending_sort
          WHERE parentId=${id} AND sortKey IS NULL AND deletedAt IS NULL AND deleting=0)`,
  )

/** Recomputes the covers of these folders and everything above them, after a change commits. */
export const refreshCovers = (folderIds: ReadonlyArray<string | null>) =>
  Effect.gen(function* () {
    const { batch } = yield* Database
    for (const part of chunks(yield* coverChain(folderIds), 200))
      yield* batch(coverStatements(part))
  })

export const row = (id: string) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const [found] = yield* db.select().from(entries).where(eq(entries.id, id))
    return found ?? null
  })

export const chain = (id: string) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const rows = yield* db.all<EntryRow & { depth: number }>(sql`WITH RECURSIVE chain AS (
      SELECT e.*,0 AS depth FROM entries e WHERE id=${id} UNION ALL
      SELECT e.*,c.depth+1 FROM entries e JOIN chain c ON e.id=c.parentId WHERE c.depth<1000
    ) SELECT * FROM chain ORDER BY depth`)
    if (rows.at(-1)?.parentId) return yield* invalidInput("Invalid or excessively deep hierarchy")
    return rows as EntryRow[]
  })

export const visible = (id: string) =>
  Effect.gen(function* () {
    const rows = yield* chain(id)
    const [first] = rows
    if (!first || rows.some((e) => e.deletedAt || e.deleting)) return yield* notFound()
    return first
  })

export const directory = (id: string | null) =>
  Effect.gen(function* () {
    if (!id) return
    if ((yield* visible(id)).kind !== "directory")
      return yield* notFound("Destination folder not found")
  })

/**
 * Resolves a logical path (array of raw name segments) to an active folder or file in one
 * recursive query along the unique active-name index, returning the full chain from root.
 */
export const resolvePath = (segments: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (segments.length === 0) return { target: null as EntryRow | null, chain: [] as EntryRow[] }
    const norms: string[] = []
    for (const segment of segments) {
      norms.push(normalize(yield* checkedName(segment)))
    }
    const { db } = yield* Database
    const rows = yield* db.all<EntryRow>(sql`WITH RECURSIVE
      seg(idx, norm) AS (SELECT CAST(key AS INTEGER), value FROM json_each(${JSON.stringify(norms)})),
      walk(idx, id, kind) AS (
        SELECT 0, e.id, e.kind
        FROM entries e JOIN seg s ON s.idx = 0
        WHERE coalesce(e.parentId, '') = '' AND e.normalizedName = s.norm
          AND e.deletedAt IS NULL AND e.deleting = 0
        UNION ALL
        SELECT s.idx, e.id, e.kind
        FROM walk w
        JOIN seg s ON s.idx = w.idx + 1
        JOIN entries e ON coalesce(e.parentId, '') = w.id AND e.normalizedName = s.norm
        WHERE w.kind = 'directory' AND e.deletedAt IS NULL AND e.deleting = 0
      )
      SELECT e.* FROM entries e
      JOIN walk w ON e.id = w.id
      ORDER BY w.idx ASC`)
    if (rows.length !== segments.length) return yield* notFound("Path not found")
    return { target: rows.at(-1) ?? null, chain: rows }
  })

export const children = (id: string | null, trashed = false) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    return yield* db
      .select()
      .from(entries)
      .where(
        and(
          id ? eq(entries.parentId, id) : isNull(entries.parentId),
          eq(entries.deleting, 0),
          trashed ? undefined : isNull(entries.deletedAt),
        ),
      )
  })

/**
 * One page of a folder in display order. Active folders page straight off the listing index;
 * trash views are small and sorted after the read.
 */
export const listPage = (
  parentId: string | null,
  options: { readonly trashed: boolean; readonly cursor: Cursor | null; readonly limit: number },
) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const { cursor, limit } = options
    const [pending] = options.trashed
      ? []
      : yield* db.all(sql`SELECT 1 FROM entries INDEXED BY entries_pending_sort
          WHERE parentId IS ${parentId} AND sortKey IS NULL AND deletedAt IS NULL AND deleting=0 LIMIT 1`)
    const after = cursor
      ? sql`AND (kind,sortKey,id)>(${cursor.rank === 0 ? "directory" : "file"},${cursor.sortKey},${cursor.id})`
      : sql``
    let rows: ReadonlyArray<EntryRow>
    if (options.trashed || pending) {
      const all =
        options.trashed && !parentId
          ? yield* db.all<EntryRow>(
              sql`SELECT * FROM entries WHERE deletedAt IS NOT NULL AND trashRootId=id AND deleting=0`,
            )
          : yield* children(parentId, options.trashed)
      rows = (
        cursor
          ? all.filter(
              (entry) =>
                (kindRank(entry.kind) - cursor.rank ||
                  compareIds(entry.sortKey ?? sortKey(entry.name), cursor.sortKey) ||
                  compareIds(entry.id, cursor.id)) > 0,
            )
          : all
      ).sort(compareListingEntries)
    } else {
      rows =
        yield* db.all<EntryRow>(sql`SELECT * FROM entries INDEXED BY entries_listing WHERE parentId IS ${parentId}
        AND deletedAt IS NULL AND deleting=0 ${after} ORDER BY kind,sortKey,id LIMIT ${limit + 1}`)
    }
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return { page, nextCursor: rows.length > limit && last ? encodeCursor(last) : null }
  })

/**
 * Active names in a folder that a numbered copy of `name` could collide with. They share its
 * numbering base, so this is a range scan of the unique name index rather than every sibling.
 */
const clashingNames = (parentId: string | null, name: string, excludeId: string) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const base = normalize(numberingBase(name))
    const rows = yield* db.all<{ name: string }>(sql`SELECT name FROM entries
      WHERE coalesce(parentId,'')=${parentId ?? ""} AND normalizedName>=${base}
      AND normalizedName<${`${base}\u{10FFFF}`} AND deletedAt IS NULL AND deleting=0 AND id<>${excludeId}`)
    return rows.map((found) => found.name)
  })

/**
 * Writes with the requested name and lets the unique name index reject a clash; only then reads
 * the clashing names and retries with the next free numbered name.
 */
export const withFreeName = <A, E, R>(
  parentId: string | null,
  requested: string,
  excludeId: string,
  write: (name: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | CloudSyncError | DatabaseFailure, R | Database> =>
  Effect.gen(function* () {
    let name = requested
    for (let attempt = 0; ; attempt++) {
      const result = yield* Effect.result(write(name))
      if (result._tag === "Success") return result.success
      if (constraintOf(result.failure) !== "unique" || attempt >= 8)
        return yield* Effect.fail(asCatalogError(result.failure))
      name = nextAvailableName(requested, yield* clashingNames(parentId, requested, excludeId))
    }
  })

/** Inserts the entry only if `condition` holds when the statement runs, within the same batch. */
export const insertWhen = (entry: EntryRow, condition: SQL) => {
  const fields = Object.keys(entry) as (keyof EntryRow)[]
  return sql`INSERT INTO entries(${sql.raw(fields.join(","))})
    SELECT ${sql.join(
      fields.map((field) => sql`${entry[field]}`),
      sql`,`,
    )} WHERE ${condition}`
}

/** Returns the active folder with this name, creating it if absent; parallel callers share one. */
export const ensureDirectory = (parentId: string | null, requested: string) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const name = yield* checkedName(requested)
    const active = db.all<EntryRow>(sql`SELECT * FROM entries
      WHERE coalesce(parentId,'')=${parentId ?? ""} AND normalizedName=${normalize(name)}
      AND deletedAt IS NULL AND deleting=0`)
    const [existing] = yield* active
    if (existing?.kind === "directory") return existing
    if (existing) return yield* createDirectory(parentId, name)
    yield* db
      .insert(entries)
      .values(makeEntry({ parentId, name, kind: "directory" }))
      .onConflictDoNothing()
      .pipe(Effect.mapError(asCatalogError))
    const [created] = yield* active
    if (created?.kind === "directory") return created
    return yield* createDirectory(parentId, name)
  })

export const createDirectory = (parentId: string | null, requested: string) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const created = makeEntry({ parentId, name: yield* checkedName(requested), kind: "directory" })
    const name = yield* withFreeName(parentId, created.name, created.id, (candidate) =>
      db
        .insert(entries)
        .values({ ...created, ...named(candidate) })
        .pipe(Effect.as(candidate)),
    )
    return { ...created, ...named(name) }
  })

export const relocate = (id: string, requestedName?: string, destination?: string | null) =>
  Effect.gen(function* () {
    const { db, batch } = yield* Database
    const current = yield* visible(id)
    const parentId = destination === undefined ? current.parentId : destination
    const updatedAt = now()
    // The order or contents of these folders change, so their chains' covers may too.
    const covered = coverStatements(yield* coverChain([current.parentId, parentId]))
    const name = yield* withFreeName(
      parentId,
      yield* checkedName(requestedName ?? current.name),
      id,
      (candidate) =>
        batch([
          db
            .update(entries)
            .set({ parentId, ...named(candidate), updatedAt })
            .where(and(eq(entries.id, id), isActive))
            .returning({ id: entries.id }),
          ...covered,
        ]).pipe(
          Effect.flatMap(([updated]) =>
            updated?.length ? Effect.succeed(candidate) : Effect.fail(notFound()),
          ),
        ),
    )
    return { ...current, parentId, ...named(name), updatedAt }
  })

export const trash = (id: string) =>
  Effect.gen(function* () {
    const { batch } = yield* Database
    const current = yield* visible(id)
    const date = now()
    yield* batch([
      sql`UPDATE entries SET originalParentId=parentId WHERE id=${id}`,
      sql`${subtree(id)} UPDATE entries SET deletedAt=${date},trashRootId=${id},updatedAt=${date}
        WHERE id IN (SELECT id FROM tree)`,
      ...coverStatements(yield* coverChain([current.parentId])),
    ])
  })

/** Renames members of restored folders that would collide inside the folder they return to. */
function memberRenames(members: ReadonlyArray<EntryRow>, roots: ReadonlySet<string>) {
  const names = new Map<string, Set<string>>()
  const renames: { id: string; name: string }[] = []
  for (const member of [...members].sort(compareEntries)) {
    if (roots.has(member.id)) continue
    const key = member.parentId ?? ""
    const used = names.get(key) ?? new Set<string>()
    names.set(key, used)
    const name = nextAvailableName(member.name, used)
    used.add(name)
    if (name !== member.name) renames.push({ id: member.id, name })
  }
  return renames
}

const renameStatement = (renames: ReadonlyArray<{ id: string; name: string }>) =>
  sql`UPDATE entries SET name=json_extract(c.value,'$.name'),
    normalizedName=json_extract(c.value,'$.normalizedName'),sortKey=json_extract(c.value,'$.sortKey')
    FROM json_each(${JSON.stringify(renames.map((r) => ({ ...r, ...named(r.name) })))}) c
    WHERE entries.id=json_extract(c.value,'$.id')`

const restoreTarget = (originalParentId: string | null) =>
  originalParentId
    ? directory(originalParentId).pipe(
        Effect.as(originalParentId),
        Effect.catch(() => Effect.succeed(null)),
      )
    : Effect.succeed(null)

export const restore = (id: string) =>
  Effect.gen(function* () {
    const { db, batch } = yield* Database
    const root = yield* row(id)
    if (!root?.deletedAt || root.trashRootId !== id || root.deleting)
      return yield* notFound("Recycle Bin item not found")
    const parentId = yield* restoreTarget(root.originalParentId)
    const members = yield* db.select().from(entries).where(eq(entries.trashRootId, id))
    const renames = memberRenames(members, new Set([id]))
    const date = now()
    const name = yield* withFreeName(parentId, root.name, id, (candidate) =>
      batch([
        ...chunks(renames).map(renameStatement),
        db
          .update(entries)
          .set({ parentId, ...named(candidate) })
          .where(eq(entries.id, id)),
        sql`UPDATE entries SET deletedAt=NULL,trashRootId=NULL,originalParentId=NULL,updatedAt=${date}
          WHERE trashRootId=${id}`,
      ]).pipe(Effect.as(candidate)),
    )
    // Items trashed separately before this folder was share its trash root and return with it,
    // so covers inside the restored folder can change too, not only above it.
    yield* refreshCovers([parentId, ...members.map((member) => member.parentId)])
    return {
      ...root,
      parentId,
      ...named(name),
      deletedAt: null,
      trashRootId: null,
      updatedAt: date,
    }
  })

export const deletionStatements = (entryIds: ReadonlyArray<string>) =>
  chunks(entryIds).flatMap((batch) => {
    const tree = sql`WITH RECURSIVE tree(id) AS (SELECT id FROM entries WHERE id IN (SELECT value FROM json_each(${ids(batch)})) UNION SELECT e.id FROM entries e JOIN tree t ON e.parentId=t.id)`
    return [
      sql`${tree}, objects AS (
        SELECT objectKey AS key FROM entries WHERE id IN (SELECT id FROM tree) AND objectKey IS NOT NULL
        UNION ALL SELECT thumbnailKey FROM entries WHERE id IN (SELECT id FROM tree) AND thumbnailKey IS NOT NULL
        UNION ALL SELECT previewKey FROM entries WHERE id IN (SELECT id FROM tree) AND previewKey IS NOT NULL
      ), numbered AS (SELECT key,(row_number() OVER (ORDER BY key)-1)/100 AS batch FROM objects)
      INSERT INTO cleanup(id,objectKeys,createdAt)
      SELECT ${randomUUID()}||'-'||batch,json_group_array(key),${now()} FROM numbered GROUP BY batch`,
      sql`${tree} UPDATE entries SET deleting=1 WHERE id IN (SELECT id FROM tree)`,
    ]
  })

export const markDeleting = (id: string) =>
  Effect.gen(function* () {
    const { batch } = yield* Database
    const found = yield* row(id)
    if (!found?.deletedAt || found.trashRootId !== id)
      return yield* notFound("Recycle Bin item not found")
    yield* batch(deletionStatements([id]))
  })

/** Assigns free names in each target folder, reading only the folders that clashed. */
const claimNames = (moves: ReadonlyArray<{ id: string; parentId: string | null; name: string }>) =>
  Effect.gen(function* () {
    const used = new Map<string, Set<string>>()
    for (const parentId of new Set(moves.map((move) => move.parentId))) {
      const siblings = yield* children(parentId)
      used.set(parentId ?? "", new Set(siblings.map((sibling) => normalize(sibling.name))))
    }
    return moves.map((move) => {
      const names = used.get(move.parentId ?? "") ?? new Set<string>()
      const name = names.has(normalize(move.name)) ? nextAvailableName(move.name, names) : move.name
      names.add(normalize(name))
      return { ...move, name }
    })
  })

const moveStatement = (
  moves: ReadonlyArray<{ id: string; parentId: string | null; name: string }>,
  date: string,
) =>
  sql`UPDATE entries SET parentId=json_extract(c.value,'$.parentId'),name=json_extract(c.value,'$.name'),
    normalizedName=json_extract(c.value,'$.normalizedName'),sortKey=json_extract(c.value,'$.sortKey'),
    updatedAt=${date}
    FROM json_each(${JSON.stringify(moves.map((m) => ({ ...m, ...named(m.name) })))}) c
    WHERE entries.id=json_extract(c.value,'$.id')`

export const bulk = (
  selected: ReadonlyArray<string>,
  action: BulkAction,
  destination?: string | null,
) =>
  Effect.gen(function* () {
    const { db, batch } = yield* Database
    const roots = yield* rootsOf(selected, true)
    const found = new Set(roots.flatMap((r) => r.covered))
    const failed = selected
      .filter((id) => !found.has(id))
      .map((id) => ({ id, message: "Item no longer exists" }))
    const eligible = roots.filter((root) => {
      const valid =
        action === "restore" || action === "delete"
          ? !!root.row.deletedAt && root.row.trashRootId === root.row.id && !root.row.deleting
          : !root.chain.some((e) => e.deletedAt || e.deleting)
      if (!valid)
        failed.push(
          ...root.covered.map((id) => ({
            id,
            message: "Item is no longer available for this action",
          })),
        )
      return valid
    })
    let succeeded = eligible.flatMap((r) => r.covered)
    // Folders that entries leave need their covers checked once the change commits.
    const vacated: (string | null)[] = []
    const date = now()
    if (action === "trash") {
      vacated.push(...eligible.map((r) => r.row.parentId))
      yield* batch(
        chunks(eligible.map((r) => r.row.id)).flatMap((batchIds) => [
          sql`UPDATE entries SET originalParentId=parentId WHERE id IN (SELECT value FROM json_each(${ids(batchIds)}))`,
          sql`WITH RECURSIVE tree(id,root) AS MATERIALIZED (
              SELECT id,id FROM entries WHERE id IN (SELECT value FROM json_each(${ids(batchIds)}))
              UNION ALL SELECT e.id,t.root FROM entries e JOIN tree t ON e.parentId=t.id
            ) UPDATE entries SET deletedAt=${date},trashRootId=tree.root,updatedAt=${date}
            FROM tree WHERE entries.id=tree.id`,
        ]),
      )
    } else if (action === "delete") yield* batch(deletionStatements(eligible.map((r) => r.row.id)))
    else {
      let moves: { id: string; parentId: string | null; name: string }[] = []
      let renames: { id: string; name: string }[] = []
      // Folders whose contents change, so the covers on their chains are recomputed afterwards.
      const changed: (string | null)[] = []
      if (action === "move") {
        if (destination === undefined) return yield* invalidInput("Choose a destination")
        yield* directory(destination)
        const destinationChain = destination ? yield* chain(destination) : []
        const moved = eligible.filter((root) => {
          if (!destinationChain.some((e) => e.id === root.row.id)) return true
          failed.push(
            ...root.covered.map((id) => ({
              id,
              message: "A folder cannot be moved inside itself",
            })),
          )
          return false
        })
        succeeded = moved.flatMap((r) => r.covered)
        for (const { row: moving } of moved) {
          if (moving.parentId === destination) continue
          vacated.push(moving.parentId)
          moves.push({ id: moving.id, parentId: destination, name: moving.name })
        }
        changed.push(destination)
      } else {
        const rootIds = new Set(eligible.map((r) => r.row.id))
        for (const { row: root } of eligible)
          moves.push({
            id: root.id,
            parentId: yield* restoreTarget(root.originalParentId),
            name: root.name,
          })
        for (const batchIds of chunks([...rootIds])) {
          const members = yield* db.all<EntryRow>(sql`SELECT * FROM entries
            WHERE trashRootId IN (SELECT value FROM json_each(${ids(batchIds)})) AND deleting=0`)
          renames = [...renames, ...memberRenames(members, rootIds)]
          for (const member of members) changed.push(member.parentId)
        }
        changed.push(...moves.map((move) => move.parentId))
      }
      const statements = (pending: typeof moves) => [
        ...chunks(renames).map(renameStatement),
        ...chunks(pending).map((part) => moveStatement(part, date)),
        ...(action === "restore"
          ? chunks(eligible.map((r) => r.row.id)).map(
              (
                batchIds,
              ) => sql`UPDATE entries SET deletedAt=NULL,trashRootId=NULL,originalParentId=NULL,
                updatedAt=${date} WHERE trashRootId IN (SELECT value FROM json_each(${ids(batchIds)})) AND deleting=0`,
            )
          : []),
      ]
      if (moves.length || renames.length) {
        const attempt = yield* Effect.result(batch(statements(moves)))
        if (attempt._tag === "Failure") {
          if (constraintOf(attempt.failure) !== "unique")
            return yield* Effect.fail(asCatalogError(attempt.failure))
          moves = yield* claimNames(moves)
          yield* batch(statements(moves)).pipe(Effect.mapError(asCatalogError))
        }
      }
      vacated.push(...changed)
    }
    yield* refreshCovers(vacated)
    return { succeeded, failed }
  })

export const summary = (folder: EntryRow) =>
  summaries([folder]).pipe(Effect.map((found) => found.get(folder.id) ?? { count: 0, cover: null }))

/** Reads stored counts and covers; trash views count a trashed folder's children live. */
export const summaries = (folders: ReadonlyArray<EntryRow>) =>
  Effect.gen(function* () {
    const found = new Map<string, DirectorySummary>()
    if (!folders.length) return found
    const { db } = yield* Database
    const rows = yield* db.all<{ id: string; count: number; cover: string | null }>(sql`SELECT d.id,
       CASE WHEN d.deletedAt IS NULL THEN coalesce(s.childCount,0) ELSE (
         SELECT COUNT(*) FROM entries e INDEXED BY entries_parent
         WHERE e.parentId=d.id AND e.deleting=0 AND e.trashRootId IS d.trashRootId) END AS count,
       c.thumbnailKey AS cover
     FROM json_each(${ids(folders.map((folder) => folder.id))}) j JOIN entries d ON d.id=j.value
     LEFT JOIN directory_stats s ON s.id=d.id
     LEFT JOIN entries c ON c.id=s.coverId AND c.deleting=0
       AND (c.deletedAt IS NULL OR d.deletedAt IS NOT NULL)`)
    for (const summaryRow of rows)
      found.set(summaryRow.id, { count: summaryRow.count, cover: summaryRow.cover })
    return found
  })

// A match without a slash must occur inside one name. Walk up from indexed candidates,
// discarding descendants of matching folders and anything outside the requested scope.
const indexedPaths = (needle: string, parentId: string | null) => {
  const phrase = `"${needle.replaceAll('"', '""')}"`
  return sql`WITH RECURSIVE matches(id,parentId,path) AS (
    SELECT e.id,e.parentId,e.name FROM entry_names
    CROSS JOIN entries e ON e.rowid=entry_names.rowid
    WHERE entry_names MATCH ${phrase} AND e.deletedAt IS NULL AND e.deleting=0
    UNION ALL
    SELECT m.id,e.parentId,e.name||'/'||m.path FROM matches m
    JOIN entries e ON e.id=m.parentId
    WHERE m.parentId IS NOT ${parentId} AND e.deletedAt IS NULL AND e.deleting=0
      AND instr(e.normalizedName,${needle})=0
  ) SELECT id,path FROM matches WHERE parentId IS ${parentId}`
}

export const paths = (query: string, parentId: string | null = null) =>
  Effect.gen(function* () {
    const needle = normalize(query.trim())
    if (!needle) return []
    const { db } = yield* Database
    const scope = parentId ? yield* chain(parentId) : []
    if (
      parentId &&
      (!scope[0] || scope[0].kind !== "directory" || scope.some((r) => r.deletedAt || r.deleting))
    )
      return yield* notFound("Search folder not found")
    const canUseIndex = !needle.includes("/") && !needle.includes("\0") && [...needle].length >= 3
    const [pending] = canUseIndex
      ? yield* db.all(
          sql`SELECT 1 FROM entries INDEXED BY entries_pending_sort WHERE sortKey IS NULL LIMIT 1`,
        )
      : []
    const queryPaths =
      canUseIndex && !pending
        ? indexedPaths(needle, parentId)
        : sql`WITH RECURSIVE paths AS (
        SELECT id,name AS path,normalizedName AS searchPath,instr(normalizedName,${needle})>0 AS matched
        FROM entries WHERE parentId IS ${parentId} AND deletedAt IS NULL AND deleting=0
        UNION ALL
        SELECT e.id,p.path||'/'||e.name,p.searchPath||'/'||e.normalizedName,
          instr(p.searchPath||'/'||e.normalizedName,${needle})>0
        FROM entries e JOIN paths p ON e.parentId=p.id
        WHERE p.matched=0 AND e.deletedAt IS NULL AND e.deleting=0
      ) SELECT id,path FROM paths WHERE matched=1`
    const rows = yield* db.all<{ id: string; path: string }>(queryPaths)
    const prefix = scope.length
      ? `${scope
          .slice()
          .reverse()
          .map((r) => r.name)
          .join("/")}/`
      : ""
    return rows
      .map((r) => ({ id: r.id, path: prefix + r.path }))
      .sort((a, b) => compareNames(a.path, b.path) || a.id.localeCompare(b.id))
  })

/**
 * Resolves a selection to its topmost selected entries with their ancestor chains. Ancestors
 * are fetched by walking up from the selection, not by loading every folder.
 */
export const rootsOf = (selected: ReadonlyArray<string>, allowMissing = false) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const unique = [...new Set(selected)]
    const wanted = new Set(unique)
    const rows: SelectionRow[] = []
    const parents = new Map<string, AncestorRow>()
    for (const batchIds of chunks(unique)) {
      rows.push(
        ...(yield* db.all<SelectionRow>(sql`SELECT id,parentId,name,kind,objectKey,size,deletedAt,
          deleting,trashRootId,originalParentId FROM entries
          WHERE id IN (SELECT value FROM json_each(${ids(batchIds)}))`)),
      )
      const ancestors = yield* db.all<AncestorRow>(sql`WITH RECURSIVE up(id) AS (
          SELECT parentId FROM entries
          WHERE id IN (SELECT value FROM json_each(${ids(batchIds)})) AND parentId IS NOT NULL
          UNION SELECT e.parentId FROM entries e JOIN up u ON e.id=u.id WHERE e.parentId IS NOT NULL
        ) SELECT e.id,e.parentId,e.name,e.kind,e.deletedAt,e.deleting FROM up u JOIN entries e ON e.id=u.id`)
      for (const ancestor of ancestors) parents.set(ancestor.id, ancestor)
    }
    if (!allowMissing && rows.length !== unique.length)
      return yield* notFound("Some selected items no longer exist")
    const roots = []
    const covered = new Map<string, string[]>()
    for (const selectedRow of rows) {
      const path: AncestorRow[] = [selectedRow]
      const seen = new Set([selectedRow.id])
      let parentId = selectedRow.parentId
      while (parentId) {
        const parent = parents.get(parentId)
        if (!parent || seen.has(parentId)) return yield* invalidInput("Invalid hierarchy")
        seen.add(parentId)
        path.push(parent)
        parentId = parent.parentId
      }
      const selectedRoot =
        path
          .slice()
          .reverse()
          .find((e) => wanted.has(e.id))?.id ?? selectedRow.id
      const group = covered.get(selectedRoot) ?? []
      group.push(selectedRow.id)
      covered.set(selectedRoot, group)
      if (selectedRoot !== selectedRow.id) continue
      roots.push({
        row: selectedRow,
        chain: path,
        path: path
          .slice()
          .reverse()
          .map((e) => e.name)
          .join("/"),
      })
    }
    return roots.map((root) => ({ ...root, covered: covered.get(root.row.id) ?? [root.row.id] }))
  })

export const manifest = (selected: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const roots = yield* rootsOf(selected)
    if (!roots.length || roots.some((r) => r.chain.some((e) => e.deletedAt || e.deleting)))
      return yield* notFound("Some selected items are unavailable")
    const files: Array<{ path: string; objectKey: string | null; size: number }> = []
    const memberIds: string[] = []
    for (const part of chunks(roots)) {
      const prefixes = new Map(
        part.map((r) => [r.row.id, roots.length === 1 ? "" : r.path.slice(0, -r.row.name.length)]),
      )
      const rows = yield* db.all<
        EntryRow & { path: string; root: string }
      >(sql`WITH RECURSIVE tree AS (
        SELECT e.id,e.parentId,e.name,e.kind,e.objectKey,e.size,e.name AS path,e.id AS root FROM entries e
        WHERE id IN (SELECT value FROM json_each(${ids(part.map((r) => r.row.id))})) AND deletedAt IS NULL AND deleting=0
        UNION ALL SELECT e.id,e.parentId,e.name,e.kind,e.objectKey,e.size,t.path||'/'||e.name,t.root
        FROM entries e JOIN tree t ON e.parentId=t.id WHERE e.deletedAt IS NULL AND e.deleting=0
      ) SELECT * FROM tree`)
      for (const member of rows) {
        memberIds.push(member.id)
        const path = (prefixes.get(member.root) ?? "") + member.path
        if (sanitizeRelativePath(path).join("/") !== path)
          return yield* invalidInput("Invalid archive path")
        if (member.kind === "file" && !member.objectKey)
          return yield* notFound("A file has no stored original")
        files.push({
          path: path + (member.kind === "directory" ? "/" : ""),
          objectKey: member.kind === "directory" ? null : member.objectKey,
          size: member.size,
        })
      }
    }
    files.sort((a, b) => compareNames(a.path, b.path))
    return {
      entries: files,
      memberIds,
      name: roots.length === 1 ? `${roots[0]?.row.name}.zip` : "CloudSync selection.zip",
    }
  })

export function makeEntry(
  input: Partial<EntryRow> & Pick<EntryRow, "name" | "kind" | "parentId">,
): EntryRow {
  const date = now()
  return {
    id: randomUUID(),
    objectKey: null,
    mimeType: null,
    size: 0,
    checksumSha256: null,
    modifiedAt: null,
    thumbnailKey: null,
    previewKey: null,
    previewError: null,
    isAnimated: null,
    deletedAt: null,
    originalParentId: null,
    trashRootId: null,
    deleting: 0,
    createdAt: date,
    updatedAt: date,
    ...input,
    ...named(input.name),
  }
}
