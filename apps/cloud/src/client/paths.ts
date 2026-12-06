import type { Breadcrumb, Entry } from "@cloudsync/domain"

/** Normalizes a logical archive path by trimming leading and trailing slashes. */
export function normalizePath(raw: string | undefined | null): string {
  if (!raw) return ""
  return raw.replace(/^\/+|\/+$/g, "")
}

/** Canonical lookup key matching the server's case-insensitive NFC normalization. */
export function pathLookupKey(raw: string | undefined | null): string {
  const normalized = normalizePath(raw)
  if (!normalized) return ""
  return normalized
    .split("/")
    .map((segment) => segment.normalize("NFC").toLocaleLowerCase("en"))
    .join("/")
}

export function joinPath(parentPath: string, name: string): string {
  const cleanParent = normalizePath(parentPath)
  return cleanParent ? `${cleanParent}/${name}` : name
}

export function parentPathOf(path: string): string {
  const clean = normalizePath(path)
  const slash = clean.lastIndexOf("/")
  return slash < 0 ? "" : clean.slice(0, slash)
}

/** Builds the logical path for a breadcrumb at `index` (index 0 is root "CloudSync"). */
export function breadcrumbPath(breadcrumbs: ReadonlyArray<Breadcrumb>, index: number): string {
  if (index <= 0) return ""
  return breadcrumbs
    .slice(1, index + 1)
    .map((crumb) => crumb.name)
    .join("/")
}

/** Converts a SearchResult.parentPath ("CloudSync" or "CloudSync/a/b") to a logical folder path. */
export function folderPathFromSearch(parentPath: string): string {
  if (parentPath === "CloudSync") return ""
  if (parentPath.startsWith("CloudSync/")) return parentPath.slice("CloudSync/".length)
  return normalizePath(parentPath)
}

/** Computes the logical path for an entry shown either in a folder or in search results. */
export function entryPath(entry: Entry, currentFolderPath: string, searchPath?: string): string {
  const base = searchPath !== undefined ? folderPathFromSearch(searchPath) : currentFolderPath
  return joinPath(base, entry.name)
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ["KB", "MB", "GB", "TB"]
  let value = bytes / 1024
  let unit = units[0]
  for (let index = 1; value >= 1024 && index < units.length; index += 1) {
    value /= 1024
    unit = units[index]
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${unit}`
}
