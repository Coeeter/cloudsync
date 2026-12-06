import { CloudSyncError, Session } from "@cloudsync/domain"
import { getRequest, getResponseHeaders } from "@tanstack/react-start/server"
import { Cause, Effect, Result, Schema } from "effect"
import { Cookies, Headers, HttpServerResponse } from "effect/http"
import {
  BootstrapResult,
  type DeferredArchiveBootstrap,
  readLayout,
} from "../shared/archive-bootstrap"
import { servicesRuntime as runtime } from "./layers"
import { Auth } from "./services/auth"
import { Catalog } from "./services/catalog"
import { withViewerCookies } from "./viewer-cookies"

// Authentication and viewer cookies must finish before the response headers are sent; path
// resolution and listing stay pending so the document can stream a skeleton while D1 is queried.
export async function loadArchiveBootstrap(path: string): Promise<DeferredArchiveBootstrap> {
  const request = getRequest()
  const headers = getResponseHeaders()
  headers.set("cache-control", "private, no-store")
  const layout = readLayout(request.headers.get("cookie"))
  const session = await runtime.runPromise(
    Effect.gen(function* () {
      const auth = yield* Auth
      const authentication = yield* Effect.result(
        auth.authenticate(Headers.fromInput(request.headers)),
      )
      if (Result.isFailure(authentication)) return null
      const viewer = yield* Effect.result(withViewerCookies(HttpServerResponse.empty()))
      if (Result.isSuccess(viewer))
        for (const cookie of Cookies.toSetCookieHeaders(viewer.success.cookies))
          headers.append("set-cookie", cookie)
      return authentication.success
    }),
    { signal: request.signal },
  )
  if (!session) return { layout, session: null }
  const result = runtime.runPromise(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      const resolved = yield* catalog.resolvePath(path)
      const listing = yield* catalog.list(resolved.folderId)
      return {
        folderId: resolved.folderId,
        folderPath: resolved.folderPath,
        activeFile: resolved.file,
        listing,
      }
    }).pipe(
      Effect.tapCause((cause) => Effect.logError("Archive SSR listing failed", cause)),
      // Defects are caught too, so a failed listing or missing path renders in the app rather than 500.
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause)
        return Effect.succeed(
          Schema.is(CloudSyncError)(error)
            ? error
            : new CloudSyncError({
                code: "INTERNAL",
                message: "The operation could not be completed",
              }),
        )
      }),
      Effect.map(Schema.encodeSync(BootstrapResult)),
    ),
    { signal: request.signal },
  )
  return { layout, session: Schema.encodeSync(Session)(session), path, result }
}
