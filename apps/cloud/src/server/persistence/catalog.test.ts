import { afterEach, expect, it } from "bun:test"
import { Database as Sqlite } from "bun:sqlite"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database, entries } from "@cloudsync/db"
import { testDatabase } from "@cloudsync/db/testing"
import { sql } from "drizzle-orm"
import { Effect, ManagedRuntime } from "effect"
import {
  countStatement,
  coverStatement,
  deepestFirst,
} from "../../../scripts/backfill-directory-stats"
import * as Store from "./catalog"
import { adoptCovers, makeEntry, normalize } from "./catalog"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const migrations = new URL("../../../../../packages/db/migrations/", import.meta.url)
const migration = (file: string) => readFileSync(new URL(file, migrations), "utf8")

function fixture(until?: string) {
  const directory = mkdtempSync(join(tmpdir(), "cloudsync-catalog-"))
  const filename = join(directory, "catalog.sqlite")
  const db = new Sqlite(filename)
  db.exec("PRAGMA journal_mode=WAL")
  for (const file of readdirSync(migrations).sort()) {
    if (until && file >= until) break
    db.exec(migration(file))
  }
  const statements: { sql: string; params: ReadonlyArray<unknown> }[] = []
  const runtime = ManagedRuntime.make(
    testDatabase(filename, (query, params) => statements.push({ sql: query, params })),
  )
  cleanups.push(async () => {
    await runtime.dispose()
    db.close()
    rmSync(directory, { recursive: true })
  })
  const run = <A, E>(effect: Effect.Effect<A, E, Database>) => runtime.runPromise(effect)
  const add = (id: string, parentId: string | null, name: string, kind = "directory") => {
    db.query(
      "INSERT INTO entries(id,parentId,name,normalizedName,kind,createdAt,updatedAt) VALUES(?,?,?,?,?,'now','now')",
    ).run(id, parentId, name, name.toLowerCase(), kind)
  }
  /** Uploads a file the way finalize does: insert under a free name and offer it as a cover. */
  const upload = (parentId: string | null, name: string, thumbnailKey: string | null) =>
    run(
      Effect.gen(function* () {
        const { db: drizzle, batch } = yield* Database
        const file = makeEntry({
          parentId,
          name,
          kind: "file",
          mimeType: "image/png",
          thumbnailKey,
        })
        const placed = yield* Store.withFreeName(parentId, name, file.id, (candidate) =>
          batch([
            drizzle
              .insert(entries)
              .values({ ...file, name: candidate, normalizedName: normalize(candidate) }),
            adoptCovers([file.id]),
          ]).pipe(Effect.as(candidate)),
        )
        return { ...file, name: placed }
      }),
    )
  return { run, add, upload, db, statements }
}

it("collapses matching folders before the result limit can hide other matches", async () => {
  const { run, add } = fixture()
  add("album", null, "Match album")
  for (let i = 0; i < 120; i++) add(`file${i}`, "album", `${i}.txt`, "file")
  add("nested", "album", "Nested")
  add("nested-file", "nested", "match.txt", "file")
  add("other", null, "Match elsewhere", "file")
  expect((await run(Store.paths("MATCH"))).map((row) => row.id)).toEqual(["album", "other"])
  expect((await run(Store.paths("match album/Nested/match"))).map((row) => row.id)).toEqual([
    "nested-file",
  ])
})

it("searches only descendants using paths relative to the scope, retaining full display paths", async () => {
  const { run, add } = fixture()
  add("a", null, "Match A")
  add("b", null, "Match B")
  add("a-file", "a", "match.txt", "file")
  add("b-file", "b", "match.txt", "file")
  add("a-other", "a", "other.txt", "file")
  expect(await run(Store.paths("match", "a"))).toEqual([
    { id: "a-file", path: "Match A/match.txt" },
  ])
  expect(await run(Store.paths("match", "b"))).toEqual([
    { id: "b-file", path: "Match B/match.txt" },
  ])
  expect(await run(Store.paths("Match A", "a"))).toEqual([])
  expect(await run(Store.paths("  ", "a"))).toEqual([])
})

