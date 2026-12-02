// Builds the channels prototype (prototype-channels.html) as a static page: the app's own
// stylesheet and Astryx, with made-up data and no server. `vite build -c vite.prototype.config.ts`.
import * as NodeURL from "node:url"

import react from "@vitejs/plugin-react"
import { defineConfig } from "vite-plus"

import { tailwindPlugins } from "./vite/tailwind"

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  plugins: [react(), ...tailwindPlugins(false)],
  resolve: { alias: { "~": NodeURL.fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: "dist-prototype",
    emptyOutDir: true,
    rollupOptions: {
      input: NodeURL.fileURLToPath(new URL("./prototype-channels.html", import.meta.url)),
    },
  },
})
