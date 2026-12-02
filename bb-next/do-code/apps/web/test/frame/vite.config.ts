// The frame tests' own run (inbox.test.ts, join.test.ts): Node, one engine after another. The
// time allowed is as the platform's (platform/vitest.config.ts): only there to end a test that
// hangs, and long enough for a start to wait for a block of ports other tests hold.
import { defineConfig } from "vite-plus";
import "vite-plus/test/config";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["*.test.ts"],
    environment: "node",
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
