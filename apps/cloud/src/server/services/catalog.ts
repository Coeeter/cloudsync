import { randomUUID } from "node:crypto"
import { previewKindForMime, sanitizeRelativePath, uploadedPreviewKeys } from "@cloudsync/core"
import { Database, type DatabaseFailure, type EntryRow, uploads } from "@cloudsync/db"
import {
  Breadcrumb,
  type BulkAction,
  BulkResult,
  CloudSyncError,
  DirectoryListing,
  DownloadTicket,
  Entry,
  ObjectUploadTicket,
  Ok,
  PreviewManifest,
  ResolvedPath,
  SearchResponse,
  SearchResult,
  UploadTicket,
} from "@cloudsync/domain"
import { eq, sql } from "drizzle-orm"
import { Array as Arr, Cache, Context, Effect, Layer, Schema } from "effect"
import { invalidInput, notFound } from "../errors"
import * as Store from "../persistence/catalog"
import {
  type DirectorySummary,
  insertWhen,
  makeEntry,
  named,
  now,
  validName,
} from "../persistence/catalog"
import { type Cursor, compareListingEntries, decodeCursor } from "./ordering"
import { Storage, type StorageError } from "./storage"

type CatalogFailure = CloudSyncError | DatabaseFailure | StorageError

export interface CatalogShape {
  readonly list: (
    parentId: string | null,
    options?: {
      readonly cursor?: string | undefined
      readonly limit?: number | undefined
      readonly trashed?: boolean | undefined
    },
  ) => Effect.Effect<DirectoryListing, CatalogFailure>
  readonly resolvePath: (path: string) => Effect.Effect<ResolvedPath, CatalogFailure>
  readonly search: (
    query: string,
    limit?: number,
    parentId?: string | null,
  ) => Effect.Effect<SearchResponse, CatalogFailure>
  readonly selectionIds: (
    parentId: string | null,
    query?: string,
    trashed?: boolean,
  ) => Effect.Effect<ReadonlyArray<string>, CatalogFailure>
  readonly bulk: (
    ids: ReadonlyArray<string>,
    action: BulkAction,
    parentId?: string | null,
  ) => Effect.Effect<BulkResult, CatalogFailure>
  readonly retryPreview: (id: string) => Effect.Effect<Ok, CatalogFailure>
  readonly createFolder: (
    parentId: string | null,
    name: string,
  ) => Effect.Effect<Entry, CatalogFailure>
  readonly rename: (id: string, name: string) => Effect.Effect<Entry, CatalogFailure>
  readonly move: (id: string, parentId: string | null) => Effect.Effect<Entry, CatalogFailure>
  readonly trash: (id: string) => Effect.Effect<Ok, CatalogFailure>
  readonly recycleBin: Effect.Effect<ReadonlyArray<Entry>, CatalogFailure>
  readonly restore: (id: string) => Effect.Effect<Entry, CatalogFailure>
  readonly deletePermanently: (id: string) => Effect.Effect<Ok, CatalogFailure>
  readonly beginUpload: (input: {
    readonly parentId: string | null
    readonly relativePath: string
    readonly size: number
    readonly mimeType: string
    readonly checksumSha256: string
    readonly modifiedAt: string
    readonly previews?: PreviewManifest | undefined
  }) => Effect.Effect<UploadTicket, CatalogFailure>
  readonly beginPreview: (
    id: string,
    previews: PreviewManifest,
  ) => Effect.Effect<UploadTicket, CatalogFailure>
  readonly finalizeUpload: (uploadId: string) => Effect.Effect<Entry, CatalogFailure>
  readonly makeBatchFinalizer: Effect.Effect<CatalogShape["finalizeUpload"]>
  readonly download: (id: string) => Effect.Effect<DownloadTicket, CatalogFailure>
}

