import {
  type ArchiveDownload,
  type Breadcrumb,
  type BulkAction,
  CloudSyncError,
  type DirectoryListing,
  type Entry,
  ResolvedPath,
  type Session,
} from "@cloudsync/domain"
import { Array as Arr, Cause, Effect, Exit, Option, Predicate, Schema, Stream } from "effect"
import { AsyncResult, Atom, AtomRegistry, Reactivity } from "effect/reactivity"
import {
  type ArchiveBootstrap,
  type BootstrapResult,
  type Layout,
  readLayout,
} from "../shared/archive-bootstrap"
import { breadcrumbPath, joinPath, normalizePath, pathLookupKey } from "./paths"
import { CloudSync, refreshViewerCookies } from "./rpc"
import {
  collectDroppedFiles,
  type DroppedFile,
  retryBrowserPreview,
  uploadBrowserFile,
} from "./upload"

export const registry = AtomRegistry.make()

// Listings register per-folder keys so a change refreshes only the folders it touched. Array keys
// are hashed one by one; a record key would also register its bare name and refresh every folder.
const folderKey = (id: string | null) => `folder:${id ?? ""}`
const allFolders = "folders"
const trashKey = "trash"
const searchKey = "search"
const pathKey = "paths"

// Breadcrumb ids of each listed folder. Folder cards show their child count and cover, so a change
// inside a folder also refreshes the listings of the folders above it.
const ancestry = new Map<string, ReadonlyArray<string | null>>()

// Fast client-side lookup from canonical normalized path -> ResolvedPath so navigating into
// visible folders or opening visible files needs zero extra resolvePath round-trips.
const knownPaths = new Map<string, ResolvedPath>()

const rememberListingPaths = (listing: DirectoryListing) => {
  const folderPath = breadcrumbPath(listing.breadcrumbs, listing.breadcrumbs.length - 1)
  // Remember every ancestor folder in breadcrumbs.
  for (let i = 1; i < listing.breadcrumbs.length; i += 1) {
    const crumb = listing.breadcrumbs[i]
    if (!crumb) continue
    const crumbPath = breadcrumbPath(listing.breadcrumbs, i)
    knownPaths.set(
      pathLookupKey(crumbPath),
      ResolvedPath.make({ folderId: crumb.id, folderPath: crumbPath, file: null }),
    )
  }
  // Remember every direct entry in the listing.
  const folderId = listing.directory?.id ?? listing.breadcrumbs.at(-1)?.id ?? null
  for (const entry of listing.entries) {
    const itemPath = joinPath(folderPath, entry.name)
    if (entry.kind === "directory") {
      knownPaths.set(
        pathLookupKey(itemPath),
        ResolvedPath.make({ folderId: entry.id, folderPath: itemPath, file: null }),
      )
    } else {
      knownPaths.set(
        pathLookupKey(itemPath),
        ResolvedPath.make({ folderId, folderPath, file: entry }),
      )
    }
  }
}

export const clearKnownPaths = () => {
  knownPaths.clear()
}

export const rememberResolvedPath = (path: string, resolved: ResolvedPath) => {
  knownPaths.set(pathLookupKey(path), resolved)
}

const touched = (folders: ReadonlyArray<string | null>, ...extra: ReadonlyArray<string>) => {
  const keys = new Set([searchKey, ...extra])
  for (const id of folders) {
    keys.add(folderKey(id))
    for (const ancestor of ancestry.get(id ?? "") ?? []) keys.add(folderKey(ancestor))
  }
  return [...keys]
}
const listingKeys = (id: string | null) => [folderKey(id), allFolders]

/** Changes shown before the server confirms them: hidden entries and new names. */
export interface PendingChange {
  readonly hidden?: true
  readonly name?: string
}
export const pendingChangesAtom = Atom.keepAlive(
  Atom.make<ReadonlyMap<string, PendingChange>>(new Map()),
)
export const applyPending = (
  entries: ReadonlyArray<Entry>,
  pending: ReadonlyMap<string, PendingChange>,
) =>
  pending.size === 0
    ? entries
    : entries.flatMap((entry) => {
        const change = pending.get(entry.id)
        if (!change) return [entry]
        if (change.hidden) return []
        return [change.name ? ({ ...entry, name: change.name } as Entry) : entry]
      })

