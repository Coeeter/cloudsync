import { CloudSyncError, DirectoryListing, Entry, Session } from "@cloudsync/domain"
import { Schema } from "effect"

export const BootstrapArchive = Schema.Struct({
  folderId: Schema.NullOr(Schema.String),
  folderPath: Schema.String,
  activeFile: Schema.NullOr(Entry),
  listing: DirectoryListing,
})
export type BootstrapArchive = typeof BootstrapArchive.Type

export const BootstrapResult = Schema.Union([BootstrapArchive, CloudSyncError])
export type BootstrapResult = typeof BootstrapResult.Type

export const ArchiveBootstrap = Schema.Union([
  Schema.Struct({ session: Schema.Null }),
  Schema.Struct({
    session: Session,
    path: Schema.String,
    result: BootstrapResult,
  }),
])
export type ArchiveBootstrap = typeof ArchiveBootstrap.Type

export type Layout = "grid" | "list"
// A cookie rather than local storage, so the server renders the layout the browser hydrates.
export const readLayout = (cookie: string | null): Layout =>
  /(?:^|;\s*)cloudsync-layout=list(?:;|$)/.test(cookie ?? "") ? "list" : "grid"

/** The loader's form: the resolved path and listing stream in after the document starts rendering. */
export type DeferredArchiveBootstrap = { readonly layout: Layout } & (
  | { readonly session: null }
  | {
      readonly session: typeof Session.Encoded
      readonly path: string
      readonly result: Promise<typeof BootstrapResult.Encoded>
    }
)
