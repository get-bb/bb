import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { conditions: ["source", "development"] },
  test: {
    globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"],
    silent: "passed-only",
    name: "bb-plugin-bb--prompt-history",
    include: ["**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
