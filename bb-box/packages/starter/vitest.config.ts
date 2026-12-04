import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // As the platform's (platform/vitest.config.ts): only there to end a test that hangs, and
    // it holds a start's wait for a block of ports, which other packages' tests decide.
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
