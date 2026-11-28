import { CloudSyncError, DirectoryListing, Session } from "@cloudsync/domain"
import { Schema } from "effect"

const BootstrapListing = Schema.Union([DirectoryListing, CloudSyncError])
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
