import { CloudSyncError, DirectoryListing, Session } from "@cloudsync/domain"
import { Schema } from "effect"

export const BootstrapListing = Schema.Union([DirectoryListing, CloudSyncError])
export type BootstrapListing = typeof BootstrapListing.Type

export const ArchiveBootstrap = Schema.Union([
  Schema.Struct({ session: Schema.Null }),
  Schema.Struct({
    session: Session,
    folderId: Schema.NullOr(Schema.String),
    listing: BootstrapListing,
  }),
])
export type ArchiveBootstrap = typeof ArchiveBootstrap.Type

export type Layout = "grid" | "list"
// A cookie rather than local storage, so the server renders the layout the browser hydrates.
export const readLayout = (cookie: string | null): Layout =>
  /(?:^|;\s*)cloudsync-layout=list(?:;|$)/.test(cookie ?? "") ? "list" : "grid"

/** The loader's form: the listing streams in after the document has started rendering. */
export type DeferredArchiveBootstrap = { readonly layout: Layout } & (
  | { readonly session: null }
  | {
      readonly session: typeof Session.Encoded
      readonly folderId: string | null
      readonly listing: Promise<typeof BootstrapListing.Encoded>
    }
)
