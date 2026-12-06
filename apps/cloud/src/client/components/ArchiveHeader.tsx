import type { Breadcrumb } from "@cloudsync/domain"
import { Button } from "@cloudsync/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@cloudsync/ui/components/dropdown-menu"
import { Input } from "@cloudsync/ui/components/input"
import { Link } from "@tanstack/react-router"
import {
  BookOpen,
  ChevronRight,
  Folder,
  FolderInput,
  FolderPlus,
  LayoutGrid,
  List,
  LogOut,
  MoreHorizontal,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import type { ChangeEvent, HTMLAttributes, RefObject } from "react"
import type { Layout } from "../../shared/archive-bootstrap"
import { PathLink, TrashLink } from "../components"
import { breadcrumbPath } from "../paths"
import { newFolderOpenAtom, registry, searchQueryAtom, setLayout, signOut } from "../state"

export type DropTargetProps = Pick<
  HTMLAttributes<HTMLElement>,
  "onDragEnter" | "onDragOver" | "onDragLeave" | "onDrop"
> & { readonly "data-drop-active": boolean }

interface ArchiveHeaderProps {
  readonly view: "files" | "recycle"
  readonly breadcrumbs: ReadonlyArray<Breadcrumb>
  readonly folderPath: string
  readonly showReader: boolean
  readonly query: string
  readonly layout: Layout
  readonly fileInput: RefObject<HTMLInputElement | null>
  readonly folderInput: RefObject<HTMLInputElement | null>
  readonly onUploadInput: (event: ChangeEvent<HTMLInputElement>) => void
  readonly dropTargetProps: (target: {
    id: string | null
    name: string
  }) => DropTargetProps | undefined
}

export function ArchiveHeader({
  view,
  breadcrumbs,
  folderPath,
  showReader,
  query,
  layout,
  fileInput,
  folderInput,
  onUploadInput,
  dropTargetProps,
}: ArchiveHeaderProps) {
  return (
    <header className="sticky top-0 z-20 -mx-4 mb-5 border-b border-border/60 bg-background/85 px-4 py-3 backdrop-blur-md sm:-mx-6 sm:px-6 lg:-mx-12 lg:px-12">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 max-sm:grid-cols-1 max-sm:gap-2.5">
        <nav
          className="flex min-w-0 items-center gap-1 overflow-x-auto text-sm text-muted-foreground [scrollbar-width:none] sm:text-base [&::-webkit-scrollbar]:hidden"
          aria-label="Current folder"
        >
          {view === "recycle" ? (
            <>
              <PathLink
                path=""
                className="shrink-0 rounded-md px-1.5 py-1 transition-colors hover:bg-card hover:text-foreground"
              >
                CloudSync
              </PathLink>
              {breadcrumbs.map((crumb, index, crumbs) => (
                <span
                  key={crumb.id ?? "recycle"}
                  className="inline-flex shrink-0 items-center gap-1"
                >
                  <ChevronRight size={14} className="text-muted-foreground/60" aria-hidden="true" />
                  <TrashLink
                    folderId={crumb.id}
                    aria-current={index === crumbs.length - 1 ? "page" : undefined}
                    className={`max-w-[20ch] truncate rounded-md px-1.5 py-1 transition-colors hover:bg-card hover:text-foreground ${
                      index === crumbs.length - 1 ? "font-semibold text-foreground" : ""
                    }`}
                  >
                    {crumb.name}
                  </TrashLink>
                </span>
              ))}
            </>
          ) : (
            (breadcrumbs.length > 0 ? breadcrumbs : [{ id: null, name: "CloudSync" }]).map(
              (crumb, index, crumbs) => {
                const path = breadcrumbPath(crumbs, index)
                const isCurrent = index === crumbs.length - 1
                return (
                  <span
                    key={crumb.id ?? "root"}
                    className="inline-flex shrink-0 items-center gap-1"
                  >
                    {index > 0 ? (
                      <ChevronRight
                        size={14}
                        className="text-muted-foreground/60"
                        aria-hidden="true"
                      />
                    ) : null}
                    <PathLink
                      path={path}
                      aria-current={isCurrent ? "page" : undefined}
                      className={`max-w-[22ch] truncate rounded-md px-1.5 py-1 transition-colors hover:bg-card hover:text-foreground data-[drop-active=true]:bg-ring/20 data-[drop-active=true]:text-foreground data-[drop-active=true]:ring-2 data-[drop-active=true]:ring-ring ${
                        isCurrent ? "font-semibold text-foreground" : ""
                      }`}
                      {...dropTargetProps({ id: crumb.id, name: crumb.name })}
                    >
                      {crumb.name}
                    </PathLink>
                  </span>
                )
              },
            )
          )}
        </nav>

        <div className="flex items-center gap-1.5 max-sm:justify-between">
          {view === "files" ? (
            <>
              <div className="relative max-sm:flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
                  size={15}
                  strokeWidth={1.8}
                />
                <Input
                  className="h-9 w-40 rounded-lg border-border/70 bg-card/80 pr-8 pl-9 text-sm text-foreground focus-visible:border-ring sm:w-52 lg:w-72 max-sm:w-full"
                  value={query}
                  onChange={(event) => registry.set(searchQueryAtom, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") registry.set(searchQueryAtom, "")
                  }}
                  placeholder="Search…"
                  aria-label="Search archive"
                />
                {query ? (
                  <button
                    type="button"
                    className="absolute top-1/2 right-2 grid size-5 -translate-y-1/2 place-items-center rounded border-0 bg-transparent p-0 text-muted-foreground hover:bg-accent hover:text-foreground"
                    aria-label="Clear search"
                    onClick={() => registry.set(searchQueryAtom, "")}
                  >
                    <X size={13} />
                  </button>
                ) : null}
              </div>
              {showReader && folderPath ? (
                <Button asChild variant="ghost" size="sm">
                  <Link to="/reader/$" params={{ _splat: folderPath }}>
                    <BookOpen size={15} />
                    <span className="max-sm:hidden">Reader</span>
                  </Link>
                </Button>
              ) : null}
              <Button
                size="icon-sm"
                variant="ghost"
                title="New folder"
                aria-label="New folder"
                onClick={() => registry.set(newFolderOpenAtom, true)}
              >
                <FolderPlus size={17} />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                title="Upload folder"
                aria-label="Upload folder"
                onClick={() => folderInput.current?.click()}
              >
                <FolderInput size={17} />
              </Button>
              <Button size="sm" onClick={() => fileInput.current?.click()}>
                <Upload size={15} />
                <span className="max-sm:hidden">Upload</span>
              </Button>
            </>
          ) : null}

          <Button
            size="icon-sm"
            variant="ghost"
            title={layout === "grid" ? "List view" : "Grid view"}
            aria-label={layout === "grid" ? "List view" : "Grid view"}
            onClick={() => setLayout(layout === "grid" ? "list" : "grid")}
          >
            {layout === "grid" ? <List size={17} /> : <LayoutGrid size={17} />}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label="More">
                <MoreHorizontal size={17} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {view === "files" ? (
                <DropdownMenuItem asChild>
                  <TrashLink folderId={null}>
                    <Trash2 /> Recycle Bin
                  </TrashLink>
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem asChild>
                  <PathLink path="">
                    <Folder /> Back to files
                  </PathLink>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void signOut()}>
                <LogOut /> Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <input ref={fileInput} hidden type="file" multiple onChange={onUploadInput} />
          <input
            ref={folderInput}
            hidden
            type="file"
            multiple
            onChange={onUploadInput}
            {...({ webkitdirectory: "" } as object)}
          />
        </div>
      </div>
    </header>
  )
}
