import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // As the platform's (platform/vitest.config.ts): only there to end a test that hangs.
    testTimeout: 300_000,
    hookTimeout: 180_000,
  },
});