/** The server's largest page; refreshes re-fetch at most this many entries in one request. */
const maxPageSize = 600

// UI state is written by route loaders before components subscribe, and unsubscribed atoms reset.
const state = <A>(initial: A) => Atom.keepAlive(Atom.make<A>(initial))

interface BootstrapState {
  readonly session: Session | null
  readonly path?: string
  readonly folderId?: string | null
  readonly result?: BootstrapResult
  listingConsumed?: boolean
  pathConsumed?: boolean
}

const archiveBootstrapAtom = state<BootstrapState | undefined>(undefined)

export const layoutAtom = state<Layout>(
  readLayout(typeof document === "undefined" ? null : document.cookie),
)
export const setLayout = (layout: Layout) => {
  registry.set(layoutAtom, layout)
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is missing in older Safari and Firefox
  document.cookie = `cloudsync-layout=${layout}; path=/; max-age=31536000; samesite=lax; secure`
}

export const seedArchive = (target: AtomRegistry.AtomRegistry, bootstrap: ArchiveBootstrap) => {
  if (bootstrap.session === null) {
    target.set(archiveBootstrapAtom, { session: null })
    return
  }
  const normalized = normalizePath(bootstrap.path)
  if (!Schema.is(CloudSyncError)(bootstrap.result)) {
    rememberListingPaths(bootstrap.result.listing)
    rememberResolvedPath(
      normalized,
      ResolvedPath.make({
        folderId: bootstrap.result.folderId,
        folderPath: bootstrap.result.folderPath,
        file: bootstrap.result.activeFile,
      }),
    )
    target.set(archiveBootstrapAtom, {
      session: bootstrap.session,
      path: normalized,
      folderId: bootstrap.result.folderId,
      result: bootstrap.result,
    })
  } else {
    target.set(archiveBootstrapAtom, {
      session: bootstrap.session,
      path: normalized,
      result: bootstrap.result,
    })
  }
}

export interface UploadProgress {
  readonly done: number
  readonly failed: number
  readonly total: number
}

export const errorAtom = state<string | null>(null)
export const uploadProgressAtom = state<UploadProgress | null>(null)
export const archiveDownloadsAtom = state<ReadonlyArray<ArchiveDownload>>([])
export const dragActiveAtom = state(false)
export const searchQueryAtom = state("")
export const debouncedSearchQueryAtom = Atom.debounce(searchQueryAtom, "180 millis")
export const moveSourceAtom = state<Entry | null>(null)
export const moveFolderIdAtom = state<string | null>(null)
export const newFolderOpenAtom = state(false)
export const newFolderNameAtom = state("")
export const renameEntryAtom = state<Entry | null>(null)
export const renameValueAtom = state("")
export const pendingDeleteAtom = state<{
  readonly entry: Entry
  readonly permanent: boolean
} | null>(null)

