import { CloudSyncRpcs } from "@cloudsync/domain"
import { Layer, ManagedRuntime, Scope } from "effect"
import { FetchHttpClient } from "effect/http"
import { RpcClient, RpcSerialization } from "effect/rpc"

const base = process.env.CLOUDSYNC_E2E_URL ?? "http://localhost:3310"
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname))
  throw new Error("Local RPC fixtures only")
const runtime = ManagedRuntime.make(
  RpcClient.layerProtocolHttp({ url: `${base}/rpc` }).pipe(
    Layer.provide([FetchHttpClient.layer, RpcSerialization.layerJson]),
  ),
)
const scope = Scope.makeUnsafe()
const client = await runtime.runPromise(RpcClient.make(CloudSyncRpcs).pipe(Scope.provide(scope)))
try {
  if (process.argv.includes("--million")) {
    const parentId = "benchmark-scale-0"
    const photoId = "benchmark-scale-file-100000"
    const listing = () => client["catalog.list"]({ parentId })
    const start = performance.now()
    const first = await runtime.runPromise(listing())
    if (!first.nextCursor || first.entries[0]?.name !== "Frame1")
      throw new Error("Unexpected first page")
    const second = await runtime.runPromise(
      client["catalog.list"]({ parentId, cursor: first.nextCursor }),
    )
    if (second.entries[0]?.name !== "Frame121")
      throw new Error("Pagination skipped or repeated entries")
    console.log(
      JSON.stringify({
        boundary: "RPC two listing pages",
        items: first.entries.length + second.entries.length,
        elapsedMs: Math.round(performance.now() - start),
      }),
    )
    const searchStart = performance.now()
    const search = await runtime.runPromise(client["catalog.search"]({ query: "Frame999999" }))
    if (search.results.length !== 1 || search.results[0]?.entry.name !== "Frame999999")
      throw new Error("Unexpected search result")
    console.log(
      JSON.stringify({
        boundary: "RPC indexed search",
        items: search.results.length,
        elapsedMs: Math.round(performance.now() - searchStart),
      }),
    )
    const renameStart = performance.now()
    try {
      await runtime.runPromise(client["catalog.rename"]({ id: photoId, name: "Frame0" }))
      const after = await runtime.runPromise(listing())
      if (
        after.entries[0]?.id !== photoId ||
        !after.directory?.thumbnailUrl?.includes("benchmark-thumbnail-100000")
      )
        throw new Error("Rename did not update the first entry and cover")
      console.log(
        JSON.stringify({
          boundary: "RPC rename and verify cover",
          elapsedMs: Math.round(performance.now() - renameStart),
        }),
      )
    } finally {
      await runtime.runPromise(client["catalog.rename"]({ id: photoId, name: "Frame100000" }))
    }
  } else {
    let start = performance.now()
    const listing = await runtime.runPromise(
      client["catalog.list"]({ parentId: "benchmark-dir-1" }),
    )
    console.log(
      JSON.stringify({
        boundary: "RPC children",
        items: listing.entries.length,
        elapsedMs: Math.round(performance.now() - start),
      }),
    )
    start = performance.now()
    const search = await runtime.runPromise(
      client["catalog.search"]({ query: "Benchmark/Folder 1/IMG_2", limit: 10 }),
    )
    console.log(
      JSON.stringify({
        boundary: "RPC search",
        items: search.results.length,
        elapsedMs: Math.round(performance.now() - start),
      }),
    )
    let ids = await runtime.runPromise(
      client["catalog.selectionIds"]({ parentId: null, query: "Benchmark" }),
    )
    if (ids.length < 74723) throw new Error("Seed the benchmark catalog first")
    console.log(JSON.stringify({ boundary: "RPC selection", items: ids.length }))
    if (process.env.BENCH_IDS) ids = ids.slice(0, Number(process.env.BENCH_IDS))
    start = performance.now()
    const archive = await runtime.runPromise(client["download.archive"]({ ids }))
    if (archive.total !== 74723) throw new Error("Archive manifest omitted selected entries")
    console.log(
      JSON.stringify({
        boundary: "RPC all-results archive preparation",
        selection: ids.length,
        total: archive.total,
        status: archive.status,
        elapsedMs: Math.round(performance.now() - start),
      }),
    )
  }
} finally {
  await runtime.dispose()
}
