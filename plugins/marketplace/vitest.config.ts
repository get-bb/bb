import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    setupFiles: ["./test/setup.tsx"],
    silent: "passed-only",
    name: "bb-plugin-bb--marketplace",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**"],
  },
});
