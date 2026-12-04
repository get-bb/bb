import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"],
    silent: "passed-only",
    name: "bb-plugin-provider-pi-durable",
    include: ["*.test.{ts,tsx}", "src/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
