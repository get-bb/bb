import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The mockups, served as one page: `pnpm dev`, then a screen by its hash (README.md).
export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 20870, strictPort: true },
});
