import { preloadInter } from "@bb-box/ui/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), preloadInter()],
  // Astryx (the component library) makes the shell's one chunk about 830 kB, 270 kB compressed.
  build: {
    license: { fileName: "third-party-licenses.md" },
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1000,
  },
});
