import { uploadedPreviewKeys } from "@cloudsync/core"
import { archives, cleanup, Database, entries, uploads } from "@cloudsync/db"
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm"
import { Effect } from "effect"
import * as Store from "./persistence/catalog"
import { now } from "./persistence/catalog"
import { Archives } from "./services/archives"
import { Storage } from "./services/storage"

// Runs hourly; the per-run batch limits below are sized for that cadence. Stalled ZIP jobs are
// recovered by download.status polling; this pass only settles ones nobody is waiting on.
export const maintenance = Effect.gen(function* () {
  const { db, batch } = yield* Database
  const storage = yield* Storage
  const archiveService = yield* Archives
  const pending = yield* db
    .select()
    .from(archives)
    .where(
      and(
        or(
          eq(archives.status, "pending"),
          and(inArray(archives.status, ["building", "uploading"]), lt(archives.leaseUntil, now())),
        ),
        gt(archives.expiresAt, now()),
      ),
    )
    .orderBy(asc(archives.createdAt))
    .limit(20)
  for (const row of pending) yield* archiveService.recover(row)
  const expiredTrash = yield* db.all<{ id: string }>(
    sql`SELECT id FROM entries WHERE trashRootId=id AND deletedAt<${new Date(Date.now() - 30 * 24 * 60 * 60_000).toISOString()} AND deleting=0 LIMIT 20`,
  )
  for (const row of expiredTrash) yield* Store.markDeleting(row.id).pipe(Effect.ignore)
  const abandonable = and(
    inArray(uploads.status, ["pending", "uploaded", "failed"]),
    isNull(uploads.entryId),
  )
  const expired = yield* db
    .select({
      id: uploads.id,
      objectKey: uploads.objectKey,
      previewManifest: uploads.previewManifest,
    })
    .from(uploads)
    .where(
      and(abandonable, lt(uploads.expiresAt, new Date(Date.now() - 60 * 60_000).toISOString())),
    )
    .limit(100)
  for (const upload of expired) {
    const keys = [
      upload.objectKey,
      ...(upload.previewManifest ? Object.values(uploadedPreviewKeys(upload.id)) : []),
    ]
    // The guard makes a finalize that lands meanwhile win: its upload row no longer matches.
    yield* batch([
      sql`INSERT INTO cleanup(id,objectKeys,createdAt) SELECT ${upload.id},${JSON.stringify(keys)},${now()}
        WHERE EXISTS(SELECT 1 FROM uploads WHERE id=${upload.id} AND status IN ('pending','uploaded','failed') AND entryId IS NULL)`,
      db.delete(uploads).where(and(eq(uploads.id, upload.id), abandonable)),
    ]).pipe(Effect.ignore)
  }
  // Finalize is idempotent only while its upload row exists, so finished rows are kept for a week.
  yield* db.run(
    sql`DELETE FROM uploads WHERE id IN (SELECT id FROM uploads INDEXED BY uploads_finalized
      WHERE status='finalized' AND updatedAt<${new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString()} LIMIT 1000)`,
  )
  const expiredArchives = yield* db
    .select()
    .from(archives)
    .where(lt(archives.expiresAt, now()))
    .limit(100)
  for (const row of expiredArchives)
    yield* batch([
      db
        .insert(cleanup)
        .values({
          id: `archive-${row.id}`,
          objectKeys: JSON.stringify([
            row.objectKey,
            row.manifest,
            ...(row.leaseToken ? [`system/zip-outcomes/${row.id}/${row.leaseToken}.json`] : []),
          ]),
          createdAt: now(),
        })
        .onConflictDoNothing(),
      db.delete(archives).where(eq(archives.id, row.id)),
    ])
  const jobs = yield* db.select().from(cleanup).orderBy(asc(cleanup.createdAt)).limit(10)
  for (const job of jobs) {
    const success = yield* Effect.forEach(
      JSON.parse(job.objectKeys) as string[],
      (key) => storage.delete(key),
      { concurrency: 4 },
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
    if (success) yield* db.delete(cleanup).where(eq(cleanup.id, job.id))
  }
  yield* db.delete(entries).where(eq(entries.deleting, 1))
})
