import { createServerOnlyFn } from "@tanstack/react-start"

export const loadInitialArchive = createServerOnlyFn(async (path: string) => {
  const { loadArchiveBootstrap } = await import("../server/archive-bootstrap.server")
  return loadArchiveBootstrap(path)
})

export const validateArchiveSearch = (search: Record<string, unknown>): { q?: string } => ({
  q: typeof search.q === "string" && search.q.trim() ? search.q : undefined,
})
