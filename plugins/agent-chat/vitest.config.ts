import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    silent: "passed-only",
    testTimeout: 20_000,
    name: "bb-plugin-bb--agent-chat",
    include: ["*.test.tsx"],
    exclude: ["node_modules/**"],
  },
});
