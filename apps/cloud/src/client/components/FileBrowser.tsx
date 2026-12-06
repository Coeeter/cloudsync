import type { BulkAction, BulkResult, Entry } from "@cloudsync/domain"
import { Button } from "@cloudsync/ui/components/button"
import { Await, useNavigate } from "@tanstack/react-router"
import { Exit, Schema } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import { ArrowLeft, Folder, FolderX, Trash2 } from "lucide-react"
import { type ChangeEvent, type DragEvent, useEffect, useRef, useState } from "react"
import { ArchiveBootstrap, type DeferredArchiveBootstrap } from "../../shared/archive-bootstrap"
import {
  ArchiveSkeleton,
  CheckingScreen,
  entryGridClass,
  PathLink,
  SkeletonEntries,
} from "../components"
import { joinPath, normalizePath } from "../paths"
import { toggleSelection } from "../selection"
import {
  applyPending,
  archiveDownloadsAtom,
  bulkAtom,
  debouncedSearchQueryAtom,
  describe,
  downloadArchiveAtom,
  dragActiveAtom,
  errorAtom,
  folderAtom,
  folderViewAtom,
  isReaderImage,
  layoutAtom,
  moveFolderIdAtom,
  moveSourceAtom,
  mutate,
  newFolderNameAtom,
  newFolderOpenAtom,
  pendingChangesAtom,
  pendingDeleteAtom,
  recycleViewAtom,
  registry,
  renameEntryAtom,
  renameValueAtom,
  resolvedPathAtom,
  searchAtom,
  searchQueryAtom,
  seedArchive,
  selectionIdsAtom,
  sessionAtom,
  signOut,
  type UploadSource,
  uploadAtom,
  uploadProgressAtom,
} from "../state"
import { ArchiveRegistryContext, useAtomValue } from "../use-atom"
import {
  BulkDeleteDialog,
  BulkMoveDialog,
  DeleteDialog,
  MoveDialog,
  NewFolderDialog,
  RenameDialog,
} from "./ArchiveDialogs"
import { ArchiveHeader, type DropTargetProps } from "./ArchiveHeader"
import { EntryCard, type EntryDnd } from "./EntryCard"
import { GalleryLightbox } from "./GalleryLightbox"
import { SelectionBar } from "./SelectionBar"
import { StatusBanners } from "./StatusBanners"

const entryDragType = "application/x-cloudsync-entries"

export function ArchiveShell({
  loaderData,
  path,
}: {
  readonly loaderData: DeferredArchiveBootstrap | undefined
  readonly path: string
}) {
  // Later client navigations return no bootstrap; keeping the first one keeps this tree mounted.
  const [bootstrap] = useState(loaderData)
  const [archiveRegistry] = useState(() => {
    if (!import.meta.env.SSR) return registry
    const target = AtomRegistry.make()
    if (loaderData) target.set(layoutAtom, loaderData.layout)
    return target
  })

  return (
    <ArchiveRegistryContext.Provider value={archiveRegistry}>
      {!bootstrap ? (
        <AuthenticatedArchive mode="files" path={path} trashFolderId={null} />
      ) : bootstrap.session === null ? (
        <SeededArchive target={archiveRegistry} bootstrap={bootstrap} path={path} />
      ) : (
        <Await promise={bootstrap.result} fallback={<ArchiveSkeleton layout={bootstrap.layout} />}>
          {(result) => (
            <SeededArchive
              target={archiveRegistry}
              bootstrap={{ session: bootstrap.session, path: bootstrap.path, result }}
              path={path}
            />
          )}
        </Await>
      )}
    </ArchiveRegistryContext.Provider>
  )
}

export function TrashShell({ folderId }: { readonly folderId: string | null }) {
  return (
    <ArchiveRegistryContext.Provider value={registry}>
      <AuthenticatedArchive mode="recycle" path="" trashFolderId={folderId} />
    </ArchiveRegistryContext.Provider>
  )
}

function SeededArchive({
  target,
  bootstrap,
  path,
}: {
  readonly target: AtomRegistry.AtomRegistry
  readonly bootstrap: typeof ArchiveBootstrap.Encoded
  readonly path: string
}) {
  useState(() => seedArchive(target, Schema.decodeSync(ArchiveBootstrap)(bootstrap)))
  return <AuthenticatedArchive mode="files" path={path} trashFolderId={null} />
}

