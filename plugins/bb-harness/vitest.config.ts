import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"],
    silent: "passed-only",
    testTimeout: 20_000,
    name: "bb-plugin-bb--harness",
    include: ["*.test.{ts,tsx}", "src/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
