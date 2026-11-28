import { afterEach, beforeEach, expect, it, spyOn } from "bun:test"
import { Breadcrumb, DirectoryListing, Session } from "@cloudsync/domain"
import { Effect } from "effect"
import { AsyncResult, AtomRegistry } from "effect/unstable/reactivity"
import { folderAtom, registry, seedArchive, visit } from "./state"

const originalFetch = globalThis.fetch
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
let testFetch = originalFetch
beforeEach(() => {
  // FetchHttpClient can retain its first fetch reference across registry resets.
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => testFetch(...args)) as typeof fetch
})
afterEach(() => {
  registry.reset()
  testFetch = originalFetch
  globalThis.fetch = originalFetch
  if (originalLocation) Object.defineProperty(globalThis, "location", originalLocation)
  else Reflect.deleteProperty(globalThis, "location")
})

it("consumes the server-rendered page once and resumes listing from its cursor", async () => {
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const listing = DirectoryListing.make({
    directory: null,
    breadcrumbs: [Breadcrumb.make({ id: "A", name: "A" })],
    entries: [],
    nextCursor: "next",
  })
  const requests: Array<{ parentId: string; cursor?: string }> = []
  const fakeFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request = JSON.parse(input instanceof Request ? await input.text() : String(init?.body))
    expect(request.tag).toBe("catalog.list")
    requests.push({
      parentId: request.payload.parentId,
      cursor: request.payload.cursor ?? undefined,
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
    folderId: "A",
    listing,
  })
  const pages = folderAtom("A")
  const settled = () =>
    Effect.runPromise(AtomRegistry.getResult(registry, pages, { suspendOnWaiting: true }))
  await visit("A", false)
  expect((await settled()).items[0]?.nextCursor).toBe("next")
  expect(requests).toEqual([])

  registry.set(pages, undefined)
  expect((await settled()).items).toHaveLength(2)
  expect(requests).toEqual([{ parentId: "A", cursor: "next" }])

  registry.refresh(pages)
  expect((await settled()).items[0]?.nextCursor).toBeNull()
  expect(requests).toEqual([
    { parentId: "A", cursor: "next" },
    { parentId: "A", cursor: undefined },
  ])
})

it("prepares the destination and refreshes viewer cookies while session validation is pending", async () => {
  registry.reset()
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const session = Promise.withResolvers<void>()
  const viewerStarted = Promise.withResolvers<void>()
  const listingStarted = Promise.withResolvers<boolean>()
  const listingReady = Promise.withResolvers<void>()
  const requests: (string | null)[] = []
  const fakeFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes("/auth/viewer")) {
      viewerStarted.resolve()
      return Response.json({ ok: true })
    }
    const request = JSON.parse(
      input instanceof Request ? await input.text() : String(init?.body),
    ) as { id: number; tag: string; payload: { parentId: string | null } }
    let value: unknown
    if (request.tag === "auth.session") {
      await session.promise
      value = { email: "owner@localhost", expiresAt: "9999-12-31T00:00:00.000Z" }
    } else {
      requests.push(request.payload.parentId)
      listingStarted.resolve(true)
      if (request.payload.parentId === "A") await listingReady.promise
      value = {
        directory: null,
        breadcrumbs: [
          { id: request.payload.parentId, name: request.payload.parentId ?? "CloudSync" },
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
  const preparing = visit("A", false)
  let secondVisit: Promise<void> | undefined
  try {
    const overlaps = await Promise.race([
      Promise.all([listingStarted.promise, viewerStarted.promise]).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250)),
    ])
    expect(overlaps).toBe(true)
    secondVisit = visit("A", false)
  } finally {
    session.resolve()
    listingReady.resolve()
    await preparing
    await secondVisit
  }
  expect(AsyncResult.isSuccess(registry.get(folderAtom("A")))).toBe(true)
  await visit("A", false)
  expect(requests).toEqual(["A"])
  await visit("B", false)
  expect(requests).toEqual(["A", "B"])
  const b = registry.get(folderAtom("B"))
  expect(AsyncResult.isSuccess(b) && b.value.items[0]?.breadcrumbs[0]?.id).toBe("B")
  await visit("A", false)
  expect(requests).toEqual(["A", "B"])
  const now = Date.now()
  const clock = spyOn(Date, "now").mockReturnValue(now + 6000)
  try {
    await visit("A", false)
    expect(requests).toEqual(["A", "B", "A"])
  } finally {
    clock.mockRestore()
  }
})
