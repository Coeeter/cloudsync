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

/** The loader's form: the listing streams in after the document has started rendering. */
export type DeferredArchiveBootstrap =
  | { readonly session: null }
  | {
      readonly session: typeof Session.Encoded
      readonly folderId: string | null
      readonly listing: Promise<typeof BootstrapListing.Encoded>
    }
