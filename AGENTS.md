# CloudSync Agent Guide

## Database migrations (SQL-first on D1)

- **Source of truth**: Hand-authored SQL files in `packages/db/migrations/` applied by Wrangler (`bun run db:migrate` locally, `wrangler d1 migrations apply` in `.github/workflows/deploy.yml`).
- **Why Drizzle does not generate migrations**: The schema relies on SQLite features Drizzle's DSL cannot express—recursive cycle/parent-validation triggers (`0001_catalog.sql`), trigger-maintained `directory_stats` counters (`0007_directory_stats.sql`), and the FTS5 trigram search virtual table + sync triggers (`0009_sort_keys.sql`).
- **How Drizzle is used**: Runtime typed queries via `drizzle-orm`. Keep `packages/db/src/schema.ts` synced to `packages/db/migrations/` (generated/verified with `drizzle-kit pull` against a migrated local D1). Always add new schema changes as additive SQL files in `packages/db/migrations/`, then update `packages/db/src/schema.ts`.

## Local development & storage

- Secrets and the dev S3 bucket come from Doppler (`doppler run --project cloudsync --config dev -- bun run dev`). Use the Doppler dev S3 bucket rather than introducing local S3 mock containers.
- See `docs/cloudsync/development.md` for dev, benchmark, preview-tool, and desktop packaging workflows, and `docs/context.md` for durable deployment context.

## Web routing & client state

- Active folders and files use path-based URLs: `/` (root), `/files/<path>` (folder or file opened in the gallery viewer), `/reader/<path>` (vertical image reader), and `/trash` / `/trash/<folderId>` (ID-based because trashed siblings may share names).
- Client folder caches (`folderAtom`) stay keyed by immutable `folderId` while `resolvedPathAtom` + `catalog.resolvePath` map paths to `{ folderId, folderPath, file }`.