it("preserves Unicode case matching and treats SQL wildcard characters literally", async () => {
  const { run, add } = fixture()
  add("unicode", null, "ÉTÉ_100%.txt", "file")
  expect((await run(Store.paths("été_100%"))).map((row) => row.id)).toEqual(["unicode"])
  expect(await run(Store.paths("_200%"))).toEqual([])
})

it("numbers clashing names from the unique index and reads only same-base names", async () => {
  const { run, add, upload, statements } = fixture()
  add("album", null, "Album")
  for (let i = 0; i < 300; i++) add(`other${i}`, "album", `other ${i}.png`, "file")
  const names: string[] = []
  for (let i = 0; i < 4; i++) names.push((await upload("album", "Photo.png", null)).name)
  expect(names).toEqual(["Photo.png", "Photo (2).png", "Photo (3).png", "Photo (4).png"])
  statements.length = 0
  await upload("album", "photo.PNG", null)
  const reads = statements.filter((s) => s.sql.startsWith("SELECT name FROM entries"))
  expect(reads).toHaveLength(1)
  const renamed = await run(Store.relocate("other0", "Photo (2).png"))
  expect(renamed.name).toBe("Photo (6).png")
})

it("lets one of two concurrent finalizes of an upload win and the other change nothing", async () => {
  const { run, add, db } = fixture()
  add("album", null, "Album")
  db.query(
    "INSERT INTO uploads(id,parentId,relativePath,objectKey,size,mimeType,checksumSha256,modifiedAt,expiresAt,createdAt,updatedAt) VALUES('u1','album','a.png','objects/u1',1,'image/png','x','now','9999','now','now')",
  ).run()
  const claim = (entryId: string) =>
    run(
      Effect.gen(function* () {
        const { batch } = yield* Database
        const claimed = sql`EXISTS(SELECT 1 FROM uploads WHERE id='u1' AND entryId=${entryId})`
        const file = makeEntry({
          id: entryId,
          parentId: "album",
          name: `${entryId}.png`,
          kind: "file",
        })
        yield* batch([
          sql`UPDATE uploads SET status='finalized',entryId=${entryId} WHERE id='u1' AND status IN ('pending','uploaded') AND entryId IS NULL`,
          Store.insertWhen(file, claimed),
        ])
      }),
    )
  await Promise.all([claim("first"), claim("second")])
  const files = db.query("SELECT id FROM entries WHERE kind='file'").all() as { id: string }[]
  const winner = (
    db.query("SELECT entryId FROM uploads WHERE id='u1'").get() as { entryId: string }
  ).entryId
  expect(files).toEqual([{ id: winner }])
})

// Checks the stored stats of every active folder against the catalog itself: the count matches a
// live count, and the cover is set exactly when a thumbnail exists below, pointing at one of them.
function checkStats(db: Sqlite) {
  const folders = db
    .query(
      `SELECT d.id,s.childCount,s.coverId,
         (SELECT COUNT(*) FROM entries e WHERE e.parentId=d.id AND e.deletedAt IS NULL AND e.deleting=0) AS live
       FROM entries d JOIN directory_stats s ON s.id=d.id
       WHERE d.kind='directory' AND d.deletedAt IS NULL AND d.deleting=0`,
    )
    .all() as { id: string; childCount: number; coverId: string | null; live: number }[]
  const descendants = (id: string) =>
    db
      .query(
        `WITH RECURSIVE tree(id) AS (SELECT id FROM entries WHERE parentId=? AND deletedAt IS NULL AND deleting=0
         UNION SELECT e.id FROM entries e JOIN tree t ON e.parentId=t.id WHERE e.deletedAt IS NULL AND e.deleting=0)
         SELECT e.id FROM tree t JOIN entries e ON e.id=t.id WHERE e.thumbnailKey IS NOT NULL`,
      )
      .all(id)
      .map((row) => (row as { id: string }).id)
  for (const folder of folders) {
    expect({ id: folder.id, count: folder.childCount }).toEqual({
      id: folder.id,
      count: folder.live,
    })
    const candidates = descendants(folder.id)
    if (candidates.length) expect(candidates).toContain(folder.coverId as string)
    else expect({ id: folder.id, cover: folder.coverId }).toEqual({ id: folder.id, cover: null })
  }
}