function AuthenticatedArchive({
  mode,
  path,
  trashFolderId,
}: {
  readonly mode: "files" | "recycle"
  readonly path: string
  readonly trashFolderId: string | null
}) {
  const session = useAtomValue(sessionAtom)
  if (AsyncResult.isSuccess(session)) {
    return mode === "recycle" ? (
      <BrowserView view="recycle" folderId={trashFolderId} folderPath="" activeFile={null} />
    ) : (
      <PathResolvedBrowser path={normalizePath(path)} />
    )
  }
  if (AsyncResult.isInitial(session)) return <CheckingScreen />
  return <SignIn />
}

// Access gates every page load, so this shows when the Access session expired while the page
// stayed open, or when Access still admits a session the Worker rejects.
function SignIn() {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <section className="grid w-full max-w-sm gap-3">
        <h1 className="mb-2 text-3xl font-semibold tracking-tighter">CloudSync</h1>
        <p className="mb-3.5 text-muted-foreground leading-normal">Your sign-in has expired.</p>
        <Button onClick={signOut}>Sign in again</Button>
      </section>
    </main>
  )
}

function PathResolvedBrowser({ path }: { readonly path: string }) {
  const layout = useAtomValue(layoutAtom)
  const resolved = useAtomValue(resolvedPathAtom(path))

  if (AsyncResult.isFailure(resolved)) {
    return (
      <main className="grid min-h-screen place-items-center p-6 text-center">
        <section className="grid max-w-md justify-items-center gap-4">
          <FolderX size={44} strokeWidth={1.25} className="text-muted-foreground" />
          <div className="grid gap-1.5">
            <h1 className="m-0 text-xl font-semibold tracking-tight">Not found</h1>
            <p className="m-0 text-sm text-muted-foreground">
              {describe(resolved.cause)}
              {path ? ` (${path})` : ""}
            </p>
          </div>
          <Button asChild variant="outline">
            <PathLink path="">
              <ArrowLeft size={15} /> Back to CloudSync
            </PathLink>
          </Button>
        </section>
      </main>
    )
  }

  if (AsyncResult.isInitial(resolved)) {
    return <ArchiveSkeleton layout={layout} />
  }

  return (
    <BrowserView
      view="files"
      folderId={resolved.value.folderId}
      folderPath={resolved.value.folderPath}
      activeFile={resolved.value.file}
    />
  )
}

