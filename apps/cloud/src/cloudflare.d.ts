declare module "cloudflare:workers" {
  export const env: { DB: import("@cloudsync/db").D1Database }
  export function waitUntil(promise: Promise<unknown>): void
}