// Names of recursive CTEs, json_each inputs and their aliases, which are expected to be scanned.
const derived = new Set([
  "tree",
  "up",
  "u",
  "src",
  "chain",
  "c",
  "paths",
  "p",
  "numbered",
  "objects",
  "t",
  "j",
])
function fullScans(
  db: Sqlite,
  statements: ReadonlyArray<{ sql: string; params: ReadonlyArray<unknown> }>,
) {
  const scans = new Set<string>()
  for (const statement of new Map(statements.map((s) => [s.sql, s])).values()) {
    const plan = db
      .query(`EXPLAIN QUERY PLAN ${statement.sql}`)
      .all(...(statement.params as never[])) as { detail: string }[]
    for (const { detail } of plan) {
      const scanned = /^SCAN (\S+)/.exec(detail)?.[1]
      if (
        !scanned ||
        scanned.startsWith("(") ||
        derived.has(scanned) ||
        /VIRTUAL TABLE|USING .*INDEX|PRIMARY KEY/.test(detail)
      )
        continue
      scans.add(`${detail} :: ${statement.sql.replace(/\s+/g, " ").slice(0, 120)}`)
    }
  }
  return [...scans]
}

it("keeps counts and covers exact through random catalog operations without full scans", async () => {
  const scans = new Set<string>()
  for (let seed = 1; seed <= 60; seed++) {
    const { run, upload, db, statements } = fixture()
    let state = seed
    const random = (n: number) => {
      state = (state * 1103515245 + 12345) % 2147483648
      return (state >>> 8) % n
    }
    const pick = (query: string) => {
      const rows = db.query(query).all() as { id: string; parentId: string | null }[]
      return rows.length ? rows[random(rows.length)] : undefined
    }
    const activeFolder = () =>
      pick(
        "SELECT id,parentId FROM entries WHERE kind='directory' AND deletedAt IS NULL AND deleting=0",
      )
    for (let step = 0; step < 120; step++) {
      const target = activeFolder()?.id ?? null
      const entry = pick("SELECT id,parentId FROM entries WHERE deletedAt IS NULL AND deleting=0")
      const trashed = pick(
        "SELECT id,parentId FROM entries WHERE trashRootId=id AND deletedAt IS NOT NULL AND deleting=0",
      )
      try {
        switch (random(11)) {
          case 0:
          case 1:
            await run(Store.createDirectory(target, `d${random(4)}`))
            break
          case 2:
          case 3:
            await upload(
              target,
              `f${random(6)}.png`,
              random(3) > 0 ? `thumb-${random(1_000_000)}` : null,
            )
            break
          case 4: {
            const plain = pick(
              "SELECT id,parentId FROM entries WHERE kind='file' AND thumbnailKey IS NULL AND deletedAt IS NULL AND deleting=0",
            )
            if (plain)
              await run(
                Effect.gen(function* () {
                  const { batch } = yield* Database
                  yield* batch([
                    sql`UPDATE entries SET thumbnailKey='late' WHERE id=${plain.id}`,
                    adoptCovers([plain.id]),
                  ])
                }),
              )
            break
          }
          case 5:
            if (entry) await run(Store.relocate(entry.id, undefined, target))
            break
          case 6:
            if (entry) await run(Store.trash(entry.id))
            break
          case 7:
            if (trashed) await run(Store.restore(trashed.id))
            break
          case 8:
            if (entry) await run(Store.bulk([entry.id], random(2) ? "move" : "trash", target))
            break
          case 9:
            if (trashed) {
              await run(Store.bulk([trashed.id], random(2) ? "restore" : "delete"))
              db.run("DELETE FROM entries WHERE deleting=1")
            }
            break
          case 10:
            if (entry) await run(Store.relocate(entry.id, `f${random(6)}.png`))
            break
        }
      } catch (error) {
        if (!String(error).includes("cannot be moved inside itself")) throw error
      }
      checkStats(db)
    }
    for (const scan of fullScans(db, statements)) scans.add(scan)
  }
  expect([...scans]).toEqual([])
})