export const sessionAtom = CloudSync.runtime
  .atom((get) => {
    const bootstrap = get.once(archiveBootstrapAtom)
    if (bootstrap)
      return bootstrap.session
        ? Effect.succeed(bootstrap.session)
        : Effect.fail(new CloudSyncError({ code: "UNAUTHORIZED", message: "Sign-in expired" }))
    return Effect.all(
      [
        CloudSync.use((client) => client("auth.session", undefined)),
        // The viewer endpoint authenticates independently and can refresh media cookies in parallel.
        refreshViewerCookies.pipe(Effect.ignore),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.map(([session]) => session))
  })
  .pipe(Atom.keepAlive)

// Signing out ends the Access session; the full navigation also drops every cached listing.
export const signOut = () => window.location.assign("/auth/logout")

const needsPreview = (entry: Entry) => entry.kind === "file" && entry.previewStatus === "pending"

const loadedCount = (previous: Option.Option<Atom.PullResult<DirectoryListing, unknown>>) =>
  previous.pipe(
    Option.flatMap(AsyncResult.value),
    Option.map(({ items }) => items.reduce((count, page) => count + page.entries.length, 0)),
    Option.filter((count) => count > 0),
    Option.map((count) => Math.min(count, maxPageSize)),
    Option.getOrUndefined,
  )

/** Resolves a logical path (e.g. "Photos/2026" or "Photos/2026/a.jpg") to its folderId and optional file. */
export const resolvedPathAtom = Atom.family((rawPath: string) => {
  const path = normalizePath(rawPath)
  const key = pathLookupKey(path)
  return CloudSync.runtime
    .atom((get) => {
      if (!path)
        return Effect.succeed(ResolvedPath.make({ folderId: null, folderPath: "", file: null }))
      const bootstrap = get.once(archiveBootstrapAtom)
      if (bootstrap?.result && !bootstrap.pathConsumed && bootstrap.path === path) {
        bootstrap.pathConsumed = true
        if (Schema.is(CloudSyncError)(bootstrap.result)) return Effect.fail(bootstrap.result)
        return Effect.succeed(
          ResolvedPath.make({
            folderId: bootstrap.result.folderId,
            folderPath: bootstrap.result.folderPath,
            file: bootstrap.result.activeFile,
          }),
        )
      }
      const cached = knownPaths.get(key)
      if (cached) return Effect.succeed(cached)
      return CloudSync.use((client) => client("catalog.resolvePath", { path })).pipe(
        Effect.tap((resolved) => Effect.sync(() => rememberResolvedPath(path, resolved))),
      )
    })
    .pipe(Atom.withReactivity([pathKey]), Atom.setIdleTTL("2 minutes"))
})

const listingPages = (
  parentId: string | null,
  firstPageSize: number | undefined,
  pageSize?: number,
  initialListing?: DirectoryListing,
) =>
  Stream.paginate({ cursor: undefined as string | undefined, limit: firstPageSize }, (page) =>
    (!page.cursor && initialListing
      ? Effect.succeed(initialListing)
      : CloudSync.use((client) => client("catalog.list", { parentId, ...page }))
    ).pipe(
      Effect.tap((listing) =>
        Effect.sync(() => {
          ancestry.set(
            parentId ?? "",
            listing.breadcrumbs.flatMap((crumb) => (crumb.id === parentId ? [] : [crumb.id])),
          )
          rememberListingPaths(listing)
        }),
      ),
      Effect.map(
        (listing) =>
          [
            [listing],
            listing.nextCursor
              ? Option.some({ cursor: listing.nextCursor, limit: pageSize })
              : Option.none(),
          ] as const,
      ),
    ),
  )

/** Pages of a folder; writing to the atom loads the next page. */
export const folderAtom = Atom.family((parentId: string | null) =>
  // A refresh restarts the stream, so its first page covers everything already shown and the
  // scroll position stays valid.
  CloudSync.runtime
    .pull((get) => {
      const bootstrap = get.once(archiveBootstrapAtom)
      if (
        bootstrap?.result &&
        !bootstrap.listingConsumed &&
        !Schema.is(CloudSyncError)(bootstrap.result) &&
        bootstrap.folderId === parentId
      ) {
        // The stream owns the listing from here. A refresh must start with a fresh RPC.
        bootstrap.listingConsumed = true
        return listingPages(parentId, undefined, undefined, bootstrap.result.listing)
      }
      return listingPages(parentId, loadedCount(get.self()))
    })
    .pipe(Atom.withReactivity(listingKeys(parentId)), Atom.setIdleTTL("10 minutes")),
)

export const isReaderImage = (entry: Entry) =>
  entry.kind === "file" && entry.previewKind === "image"

export interface Reader {
  readonly directory: Entry | null
  readonly breadcrumbs: ReadonlyArray<Breadcrumb>
  readonly images: ReadonlyArray<Entry>
}

/** Every image directly inside a folder, in listing order. */
export const readerAtom = Atom.family((folderId: string) =>
  CloudSync.runtime
    .atom(
      listingPages(folderId, maxPageSize, maxPageSize).pipe(
        Stream.runCollect,
        Effect.map(
          (pages): Reader => ({
            directory: pages[0]?.directory ?? null,
            breadcrumbs: pages[0]?.breadcrumbs ?? [],
            images: pages.flatMap((page) => page.entries).filter(isReaderImage),
          }),
        ),
      ),
    )
    .pipe(Atom.withReactivity(listingKeys(folderId)), Atom.setIdleTTL("10 minutes")),
)

/** Reader route loader: resolves path and loads all images in that folder. */
export const loadReaderByPath = (rawPath: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const path = normalizePath(rawPath)
      if (!path) return null
      const session = yield* AtomRegistry.getResult(registry, sessionAtom, {
        suspendOnWaiting: true,
      }).pipe(Effect.option)
      if (Option.isNone(session)) return null
      const resolved = yield* AtomRegistry.getResult(registry, resolvedPathAtom(path), {
        suspendOnWaiting: true,
      }).pipe(Effect.option)
      if (Option.isNone(resolved) || !resolved.value.folderId || resolved.value.file) return null
      yield* revalidate(readerAtom(resolved.value.folderId))
      const reader = Option.getOrNull(
        AsyncResult.value(registry.get(readerAtom(resolved.value.folderId))),
      )
      return reader
        ? { folderId: resolved.value.folderId, folderPath: resolved.value.folderPath, reader }
        : null
    }),
  )

