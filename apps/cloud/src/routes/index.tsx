import { createFileRoute, redirect } from "@tanstack/react-router"
import { loadInitialArchive, validateArchiveSearch } from "../client/bootstrap"
import { CheckingScreen } from "../client/components"
import { ArchiveShell } from "../client/components/FileBrowser"
import { registry, searchQueryAtom, visitPath } from "../client/state"

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { q?: string; recycle?: boolean } => ({
    ...validateArchiveSearch(search),
    recycle: search.recycle === true || search.recycle === "true" ? true : undefined,
  }),
  beforeLoad: ({ search }) => {
    if (search.recycle) {
      throw redirect({ to: "/trash" })
    }
  },
  ssr: ({ search }) => search.status === "success" && !search.value.q && !search.value.recycle,
  loaderDeps: ({ search }) => ({ q: search.q }),
  loader: async ({ deps, preload }) => {
    if (import.meta.env.SSR) return loadInitialArchive("")
    if (!preload) registry.set(searchQueryAtom, deps.q ?? "")
    await visitPath("")
  },
  pendingComponent: CheckingScreen,
  component: RootRoute,
})

function RootRoute() {
  const loaderData = Route.useLoaderData()
  return <ArchiveShell loaderData={loaderData} path="" />
}
