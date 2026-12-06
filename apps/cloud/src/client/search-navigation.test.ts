import { afterEach, expect, it } from "bun:test"
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router"
import { Route as FilesRoute } from "../routes/files.$"
import { Route as IndexRoute } from "../routes/index"
import { clearKnownPaths, registry, searchQueryAtom } from "./state"

afterEach(() => {
  registry.set(searchQueryAtom, "")
  clearKnownPaths()
})

async function makeRouter(initialEntry = "/") {
  const root = createRootRoute()
  const index = createRoute({
    getParentRoute: () => root,
    path: "/",
    validateSearch: IndexRoute.options.validateSearch,
    loaderDeps: IndexRoute.options.loaderDeps,
    loader: IndexRoute.options.loader,
    ssr: true,
  })
  const files = createRoute({
    getParentRoute: () => root,
    path: "/files/$",
    validateSearch: FilesRoute.options.validateSearch,
    loaderDeps: FilesRoute.options.loaderDeps,
    loader: FilesRoute.options.loader,
    ssr: true,
  })
  const router = createRouter({
    routeTree: root.addChildren([index, files]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
    defaultPreloadStaleTime: 0,
  })
  await router.load()
  return router
}

it("keeps the search during folder preloading and clears it on navigation", async () => {
  const router = await makeRouter()
  registry.set(searchQueryAtom, "Signal")
  await router.preloadRoute({ to: "/files/$", params: { _splat: "Albums/Summer" } })
  expect(registry.get(searchQueryAtom)).toBe("Signal")
  expect(router.state.location.href).toBe("/")
  router.history.push(
    router.buildLocation({ to: "/files/$", params: { _splat: "Albums/Summer" } }).href,
  )
  await router.load()
  expect(registry.get(searchQueryAtom)).toBe("")
})

it("preserves the query when switching to global search, then clears it when opening a folder", async () => {
  const router = await makeRouter("/files/Albums")
  registry.set(searchQueryAtom, "Signal")
  await router.preloadRoute({ to: "/", search: { q: "Signal" } })
  expect(registry.get(searchQueryAtom)).toBe("Signal")
  router.history.push(router.buildLocation({ to: "/", search: { q: "Signal" } }).href)
  await router.load()
  expect(router.state.location.pathname).toBe("/")
  expect(registry.get(searchQueryAtom)).toBe("Signal")
  router.history.push(router.buildLocation({ to: "/files/$", params: { _splat: "Docs" } }).href)
  await router.load()
  expect(registry.get(searchQueryAtom)).toBe("")
})
