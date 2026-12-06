import { afterEach, beforeEach, expect, it, spyOn } from "bun:test"
import { Breadcrumb, DirectoryListing, Entry, Session } from "@cloudsync/domain"
import { Effect } from "effect"
import { AsyncResult, AtomRegistry } from "effect/reactivity"
import {
  clearKnownPaths,
  folderAtom,
  registry,
  resolvedPathAtom,
  seedArchive,
  visitPath,
} from "./state"

const originalFetch = globalThis.fetch
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
let testFetch = originalFetch
beforeEach(() => {
  // FetchHttpClient can retain its first fetch reference across registry resets.
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => testFetch(...args)) as typeof fetch
})
afterEach(() => {
  registry.reset()
  clearKnownPaths()
  testFetch = originalFetch
  globalThis.fetch = originalFetch
  if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation)
  else Reflect.deleteProperty(globalThis, "location")
})

const makeFile = (id: string, parentId: string | null, name: string) =>
  Entry.make({
    id,
    parentId,
    name,
    kind: "file",
    mimeType: "image/jpeg",
    size: 1024,
    updatedAt: "2026-01-01T00:00:00.000Z",
    previewKind: "image",
    previewStatus: "ready",
    isAnimated: false,
    thumbnailUrl: null,
    previewUrl: null,
    contentUrl: null,
    childCount: 0,
  })

it("consumes the server-rendered path and page once, then resumes listing from its cursor", async () => {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/files/Albums/Summer"),
  })
  const photo = makeFile("F1", "A", "beach.jpg")
  const listing = DirectoryListing.make({
    directory: null,
    breadcrumbs: [
      Breadcrumb.make({ id: null, name: "CloudSync" }),
      Breadcrumb.make({ id: "P", name: "Albums" }),
      Breadcrumb.make({ id: "A", name: "Summer" }),
    ],
    entries: [photo],
    nextCursor: "next",
  })
  const requests: Array<{ tag: string; parentId?: string | null; cursor?: string; path?: string }> =
    []
  const fakeFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request = JSON.parse(input instanceof Request ? await input.text() : String(init?.body))
    requests.push({
      tag: request.tag,
      parentId: request.payload?.parentId,
      cursor: request.payload?.cursor ?? undefined,
      path: request.payload?.path,
    })
    return Response.json([
      {
        _tag: "Exit",
        requestId: request.id,
        exit: { _tag: "Success", value: { ...listing, nextCursor: null } },
      },
    ])
  }
  testFetch = fakeFetch as typeof fetch
  seedArchive(registry, {
    session: Session.make({ email: "owner@localhost", expiresAt: "9999-12-31T00:00:00.000Z" }),
    path: "Albums/Summer",
    result: {
      folderId: "A",
      folderPath: "Albums/Summer",
      activeFile: null,
      listing,
    },
  })
  const pages = folderAtom("A")
  const settled = () =>
    Effect.runPromise(AtomRegistry.getResult(registry, pages, { suspendOnWaiting: true }))
  await visitPath("Albums/Summer")
  expect((await settled()).items[0]?.nextCursor).toBe("next")
  expect(requests).toEqual([])

  // Opening a visible file from that listing resolves from the local path index with zero RPCs.
  await visitPath("Albums/Summer/beach.jpg")
  const resolvedFile = registry.get(resolvedPathAtom("Albums/Summer/beach.jpg"))
  expect(AsyncResult.isSuccess(resolvedFile) && resolvedFile.value.file?.id).toBe("F1")
  expect(requests).toEqual([])

  registry.set(pages, undefined)
  expect((await settled()).items).toHaveLength(2)
  expect(requests).toEqual([
    { tag: "catalog.list", parentId: "A", cursor: "next", path: undefined },
  ])

  registry.refresh(pages)
  expect((await settled()).items[0]?.nextCursor).toBeNull()
  expect(requests).toEqual([
    { tag: "catalog.list", parentId: "A", cursor: "next", path: undefined },
    { tag: "catalog.list", parentId: "A", cursor: undefined, path: undefined },
  ])
})

it("resolves distinct paths in sequence, isolates folder state, and overlaps session validation", async () => {
  registry.reset()
  clearKnownPaths()
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const session = Promise.withResolvers<void>()
  const viewerStarted = Promise.withResolvers<void>()
  const listingStarted = Promise.withResolvers<boolean>()
  const listingReady = Promise.withResolvers<void>()
  const listRequests: (string | null)[] = []
  const resolveRequests: string[] = []
  const pathMap: Record<
    string,
    { folderId: string | null; folderPath: string; file: Entry | null }
  > = {
    Photos: { folderId: "A", folderPath: "Photos", file: null },
    Docs: { folderId: "B", folderPath: "Docs", file: null },
  }
  const fakeFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes("/auth/viewer")) {
      viewerStarted.resolve()
      return Response.json({ ok: true })
    }
    const request = JSON.parse(
      input instanceof Request ? await input.text() : String(init?.body),
    ) as {
      id: number
      tag: string
      payload: { parentId?: string | null; path?: string }
    }
    let value: unknown
    if (request.tag === "auth.session") {
      await session.promise
      value = { email: "owner@localhost", expiresAt: "9999-12-31T00:00:00.000Z" }
    } else if (request.tag === "catalog.resolvePath") {
      const path = request.payload.path ?? ""
      resolveRequests.push(path)
      value = pathMap[path]
    } else {
      const parentId = request.payload.parentId ?? null
      listRequests.push(parentId)
      listingStarted.resolve(true)
      if (parentId === "A") await listingReady.promise
      const name = parentId === "A" ? "Photos" : parentId === "B" ? "Docs" : "CloudSync"
      value = {
        directory: null,
        breadcrumbs:
          parentId === null
            ? [{ id: null, name: "CloudSync" }]
            : [
                { id: null, name: "CloudSync" },
                { id: parentId, name },
              ],
        entries: [],
        nextCursor: null,
      }
    }
    return Response.json([
      { _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value } },
    ])
  }
  testFetch = fakeFetch as typeof fetch
  const preparing = visitPath("Photos")
  let secondVisit: Promise<void> | undefined
  try {
    const overlaps = await Promise.race([
      Promise.all([listingStarted.promise, viewerStarted.promise]).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
    ])
    expect(overlaps).toBe(true)
    secondVisit = visitPath("Photos")
  } finally {
    session.resolve()
    listingReady.resolve()
    await preparing
    await secondVisit
  }
  expect(AsyncResult.isSuccess(registry.get(folderAtom("A")))).toBe(true)
  await visitPath("Photos")
  expect(listRequests).toEqual(["A"])
  await visitPath("Docs")
  expect(listRequests).toEqual(["A", "B"])
  expect(resolveRequests).toEqual(["Photos", "Docs"])
  const b = registry.get(folderAtom("B"))
  expect(AsyncResult.isSuccess(b) && b.value.items[0]?.breadcrumbs[1]?.id).toBe("B")
  await visitPath("Photos")
  expect(listRequests).toEqual(["A", "B"])
  const now = Date.now()
  const clock = spyOn(Date, "now").mockReturnValue(now + 6000)
  try {
    await visitPath("Photos")
    expect(listRequests).toEqual(["A", "B", "A"])
  } finally {
    clock.mockRestore()
  }
})