it("backfills counts and covers for an existing catalog, including uploads during the backfill", async () => {
  const { db, add, upload } = fixture("0007")
  add("root", null, "Root")
  add("empty", null, "Empty")
  add("mid", "root", "Mid")
  add("deep", "mid", "Deep")
  add("photo", "deep", "a.png", "file")
  add("gone", "root", "gone.png", "file")
  add("plain", "root", "notes.txt", "file")
  add("bin", null, "Bin")
  add("binned", "bin", "binned.png", "file")
  db.run("UPDATE entries SET thumbnailKey='thumb-'||id WHERE id IN ('photo','gone','binned')")
  db.run("UPDATE entries SET deletedAt='now',trashRootId='gone' WHERE id='gone'")
  db.run("UPDATE entries SET deletedAt='now',trashRootId='bin' WHERE id IN ('bin','binned')")
  db.exec(migration("0007_directory_stats.sql"))
  // An upload that lands after the migration but before the backfill must not be lost.
  const late = await upload("mid", "late.png", "t")
  const folders = db
    .query("SELECT s.id,e.parentId FROM directory_stats s JOIN entries e ON e.id=s.id")
    .all() as { id: string; parentId: string | null }[]
  const exec = ([statement, ...params]: readonly [string, ...(string | number | null)[]]) =>
    db.query(statement).run(...params)
  exec(countStatement(folders.map((folder) => folder.id)))
  for (const level of deepestFirst(folders)) exec(coverStatement(level))
  checkStats(db)
  expect(db.query("SELECT id,childCount,coverId FROM directory_stats ORDER BY id").all()).toEqual([
    { id: "bin", childCount: 0, coverId: "binned" },
    { id: "deep", childCount: 1, coverId: "photo" },
    { id: "empty", childCount: 0, coverId: null },
    { id: "mid", childCount: 2, coverId: late.id },
    { id: "root", childCount: 2, coverId: late.id },
  ])
})

it("touches only the chain above an upload and skips repair when the cover stays", async () => {
  const { run, db, add, upload, statements } = fixture()
  add("root", null, "Root")
  add("mid", "root", "Mid")
  add("leaf", "mid", "Leaf")
  const first = await upload("leaf", "1.png", "t1")
  for (let i = 0; i < 300; i++) add(`bulk${i}`, "leaf", `${i + 2}.png`, "file")
  db.run("UPDATE entries SET thumbnailKey='t-'||id WHERE id LIKE 'bulk%'")
  const covers = () => db.query("SELECT id,coverId FROM directory_stats ORDER BY id").all()
  expect(covers()).toEqual([
    { id: "leaf", coverId: first.id },
    { id: "mid", coverId: first.id },
    { id: "root", coverId: first.id },
  ])

  statements.length = 0
  await run(Store.trash("bulk7"))
  expect(statements.some((s) => s.sql.startsWith("UPDATE directory_stats"))).toBe(false)
  expect(covers()).toEqual([
    { id: "leaf", coverId: first.id },
    { id: "mid", coverId: first.id },
    { id: "root", coverId: first.id },
  ])

  await run(Store.trash(first.id))
  const replacement = (covers()[0] as { coverId: string }).coverId
  expect(replacement).toStartWith("bulk")
  expect(covers()).toEqual([
    { id: "leaf", coverId: replacement },
    { id: "mid", coverId: replacement },
    { id: "root", coverId: replacement },
  ])
  checkStats(db)
})

it("summarizes stored counts and covers, and counts trashed folders live", async () => {
  const { run, add, db } = fixture()
  add("root", null, "Root")
  add("a", "root", "a.png", "file")
  add("b", "root", "b.txt", "file")
  db.run("UPDATE entries SET thumbnailKey='thumb-a' WHERE id='a'")
  await run(
    Effect.gen(function* () {
      const { batch } = yield* Database
      yield* batch([adoptCovers(["a"])])
    }),
  )
  const root = await run(Store.visible("root"))
  expect(await run(Store.summary(root))).toEqual({ count: 2, cover: "thumb-a" })
  await run(Store.trash("root"))
  const trashed = await run(Store.row("root"))
  if (!trashed) throw new Error("Fixture root missing")
  expect(await run(Store.summary(trashed))).toEqual({ count: 2, cover: "thumb-a" })
  await run(Store.restore("root"))
  expect(await run(Store.summary(await run(Store.visible("root"))))).toEqual({
    count: 2,
    cover: "thumb-a",
  })
})
