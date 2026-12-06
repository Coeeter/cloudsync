import { createFileRoute, redirect } from "@tanstack/react-router"
import { loadInitialArchive, validateArchiveSearch } from "../client/bootstrap"
import { CheckingScreen } from "../client/components"
import { ArchiveShell } from "../client/components/FileBrowser"
import { normalizePath } from "../client/paths"
import { registry, searchQueryAtom, visitPath } from "../client/state"

export const Route = createFileRoute("/files/$")({
  validateSearch: validateArchiveSearch,
  beforeLoad: ({ params, search }) => {
    const clean = normalizePath(params._splat)
    if (!clean) {
      throw redirect({ to: "/", search: { q: search.q } })
    }
  },
  ssr: ({ search }) => search.status === "success" && !search.value.q,
  loaderDeps: ({ search }) => ({ q: search.q }),
  loader: async ({ params, deps, preload }) => {
    const path = normalizePath(params._splat)
    if (import.meta.env.SSR) return loadInitialArchive(path)
    // Hovering or focusing a folder link preloads it without leaving current search results.
    if (!preload) registry.set(searchQueryAtom, deps.q ?? "")
    await visitPath(path)
  },
  pendingComponent: CheckingScreen,
  component: FilesRoute,
})

function FilesRoute() {
  const { _splat } = Route.useParams()
  const loaderData = Route.useLoaderData()
  return <ArchiveShell loaderData={loaderData} path={normalizePath(_splat)} />
}
