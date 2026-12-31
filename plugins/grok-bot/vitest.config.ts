import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    silent: "passed-only",
    testTimeout: 20_000,
    name: "bb-plugin-bb--grok-bot",
    include: ["*.test.{ts,tsx}", "src/**/*.test.ts"],
    exclude: ["node_modules/**"],
  },
});
