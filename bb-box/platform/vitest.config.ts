import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Time allowed is only there to end a test that hangs: it holds a start's wait for a block of
    // ports (test/platform.ts, `startWaitMs`), which other files decide, and the test's own work
    // many times over. No test passes or fails by how fast the machine is within it.
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // Platforms take ports in eight blocks (test/platform.ts): more files at once than that
    // only wait for each other's ports. One block is left over for a file that holds two for a
    // moment (open.test.ts and open-limits.test.ts start a second platform).
    maxWorkers: process.env.BBX_AGENTS_APP_PORT ? 4 : 7,
  },
});
