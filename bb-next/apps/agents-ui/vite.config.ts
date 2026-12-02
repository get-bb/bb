import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "/apps/agents-ui/",
  plugins: [react()],
  test: { testTimeout: 90_000, hookTimeout: 45_000 },
});