export const recycleBinAtom = CloudSync.query("catalog.recycleBin", undefined, {
  reactivityKeys: [trashKey],
  timeToLive: "1 minute",
})

export const trashedFolderAtom = Atom.family((parentId: string) =>
  CloudSync.query(
    "catalog.list",
    { parentId, trashed: true, limit: maxPageSize },
    { reactivityKeys: [trashKey], timeToLive: "1 minute" },
  ),
)

export const moveFolderAtom = Atom.family((parentId: string | null) =>
  CloudSync.query(
    "catalog.list",
    { parentId, limit: maxPageSize },
    { reactivityKeys: listingKeys(parentId), timeToLive: "1 minute" },
  ),
)

export const searchAtom = Atom.family((parentId: string | null) =>
  CloudSync.runtime
    .atom((get) => {
      const query = get(debouncedSearchQueryAtom).trim()
      if (!query) return Effect.succeed(null)
      return CloudSync.use((client) => client("catalog.search", { query, limit: 100, parentId }))
    })
    .pipe(Atom.withReactivity([searchKey])),
)

export interface FolderView {
  readonly directory: Entry | null
  readonly breadcrumbs: ReadonlyArray<Breadcrumb>
  readonly entries: ReadonlyArray<Entry>
  readonly hasMore: boolean
  readonly loaded: boolean
  readonly waiting: boolean
  readonly error: string | null
}

const viewOf = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  toView: (value: A) => Omit<FolderView, "loaded" | "waiting" | "error">,
): FolderView => ({
  ...Option.match(AsyncResult.value(result), {
    onNone: () => ({ directory: null, breadcrumbs: [], entries: [], hasMore: false }),
    onSome: toView,
  }),
  loaded: Option.isSome(AsyncResult.value(result)),
  waiting: result.waiting,
  error: AsyncResult.isFailure(result) ? describe(result.cause) : null,
})

// Only the folder on screen refreshes on focus or polls; cached folders stay idle until revisited.
export const folderViewAtom = Atom.family((parentId: string | null) => {
  const pages = folderAtom(parentId)
  let previewPolls = 0
  return Atom.readable((get) => {
    if (typeof window !== "undefined")
      get.subscribe(Atom.windowFocusSignal, () => get.refresh(pages))
    const result = get(pages)
    const pending = get(pendingChangesAtom)
    // The worker fills in thumbnails after finalization; refresh with backoff until they land.
    if (
      typeof document !== "undefined" &&
      AsyncResult.isSuccess(result) &&
      !result.waiting &&
      !document.hidden
    ) {
      if (result.value.items.some((page) => page.entries.some(needsPreview))) {
        previewPolls += 1
        const delay =
          previewPolls <= 5 ? 3000 : Math.min(30_000, 3000 * 2 ** Math.min(previewPolls - 5, 4))
        const timer = setTimeout(() => get.refresh(pages), delay)
        get.addFinalizer(() => clearTimeout(timer))
      } else {
        previewPolls = 0
      }
    }
    return viewOf(result, ({ items }) => ({
      directory: items[0].directory,
      breadcrumbs: items[0].breadcrumbs,
      entries: applyPending(
        items.flatMap((page) => page.entries),
        pending,
      ),
      hasMore: Arr.lastNonEmpty(items).nextCursor !== null,
    }))
  })
})

