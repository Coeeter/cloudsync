# Durable project context

Cloudsync is a private, single-owner archive: a macOS desktop app drains one local inbox into cloud
storage, and a dark-only responsive website browses the result. No sharing, public links, multiple
users, bidirectional sync or content AI.

## Deployment

- Cloudflare Workers serves the website and RPC API; D1 (SQLite) owns metadata. Originals stay in
  private Singapore S3 and are read only through signed CloudFront delivery. An AWS Lambda in the
  same region as S3 builds ZIPs. This replaced Dokploy/PostgreSQL, and the earlier DynamoDB plan
  was dropped.
- Cloudflare Access guards the custom domain; the Worker still verifies the Access JWT on every
  route. Local development runs without Access.
- Pushes to `main` deploy prod; see [releases](cloudflare/releases.md). Wrangler owns Cloudflare,
  Terraform owns AWS, Doppler project `cloudsync` is the secret source.
- Expected cost is the $5/month Workers floor plus small Lambda usage; see [cost](cloudflare/cost.md).

## Ingestion

- One inbox maps to cloud `/`, persists across restarts, and is ingested recursively with its
  hierarchy. A local file is removed only after its checksum is verified and metadata committed;
  failures stay on disk and notify. `.DS_Store`, symlinks and non-regular files are skipped.
- Bytes upload directly to S3 by presigned PUT, never through the app server.
- Collisions use Finder-style suffixes (`name (2).ext`), directories included.
- Desktop and browser generate previews (images, animated images, video posters, PDF first pages);
  there is no server preview renderer. A preview failure never invalidates the original. Desktop
  blocks startup when its native tools are missing.

## Catalog rules

- Stable entry IDs and immutable S3 keys independent of logical paths; originals are never modified.
- Directories before files, each naturally sorted. A folder cover is the first previewable direct
  child. Search matches path substrings. Empty directories are explicit.
- Trash moves a whole subtree logically, restores together with collision naming, and purges after
  30 days.
- Upload finalization is idempotent; recovery never relies on ordered or exactly-once S3 events.

## Downloads

- ZIPs build asynchronously in Lambda from a validated server-side manifest (never browser-supplied
  object keys), keep Unicode names and empty directories, fail rather than omit files, and are
  reused for seven days while the snapshot is unchanged.
- Downloads use short-lived CloudFront URLs scoped to one object and filename.
