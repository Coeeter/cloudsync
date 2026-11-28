import { waitUntil } from "cloudflare:workers"
import handler, { createServerEntry } from "@tanstack/react-start/server-entry"
import { maintenance, refreshSummaries } from "./server/maintenance"
import { RoutesLive, ServicesLive, servicesMemoMap, servicesRuntime } from "./server/layers"
import { Context, Effect } from "effect"
import { HttpRouter } from "effect/unstable/http"

// The RPC client appends a slash. Handle it directly: redirecting a large streaming POST
// causes Wrangler's proxy to lose the request body.
const rpcWebHandler = HttpRouter.toWebHandler(RoutesLive, {
  disableLogger: true,
  memoMap: servicesMemoMap,
})

const entry = createServerEntry({
  fetch(request) {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/$/, "")

    if (
      path === "/rpc" ||
      path === "/auth/viewer" ||
      path === "/auth/logout" ||
      path === "/auth/desktop" ||
      path === "/health" ||
      path === "/internal/zip"
    ) {
      if (url.pathname !== path) {
        url.pathname = path
        request = new Request(url, request)
      }
      const response = rpcWebHandler.handler(request, Context.empty())
      // Mutations invalidate folder summaries; rebuilding them after the response keeps the next
      // listing warm without making the mutation wait.
      if (path === "/rpc")
        waitUntil(response.then(() => servicesRuntime.runPromise(refreshSummaries)))
      return response
    }

    return handler.fetch(request)
  },
})

export default {
  ...entry,
  scheduled(
    _controller: unknown,
    _env: unknown,
    context: { waitUntil: (promise: Promise<unknown>) => void },
  ) {
    context.waitUntil(Effect.runPromise(maintenance.pipe(Effect.provide(ServicesLive))))
  },
}
