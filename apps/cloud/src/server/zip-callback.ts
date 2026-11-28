import { randomUUID } from "node:crypto"
import { archives, Database, type DatabaseFailure } from "@cloudsync/db"
import { and, eq, gt, inArray, lt, or, sql } from "drizzle-orm"
import { Effect, Redacted } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { authenticated } from "../shared/zip-protocol"
import { CloudConfig } from "./config"
import { now } from "./persistence/catalog"
import { Storage, type StorageError } from "./services/storage"

export interface ZipCallback {
  readonly jobId: string
  readonly fingerprint: string
  readonly action: string
  readonly leaseToken?: string
  readonly processed?: number
  readonly objectKey?: string
  readonly error?: string
}

const reply = (status: number, body: Record<string, unknown>) =>
  HttpServerResponse.jsonUnsafe(body, { status })

// Annotated because Archives recovers stalled jobs through this, and the two modules' inferred
// types would otherwise depend on each other.
export const applyZipCallback = (
  payload: ZipCallback,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  DatabaseFailure | StorageError,
  Database | Storage
> =>
  Effect.gen(function* () {
    const { db } = yield* Database
    const storage = yield* Storage
    if (!/^[0-9a-f-]{36}$/.test(payload.jobId) || typeof payload.fingerprint !== "string")
      return reply(400, { error: "Invalid request" })
    const [row] = yield* db
      .select()
      .from(archives)
      .where(
        and(
          eq(archives.id, payload.jobId),
          eq(archives.fingerprint, payload.fingerprint),
          gt(archives.expiresAt, now()),
        ),
      )
    if (!row) return reply(404, { error: "Unknown archive" })
    if (payload.action === "claim") {
      const token = randomUUID()
      const until = new Date(Date.now() + 16 * 60_000).toISOString()
      const claimed = yield* db
        .update(archives)
        .set({
          status: "building",
          leaseToken: token,
          leaseUntil: until,
          attempts: sql`${archives.attempts}+1`,
        })
        .where(
          and(
            eq(archives.id, row.id),
            lt(archives.attempts, 3),
            or(
              eq(archives.status, "pending"),
              and(
                inArray(archives.status, ["building", "uploading"]),
                lt(archives.leaseUntil, now()),
              ),
            ),
          ),
        )
        .returning({ id: archives.id })
      return claimed.length
        ? reply(200, { leaseToken: token })
        : reply(409, { error: "Already claimed or finished" })
    }
    const leaseToken = payload.leaseToken
    if (!leaseToken || row.leaseToken !== leaseToken) return reply(409, { error: "Stale lease" })
    if (payload.action === "progress") {
      const processed = payload.processed
      if (!Number.isInteger(processed) || Number(processed) < 0 || Number(processed) > row.total)
        return reply(400, { error: "Invalid progress" })
      yield* db
        .update(archives)
        .set({ processed: sql`max(${archives.processed},${Number(processed)})` })
        .where(
          and(
            eq(archives.id, row.id),
            eq(archives.leaseToken, leaseToken),
            eq(archives.status, "building"),
          ),
        )
    } else if (payload.action === "completed") {
      const expected = `downloads/${row.id}/${leaseToken}.zip`
      if (payload.objectKey !== expected) return reply(400, { error: "Invalid output" })
      yield* storage.head(expected)
      yield* db
        .update(archives)
        .set({
          status: "completed",
          objectKey: expected,
          processed: sql`${archives.total}`,
          error: null,
        })
        .where(
          and(
            eq(archives.id, row.id),
            eq(archives.leaseToken, leaseToken),
            inArray(archives.status, ["building", "uploading"]),
          ),
        )
    } else if (payload.action === "failed") {
      yield* db
        .update(archives)
        .set({
          status: "failed",
          error: String(payload.error ?? "ZIP creation failed").slice(0, 1000),
        })
        .where(
          and(
            eq(archives.id, row.id),
            eq(archives.leaseToken, leaseToken),
            inArray(archives.status, ["building", "uploading"]),
          ),
        )
    } else return reply(400, { error: "Invalid action" })
    return reply(200, { ok: true })
  })

export const zipCallback = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const config = yield* CloudConfig
  const body = yield* request.text
  if (
    !authenticated(Redacted.value(config.zipServiceSecret), body, {
      get: (name) => request.headers[name] ?? null,
    })
  )
    return reply(401, { error: "Unauthorized" })
  return yield* applyZipCallback(JSON.parse(body) as ZipCallback)
}).pipe(Effect.orElseSucceed(() => reply(500, { error: "Callback failed" })))
