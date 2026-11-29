import { Effect, Schema } from "effect"
import { invalidInput } from "../errors"

// Mirrors PostgreSQL's deterministic ICU collation `und-u-kn-ks-level2`: numeric, case-insensitive,
// accent-sensitive, with remaining ties broken by UTF-8 bytes and then the UUID.
const collator = new Intl.Collator("und", { numeric: true, sensitivity: "accent" })

export interface Sortable {
  readonly id: string
  readonly kind: "file" | "directory"
  readonly name: string
}

export const kindRank = (kind: Sortable["kind"]): 0 | 1 => (kind === "directory" ? 0 : 1)

export function compareNames(left: string, right: string): number {
  return collator.compare(left, right) || Buffer.compare(Buffer.from(left), Buffer.from(right))
}

export function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function compareEntries(left: Sortable, right: Sortable): number {
  return (
    kindRank(left.kind) - kindRank(right.kind) ||
    compareNames(left.name, right.name) ||
    compareIds(left.id, right.id)
  )
}

/**
 * A key whose byte order is the natural order of names, so SQLite can sort and page folders with
 * an index: case- and accent-folded first, digits by significant length and value, then the
 * folded and original name as tie-breakers. The hex encoding gives JS and SQLite the same order.
 * Keep this independent of the OS ICU version so stored keys are reproducible.
 */
export function sortKey(name: string): string {
  const folded = name.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("en")
  let primary = ""
  for (const token of folded.match(/\d+|\p{L}+|[^\d\p{L}]/gu) ?? []) {
    if (/^\d/.test(token)) {
      const digits = token.replace(/^0+(?=\d)/, "")
      primary += String(digits.length).padStart(10, "0") + digits
    } else if (/^\p{L}/u.test(token)) primary += token
    else primary += `\u0002${token}`
  }
  // NUL cannot occur in an entry name, so it can terminate each sort level unambiguously.
  return Buffer.from(
    `${primary}\0${name.normalize("NFC").toLocaleLowerCase("en")}\0${name}`,
  ).toString("hex")
}

const CursorSchema = Schema.Tuple([Schema.Literals([0, 1]), Schema.String, Schema.String])

/** A position in a folder listing ordered by kind, then sort key, then id. */
export interface Cursor {
  readonly rank: 0 | 1
  readonly sortKey: string
  readonly id: string
}

// Preserve the existing wire cursor so an in-flight page survives a deployment or backfill.
export function encodeCursor(entry: Sortable): string {
  return Buffer.from(JSON.stringify([kindRank(entry.kind), entry.name, entry.id])).toString(
    "base64url",
  )
}

export const compareListingEntries = (
  left: Sortable & { readonly sortKey: string | null },
  right: Sortable & { readonly sortKey: string | null },
) =>
  kindRank(left.kind) - kindRank(right.kind) ||
  compareIds(left.sortKey ?? sortKey(left.name), right.sortKey ?? sortKey(right.name)) ||
  compareIds(left.id, right.id)

export const decodeCursor = (cursor: string) =>
  Effect.try({
    try: () => JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown,
    catch: () => invalidInput("Invalid page cursor"),
  }).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(CursorSchema)(value).pipe(
        Effect.mapError(() => invalidInput("Invalid page cursor")),
      ),
    ),
    Effect.map(([rank, name, id]): Cursor => ({ rank, sortKey: sortKey(name), id })),
  )
