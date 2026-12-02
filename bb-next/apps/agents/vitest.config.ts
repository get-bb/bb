import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // As the platform's (platform/vitest.config.ts): only there to end a test that hangs, and
    // long enough for a start to wait for a block of ports the platform's tests hold.
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