export const recycleViewAtom = Atom.family((parentId: string | null) =>
  Atom.readable((get) =>
    parentId === null
      ? viewOf(get(recycleBinAtom), (entries) => ({
          directory: null,
          breadcrumbs: [{ id: null, name: "Recycle Bin" }],
          entries: applyPending(entries, get(pendingChangesAtom)),
          hasMore: false,
        }))
      : viewOf(get(trashedFolderAtom(parentId)), (listing) => ({
          directory: listing.directory,
          breadcrumbs: listing.breadcrumbs,
          entries: listing.entries,
          hasMore: false,
        })),
  ),
)

/** Route loader for active paths ("", "Photos/2026", "Photos/2026/a.jpg"). */
export const visitPath = (rawPath: string) => {
  const path = normalizePath(rawPath)
  const resolveAndList = Effect.gen(function* () {
    const resolved = yield* AtomRegistry.getResult(registry, resolvedPathAtom(path), {
      suspendOnWaiting: true,
    }).pipe(Effect.option)
    if (Option.isSome(resolved)) {
      yield* revalidate(folderAtom(resolved.value.folderId))
    }
  })
  return Effect.runPromise(
    Effect.all(
      [
        AtomRegistry.getResult(registry, sessionAtom, { suspendOnWaiting: true }).pipe(
          Effect.option,
        ),
        resolveAndList,
      ],
      { concurrency: "unbounded", discard: true },
    ),
  )
}

/** Route loader for recycle bin views (root or inside a trashed folder by ID). */
export const visitTrash = (folderId: string | null) => {
  const listing =
    folderId === null ? revalidate(recycleBinAtom) : revalidate(trashedFolderAtom(folderId))
  return Effect.runPromise(
    Effect.all(
      [
        AtomRegistry.getResult(registry, sessionAtom, { suspendOnWaiting: true }).pipe(
          Effect.option,
        ),
        listing,
      ],
      { concurrency: "unbounded", discard: true },
    ),
  )
}

