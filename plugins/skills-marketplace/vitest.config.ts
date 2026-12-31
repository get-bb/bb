import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { conditions: ["source", "browser", "development"] },
  test: {
    globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"],
    silent: "passed-only",
    name: "bb-plugin-bb--skills-marketplace",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**"],
  },
});
