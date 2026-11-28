import { Effect } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import { CloudConfig } from "./config"
import { Storage, VIEWER_COOKIE_TTL_SECONDS } from "./services/storage"

export const withViewerCookies = (response: HttpServerResponse.HttpServerResponse) =>
  Effect.gen(function* () {
    const config = yield* CloudConfig
    const storage = yield* Storage
    const cookies = yield* storage.signedViewerCookies
    for (const [name, value] of Object.entries(cookies ?? {})) {
      response = yield* HttpServerResponse.setCookie(response, name, value, {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: `${VIEWER_COOKIE_TTL_SECONDS} seconds`,
        domain: config.cloudFrontCookieDomain ?? undefined,
      })
    }
    return response
  })
