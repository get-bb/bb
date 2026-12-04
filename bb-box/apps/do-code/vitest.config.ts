import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The remote gate gives this suite its own platform blocks. Bound simultaneous
    // processes so isolation doesn't turn into desktop memory pressure.
    ...(process.env.BBX_DOCODE_APP_PORT
      ? {
          env: { BB_BOX_TEST_PORT: process.env.BBX_DOCODE_APP_PORT },
          maxWorkers: 3,
        }
      : {}),
    include: ["test/**/*.test.ts"],
    // As the platform's (platform/vitest.config.ts): only there to end a test that hangs, and
    // long enough for a start to wait for a block of ports the platform's tests hold.
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
