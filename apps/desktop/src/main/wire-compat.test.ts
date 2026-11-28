// Drives the desktop's real Remote against a running server and records every RPC exchange, so
// an installed desktop build can be checked against a new server by diffing two transcripts:
//   CLOUDSYNC_COMPAT_URL=http://localhost:3310 CLOUDSYNC_COMPAT_OUT=a.json bun test wire-compat
import { expect, it, mock } from "bun:test"
import { createHash } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { completeDirectUpload, type PreparedUpload } from "@cloudsync/core"
import { NodeServices } from "@effect/platform-node"
import { Effect, Exit, Layer } from "effect"

const url = process.env.CLOUDSYNC_COMPAT_URL
const out = process.env.CLOUDSYNC_COMPAT_OUT
const run = process.env.CLOUDSYNC_COMPAT_RUN ?? "run"

const exchanges: { request: unknown; response: unknown }[] = []
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const request = input instanceof Request ? input : new Request(input, init)
  if (!new URL(request.url).pathname.startsWith("/rpc")) return originalFetch(request)
  const body = await request.clone().text()
  const response = await originalFetch(request)
  const text = await response.clone().text()
  exchanges.push({
    request: JSON.parse(body),
    response: { status: response.status, body: text ? JSON.parse(text) : null },
  })
  return response
}) as typeof fetch

// Ids, times, trace ids and signatures differ between runs; everything else must match.
function normalize(value: unknown) {
  const ids = new Map<string, string>()
  const replace = (text: string) =>
    text
      .replaceAll(run, "<run>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
        if (!ids.has(id)) ids.set(id, `<id${ids.size}>`)
        return ids.get(id) as string
      })
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")
      .replace(/(https?:\/\/[^\s"?]+)\?[^\s"]*/g, "$1?<signature>")
  const walk = (node: unknown, key?: string): unknown => {
    if (key && /^(traceId|spanId|sampled|id|requestId)$/.test(key)) return `<${key}>`
    if (typeof node === "string") return replace(node)
    if (Array.isArray(node)) return node.map((item) => walk(item))
    if (node && typeof node === "object")
      return Object.fromEntries(
        Object.entries(node)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, walk(v, k)]),
      )
    return node
  }
  return walk(value)
}

const bytes = (seed: string) => new TextEncoder().encode(`compat:${seed}`)
const checksum = (data: Uint8Array) => createHash("sha256").update(data).digest("base64")
const file = (path: string, data: Uint8Array, mimeType: string, previews = false) =>
  ({
    parentId: null,
    relativePath: `compat-${run}/${path}`,
    size: data.length,
    mimeType,
    checksumSha256: checksum(data),
    modifiedAt: "2026-01-01T00:00:00.000Z",
    ...(previews
      ? {
          previews: {
            version: 1,
            thumbnail: {
              size: data.length,
              checksumSha256: checksum(data),
              mimeType: "image/webp",
            },
            preview: { size: data.length, checksumSha256: checksum(data), mimeType: "image/webp" },
            isAnimated: null,
          },
        }
      : {}),
  }) as PreparedUpload

it.skipIf(!url)(
  "records the desktop's RPC transcript",
  async () => {
    process.env.CLOUDSYNC_URL = url
    mock.module("electron", () => ({ app: { isPackaged: false } }))
    const { Remote } = await import("./remote")
    const { DesktopConfig } = await import("./config")
    const layer = Remote.layer.pipe(
      Layer.provide(DesktopConfig.layer),
      Layer.provideMerge(NodeServices.layer),
    )
    const outcomes = await Effect.runPromise(
      Effect.gen(function* () {
        const remote = yield* Remote
        const token = "compat"
        const upload = (prepared: PreparedUpload, data: Uint8Array) =>
          completeDirectUpload(prepared, {
            begin: (upload) => remote.begin(token, upload),
            put: (ticket) =>
              Effect.gen(function* () {
                yield* remote.put(ticket, data)
                if (ticket.previews) {
                  yield* remote.put(ticket.previews.thumbnail, data)
                  yield* remote.put(ticket.previews.preview, data)
                }
              }),
            finalize: (uploadId) => remote.finalize(token, uploadId),
          }).pipe(Effect.exit)
        const session = yield* remote.authenticate(token).pipe(Effect.exit)
        // One concurrent wave batched into beginMany and finalizeMany, as the inbox sends it.
        // Bytes finish uploading in any order, so finalizes are issued together afterwards to keep
        // the batch order, and so the transcript, deterministic.
        const images = Array.from({ length: 5 }, (_, i) => ({
          prepared: file(`album/${i}.png`, bytes(`img${i}`), "image/png", true),
          data: bytes(`img${i}`),
        }))
        const tickets = yield* Effect.all(
          images.map((image) => remote.begin(token, image.prepared)),
          { concurrency: "unbounded" },
        )
        yield* Effect.all(
          tickets.map((ticket, i) =>
            Effect.all(
              [
                ticket,
                ...(ticket.previews ? [ticket.previews.thumbnail, ticket.previews.preview] : []),
              ].map((target) => remote.put(target, images[i]?.data ?? new Uint8Array())),
            ),
          ),
          { concurrency: "unbounded" },
        )
        const wave = yield* Effect.all(
          tickets.map((ticket) => remote.finalize(token, ticket.uploadId).pipe(Effect.exit)),
          { concurrency: "unbounded" },
        )
        const plain = yield* upload(
          file("notes/readme.txt", bytes("txt"), "text/plain"),
          bytes("txt"),
        )
        const ticket = yield* remote.begin(
          token,
          file("again.bin", bytes("again"), "application/octet-stream"),
        )
        yield* remote.put(ticket, bytes("again"))
        const first = yield* remote.finalize(token, ticket.uploadId).pipe(Effect.exit)
        const repeat = yield* remote.finalize(token, ticket.uploadId).pipe(Effect.exit)
        const invalid = yield* remote
          .begin(token, {
            ...file("bad.bin", bytes("bad"), "application/octet-stream"),
            checksumSha256: "x",
          })
          .pipe(Effect.exit)
        const missingParent = yield* remote
          .begin(token, {
            ...file("orphan.bin", bytes("orphan"), "application/octet-stream"),
            parentId: "00000000-0000-4000-8000-000000000000",
          })
          .pipe(Effect.exit)
        const unknownUpload = yield* remote
          .finalize(token, "00000000-0000-4000-8000-000000000001")
          .pipe(Effect.exit)
        const neverPut = yield* remote
          .begin(token, file("never.bin", bytes("never"), "application/octet-stream"))
          .pipe(
            Effect.flatMap((t) => remote.finalize(token, t.uploadId)),
            Effect.exit,
          )
        return {
          session,
          wave,
          plain,
          first,
          repeat,
          invalid,
          missingParent,
          unknownUpload,
          neverPut,
        }
      }).pipe(Effect.provide(layer)),
    )
    const describeExit = (exit: Exit.Exit<unknown, unknown>) =>
      Exit.isSuccess(exit) ? "success" : `failure: ${String(exit.cause).slice(0, 160)}`
    const summary = Object.fromEntries(
      Object.entries(outcomes).map(([name, outcome]) => [
        name,
        Array.isArray(outcome)
          ? (outcome as Exit.Exit<unknown, unknown>[]).map(describeExit)
          : describeExit(outcome as Exit.Exit<unknown, unknown>),
      ]),
    )
    const transcript = { summary, exchanges: exchanges.map(normalize) }
    if (out) await writeFile(out, JSON.stringify(transcript, null, 2))
    expect(exchanges.length).toBeGreaterThan(0)
  },
  120_000,
)
