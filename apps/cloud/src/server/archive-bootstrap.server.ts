import { CloudSyncError } from "@cloudsync/domain"
import { getRequest, getResponseHeaders } from "@tanstack/react-start/server"
import { Cause, Effect, ManagedRuntime, Result, Schema } from "effect"
import { Cookies, Headers, HttpServerResponse } from "effect/unstable/http"
import { ArchiveBootstrap } from "../shared/archive-bootstrap"
import { ServicesLive, servicesMemoMap } from "./layers"
import { Auth } from "./services/auth"
import { Catalog } from "./services/catalog"
import { withViewerCookies } from "./viewer-cookies"

const runtime = ManagedRuntime.make(ServicesLive, { memoMap: servicesMemoMap })

export async function loadArchiveBootstrap(folderId: string | null) {
  const request = getRequest()
  const headers = getResponseHeaders()
  headers.set("cache-control", "private, no-store")
  const bootstrap: ArchiveBootstrap = await runtime.runPromise(
    Effect.gen(function* () {
      const auth = yield* Auth
      const authentication = yield* Effect.result(
        auth.authenticate(Headers.fromInput(request.headers)),
      )
      if (Result.isFailure(authentication)) return { session: null }

      const catalog = yield* Catalog
      const [listing, viewer] = yield* Effect.all(
        [
          catalog.list(folderId).pipe(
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
          ),
          Effect.result(withViewerCookies(HttpServerResponse.empty())),
        ],
        { concurrency: "unbounded" },
      )
      if (Result.isSuccess(viewer)) {
        for (const cookie of Cookies.toSetCookieHeaders(viewer.success.cookies)) {
          headers.append("set-cookie", cookie)
        }
      }
      return {
        session: authentication.success,
        folderId,
        listing,
      }
    }),
    { signal: request.signal },
  )
  return Schema.encodeSync(ArchiveBootstrap)(bootstrap)
}