// Intent preloading and navigation share pending and freshly prepared results. Older cached
// data still renders immediately while revalidating; mutations and focus refresh independently.
const revalidate = <A, E>(atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
  Effect.suspend(() => {
    const result = registry.get(atom)
    if (
      !result.waiting &&
      (AsyncResult.isFailure(result) ||
        (AsyncResult.isSuccess(result) && Date.now() - result.timestamp > 5000))
    )
      registry.refresh(atom)
    return AtomRegistry.getResult(registry, atom).pipe(Effect.ignore)
  })

interface Touched {
  readonly folders: ReadonlyArray<string | null>
  readonly trash?: boolean
  readonly paths?: boolean
  /** The change spans folders the client cannot name, such as a selection from search results. */
  readonly everywhere?: boolean
}

/** Waits for the touched listings that are on screen or cached to finish refetching. */
const settle = ({ folders, trash }: Touched) =>
  Effect.suspend(() => {
    const nodes = registry.getNodes()
    const atoms = [
      ...folders.map((id) => folderAtom(id)),
      ...(trash ? [recycleBinAtom] : []),
    ].filter((atom) => nodes.has(atom))
    return Effect.forEach(
      atoms,
      (atom) =>
        AtomRegistry.getResult(
          registry,
          atom as Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>,
          {
            suspendOnWaiting: true,
          },
        ).pipe(Effect.ignore),
      { concurrency: "unbounded", discard: true },
    )
  })

/**
 * A catalog mutation that refreshes only the listings it touched. Optimistic changes show at
 * once; after a success they stay until those listings refetch, so nothing flickers back.
 */
const catalogFn = <Arg, A, E>(
  run: (arg: Arg, client: CloudSync["Service"]) => Effect.Effect<A, E>,
  touches: (arg: Arg, result: A) => Touched,
  optimistic: (arg: Arg) => ReadonlyArray<readonly [string, PendingChange]> = () => [],
) =>
  CloudSync.runtime.fn((arg: Arg) => {
    const changes = optimistic(arg)
    const update = (apply: (next: Map<string, PendingChange>) => void) =>
      Effect.sync(() =>
        registry.update(pendingChangesAtom, (current) => {
          const next = new Map(current)
          apply(next)
          return next
        }),
      )
    return update((next) => {
      for (const [id, change] of changes) next.set(id, change)
    }).pipe(
      Effect.andThen(CloudSync.use((client) => run(arg, client))),
      Effect.tap((result) => {
        const scope = touches(arg, result)
        if (scope.paths) clearKnownPaths()
        return Reactivity.invalidate(
          touched(
            scope.folders,
            ...(scope.trash ? [trashKey] : []),
            ...(scope.paths ? [pathKey] : []),
            ...(scope.everywhere ? [allFolders] : []),
          ),
        ).pipe(Effect.andThen(settle(scope)))
      }),
      Effect.ensuring(
        update((next) => {
          for (const [id] of changes) next.delete(id)
        }),
      ),
    )
  })

const hide = (ids: ReadonlyArray<string>) => ids.map((id) => [id, { hidden: true }] as const)
const andSelf = (entry: Entry) => (entry.kind === "directory" ? [entry.id] : [])

export const createFolderAtom = catalogFn(
  (input: { parentId: string | null; name: string }, client) =>
    client("catalog.createFolder", input),
  (input) => ({ folders: [input.parentId] }),
)
export const renameAtom = catalogFn(
  (input: { entry: Entry; name: string }, client) =>
    client("catalog.rename", { id: input.entry.id, name: input.name }),
  ({ entry }) => ({ folders: [entry.parentId, ...andSelf(entry)], paths: true }),
  ({ entry, name }) => [[entry.id, { name }]],
)
export const moveAtom = catalogFn(
  (input: { entry: Entry; parentId: string | null }, client) =>
    client("catalog.move", { id: input.entry.id, parentId: input.parentId }),
  ({ entry, parentId }) => ({
    folders: [entry.parentId, parentId, ...andSelf(entry)],
    paths: true,
  }),
  ({ entry, parentId }) => (entry.parentId === parentId ? [] : hide([entry.id])),
)
export const trashAtom = catalogFn(
  (entry: Entry, client) => client("catalog.trash", { id: entry.id }),
  (entry) => ({ folders: [entry.parentId], trash: true, paths: true }),
  (entry) => hide([entry.id]),
)
export const restoreAtom = catalogFn(
  (entry: Entry, client) => client("catalog.restore", { id: entry.id }),
  (_, restored) => ({ folders: [restored.parentId], trash: true, paths: true }),
  (entry) => hide([entry.id]),
)
export const deletePermanentlyAtom = catalogFn(
  (entry: Entry, client) => client("catalog.deletePermanently", { id: entry.id }),
  () => ({ folders: [], trash: true }),
  (entry) => hide([entry.id]),
)
export const retryPreviewAtom = CloudSync.runtime.fn((entry: Entry) =>
  retryBrowserPreview(entry).pipe(
    Effect.tap(() => Reactivity.invalidate(touched([entry.parentId]))),
  ),
)

export const downloadAtom = CloudSync.runtime.fn(
  (id: string) =>
    CloudSync.use((client) => client("download.file", { id })).pipe(
      Effect.tap((ticket) => Effect.sync(() => startDownload(ticket.url))),
    ),
  { concurrent: true },
)

export const selectionIdsAtom = CloudSync.runtime.fn(
  (input: { parentId: string | null; query?: string; trashed?: boolean }) =>
    CloudSync.use((client) => client("catalog.selectionIds", input)),
)

export const bulkAtom = catalogFn(
  (
    input: {
      ids: ReadonlyArray<string>
      action: BulkAction
      parentId?: string | null
      /** The folder the selection was made in; undefined for a selection from search results. */
      from?: string | null
    },
    client,
  ) => client("catalog.bulk", { ids: input.ids, action: input.action, parentId: input.parentId }),
  ({ action, parentId, from }) => ({
    folders: action === "move" ? [from ?? null, parentId ?? null] : [from ?? null],
    trash: action !== "move",
    paths: true,
    everywhere: from === undefined || action === "restore",
  }),
  ({ ids, action, parentId, from }) =>
    action === "move" && (from === undefined || from === parentId) ? [] : hide(ids),
)

const recordArchive = (download: ArchiveDownload) =>
  registry.update(archiveDownloadsAtom, (previous) => [
    download,
    ...previous.filter((item) => item.id !== download.id),
  ])

export const downloadArchiveAtom = CloudSync.runtime.fn(
  Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
    const client = yield* CloudSync
    let download = yield* client("download.archive", { ids })
    while (true) {
      yield* Effect.sync(() => recordArchive(download))
      if (download.status === "failed")
        return yield* new CloudSyncError({
          code: "INTERNAL",
          message: download.error ?? "ZIP preparation failed",
        })
      if (download.url) {
        const url = download.url
        yield* Effect.sync(() => startDownload(url))
        return download
      }
      yield* Effect.sleep("1 second")
      download = yield* client("download.status", { id: download.id })
    }
  }),
  { concurrent: true },
)

