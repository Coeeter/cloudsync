import { D1Client } from "@effect/sql-d1"
import type { D1Database } from "@cloudflare/workers-types"
import type { SQLWrapper } from "drizzle-orm"
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core"
import * as D1Drizzle from "drizzle-orm/effect-d1"
import { SQLiteDialect } from "drizzle-orm/sqlite-core"
import { Context, Effect, Layer } from "effect"
import type { SqlError } from "effect/sql/SqlError"

export * from "./schema"

export type Db = D1Drizzle.EffectSQLiteD1Database
export type DatabaseFailure = SqlError | EffectDrizzleQueryError
export type BatchRows = ReadonlyArray<ReadonlyArray<Record<string, unknown>>>

export interface DatabaseShape {
  readonly db: Db
  /**
   * Runs the statements atomically and returns each one's rows. D1 has no interactive
   * transactions, so a write that must see its own earlier statements has to be one batch.
   */
  readonly batch: (statements: ReadonlyArray<SQLWrapper>) => Effect.Effect<BatchRows, SqlError>
}

const dialect = new SQLiteDialect()
export const toQuery = (statement: SQLWrapper) => dialect.sqlToQuery(statement.getSQL())

export class Database extends Context.Service<Database, DatabaseShape>()("@cloudsync/db/Database") {
  static layer(binding: D1Database) {
    return Layer.effect(
      Database,
      Effect.gen(function* () {
        const client = yield* D1Client.D1Client
        const db = yield* D1Drizzle.makeWithDefaults({})
        return Database.of({
          db,
          batch: (statements) =>
            statements.length
              ? client.batch(
                  statements.map((statement) => {
                    const query = toQuery(statement)
                    return client.unsafe<Record<string, unknown>>(query.sql, query.params)
                  }),
                )
              : Effect.succeed([]),
        })
      }),
    ).pipe(Layer.provide(D1Client.layer({ db: binding })))
  }
}

export type Constraint = "unique" | "parent" | "cycle"

/** Classifies a SQLite constraint failure, including the ones raised by the entries triggers. */
export function constraintOf(error: unknown): Constraint | null {
  const seen = new Set<unknown>()
  let text = ""
  for (let current = error; current && !seen.has(current); ) {
    seen.add(current)
    text += ` ${String((current as { message?: unknown }).message ?? current)}`
    current = (current as { cause?: unknown }).cause
  }
  if (text.includes("UNIQUE constraint failed")) return "unique"
  if (text.includes("invalid parent")) return "parent"
  if (text.includes("cycle")) return "cycle"
  return null
}
