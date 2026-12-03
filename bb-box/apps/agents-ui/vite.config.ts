import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "/apps/agents-ui/",
  plugins: [react()],
  // As the platform's (platform/vitest.config.ts): only there to end a test that hangs, and long
  // enough for a start to wait for a block of ports the platform's tests hold.
  test: { testTimeout: 180_000, hookTimeout: 180_000 },
});
