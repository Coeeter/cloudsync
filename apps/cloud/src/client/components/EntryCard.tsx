import type { Entry } from "@cloudsync/domain"
import { Button } from "@cloudsync/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@cloudsync/ui/components/dropdown-menu"
import {
  Check,
  Download,
  FileArchive,
  FileIcon,
  FileText,
  Folder,
  ImageIcon,
  MoreHorizontal,
  Move,
  Pencil,
  RotateCcw,
  Trash2,
  Video,
} from "lucide-react"
import { type DragEvent, type MouseEvent, useCallback, useState } from "react"
import type { Layout } from "../../shared/archive-bootstrap"
import { PathLink, TrashLink } from "../components"
import { entryPath, formatBytes } from "../paths"
import {
  downloadAtom,
  downloadFolder,
  moveFolderIdAtom,
  moveSourceAtom,
  mutate,
  pendingDeleteAtom,
  registry,
  renameEntryAtom,
  renameValueAtom,
  restoreAtom,
  retryPreviewAtom,
} from "../state"
import type { DropTargetProps } from "./ArchiveHeader"

/** Drag-and-drop wiring for an entry, owned by the folder view. */
export interface EntryDnd {
  readonly onDragStart?: (event: DragEvent) => void
  readonly onDragEnd?: () => void
  readonly drop?: DropTargetProps
}

interface EntryCardProps {
  readonly entry: Entry
  readonly folderPath: string
  readonly layout: Layout
  readonly recycle: "root" | "nested" | null
  readonly searchPath?: string | undefined
  readonly selected?: boolean
  readonly selecting?: boolean
  readonly onToggle?: ((range: boolean) => void) | undefined
  readonly onOpenTrashedFile?: ((entry: Entry) => void) | undefined
  readonly dnd?: EntryDnd | undefined
}

