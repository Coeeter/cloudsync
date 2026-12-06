import { describe, expect, it } from "bun:test"
import { Breadcrumb, Entry } from "@cloudsync/domain"
import {
  breadcrumbPath,
  entryPath,
  folderPathFromSearch,
  joinPath,
  normalizePath,
  parentPathOf,
  pathLookupKey,
} from "./paths"

describe("path utilities", () => {
  it("normalizes, joins, and derives parent paths", () => {
    expect(normalizePath("/Photos/2026/")).toBe("Photos/2026")
    expect(normalizePath("")).toBe("")
    expect(joinPath("", "Photos")).toBe("Photos")
    expect(joinPath("Photos/2026", "beach.jpg")).toBe("Photos/2026/beach.jpg")
    expect(parentPathOf("Photos/2026/beach.jpg")).toBe("Photos/2026")
    expect(parentPathOf("Photos")).toBe("")
    expect(pathLookupKey("Photos/Été")).toBe("photos/été")
  })

  it("derives paths from breadcrumbs and search results", () => {
    const crumbs = [
      Breadcrumb.make({ id: null, name: "CloudSync" }),
      Breadcrumb.make({ id: "1", name: "Photos" }),
      Breadcrumb.make({ id: "2", name: "2026" }),
    ]
    expect(breadcrumbPath(crumbs, 0)).toBe("")
    expect(breadcrumbPath(crumbs, 1)).toBe("Photos")
    expect(breadcrumbPath(crumbs, 2)).toBe("Photos/2026")
    expect(folderPathFromSearch("CloudSync")).toBe("")
    expect(folderPathFromSearch("CloudSync/Photos/2026")).toBe("Photos/2026")

    const file = Entry.make({
      id: "3",
      parentId: "2",
      name: "img.jpg",
      kind: "file",
      mimeType: "image/jpeg",
      size: 10,
      updatedAt: "2026-01-01T00:00:00.000Z",
      previewKind: "image",
      previewStatus: "ready",
      isAnimated: false,
      thumbnailUrl: null,
      previewUrl: null,
      contentUrl: null,
      childCount: 0,
    })
    expect(entryPath(file, "Photos/2026")).toBe("Photos/2026/img.jpg")
    expect(entryPath(file, "", "CloudSync/Trips/Japan")).toBe("Trips/Japan/img.jpg")
  })
})
