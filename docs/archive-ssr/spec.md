# Archive server rendering

An authenticated visit to the archive root or a direct folder URL should return
the first page of folder cards in HTML. The browser should make those cards
interactive and resume pagination from the returned cursor. Hydration should
reuse the initial session and listing.

- Preserve Cloudflare Access, desktop sign-in, and signed media delivery.
- Verify authorization before reading private data. Keep authenticated HTML and
  its serialized data out of shared caches and scoped to the current request.
- Preserve sign-in and missing-folder error behavior.
- Keep navigation, search, recycling, and the Reader on their existing paths.
