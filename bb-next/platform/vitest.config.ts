import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Platforms take ports in eight blocks (test/platform.ts): more files at once than that
    // only wait for each other's ports, and a start can run out of time. One block is left
    // over for a file that holds two for a moment (open.test.ts starts a second platform).
    maxWorkers: 7,
  },
});
