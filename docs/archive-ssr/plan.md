# Archive SSR implementation

1. Have the initial TanStack Start loader authenticate the request, call the
   catalog service directly, and issue the existing viewer cookies on the
   document response.
2. Render the archive with request-local state and hand the first page to the
   browser's existing folder stream. Keep cursor, refresh, and invalidation
   behavior in that stream.
3. Run a local Worker against disposable D1. Check raw HTML for root and nested
   listings, verify the browser makes no first-page RPC on hydration, then
   exercise pagination, navigation, authorization, and cache behavior.

The user approved initial archive SSR with Access retained. The route now
hydrates the existing folder stream from the server-rendered first page.

Validated against local Workers and D1. Raw HTML contained the correct cards for
the root and two different folders. Chrome recorded zero startup API calls,
loaded the next page by cursor, and refreshed after creating a folder. Missing
or invalid Access assertions returned sign-in HTML without private data.
The signed fixture returned three viewer cookies on the document response.
Build, types, lint, and repository tests passed. Production timing remains
unmeasured.

Keep this plan resumable by recording completed work, deviations, validation
results, remaining work, and blockers after each milestone.
