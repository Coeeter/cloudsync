import type { ArchiveDownload } from "@cloudsync/domain"
import { Button } from "@cloudsync/ui/components/button"
import { Progress } from "@cloudsync/ui/components/progress"
import { FileArchive, X } from "lucide-react"
import { PathLink } from "../components"
import {
  archiveDownloadsAtom,
  errorAtom,
  mutate,
  redownloadArchiveAtom,
  registry,
  type UploadProgress,
} from "../state"

interface StatusBannersProps {
  readonly downloads: ReadonlyArray<ArchiveDownload>
  readonly error: string | null
  readonly progress: UploadProgress | null
  readonly recycleMode: "root" | "nested" | null
  readonly searching: boolean
  readonly searchLoading: boolean
  readonly searchQuery: string
  readonly searchCount: number
  readonly searchTruncated: boolean
  readonly currentFolderName: string | null
  readonly isScopedSearch: boolean
}

export function StatusBanners({
  downloads,
  error,
  progress,
  recycleMode,
  searching,
  searchLoading,
  searchQuery,
  searchCount,
  searchTruncated,
  currentFolderName,
  isScopedSearch,
}: StatusBannersProps) {
  return (
    <>
      {downloads.map((download) => (
        <div
          key={download.id}
          className="mb-4 flex items-center gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm"
          aria-live="polite"
        >
          <FileArchive size={18} className="shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="m-0 truncate font-medium">{download.name}</p>
            <p
              className={`m-0 text-xs ${
                download.status === "failed" ? "text-destructive" : "text-muted-foreground"
              }`}
            >
              {download.status === "completed"
                ? "ZIP ready · download started"
                : download.status === "failed"
                  ? download.error
                  : download.status === "pending"
                    ? "Waiting to prepare ZIP…"
                    : download.status === "uploading"
                      ? "Finishing ZIP upload…"
                      : `Preparing ZIP · ${download.processed}/${download.total} files`}
            </p>
            {download.status === "building" ? (
              <Progress
                className="mt-2 h-1"
                value={download.total ? (download.processed / download.total) * 100 : 0}
              />
            ) : null}
          </div>
          {download.status === "completed" ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void mutate(redownloadArchiveAtom, download.id)}
            >
              Download again
            </Button>
          ) : null}
          {download.status === "completed" || download.status === "failed" ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Dismiss ${download.name}`}
              onClick={() =>
                registry.update(archiveDownloadsAtom, (items) =>
                  items.filter((item) => item.id !== download.id),
                )
              }
            >
              <X size={14} />
            </Button>
          ) : null}
        </div>
      ))}

      {error ? (
        <div
          className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm leading-normal text-destructive"
          role="alert"
        >
          <span>{error}</span>
          <button
            className="shrink-0 border-0 bg-transparent p-0.5 text-inherit"
            type="button"
            aria-label="Dismiss"
            onClick={() => registry.set(errorAtom, null)}
          >
            <X size={14} />
          </button>
        </div>
      ) : null}

      {progress ? (
        <div className="mb-4 grid max-w-sm gap-2 text-xs text-muted-foreground" aria-live="polite">
          <span>
            Uploading {progress.done + progress.failed} of {progress.total}
            {progress.failed > 0 ? ` · ${progress.failed} failed` : ""}
          </span>
          <Progress value={((progress.done + progress.failed) / progress.total) * 100} />
        </div>
      ) : null}

      {recycleMode === "root" ? (
        <p className="mb-4 text-sm text-muted-foreground">
          Items here are permanently deleted after 30 days.
        </p>
      ) : null}
      {recycleMode === "nested" ? (
        <p className="mb-4 text-sm text-muted-foreground">
          Viewing a deleted folder. Restore it from the Recycle Bin to bring it back.
        </p>
      ) : null}

      {searching ? (
        <div
          className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted-foreground"
          aria-live="polite"
        >
          <span>
            {searchLoading
              ? `Searching for “${searchQuery.trim()}”…`
              : `${searchCount}${searchTruncated ? "+" : ""} result${
                  searchCount === 1 && !searchTruncated ? "" : "s"
                } for “${searchQuery.trim()}”${searchTruncated ? " · showing the first 100" : ""}`}
          </span>
          {isScopedSearch ? (
            <span className="inline-flex flex-wrap items-baseline gap-x-2">
              <span>Searching in {currentFolderName ?? "this folder"}</span>
              <PathLink
                path=""
                q={searchQuery.trim()}
                className="text-foreground underline underline-offset-4 hover:text-muted-foreground"
              >
                Search globally instead
              </PathLink>
            </span>
          ) : (
            <span>Searching all folders</span>
          )}
        </div>
      ) : null}
    </>
  )
}