const expiry = () => new Date(Date.now() + 15 * 60_000).toISOString()
export class Catalog extends Context.Service<Catalog, CatalogShape>()("@cloudsync/cloud/Catalog") {
  static readonly layer = Layer.effect(
    Catalog,
    Effect.gen(function* () {
      const database = yield* Database
      const { db, batch } = database
      const storage = yield* Storage
      const run = <A, E>(effect: Effect.Effect<A, E, Database>) =>
        Effect.provideService(effect, Database, database)
      const entry = (row: EntryRow, preparedSummary?: DirectorySummary) =>
        Effect.gen(function* () {
          const summary =
            row.kind === "directory" ? (preparedSummary ?? (yield* run(Store.summary(row)))) : null
          const previewKind = previewKindForMime(row.mimeType)
          return Entry.make({
            id: row.id,
            parentId: row.parentId,
            name: row.name,
            kind: row.kind,
            mimeType: row.mimeType,
            size: row.size,
            updatedAt: row.updatedAt,
            previewKind,
            previewStatus:
              row.thumbnailKey && row.previewKey
                ? "ready"
                : previewKind === "none"
                  ? "none"
                  : row.previewError
                    ? "failed"
                    : "none",
            isAnimated: row.isAnimated === null ? null : !!row.isAnimated,
            childCount: summary?.count ?? 0,
            thumbnailUrl:
              (row.thumbnailKey ?? summary?.cover)
                ? yield* storage.viewUrl((row.thumbnailKey ?? summary?.cover) as string)
                : null,
            previewUrl: row.previewKey ? yield* storage.viewUrl(row.previewKey) : null,
            contentUrl: row.objectKey ? yield* storage.viewUrl(row.objectKey) : null,
          })
        })
      const entries = (rows: readonly EntryRow[]) =>
        Effect.gen(function* () {
          const summaries = yield* run(
            Store.summaries(rows.filter((row) => row.kind === "directory")),
          )
          return yield* Effect.forEach(rows, (row) => entry(row, summaries.get(row.id)), {
            concurrency: 8,
          })
        })
      const list: CatalogShape["list"] = (parentId, options = {}) =>
        Effect.gen(function* () {
          const cursor: Cursor | null = options.cursor ? yield* decodeCursor(options.cursor) : null
          const chain = parentId ? yield* run(Store.chain(parentId)) : []
          if (parentId) {
            if (!chain[0] || chain[0].kind !== "directory" || chain.some((e) => e.deleting))
              return yield* notFound()
            if (options.trashed ? !chain[0].deletedAt : chain.some((e) => e.deletedAt))
              return yield* notFound()
          }
          const result = {
            ...(yield* run(
              Store.listPage(parentId, {
                trashed: options.trashed === true,
                cursor,
                limit: Math.min(600, Math.max(1, Math.floor(options.limit ?? 120))),
              }),
            )),
            chain,
          }
          const rendered = yield* entries(
            result.chain[0] ? [result.chain[0], ...result.page] : result.page,
          )
          return DirectoryListing.make({
            directory: result.chain[0] ? (rendered[0] ?? null) : null,
            breadcrumbs: [
              Breadcrumb.make({ id: null, name: options.trashed ? "Recycle Bin" : "CloudSync" }),
              ...result.chain
                .slice()
                .reverse()
                .map((e) => Breadcrumb.make({ id: e.id, name: e.name })),
            ],
            entries: result.chain[0] ? rendered.slice(1) : rendered,
            nextCursor: result.nextCursor,
          })
        })
      const resolvePath: CatalogShape["resolvePath"] = (rawPath) =>
        Effect.gen(function* () {
          const trimmed = rawPath.replace(/^\/+|\/+$/g, "")
          if (!trimmed) return ResolvedPath.make({ folderId: null, folderPath: "", file: null })
          const segments = trimmed.split("/")
          if (segments.some((segment) => !segment)) return yield* notFound("Path not found")
          const { target, chain } = yield* run(Store.resolvePath(segments))
          if (!target) return ResolvedPath.make({ folderId: null, folderPath: "", file: null })
          if (target.kind === "directory") {
            return ResolvedPath.make({
              folderId: target.id,
              folderPath: chain.map((item) => item.name).join("/"),
              file: null,
            })
          }
          return ResolvedPath.make({
            folderId: target.parentId,
            folderPath: chain
              .slice(0, -1)
              .map((item) => item.name)
              .join("/"),
            file: yield* entry(target),
          })
        })
      const search: CatalogShape["search"] = (query, limit = 100, parentId = null) =>
        Effect.gen(function* () {
          if (!query.trim()) return SearchResponse.make({ results: [], truncated: false })
          const matches = yield* run(Store.paths(query, parentId))
          const count = Math.min(200, Math.max(1, limit))
          const rows = yield* db.all<EntryRow & { path: string }>(
            sql`SELECT e.*,json_extract(j.value,'$.path') AS path FROM entries e
              JOIN json_each(${JSON.stringify(matches.slice(0, count))}) j ON e.id=json_extract(j.value,'$.id')
              WHERE e.deletedAt IS NULL AND e.deleting=0`,
          )
          const rendered = yield* entries(rows)
          const results = Arr.zip(rows, rendered).map(([row, entry]) => {
            const path = row.path
            return SearchResult.make({
              entry,
              parentPath: path.includes("/")
                ? `CloudSync/${path.slice(0, path.lastIndexOf("/"))}`
                : "CloudSync",
            })
          })
          return SearchResponse.make({ results, truncated: matches.length > count })
        })
      const selectionIds: CatalogShape["selectionIds"] = (parentId, query, trashed = false) =>
        Effect.gen(function* () {
          if (query?.trim() && !trashed)
            return (yield* run(Store.paths(query, parentId))).map((e) => e.id)
          if (parentId) {
            if (trashed) {
              const e = yield* run(Store.row(parentId))
              if (!e?.deletedAt || e.deleting) return yield* notFound()
            } else yield* run(Store.directory(parentId))
          }
          const rows =
            trashed && !parentId
              ? yield* db.all<EntryRow>(
                  sql`SELECT * FROM entries WHERE trashRootId=id AND deletedAt IS NOT NULL AND deleting=0`,
                )
              : yield* run(Store.children(parentId, trashed))
          return [...rows].sort(compareListingEntries).map((e) => e.id)
        })
      const createFolder: CatalogShape["createFolder"] = (parentId, name) =>
        run(Store.createDirectory(parentId, name)).pipe(Effect.flatMap(entry))
      const rename: CatalogShape["rename"] = (id, name) =>
        Effect.try({ try: () => validName(name), catch: (error) => error as CloudSyncError }).pipe(
          Effect.flatMap((valid) => run(Store.relocate(id, valid))),
          Effect.flatMap(entry),
        )
      const move: CatalogShape["move"] = (id, parentId) =>
        run(Store.relocate(id, undefined, parentId)).pipe(Effect.flatMap(entry))
      const trash: CatalogShape["trash"] = (id) =>
        run(Store.trash(id)).pipe(Effect.as(Ok.make({ ok: true })))
      const restore: CatalogShape["restore"] = (id) =>
        run(Store.restore(id)).pipe(Effect.flatMap(entry))
      const deletePermanently: CatalogShape["deletePermanently"] = (id) =>
        run(Store.markDeleting(id)).pipe(Effect.as(Ok.make({ ok: true })))
      const recycleBin = list(null, { trashed: true }).pipe(Effect.map((l) => l.entries))
      const retryPreview: CatalogShape["retryPreview"] = () =>
        Effect.fail(invalidInput("Regenerate this preview in the browser"))
      const begin = (
        input: Parameters<CatalogShape["beginUpload"]>[0],
        previewEntryId: string | null = null,
      ) =>
        Effect.gen(function* () {
          if (
            !Number.isSafeInteger(input.size) ||
            input.size < 0 ||
            !/^[A-Za-z0-9+/]{43}=$/.test(input.checksumSha256)
          )
            return yield* invalidInput("Invalid file metadata")
          const parts = yield* Effect.try({
            try: () => sanitizeRelativePath(input.relativePath),
            catch: () => invalidInput("Invalid relative path"),
          })
          const modifiedAt = new Date(input.modifiedAt)
          if (Number.isNaN(modifiedAt.getTime()))
            return yield* invalidInput("Invalid modification time")
          const manifest = input.previews
          if (
            manifest &&
            (previewKindForMime(input.mimeType) === "none" ||
              [manifest.thumbnail, manifest.preview].some(
                (p) =>
                  !Number.isSafeInteger(p.size) ||
                  p.size <= 0 ||
                  p.size > 32 * 1024 * 1024 ||
                  !/^[A-Za-z0-9+/]{43}=$/.test(p.checksumSha256),
              ))
          )
            return yield* invalidInput("Invalid preview manifest")
          const id = randomUUID()
          const objectKey = `objects/${id}`
          const expiresAt = expiry()
          yield* run(Store.directory(input.parentId))
          if (previewEntryId) yield* run(Store.visible(previewEntryId))
          yield* db.insert(uploads).values({
            id,
            parentId: input.parentId,
            relativePath: parts.join("/"),
            objectKey,
            size: input.size,
            mimeType: input.mimeType,
            checksumSha256: input.checksumSha256,
            previewManifest: manifest ? JSON.stringify(manifest) : null,
            modifiedAt: modifiedAt.toISOString(),
            previewEntryId,
            expiresAt,
            createdAt: now(),
            updatedAt: now(),
          })
          const signed = yield* storage.createUploadUrl(
            objectKey,
            input.mimeType,
            input.checksumSha256,
          )
          const keys = uploadedPreviewKeys(id)
          const ticket = (key: string, p: PreviewManifest["thumbnail"]) =>
            storage.createUploadUrl(key, p.mimeType ?? "image/webp", p.checksumSha256).pipe(
              Effect.map((s) =>
                ObjectUploadTicket.make({
                  ...s,
                  objectKey: key,
                  expiresAt: s.expiresAt.toISOString(),
                }),
              ),
            )
          const previews = manifest
            ? yield* Effect.all(
                {
                  thumbnail: ticket(keys.thumbnail, manifest.thumbnail),
                  preview: ticket(keys.preview, manifest.preview),
                },
                { concurrency: 2 },
              )
            : undefined
          return UploadTicket.make({
            ...signed,
            uploadId: id,
            objectKey,
            expiresAt,
            ...(previews ? { previews } : {}),
          })
        })
      const beginUpload: CatalogShape["beginUpload"] = (input) => begin(input)
      const beginPreview: CatalogShape["beginPreview"] = (id, previews) =>
        Effect.gen(function* () {
          const row = yield* run(Store.visible(id))
          if (row.kind !== "file" || !row.checksumSha256)
            return yield* invalidInput("This file does not support preview replacement")
          return yield* begin(
            {
              parentId: row.parentId,
              relativePath: row.name,
              size: row.size,
              mimeType: row.mimeType ?? "",
              checksumSha256: row.checksumSha256,
              modifiedAt: row.modifiedAt ?? row.createdAt,
              previews,
            },
            id,
          )
        })
      const ensureFolder = (parentId: string | null, name: string) =>
        run(Store.ensureDirectory(parentId, name))
      const finalizeUpload = (uploadId: string, resolveFolder = ensureFolder) =>
        Effect.gen(function* () {
          const [upload] = yield* db.select().from(uploads).where(eq(uploads.id, uploadId))
          if (!upload) return yield* notFound("Upload not found")
          if (upload.entryId) {
            const row = yield* run(Store.row(upload.entryId))
            if (!row) return yield* notFound()
            return yield* entry(row)
          }
          if (
            !["pending", "uploaded"].includes(upload.status) ||
            upload.expiresAt < new Date().toISOString()
          )
            return yield* invalidInput("Upload expired; start it again")
          const manifest = upload.previewManifest
            ? yield* Schema.decodeUnknownEffect(PreviewManifest)(
                JSON.parse(upload.previewManifest),
              ).pipe(Effect.mapError(() => invalidInput("Invalid preview manifest")))
            : null
          const keys = uploadedPreviewKeys(uploadId)
          const [object, verified] = yield* Effect.all(
            [
              upload.previewEntryId ? Effect.succeed(null) : storage.head(upload.objectKey),
              manifest
                ? Effect.forEach(
                    ["thumbnail", "preview"] as const,
                    (kind) =>
                      storage.head(keys[kind]).pipe(
                        Effect.map(
                          (o) =>
                            o.ContentLength === manifest[kind].size &&
                            o.ChecksumSHA256 === manifest[kind].checksumSha256 &&
                            o.ContentType === (manifest[kind].mimeType ?? "image/webp"),
                        ),
                        Effect.orElseSucceed(() => false),
                      ),
                    { concurrency: 2 },
                  ).pipe(Effect.map((v) => v.every(Boolean)))
                : Effect.succeed(false),
            ],
            { concurrency: "unbounded" },
          )
          if (
            object &&
            (object.ContentLength !== upload.size ||
              object.ChecksumSHA256 !== upload.checksumSha256)
          )
            return yield* new CloudSyncError({
              code: "UPLOAD_INCOMPLETE",
              message: "The uploaded bytes did not match the source file",
            })
          if (upload.previewEntryId && !verified)
            return yield* new CloudSyncError({
              code: "UPLOAD_INCOMPLETE",
              message: "The preview bytes did not match the manifest",
            })
          const source = upload.previewEntryId
            ? yield* run(Store.visible(upload.previewEntryId))
            : null
          let parentId = upload.parentId
          const parts = sanitizeRelativePath(upload.relativePath)
          if (!source)
            for (const part of parts.slice(0, -1))
              parentId = (yield* resolveFolder(parentId, part)).id
          const row =
            source ??
            makeEntry({
              parentId,
              name: parts.at(-1) as string,
              kind: "file",
              objectKey: upload.objectKey,
              size: upload.size,
              mimeType: upload.mimeType,
              checksumSha256: upload.checksumSha256,
              modifiedAt: upload.modifiedAt,
            })
          const saved = {
            ...row,
            thumbnailKey: verified ? keys.thumbnail : row.thumbnailKey,
            previewKey: verified ? keys.preview : row.previewKey,
            isAnimated: verified
              ? manifest?.isAnimated === null
                ? null
                : Number(manifest?.isAnimated)
              : row.isAnimated,
            previewError: verified
              ? null
              : previewKindForMime(row.mimeType) === "none"
                ? null
                : "No usable client preview; retry in the browser",
            updatedAt: now(),
          }
          const cleanup = source
            ? [source.thumbnailKey, source.previewKey].filter((key): key is string => !!key)
            : upload.previewManifest && !verified
              ? Object.values(keys)
              : []
          // Each statement after the first only takes effect if this call claimed the upload, so
          // a concurrent or repeated finalize of the same upload changes nothing.
          const claimed = sql`EXISTS(SELECT 1 FROM uploads WHERE id=${uploadId} AND entryId=${row.id})`
          const covered = Store.coverStatements(yield* run(Store.coverChain([row.parentId])))
          const commit = (name: string) =>
            batch([
              sql`UPDATE uploads SET status='finalized',entryId=${row.id},updatedAt=${now()}
                WHERE id=${uploadId} AND status IN ('pending','uploaded') AND entryId IS NULL`,
              source
                ? sql`UPDATE entries SET thumbnailKey=${saved.thumbnailKey},previewKey=${saved.previewKey},
                    isAnimated=${saved.isAnimated},previewError=NULL,updatedAt=${saved.updatedAt}
                    WHERE id=${row.id} AND ${claimed}`
                : insertWhen({ ...saved, ...named(name) }, claimed),
              ...(cleanup.length
                ? [
                    sql`INSERT INTO cleanup(id,objectKeys,createdAt)
                      SELECT ${randomUUID()},${JSON.stringify(cleanup)},${now()} WHERE ${claimed}`,
                  ]
                : []),
              ...covered,
            ]).pipe(Effect.as(name))
          const name = source
            ? yield* commit(source.name)
            : yield* run(Store.withFreeName(parentId, row.name, row.id, commit))
          const [settled] = yield* db.select().from(uploads).where(eq(uploads.id, uploadId))
          if (settled?.entryId && settled.entryId !== row.id) {
            const winner = yield* run(Store.row(settled.entryId))
            if (!winner) return yield* notFound()
            return yield* entry(winner)
          }
          if (settled?.entryId !== row.id)
            return yield* invalidInput("Upload expired; start it again")
          return yield* entry({ ...saved, ...named(name) })
        })
      const download: CatalogShape["download"] = (id) =>
        Effect.gen(function* () {
          const row = yield* run(Store.visible(id))
          if (!row.objectKey) return yield* notFound("File not found")
          const ticket = yield* storage.downloadUrl(row.objectKey, row.name)
          return DownloadTicket.make({ url: ticket.url, expiresAt: ticket.expiresAt.toISOString() })
        })
      const bulk: CatalogShape["bulk"] = (ids, action, parentId) =>
        run(Store.bulk(ids, action, parentId)).pipe(Effect.map((result) => BulkResult.make(result)))
      const makeBatchFinalizer = Effect.gen(function* () {
        const folders = yield* Cache.make({
          capacity: 512,
          lookup: ([parentId, name]: readonly [string | null, string]) =>
            ensureFolder(parentId, name),
        })
        return (uploadId: string) =>
          finalizeUpload(uploadId, (parentId, name) => Cache.get(folders, [parentId, name]))
      })
      return Catalog.of({
        list,
        resolvePath,
        search,
        selectionIds,
        bulk,
        retryPreview,
        createFolder,
        rename,
        move,
        trash,
        recycleBin,
        restore,
        deletePermanently,
        beginUpload,
        beginPreview,
        finalizeUpload,
        makeBatchFinalizer,
        download,
      })
    }),
  )
}
