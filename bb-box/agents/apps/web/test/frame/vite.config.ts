// The frame tests' own run: Node. inbox.test.ts runs its engines one after another;
// join-chromium, join-firefox and join-webkit (join-suite.ts) run beside it and each other, each
// file in its own worker on its own ports. The time allowed is as the platform's
// (platform/vitest.config.ts): only there to end a test that hangs, and long enough for a start
// to wait for a block of ports other tests hold. A poll (`expect.poll`) waits as long as a
// `waitFor` does, 30 s: what it waits for is the page's answer to something pressed, which on a
// loaded machine (the gate's 4 CPUs for three browsers) came later than vitest's 1 s default.
import { defineConfig } from "vite-plus";
import "vite-plus/test/config";

import { engines } from "../../../../../platform/test/engines.ts";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: [
      "inbox.test.ts",
      ...(engines.length === 1 &&
      engines[0] === "chromium" &&
      process.env.BB_BOX_EXTENDED !== "1"
        ? ["blocking-*.test.ts"]
        : engines.map((engine) => `join-${engine}.test.ts`)),
    ],
    environment: "node",
    testTimeout: 180_000,
    hookTimeout: 180_000,
    expect: { poll: { timeout: 30_000 } },
  },
});
