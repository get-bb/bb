import { defineConfig } from "vite";

// The platform serves this app's files from /apps/hello/.
export default defineConfig({ base: "/apps/hello/", build: { outDir: "dist", emptyOutDir: true } });
