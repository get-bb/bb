// The frame test's own run (inbox.test.ts): Node, one engine after another, with time for a
// platform to start and three browsers to load the app.
import { defineConfig } from "vite-plus";
import "vite-plus/test/config";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["*.test.ts"],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
