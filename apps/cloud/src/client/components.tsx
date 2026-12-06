import type { Entry } from "@cloudsync/domain"
import { Link } from "@tanstack/react-router"
import type { AnchorHTMLAttributes } from "react"
import { normalizePath } from "./paths"

export function PathLink({
  path,
  q,
  replace,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  path: string
  q?: string | undefined
  replace?: boolean | undefined
}) {
  const clean = normalizePath(path)
  if (!clean) {
    return <Link to="/" search={{ q }} replace={replace} {...props} />
  }
  return (
    <Link to="/files/$" params={{ _splat: clean }} search={{ q }} replace={replace} {...props} />
  )
}

export function TrashLink({
  folderId,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  folderId: string | null
}) {
  if (!folderId) {
    return <Link to="/trash" {...props} />
  }
  return <Link to="/trash/$folderId" params={{ folderId }} {...props} />
}

export function CheckingScreen() {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <p className="mb-3.5 text-muted-foreground leading-normal">Opening your archive…</p>
    </main>
  )
}

export const entryGridClass =
  "grid grid-cols-2 items-start gap-x-3 gap-y-5 sm:grid-cols-4 sm:gap-x-4 lg:grid-cols-6 lg:gap-x-5 lg:gap-y-6 2xl:grid-cols-8"

export function SkeletonEntries({ layout }: { layout: "grid" | "list" }) {
  const cells = Array.from({ length: 12 }, (_, index) => index)
  return layout === "list" ? (
    <div className="grid gap-1" aria-hidden="true">
      {cells.map((cell) => (
        <div key={cell} className="flex h-14 items-center gap-3 rounded-lg px-2">
          <div className="size-10 shrink-0 animate-pulse rounded-md bg-card" />
          <div className="h-3.5 w-1/3 animate-pulse rounded bg-card" />
        </div>
      ))}
    </div>
  ) : (
    <div className={entryGridClass} aria-hidden="true">
      {cells.map((cell) => (
        <div key={cell}>
          <div className="aspect-square animate-pulse rounded-xl bg-card" />
          <div className="mt-2 h-3.5 w-3/4 animate-pulse rounded bg-card" />
          <div className="mt-1.5 h-3 w-1/3 animate-pulse rounded bg-card" />
        </div>
      ))}
    </div>
  )
}

export function ArchiveSkeleton({ layout }: { layout: "grid" | "list" }) {
  return (
    <main
      className="min-h-screen px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-16 sm:px-6 lg:px-12"
      aria-busy="true"
    >
      <header className="mb-6 flex items-center justify-between gap-5 border-b border-border/60 py-3">
        <span className="py-1 text-base font-semibold lg:text-lg">CloudSync</span>
        <div className="h-9 w-40 animate-pulse rounded-lg bg-card sm:w-56 lg:w-80" />
      </header>
      <SkeletonEntries layout={layout} />
    </main>
  )
}

/** The URL to display an image at full size. */
export function imageSource(entry: Entry): string | null {
  // Generated previews are static WebP. Unknown WebP uses the original until classified so an
  // existing animation never silently becomes a still image.
  const original =
    entry.mimeType === "image/gif" ||
    (entry.mimeType === "image/webp" && entry.isAnimated !== false)
  return original ? entry.contentUrl : (entry.previewUrl ?? entry.contentUrl)
}
