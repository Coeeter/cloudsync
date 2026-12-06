import { cloudflare } from "@cloudflare/vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { tanstackStart } from "@tanstack/react-start/plugin/vite"
import viteReact from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const devRuntimeVars = [
  "PUBLIC_URL",
  "AWS_REGION",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "S3_BUCKET",
  "S3_ENDPOINT",
  "S3_PUBLIC_ENDPOINT",
  "S3_FORCE_PATH_STYLE",
  "CLOUDFRONT_URL",
  "CLOUDFRONT_COOKIE_DOMAIN",
  "CLOUDFRONT_KEY_PAIR_ID",
  "CLOUDFRONT_PRIVATE_KEY_BASE64",
  "ZIP_SERVICE_URL",
  "ZIP_SERVICE_SECRET",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
] as const

export default defineConfig(({ command }) => {
  // Forward Doppler/shell env vars into the local dev Worker without writing a .dev.vars file.
  // Never runs during `vite build`, so production artifacts never embed secrets.
  const devVars =
    command === "serve"
      ? Object.fromEntries(
          devRuntimeVars.flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])),
        )
      : undefined

  return {
    server: { allowedHosts: ["host.docker.internal"] },
    resolve: {
      tsconfigPaths: true,
      // tslib's CommonJS wrapper loses its exports when the SSR bundle converts it to ESM,
      // which breaks Radix's scroll lock during server rendering.
      alias: { tslib: "tslib/tslib.es6.mjs" },
    },
    plugins: [
      cloudflare({
        viteEnvironment: { name: "ssr" },
        ...(devVars && Object.keys(devVars).length > 0
          ? { config: (worker) => ({ vars: { ...worker.vars, ...devVars } }) }
          : {}),
      }),
      tanstackStart(),
      viteReact(),
      tailwindcss(),
    ],
  }
})
