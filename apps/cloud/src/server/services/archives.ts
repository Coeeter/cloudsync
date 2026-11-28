import { createHash, randomUUID } from "node:crypto"
import {
  type ArchiveRow,
  archiveSelections,
  archives,
  Database,
  type DatabaseFailure,
} from "@cloudsync/db"
import { ArchiveDownload, CloudSyncError } from "@cloudsync/domain"
import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from "drizzle-orm"
import { Context, Effect, Layer, Redacted } from "effect"
import { signedHeaders, type ZipManifest } from "../../shared/zip-protocol"
import { CloudConfig } from "../config"
import * as Store from "../persistence/catalog"
import { now } from "../persistence/catalog"
import { applyZipCallback, type ZipCallback } from "../zip-callback"
import { Storage, type StorageError } from "./storage"
export const ARCHIVE_TTL_MS = 7 * 24 * 60 * 60_000
export type { ArchiveRow }
type Failure = DatabaseFailure | StorageError | CloudSyncError
export interface ArchivesShape {
  readonly create: (ids: readonly string[]) => Effect.Effect<ArchiveDownload, Failure>
  readonly status: (id: string) => Effect.Effect<ArchiveDownload, Failure>
  /** Resubmits a pending archive, or settles one whose ZIP builder lease ran out. */
  readonly recover: (row: ArchiveRow) => Effect.Effect<void>
}
export class Archives extends Context.Service<Archives, ArchivesShape>()(
  "@cloudsync/cloud/Archives",
) {
  static readonly layer = Layer.effect(
    Archives,
    Effect.gen(function* () {
      const database = yield* Database
      const { db, batch } = database
      const storage = yield* Storage
      const config = yield* CloudConfig
      const response = (row: ArchiveRow) =>
        Effect.gen(function* () {
          if (row.status === "completed") {
            const pages = yield* db
              .select({ ids: archiveSelections.ids })
              .from(archiveSelections)
              .where(eq(archiveSelections.archiveId, row.id))
              .orderBy(asc(archiveSelections.page))
            const ids = pages.length
              ? pages.flatMap((p) => JSON.parse(p.ids) as string[])
              : (JSON.parse(row.selection) as string[])
            if (!ids.length)
              return yield* new CloudSyncError({
                code: "NOT_FOUND",
                message: "Archive source is unavailable",
              })
            for (let start = 0; start < ids.length; start += 500) {
              const members = [...new Set(ids.slice(start, start + 500))]
              const [result] = yield* db.all<{ count: number }>(
                sql`SELECT count(*) AS count FROM entries
                  WHERE id IN (SELECT value FROM json_each(${JSON.stringify(members)}))
                  AND deletedAt IS NULL AND deleting=0`,
              )
              if (result?.count !== members.length)
                return yield* new CloudSyncError({
                  code: "NOT_FOUND",
                  message: "Some archive items are no longer available; prepare it again",
                })
            }
          }
          const ticket =
            row.status === "completed" ? yield* storage.downloadUrl(row.objectKey, row.name) : null
          return ArchiveDownload.make({
            id: row.id,
            name: row.name,
            status: row.status,
            processed: row.processed,
            total: row.total,
            bytes: row.bytes,
            error: row.error,
            url: ticket?.url ?? null,
          })
        })
      const submit = (row: ArchiveRow): Effect.Effect<void, Failure> =>
        Effect.gen(function* () {
          if (!config.zipServiceUrl)
            return yield* new CloudSyncError({
              code: "INTERNAL",
              message: "ZIP service is not configured",
            })
          const body = JSON.stringify({
            version: 1,
            jobId: row.id,
            manifestKey: row.manifest,
            fingerprint: row.fingerprint,
          })
          yield* Effect.tryPromise({
            try: async () => {
              const response = await fetch(
                `${config.zipServiceUrl?.replace(/\/$/, "")}/zip/${row.id}`,
                {
                  method: "POST",
                  headers: signedHeaders(Redacted.value(config.zipServiceSecret), body),
                  body,
                  signal: AbortSignal.timeout(20_000),
                },
              )
              if (!response.ok) throw new Error("ZIP submission rejected")
            },
            catch: () =>
              new CloudSyncError({
                code: "INTERNAL",
                message: "ZIP submission will retry shortly",
              }),
          })
          yield* db
            .update(archives)
            .set({ submittedAt: now() })
            .where(and(eq(archives.id, row.id), eq(archives.status, "pending")))
        })
      const recover: ArchivesShape["recover"] = (row) =>
        Effect.gen(function* () {
          if (!row.leaseToken) return yield* submit(row)
          const outcome = yield* storage
            .readJson(`system/zip-outcomes/${row.id}/${row.leaseToken}.json`)
            .pipe(Effect.orElseSucceed(() => null))
          if (outcome) {
            const response = yield* applyZipCallback(outcome as ZipCallback).pipe(
              Effect.provideService(Database, database),
              Effect.provideService(Storage, storage),
              Effect.orElseSucceed(() => null),
            )
            if (response?.status === 200) return
          }
          // A hard-killed archive cannot safely be retried without knowing its multipart outcome.
          yield* db
            .update(archives)
            .set({
              status: "failed",
              error: "ZIP exceeded Lambda limits or the worker stopped; prepare it again",
            })
            .where(
              and(
                eq(archives.id, row.id),
                eq(archives.leaseToken, row.leaseToken),
                lt(archives.leaseUntil, now()),
                inArray(archives.status, ["building", "uploading"]),
              ),
            )
        }).pipe(Effect.ignore)
      const create: ArchivesShape["create"] = (ids) =>
        Effect.gen(function* () {
          const manifest = yield* Store.manifest(ids).pipe(
            Effect.provideService(Database, database),
          )
          const fingerprint = createHash("sha256")
            .update(JSON.stringify(manifest.entries))
            .digest("hex")
          const [existing] = yield* db
            .select()
            .from(archives)
            .where(
              and(
                eq(archives.fingerprint, fingerprint),
                gt(archives.expiresAt, now()),
                ne(archives.status, "failed"),
              ),
            )
            .orderBy(desc(archives.createdAt))
            .limit(1)
          if (existing) return yield* response(existing)
          const id = randomUUID()
          const manifestKey = `system/zip-requests/${id}.json`
          const payload: ZipManifest = {
            version: 1,
            jobId: id,
            fingerprint,
            entries: manifest.entries,
          }
          yield* storage.put(
            manifestKey,
            new TextEncoder().encode(JSON.stringify(payload)),
            "application/json",
          )
          const row: ArchiveRow = {
            id,
            fingerprint,
            name: manifest.name,
            objectKey: `downloads/${id}.zip`,
            manifest: manifestKey,
            selection: "[]",
            status: "pending",
            processed: 0,
            total: manifest.entries.filter((e) => e.objectKey).length,
            bytes: manifest.entries.reduce((n, e) => n + e.size, 0),
            error: null,
            leaseToken: null,
            leaseUntil: null,
            submittedAt: null,
            attempts: 0,
            expiresAt: new Date(Date.now() + ARCHIVE_TTL_MS).toISOString(),
            createdAt: now(),
          }
          yield* batch([
            db.insert(archives).values(row),
            ...Array.from({ length: Math.ceil(manifest.memberIds.length / 500) }, (_, page) =>
              db.insert(archiveSelections).values({
                archiveId: id,
                page,
                ids: JSON.stringify(manifest.memberIds.slice(page * 500, page * 500 + 500)),
              }),
            ),
          ])
          yield* submit(row).pipe(Effect.ignore)
          return yield* response(row)
        })
      const status: ArchivesShape["status"] = (id) =>
        Effect.gen(function* () {
          const read = db
            .select()
            .from(archives)
            .where(and(eq(archives.id, id), gt(archives.expiresAt, now())))
            .pipe(Effect.map(([found]) => found ?? null))
          let row: ArchiveRow | null = yield* read
          // The browser polls while it waits, so stalled jobs are recovered here rather than by
          // a frequent cron.
          if (
            row &&
            ((row.status === "pending" &&
              (!row.submittedAt || Date.now() - Date.parse(row.submittedAt) > 2 * 60_000)) ||
              ((row.status === "building" || row.status === "uploading") &&
                !!row.leaseUntil &&
                row.leaseUntil < now()))
          ) {
            yield* recover(row)
            row = yield* read
          }
          if (!row)
            return yield* new CloudSyncError({
              code: "NOT_FOUND",
              message: "Download expired; prepare it again",
            })
          return yield* response(row)
        })
      return Archives.of({ create, status, recover })
    }),
  )
}
