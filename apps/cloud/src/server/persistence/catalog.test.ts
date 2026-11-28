import { afterEach, expect, it } from "bun:test"
import { Database } from "bun:sqlite"
import { readdirSync, readFileSync } from "node:fs"
import { Sqlite, type SqlValue, type Statement } from "@cloudsync/db"
import {
  countStatement,
  coverStatement,
  deepestFirst,
} from "../../../scripts/backfill-directory-stats"
import { adoptCovers, CatalogStore, makeEntry } from "./catalog"

const databases: Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})

const migrations = new URL("../../../../../packages/db/migrations/", import.meta.url)
const migration = (file: string) => readFileSync(new URL(file, migrations), "utf8")

function fixture(until?: string) {
  const db = new Database(":memory:")
  databases.push(db)
  for (const file of readdirSync(migrations).sort()) {
    if (until && file >= until) break
    db.exec(migration(file))
  }
  const queries: { sql: string; rows: number }[] = []
  class LocalSqlite extends Sqlite {
    override async all<A>(sql: string, ...values: SqlValue[]): Promise<A[]> {
      const rows = db.query(sql).all(...values) as A[]
      queries.push({ sql, rows: rows.length })
      return rows
    }
    override async first<A>(sql: string, ...values: SqlValue[]): Promise<A | null> {
      return db.query(sql).get(...values) as A | null
    }
    override async run(sql: string, ...values: SqlValue[]): Promise<number> {
      return db.query(sql).run(...values).changes
    }
    override async batch(statements: readonly Statement[]): Promise<unknown[][]> {
      return db.transaction(() =>
        statements.map(([sql, ...values]) => db.query(sql).all(...values) as unknown[]),
      )()
    }
  }
  const store = new CatalogStore(new LocalSqlite(null as never))
  const add = (id: string, parentId: string | null, name: string, kind = "directory") => {
    db.query(
      "INSERT INTO entries(id,parentId,name,normalizedName,kind,createdAt,updatedAt) VALUES(?,?,?,?,?,'now','now')",
    ).run(id, parentId, name, name.toLowerCase(), kind)
  }
  return { store, add, db, queries }
}

it("collapses matching folders before the result limit can hide other matches", async () => {
  const { store, add } = fixture()
  add("album", null, "Match album")
  for (let i = 0; i < 120; i++) add(`file${i}`, "album", `${i}.txt`, "file")
  add("nested", "album", "Nested")
  add("nested-file", "nested", "match.txt", "file")
  add("other", null, "Match elsewhere", "file")
  expect((await store.paths("MATCH")).map((row) => row.id)).toEqual(["album", "other"])
  expect((await store.paths("match album/Nested/match")).map((row) => row.id)).toEqual([
    "nested-file",
  ])
})

it("searches only descendants using paths relative to the scope, retaining full display paths", async () => {
  const { store, add } = fixture()
  add("a", null, "Match A")
  add("b", null, "Match B")
  add("a-file", "a", "match.txt", "file")
  add("b-file", "b", "match.txt", "file")
  add("a-other", "a", "other.txt", "file")
  expect(await store.paths("match", "a")).toEqual([{ id: "a-file", path: "Match A/match.txt" }])
  expect(await store.paths("match", "b")).toEqual([{ id: "b-file", path: "Match B/match.txt" }])
  expect(await store.paths("Match A", "a")).toEqual([])
  expect(await store.paths("  ", "a")).toEqual([])
})

it("returns only search matches from SQL and does not enumerate matching subtrees", async () => {
  const { store, add, queries } = fixture()
  add("album", null, "Album")
  for (let i = 0; i < 2000; i++) add(`f${i}`, "album", `${i}.txt`, "file")
  expect(await store.paths("album")).toEqual([{ id: "album", path: "Album" }])
  expect(queries.at(-1)?.rows).toBe(1)
  expect(await store.paths("absent", "album")).toEqual([])
  expect(queries.at(-1)?.rows).toBe(0)
})

it("preserves Unicode case matching and treats SQL wildcard characters literally", async () => {
  const { store, add } = fixture()
  add("unicode", null, "ÉTÉ_100%.txt", "file")
  expect((await store.paths("été_100%")).map((row) => row.id)).toEqual(["unicode"])
  expect(await store.paths("_200%")).toEqual([])
})