export function EntryCard({
  entry,
  folderPath,
  layout,
  recycle,
  searchPath,
  selected = false,
  selecting = false,
  onToggle,
  onOpenTrashedFile,
  dnd,
}: EntryCardProps) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const broken = brokenUrl !== null && brokenUrl === entry.thumbnailUrl
  const imgRef = useCallback(
    (node: HTMLImageElement | null) => {
      if (node?.complete && node.naturalWidth === 0 && entry.thumbnailUrl) {
        setBrokenUrl(entry.thumbnailUrl)
      }
    },
    [entry.thumbnailUrl],
  )
  const list = layout === "list"
  const iconSize = list ? 18 : 36
  const isDirectory = entry.kind === "directory"
  const itemPath = recycle === null ? entryPath(entry, folderPath, searchPath) : ""

  const fallback = isDirectory ? (
    <Folder className="text-muted-foreground/80" size={list ? 20 : 42} strokeWidth={1.3} />
  ) : entry.previewKind === "image" ? (
    <ImageIcon className="text-muted-foreground/60" size={iconSize} strokeWidth={1.25} />
  ) : entry.previewKind === "video" ? (
    <Video className="text-muted-foreground/60" size={iconSize} strokeWidth={1.25} />
  ) : entry.previewKind === "pdf" ? (
    <FileText className="text-muted-foreground/60" size={iconSize} strokeWidth={1.25} />
  ) : entry.mimeType?.includes("zip") ? (
    <FileArchive className="text-muted-foreground/60" size={iconSize} strokeWidth={1.25} />
  ) : (
    <FileIcon className="text-muted-foreground/60" size={iconSize} strokeWidth={1.25} />
  )

  const thumbnail =
    entry.thumbnailUrl && !broken ? (
      <img
        ref={imgRef}
        className={
          list
            ? "size-full object-cover"
            : "size-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
        }
        src={entry.thumbnailUrl}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => {
          if (entry.thumbnailUrl) setBrokenUrl(entry.thumbnailUrl)
        }}
      />
    ) : (
      fallback
    )

  const meta = isDirectory
    ? `${entry.childCount} item${entry.childCount === 1 ? "" : "s"}`
    : formatBytes(entry.size)

  const previewBadge =
    !isDirectory && entry.previewStatus !== "ready" && entry.previewKind !== "none"
      ? entry.previewStatus === "failed"
        ? "Preview failed"
        : "Processing"
      : null

  const cardClass = list
    ? "group flex min-w-0 flex-1 items-center gap-3 rounded-lg border-0 bg-transparent px-2 py-2 text-left text-inherit outline-none focus-visible:ring-2 focus-visible:ring-ring"
    : "group block w-full border-0 bg-transparent p-0 text-left text-inherit outline-none"

  const onCardClick = (event: MouseEvent<HTMLElement>) => {
    if (onToggle && (selecting || event.metaKey || event.ctrlKey || event.shiftKey)) {
      event.preventDefault()
      onToggle(event.shiftKey)
      return
    }
    if (recycle !== null && !isDirectory) {
      event.preventDefault()
      onOpenTrashedFile?.(entry)
    }
  }

  const card = list ? (
    <>
      <span
        className={`grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg ${
          isDirectory ? "bg-card ring-1 ring-border/70" : "bg-[#111317]"
        }`}
      >
        {thumbnail}
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex items-center gap-1.5 truncate text-sm font-medium">
          {isDirectory && entry.thumbnailUrl && !broken ? (
            <Folder size={14} className="shrink-0 text-muted-foreground" strokeWidth={1.7} />
          ) : null}
          <span className="truncate">{entry.name}</span>
        </span>
        {searchPath || previewBadge ? (
          <span
            className={`truncate text-xs ${
              entry.previewStatus === "failed" ? "text-destructive" : "text-muted-foreground"
            }`}
          >
            {searchPath ?? previewBadge}
          </span>
        ) : null}
      </span>
      <span className="hidden w-24 shrink-0 text-right font-mono text-xs text-muted-foreground sm:block">
        {entry.updatedAt.slice(0, 10)}
      </span>
      <span className="w-20 shrink-0 text-right font-mono text-xs text-muted-foreground">
        {meta}
      </span>
    </>
  ) : (
    <>
      <div
        className={`relative grid aspect-square place-items-center overflow-hidden rounded-xl border bg-[#111317] transition-colors ${
          isDirectory
            ? "border-border/90 bg-card/60 group-hover:border-foreground/25"
            : "border-border/60 group-hover:border-foreground/20"
        } group-focus-visible:ring-2 group-focus-visible:ring-ring`}
      >
        {thumbnail}
        {isDirectory && entry.thumbnailUrl && !broken ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/75 via-black/30 to-transparent" />
        ) : null}
        {isDirectory ? (
          <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-2 py-0.5 text-[11px] font-medium text-foreground/95 backdrop-blur-sm">
            <Folder size={12} strokeWidth={1.8} />
            {entry.childCount}
          </span>
        ) : null}
        {!isDirectory && entry.previewKind === "video" && entry.thumbnailUrl ? (
          <span className="pointer-events-none absolute right-2 bottom-2 grid size-6 place-items-center rounded-md bg-black/65 text-foreground backdrop-blur-sm">
            <Video size={12} />
          </span>
        ) : null}
        {previewBadge ? (
          <span
            className={
              entry.previewStatus === "failed"
                ? "pointer-events-none absolute right-2 bottom-2 rounded-md border border-destructive/45 bg-black/80 px-1.5 py-0.5 text-[11px] text-destructive backdrop-blur-sm"
                : "pointer-events-none absolute right-2 bottom-2 rounded-md border border-white/15 bg-black/75 px-1.5 py-0.5 text-[11px] text-muted-foreground backdrop-blur-sm"
            }
          >
            {previewBadge}
          </span>
        ) : null}
      </div>
      <div className="grid gap-0.5 pt-2 pr-7 pl-0.5">
        <span className="flex items-center gap-1.5 overflow-hidden text-sm font-medium">
          {isDirectory ? (
            <Folder size={13} className="shrink-0 text-muted-foreground" strokeWidth={1.8} />
          ) : null}
          <span className="truncate">{entry.name}</span>
        </span>
        {searchPath ? (
          <span className="truncate text-xs text-muted-foreground">{searchPath}</span>
        ) : null}
        <span className="font-mono text-xs text-muted-foreground">{meta}</span>
      </div>
    </>
  )

  const dropActive = dnd?.drop?.["data-drop-active"] === true

  return (
    <article
      className={
        list
          ? `group/card relative flex min-w-0 items-center gap-1 rounded-lg pr-1 pl-2 transition-colors hover:bg-card/60 ${
              selected ? "bg-card ring-1 ring-ring" : ""
            } ${dropActive ? "bg-ring/15 ring-2 ring-ring" : ""}`
          : `group/card relative min-w-0 rounded-xl transition-shadow ${
              selected ? "ring-2 ring-ring ring-offset-2 ring-offset-background" : ""
            } ${dropActive ? "ring-2 ring-ring ring-offset-2 ring-offset-background" : ""}`
      }
      draggable={dnd?.onDragStart ? true : undefined}
      onDragStart={dnd?.onDragStart}
      onDragEnd={dnd?.onDragEnd}
      {...dnd?.drop}
    >
      {onToggle ? (
        <button
          type="button"
          aria-pressed={selected}
          aria-label={`Select ${entry.name}`}
          onClick={(event) => {
            event.stopPropagation()
            onToggle(event.shiftKey)
          }}
          className={`${
            list
              ? "grid size-4 shrink-0 place-items-center rounded border"
              : "absolute top-2 left-2 z-10 grid size-6 place-items-center rounded-full border backdrop-blur-sm"
          } transition-opacity ${
            selected
              ? "border-ring bg-ring text-white opacity-100"
              : "border-white/30 bg-black/45 text-transparent hover:border-white/70"
          } ${
            selecting || selected
              ? "opacity-100"
              : "opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100"
          }`}
        >
          <Check size={list ? 11 : 13} strokeWidth={2.5} />
        </button>
      ) : null}

      {recycle !== null ? (
        isDirectory ? (
          <TrashLink
            folderId={entry.id}
            className={cardClass}
            title={entry.name}
            onClick={onCardClick}
          >
            {card}
          </TrashLink>
        ) : (
          <button type="button" className={cardClass} onClick={onCardClick} title={entry.name}>
            {card}
          </button>
        )
      ) : (
        <PathLink path={itemPath} className={cardClass} title={entry.name} onClick={onCardClick}>
          {card}
        </PathLink>
      )}

      {recycle === "nested" ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              className={
                list
                  ? "grid size-7 shrink-0 place-items-center rounded-md border-0 bg-transparent text-muted-foreground hover:bg-card hover:text-foreground"
                  : "absolute -right-0.5 bottom-0.5 grid size-7 place-items-center rounded-md border-0 bg-transparent text-muted-foreground opacity-70 transition-opacity hover:bg-card hover:text-foreground hover:opacity-100 sm:opacity-0 sm:group-hover/card:opacity-100 sm:focus-visible:opacity-100"
              }
              size="icon-sm"
              variant="ghost"
              aria-label={`Actions for ${entry.name}`}
            >
              <MoreHorizontal size={16} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {recycle ? (
              <>
                <DropdownMenuItem onSelect={() => void mutate(restoreAtom, entry)}>
                  <RotateCcw /> Restore
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => registry.set(pendingDeleteAtom, { entry, permanent: true })}
                >
                  <Trash2 /> Delete permanently
                </DropdownMenuItem>
              </>
            ) : (
              <>
                {!isDirectory ? (
                  <>
                    <DropdownMenuItem onSelect={() => void mutate(downloadAtom, entry.id)}>
                      <Download /> Download
                    </DropdownMenuItem>
                    {entry.previewStatus === "failed" ? (
                      <DropdownMenuItem onSelect={() => void mutate(retryPreviewAtom, entry)}>
                        <RotateCcw /> Retry preview
                      </DropdownMenuItem>
                    ) : null}
                  </>
                ) : (
                  <DropdownMenuItem onSelect={() => downloadFolder(entry.id)}>
                    <Download /> Download ZIP
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => {
                    registry.set(renameEntryAtom, entry)
                    registry.set(renameValueAtom, entry.name)
                  }}
                >
                  <Pencil /> Rename
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    registry.set(moveFolderIdAtom, entry.parentId)
                    registry.set(moveSourceAtom, entry)
                  }}
                >
                  <Move /> Move
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => registry.set(pendingDeleteAtom, { entry, permanent: false })}
                >
                  <Trash2 /> Move to Recycle Bin
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </article>
  )
}
