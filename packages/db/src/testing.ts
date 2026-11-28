import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectLogger } from "drizzle-orm/effect-core"
import * as BunDrizzle from "drizzle-orm/effect-sqlite-bun"
import { Effect, Layer } from "effect"
import { Database, type Db, toQuery } from "./index"

/**
 * The Database service over a bun:sqlite file, with batches run as one transaction.
 * `onQuery` sees every statement, so tests can check how each one is planned.
 */
export const testDatabase = (
  filename: string,
  onQuery: (sql: string, params: ReadonlyArray<unknown>) => void = () => undefined,
) =>
  Layer.effect(
    Database,
    Effect.gen(function* () {
      const client = yield* SqliteClient.SqliteClient
      // Same query API and result shapes as the D1 driver; only the driver's type tags differ.
      const db = (yield* BunDrizzle.make({}).pipe(
        Effect.provide(EffectLogger.layerFromDrizzle({ logQuery: onQuery })),
      )) as unknown as Db
      return Database.of({
        db,
        batch: (statements) =>
          client.withTransaction(
            Effect.forEach(statements, (statement) => {
              const query = toQuery(statement)
              onQuery(query.sql, query.params)
              return client.unsafe<Record<string, unknown>>(query.sql, query.params)
            }),
          ),
      })
    }),
  ).pipe(Layer.provide(SqliteClient.layer({ filename })))