export const redownloadArchiveAtom = CloudSync.runtime.fn((id: string) =>
  CloudSync.use((client) =>
    client("download.status", { id }).pipe(
      Effect.tap((download) =>
        Effect.sync(() => {
          recordArchive(download)
          if (download.url) startDownload(download.url)
        }),
      ),
    ),
  ),
)

export const downloadFolder = (id: string) => void mutate(downloadArchiveAtom, [id])

export type UploadSource = ReadonlyArray<DroppedFile> | DataTransferItemList

export const uploadAtom = CloudSync.runtime.fn(
  Effect.fnUntraced(function* ({
    parentId,
    source,
  }: {
    readonly parentId: string | null
    readonly source: UploadSource
  }) {
    const files =
      source instanceof DataTransferItemList ? yield* collectDroppedFiles(source) : source
    const accepted = files.filter(({ file }) => file.name !== ".DS_Store")
    if (accepted.length === 0) return
    let done = 0
    let failed = 0
    const failures: Array<string> = []
    const publish = Effect.suspend(() =>
      Atom.set(uploadProgressAtom, { done, failed, total: accepted.length }),
    )
    yield* publish
    yield* Effect.forEach(
      accepted,
      ({ file, relativePath }) =>
        uploadBrowserFile(file, parentId, relativePath).pipe(
          Effect.matchEffect({
            onFailure: (error) => {
              failed += 1
              failures.push(`${relativePath}: ${error.message}`)
              return publish
            },
            onSuccess: () => {
              done += 1
              return publish
            },
          }),
        ),
      { concurrency: 4, discard: true },
    ).pipe(
      Effect.ensuring(
        Atom.set(uploadProgressAtom, null).pipe(
          Effect.andThen(Reactivity.invalidate(touched([parentId]))),
        ),
      ),
    )
    if (failures.length > 0) {
      yield* Atom.set(
        errorAtom,
        `${failures.length} of ${accepted.length} uploads failed. ${failures.slice(0, 3).join(" · ")}`,
      )
    }
  }),
  { concurrent: true },
)

/** Runs a mutation from an event handler; a failure is shown in the error banner. */
export function mutate<Arg, A, E>(
  atom: Atom.AtomResultFn<Arg, A, E>,
  arg: Arg,
): Promise<Exit.Exit<A, E>> {
  registry.set(errorAtom, null)
  const release = registry.mount(atom)
  registry.set(atom, arg)
  return Effect.runPromiseExit(
    AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }),
  ).then((exit) => {
    release()
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      registry.set(errorAtom, describe(exit.cause))
    }
    return exit
  })
}

export function describe(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause)
  return Predicate.hasProperty(error, "message") &&
    Predicate.isString(error.message) &&
    error.message
    ? error.message
    : "The operation could not be completed"
}

function startDownload(url: string) {
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.rel = "noopener"
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
}
