import { afterEach, expect, it } from "bun:test"
import { Database as Sqlite } from "bun:sqlite"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import { constraintOf, Database, entries } from "./index"
import { testDatabase } from "./testing"

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true })
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "cloudsync-db-"))
  directories.push(directory)
  const filename = join(directory, "catalog.sqlite")
  const raw = new Sqlite(filename)
  const migrations = new URL("../migrations/", import.meta.url)
  for (const file of readdirSync(migrations).sort())
    raw.exec(readFileSync(new URL(file, migrations), "utf8"))
  raw.close()
  return <A, E>(effect: Effect.Effect<A, E, Database>) =>
    Effect.runPromise(effect.pipe(Effect.provide(testDatabase(filename))))
}

const folder = (id: string, parentId: string | null, name: string) => ({
  id,
  parentId,
  name,
  normalizedName: name.toLowerCase(),
  kind: "directory" as const,
  createdAt: "now",
  updatedAt: "now",
})

it("runs typed queries and rolls a failed batch back entirely", async () => {
  const run = fixture()
  const result = await run(
    Effect.gen(function* () {
      const { db, batch } = yield* Database
      yield* db.insert(entries).values(folder("a", null, "A"))
      const failure = yield* batch([
        db.insert(entries).values(folder("b", "a", "B")),
        db.insert(entries).values(folder("c", "a", "b")),
      ]).pipe(Effect.flip)
      const rows = yield* db.select({ id: entries.id }).from(entries).orderBy(entries.id)
      const returned = yield* batch([
        db
          .update(entries)
          .set({ name: "Renamed" })
          .where(eq(entries.id, "a"))
          .returning({ id: entries.id }),
        sql`SELECT name FROM entries WHERE id=${"a"}`,
      ])
      return { failure: constraintOf(failure), rows, returned }
    }),
  )
  expect(result.failure).toBe("unique")
  expect(result.rows).toEqual([{ id: "a" }])
  expect(result.returned).toEqual([[{ id: "a" }], [{ name: "Renamed" }]])
})

it("classifies the parent and cycle triggers", async () => {
  const run = fixture()
  const result = await run(
    Effect.gen(function* () {
      const { db } = yield* Database
      yield* db.insert(entries).values([folder("a", null, "A"), folder("b", "a", "B")])
      const orphan = yield* db
        .insert(entries)
        .values(folder("c", "missing", "C"))
        .pipe(Effect.flip)
      const cycle = yield* db
        .update(entries)
        .set({ parentId: "b" })
        .where(eq(entries.id, "a"))
        .pipe(Effect.flip)
      return [constraintOf(orphan), constraintOf(cycle)]
    }),
  )
  expect(result).toEqual(["parent", "cycle"])
})
