import { preloadInter } from "@bb-box/ui/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The platform serves Machines' page from /apps/machines/.
export default defineConfig({
  base: "/apps/machines/",
  plugins: [react(), preloadInter()],
  build: {
    license: { fileName: "third-party-licenses.md" },
    outDir: "dist",
    emptyOutDir: true,
  },
});