function BrowserView({
  view,
  folderId,
  folderPath,
  activeFile,
}: {
  readonly view: "files" | "recycle"
  readonly folderId: string | null
  readonly folderPath: string
  readonly activeFile: Entry | null
}) {
  const navigate = useNavigate()
  const current = useAtomValue(
    view === "recycle" ? recycleViewAtom(folderId) : folderViewAtom(folderId),
  )
  const query = useAtomValue(searchQueryAtom)
  const debouncedQuery = useAtomValue(debouncedSearchQueryAtom)
  const search = useAtomValue(searchAtom(folderId))
  const error = useAtomValue(errorAtom)
  const progress = useAtomValue(uploadProgressAtom)
  const dragActive = useAtomValue(dragActiveAtom)
  const moveSource = useAtomValue(moveSourceAtom)
  const newFolderOpen = useAtomValue(newFolderOpenAtom)
  const newFolderName = useAtomValue(newFolderNameAtom)
  const renameEntry = useAtomValue(renameEntryAtom)
  const renameValue = useAtomValue(renameValueAtom)
  const pendingDelete = useAtomValue(pendingDeleteAtom)
  const layout = useAtomValue(layoutAtom)
  const pending = useAtomValue(pendingChangesAtom)
  const bulkBusy = useAtomValue(bulkAtom).waiting
  const downloads = useAtomValue(archiveDownloadsAtom)

  const sentinel = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const dragging = useRef<ReadonlyArray<string> | null>(null)
  const [dropTarget, setDropTarget] = useState<{ key: string; name: string } | null>(null)
  const [trashedPreview, setTrashedPreview] = useState<Entry | null>(null)
  const [selection, setSelection] = useState<{ scope: string; ids: ReadonlySet<string> }>({
    scope: "",
    ids: new Set(),
  })
  const [selectingAll, setSelectingAll] = useState(false)
  const [bulkMove, setBulkMove] = useState<ReadonlyArray<string> | null>(null)
  const [bulkDelete, setBulkDelete] = useState<{
    ids: ReadonlyArray<string>
    action: "trash" | "delete"
  } | null>(null)
  const anchor = useRef<{ scope: string; id: string } | null>(null)

  const scope = JSON.stringify([view, folderId, query.trim()])
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const selected = selection.scope === scope ? selection.ids : new Set<string>()

  const upload = (source: UploadSource) => void mutate(uploadAtom, { parentId: folderId, source })

  const onUploadInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).map((file) => ({
      file,
      relativePath: file.webkitRelativePath || file.name,
    }))
    event.target.value = ""
    if (files.length > 0) upload(files)
  }

  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files")
  const canDrop = view === "files" && !query.trim()

  const onDragEnter = (event: DragEvent) => {
    if (!carriesFiles(event) || !canDrop) return
    event.preventDefault()
    dragDepth.current += 1
    registry.set(dragActiveAtom, true)
  }
  const onDragLeave = (event: DragEvent) => {
    if (!carriesFiles(event) || !canDrop) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) registry.set(dragActiveAtom, false)
  }
  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    registry.set(dragActiveAtom, false)
    if (canDrop) upload(event.dataTransfer.items)
  }

  const searching = view === "files" && query.trim().length > 0
  const searchResponse = AsyncResult.getOrElse(search, () => null)
  const searchResults = searchResponse?.results ?? []
  const searchTruncated = searchResponse?.truncated ?? false
  const searchLoading = searching && (search.waiting || debouncedQuery !== query)
  const entries = searching
    ? applyPending(
        searchResults.map((result) => result.entry),
        pending,
      )
    : current.entries
  const searchPathById = new Map(
    searchResults.map((result) => [result.entry.id, result.parentPath]),
  )
  const recycleMode = view === "recycle" ? (folderId === null ? "root" : "nested") : null
  const hasMore = view === "files" && !searching && current.hasMore
  const loadingMore = hasMore && current.waiting
  const canSelect = recycleMode !== "nested"

  // Prefer the live entry from the current listing so optimistic updates / fresh signed URLs apply.
  const lightboxEntry =
    view === "recycle"
      ? trashedPreview
        ? (entries.find((item) => item.id === trashedPreview.id) ?? trashedPreview)
        : null
      : activeFile
        ? (entries.find((item) => item.id === activeFile.id) ?? activeFile)
        : null

  const toggle = (id: string, range: boolean) => {
    setSelection({
      scope,
      ids: toggleSelection(
        selected,
        id,
        entries.map((entry) => entry.id),
        anchor.current?.scope === scope ? anchor.current.id : null,
        range,
      ),
    })
    anchor.current = { scope, id }
  }
  const clearSelection = () => setSelection({ scope, ids: new Set() })
  const selectAll = async () => {
    if (!canSelect || selectingAll) return
    setSelectingAll(true)
    try {
      const result = await mutate(selectionIdsAtom, {
        parentId: folderId,
        query: searching ? query : undefined,
        trashed: view === "recycle",
      })
      if (Exit.isSuccess(result) && scopeRef.current === scope)
        setSelection({ scope, ids: new Set(result.value) })
    } finally {
      setSelectingAll(false)
    }
  }
  const bulkResult = (result: BulkResult) => {
    if (scopeRef.current === scope)
      setSelection({ scope, ids: new Set(result.failed.map((item) => item.id)) })
    if (result.failed.length)
      registry.set(
        errorAtom,
        `${result.failed.length} item${result.failed.length === 1 ? "" : "s"} failed: ${result.failed[0]?.message}`,
      )
  }

  const selectionFrom = searching ? undefined : folderId
  const runBulk = async (ids: ReadonlyArray<string>, action: BulkAction) => {
    const result = await mutate(bulkAtom, { ids, action, from: selectionFrom })
    if (Exit.isSuccess(result)) bulkResult(result.value)
  }

  const dropTargetProps = (target: {
    id: string | null
    name: string
  }): DropTargetProps | undefined => {
    if (view !== "files") return undefined
    const key = target.id ?? ""
    const over = (event: DragEvent) => {
      const internal = event.dataTransfer.types.includes(entryDragType)
      if (!internal && !carriesFiles(event)) return
      if (internal && (target.id === folderId || dragging.current?.includes(key))) return
      event.preventDefault()
      event.dataTransfer.dropEffect = internal ? "move" : "copy"
      if (dropTarget?.key !== key) setDropTarget({ key, name: target.name })
    }
    return {
      "data-drop-active": dropTarget?.key === key,
      onDragEnter: over,
      onDragOver: over,
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDropTarget((prev) => (prev?.key === key ? null : prev))
      },
      onDrop: (event) => {
        const internal = event.dataTransfer.types.includes(entryDragType)
        if (!internal && !carriesFiles(event)) return
        event.preventDefault()
        event.stopPropagation()
        setDropTarget(null)
        if (!internal) {
          dragDepth.current = 0
          registry.set(dragActiveAtom, false)
          void mutate(uploadAtom, { parentId: target.id, source: event.dataTransfer.items })
          return
        }
        const ids = dragging.current
        dragging.current = null
        if (!ids?.length || ids.includes(key) || target.id === folderId) return
        void mutate(bulkAtom, {
          ids,
          action: "move",
          parentId: target.id,
          from: selectionFrom,
        }).then((exit) => {
          if (Exit.isSuccess(exit)) bulkResult(exit.value)
        })
      },
    }
  }

  const entryDnd = (entry: Entry): EntryDnd | undefined =>
    view === "files"
      ? {
          onDragStart: (event) => {
            const ids = selected.has(entry.id) ? [...selected] : [entry.id]
            dragging.current = ids
            event.dataTransfer.effectAllowed = "move"
            event.dataTransfer.setData(entryDragType, ids.join(","))
          },
          onDragEnd: () => {
            dragging.current = null
            setDropTarget(null)
          },
          drop:
            entry.kind === "directory"
              ? dropTargetProps({ id: entry.id, name: entry.name })
              : undefined,
        }
      : undefined

  const selectionKeys = useRef({ selectAll, clearSelection })
  selectionKeys.current = { selectAll, clearSelection }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !canSelect ||
        lightboxEntry !== null ||
        (event.target instanceof HTMLElement &&
          event.target.closest(
            "input, textarea, [contenteditable], [role=dialog], [role=alertdialog]",
          ))
      )
        return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        event.preventDefault()
        void selectionKeys.current.selectAll()
      } else if (event.key === "Escape") selectionKeys.current.clearSelection()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [canSelect, lightboxEntry])

  // Infinite scroll sentinel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: entries.length intentionally re-arms the observer
  useEffect(() => {
    const node = sentinel.current
    if (!node || !hasMore || current.waiting) return
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting))
          registry.set(folderAtom(folderId), undefined)
      },
      { rootMargin: "1200px 0px" },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMore, current.waiting, folderId, current.entries.length])

  const closeLightbox = () => {
    if (view === "recycle") {
      setTrashedPreview(null)
      return
    }
    if (folderPath) {
      void navigate({ to: "/files/$", params: { _splat: folderPath } })
    } else {
      void navigate({ to: "/" })
    }
  }

  const selectLightboxEntry = (next: Entry) => {
    if (view === "recycle") {
      setTrashedPreview(next)
      return
    }
    void navigate({
      to: "/files/$",
      params: { _splat: joinPath(folderPath, next.name) },
      replace: true,
    })
  }

  const loadMorePages = () => {
    if (hasMore && !current.waiting) registry.set(folderAtom(folderId), undefined)
  }

  return (
    <main
      className="min-h-screen px-4 pb-16 sm:px-6 lg:px-12"
      onDragEnter={onDragEnter}
      onDragOver={(event) => {
        if (carriesFiles(event)) event.preventDefault()
      }}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <ArchiveHeader
        view={view}
        breadcrumbs={current.breadcrumbs}
        folderPath={folderPath}
        showReader={folderId !== null && !searching && current.entries.some(isReaderImage)}
        query={query}
        layout={layout}
        fileInput={fileInput}
        folderInput={folderInput}
        onUploadInput={onUploadInput}
        dropTargetProps={dropTargetProps}
      />

      {canSelect ? (
        <SelectionBar
          view={view}
          selectedCount={selected.size}
          selectingAll={selectingAll}
          bulkBusy={bulkBusy}
          searchLoading={searchLoading}
          onSelectAll={() => void selectAll()}
          onClear={clearSelection}
          onDownloadZip={() => void mutate(downloadArchiveAtom, [...selected])}
          onMove={() => {
            registry.set(moveFolderIdAtom, folderId)
            setBulkMove([...selected])
          }}
          onTrash={() => setBulkDelete({ ids: [...selected], action: "trash" })}
          onRestore={() => void runBulk([...selected], "restore")}
          onDeletePermanently={() => setBulkDelete({ ids: [...selected], action: "delete" })}
        />
      ) : null}

      <StatusBanners
        downloads={downloads}
        error={error ?? current.error}
        progress={progress}
        recycleMode={recycleMode}
        searching={searching}
        searchLoading={searchLoading}
        searchQuery={query}
        searchCount={searchResults.length}
        searchTruncated={searchTruncated}
        currentFolderName={current.directory?.name ?? null}
        isScopedSearch={folderId !== null}
      />

      {entries.length === 0 && !searching && !current.loaded && !current.error ? (
        <SkeletonEntries layout={layout} />
      ) : entries.length > 0 ? (
        <section
          className={layout === "list" ? "grid gap-0.5" : entryGridClass}
          aria-label={searching ? "Search results" : "Folder contents"}
        >
          {entries.map((entry) => (
            <EntryCard
              key={entry.id}
              entry={entry}
              folderPath={folderPath}
              layout={layout}
              dnd={entryDnd(entry)}
              recycle={recycleMode}
              searchPath={searching ? searchPathById.get(entry.id) : undefined}
              selected={selected.has(entry.id)}
              selecting={selected.size > 0}
              onToggle={canSelect ? (range) => toggle(entry.id, range) : undefined}
              onOpenTrashedFile={view === "recycle" ? setTrashedPreview : undefined}
            />
          ))}
        </section>
      ) : (
        <section className="grid min-h-[55vh] place-items-center text-center text-muted-foreground">
          <div className="grid justify-items-center gap-2">
            {recycleMode === "root" ? (
              <Trash2 size={40} strokeWidth={1.2} />
            ) : (
              <Folder size={40} strokeWidth={1.2} />
            )}
            <p className="m-0">
              {recycleMode === "root"
                ? "Recycle Bin is empty"
                : recycleMode === "nested"
                  ? "This folder is empty"
                  : searching
                    ? searchLoading
                      ? "Searching…"
                      : "No matching files"
                    : current.loaded
                      ? "Drop files here or upload a folder"
                      : "This folder could not be loaded"}
            </p>
          </div>
        </section>
      )}

      {hasMore ? (
        <div
          ref={sentinel}
          className="grid min-h-16 place-items-center text-sm text-muted-foreground"
          aria-live="polite"
        >
          {loadingMore ? "Loading more…" : null}
        </div>
      ) : null}

      {dragActive ? (
        <div className="pointer-events-none fixed inset-2 z-50 rounded-xl border-2 border-ring">
          <span className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-lg bg-foreground px-4 py-2 text-sm font-medium whitespace-nowrap text-background shadow-lg">
            Add to {dropTarget?.name ?? current.directory?.name ?? "CloudSync"}
          </span>
        </div>
      ) : null}

      <NewFolderDialog open={newFolderOpen} name={newFolderName} parentId={folderId} />
      <RenameDialog
        entry={renameEntry}
        value={renameValue}
        onRenamed={(previous, renamed) => {
          if (activeFile?.id === previous.id) {
            void navigate({
              to: "/files/$",
              params: { _splat: joinPath(folderPath, renamed.name) },
              replace: true,
            })
          }
        }}
      />
      <DeleteDialog
        pending={pendingDelete}
        onDeleted={(deleted) => {
          if (lightboxEntry?.id === deleted.id) closeLightbox()
        }}
      />
      <MoveDialog source={moveSource} />
      <BulkMoveDialog
        ids={bulkMove}
        from={selectionFrom}
        onBulkResult={bulkResult}
        onClose={() => setBulkMove(null)}
      />
      <BulkDeleteDialog
        pending={bulkDelete}
        onConfirm={(ids, action) => void runBulk(ids, action)}
        onClose={() => setBulkDelete(null)}
      />
      <GalleryLightbox
        entry={lightboxEntry}
        entries={entries}
        hasMore={hasMore}
        onLoadMore={loadMorePages}
        onSelect={selectLightboxEntry}
        onClose={closeLightbox}
      />
    </main>
  )
}
