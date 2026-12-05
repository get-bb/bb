import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The gallery of the pieces (gallery/main.tsx): `pnpm gallery`, and what the pieces' browser
// test builds.
export default defineConfig({
  root: "gallery",
  plugins: [react()],
  server: { host: "127.0.0.1" },
});
