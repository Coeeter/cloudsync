import { CloudSyncError, Session } from "@cloudsync/domain"
import { getRequest, getResponseHeaders } from "@tanstack/react-start/server"
import { Cause, Effect, ManagedRuntime, Result, Schema } from "effect"
import { Cookies, Headers, HttpServerResponse } from "effect/unstable/http"
import {
  BootstrapListing,
  type DeferredArchiveBootstrap,
  readLayout,
} from "../shared/archive-bootstrap"
import { ServicesLive, servicesMemoMap } from "./layers"
import { Auth } from "./services/auth"
import { Catalog } from "./services/catalog"
import { withViewerCookies } from "./viewer-cookies"

const runtime = ManagedRuntime.make(ServicesLive, { memoMap: servicesMemoMap })

// Authentication and viewer cookies must finish before the response headers are sent; the
// listing is left pending so the document can stream a skeleton while D1 is queried.
export async function loadArchiveBootstrap(
  folderId: string | null,
): Promise<DeferredArchiveBootstrap> {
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
  const listing = runtime.runPromise(
    Effect.gen(function* () {
      const catalog = yield* Catalog
      return yield* catalog.list(folderId)
    }).pipe(
      Effect.tapCause((cause) => Effect.logError("Archive SSR listing failed", cause)),
      // Defects are caught too, so a failed listing renders in the app rather than as a 500.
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
      Effect.map(Schema.encodeSync(BootstrapListing)),
    ),
    { signal: request.signal },
  )
  return { layout, session: Schema.encodeSync(Session)(session), folderId, listing }
}
