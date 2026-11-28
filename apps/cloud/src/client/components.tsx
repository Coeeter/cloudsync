import type { Entry } from "@cloudsync/domain"
import { Link } from "@tanstack/react-router"
import type { AnchorHTMLAttributes } from "react"

export function FolderLink({
  folder,
  recycle = false,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  folder: string | null
  recycle?: boolean
}) {
  return (
    <Link
      to="/"
      search={{ folder: folder ?? undefined, recycle: recycle ? true : undefined }}
      {...props}
    />
  )
}

export function CheckingScreen() {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <p className="mb-3.5 text-muted-foreground leading-normal">Opening your archive…</p>
    </main>
  )
}

export const entryGridClass =
  "grid grid-cols-2 items-start gap-x-3 gap-y-4 sm:grid-cols-4 sm:gap-x-4 lg:grid-cols-6 lg:gap-x-6 lg:gap-y-7 2xl:grid-cols-8"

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
          <div className="aspect-square animate-pulse rounded-lg bg-card" />
          <div className="mt-2.5 h-3.5 w-3/4 animate-pulse rounded bg-card" />
          <div className="mt-1.5 h-3 w-1/3 animate-pulse rounded bg-card" />
        </div>
      ))}
    </div>
  )
}

export function ArchiveSkeleton({ layout }: { layout: "grid" | "list" }) {
  return (
    <main
      className="min-h-screen px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-16 sm:px-6 lg:px-12"
      aria-busy="true"
    >
      <header className="flex items-center justify-between gap-5 pt-2.5 pb-5">
        <span className="py-1 text-base font-semibold lg:text-lg">CloudSync</span>
        <div className="h-10 w-40 animate-pulse rounded-lg bg-card sm:w-56 lg:w-80" />
      </header>
      <div className="mb-5 h-12 animate-pulse rounded-lg bg-card/60" />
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