// Checks the stored stats of every active folder against the catalog itself: the count matches a
// live count, and the cover is set exactly when a thumbnail exists below, pointing at one of them.
function checkStats(db: Database) {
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

it("keeps counts and covers exact through random catalog operations", async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { store, db } = fixture()
    let state = seed
    const random = (n: number) => {
      state = (state * 1103515245 + 12345) % 2147483648
      return (state >>> 8) % n
    }
    const pick = (sql: string) => {
      const rows = db.query(sql).all() as { id: string; parentId: string | null }[]
      return rows.length ? rows[random(rows.length)] : undefined
    }
    const activeFolder = () =>
      pick(
        "SELECT id,parentId FROM entries WHERE kind='directory' AND deletedAt IS NULL AND deleting=0",
      )
    const finalize = async (parentId: string | null, thumbnail: boolean) => {
      const row = makeEntry({
        parentId,
        name: await store.name(parentId, `f${random(100)}.png`),
        kind: "file",
        mimeType: "image/png",
        thumbnailKey: thumbnail ? `thumb-${random(1_000_000)}` : null,
      })
      await store.db.batch([store.insert(row), adoptCovers([row.id])])
    }
    for (let step = 0; step < 120; step++) {
      const folder = activeFolder()
      const target = folder?.id ?? null
      const entry = pick("SELECT id,parentId FROM entries WHERE deletedAt IS NULL AND deleting=0")
      const trashed = pick(
        "SELECT id,parentId FROM entries WHERE trashRootId=id AND deletedAt IS NOT NULL AND deleting=0",
      )
      try {
        switch (random(10)) {
          case 0:
          case 1:
            await store.createDirectory(target, `d${random(1_000_000)}`)
            break
          case 2:
          case 3:
            await finalize(target, random(3) > 0)
            break
          case 4: {
            const plain = pick(
              "SELECT id,parentId FROM entries WHERE kind='file' AND thumbnailKey IS NULL AND deletedAt IS NULL AND deleting=0",
            )
            if (plain)
              await store.db.batch([
                ["UPDATE entries SET thumbnailKey='late' WHERE id=?", plain.id],
                adoptCovers([plain.id]),
              ])
            break
          }
          case 5:
            if (entry) await store.relocate(entry.id, undefined, target)
            break
          case 6:
            if (entry) await store.trash(entry.id)
            break
          case 7:
            if (trashed) await store.restore(trashed.id)
            break
          case 8:
            if (entry) await store.bulk([entry.id], random(2) ? "move" : "trash", target)
            break
          case 9:
            if (trashed) {
              await store.bulk([trashed.id], random(2) ? "restore" : "delete")
              db.run("DELETE FROM entries WHERE deleting=1")
            }
            break
        }
      } catch (error) {
        if (!String(error).includes("cannot be moved inside itself")) throw error
      }
      checkStats(db)
    }
  }
})

it("backfills counts and covers for an existing catalog, including uploads during the backfill", async () => {
  const { db, add, store } = fixture("0007")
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
  const late = makeEntry({ parentId: "mid", name: "late.png", kind: "file", thumbnailKey: "t" })
  await store.db.batch([store.insert(late), adoptCovers([late.id])])
  const folders = db
    .query("SELECT s.id,e.parentId FROM directory_stats s JOIN entries e ON e.id=s.id")
    .all() as { id: string; parentId: string | null }[]
  await store.db.batch([countStatement(folders.map((folder) => folder.id))])
  for (const level of deepestFirst(folders)) await store.db.batch([coverStatement(level)])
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
  const { store, db, add, queries } = fixture()
  add("root", null, "Root")
  add("mid", "root", "Mid")
  add("leaf", "mid", "Leaf")
  const first = makeEntry({ parentId: "leaf", name: "1.png", kind: "file", thumbnailKey: "t1" })
  await store.db.batch([store.insert(first), adoptCovers([first.id])])
  for (let i = 0; i < 300; i++) add(`bulk${i}`, "leaf", `${i + 2}.png`, "file")
  db.run("UPDATE entries SET thumbnailKey='t-'||id WHERE id LIKE 'bulk%'")
  const covers = () => db.query("SELECT id,coverId FROM directory_stats ORDER BY id").all()
  expect(covers()).toEqual([
    { id: "leaf", coverId: first.id },
    { id: "mid", coverId: first.id },
    { id: "root", coverId: first.id },
  ])

  queries.length = 0
  await store.trash("bulk7")
  expect(queries.reduce((sum, query) => sum + query.rows, 0)).toBeLessThan(15)
  expect(covers()).toEqual([
    { id: "leaf", coverId: first.id },
    { id: "mid", coverId: first.id },
    { id: "root", coverId: first.id },
  ])

  await store.trash(first.id)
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
  const { store, add, db } = fixture()
  add("root", null, "Root")
  add("a", "root", "a.png", "file")
  add("b", "root", "b.txt", "file")
  db.run("UPDATE entries SET thumbnailKey='thumb-a' WHERE id='a'")
  await store.db.batch([adoptCovers(["a"])])
  const root = await store.visible("root")
  expect(await store.summary(root)).toEqual({ count: 2, cover: "thumb-a" })
  await store.trash("root")
  const trashed = await store.row("root")
  if (!trashed) throw new Error("Fixture root missing")
  expect(await store.summary(trashed)).toEqual({ count: 2, cover: "thumb-a" })
  await store.restore("root")
  expect(await store.summary(await store.visible("root"))).toEqual({ count: 2, cover: "thumb-a" })
})
