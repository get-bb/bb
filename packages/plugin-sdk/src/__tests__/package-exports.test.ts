import { access, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

interface PackageExport {
  source: string;
  types: string;
  import: string;
  default: string;
}

describe("packed plugin SDK exports", () => {
  it.each(["next", "next-app", "next-react", "next-system"])(
    "reuses root app contracts instead of flattening another copy into %s",
    async (name) => {
      const types = await readFile(
        new URL(
          `../../bundled-types/bb-plugin-sdk-${name}.d.ts`,
          import.meta.url,
        ),
        "utf8",
      );
      expect(types).not.toMatch(/interface PluginAppBuilder\b/);
      expect(types).toMatch(/from ['"]@get-bb\/plugin-sdk['"]/);
    },
  );

  it("maps every packed subpath to runtime JavaScript and portable declarations", async () => {
    const packageRoot = new URL("../../", import.meta.url);
    const packageJson = JSON.parse(
      await readFile(new URL("package.json", packageRoot), "utf8"),
    ) as {
      dependencies: Record<string, string>;
      files: string[];
      peerDependencies: Record<string, string>;
      private?: boolean;
      exports: Record<string, PackageExport>;
    };

    expect(packageJson.private).not.toBe(true);
    expect(packageJson.dependencies.zod).toBe("^4.6.7");
    expect(packageJson.peerDependencies.zod).toBeUndefined();
    expect(packageJson.files).toEqual(["bundled-types", "dist", "README.md"]);
    expect(Object.keys(packageJson.exports)).toEqual([
      ".",
      "./provider-bridge",
      "./provider-bridge/testing",
      "./provider-bridge/acp",
      "./provider-bridge/acp-next",
      "./environment-provider",
      "./machine-provider",
      "./next/system",
      "./next/app",
      "./next/react",
      "./next",
      "./app",
      "./host",
      "./internal/composer-customization-validation",
      "./internal/composer-draft-transforms",
      "./internal/plain-names",
      "./internal/composer-handle",
      "./internal/text",
      "./internal/composer-view",
      "./internal/thread-status",
      "./internal/mcp-elicitation",
      "./internal/thread-event-gate",
      "./internal/file-navigation-validation",
      "./internal/host-policy",
      "./internal/plugin-app-collector",
      "./testing",
      "./testing/app",
      "./testing/host",
      "./testing/vitest-global-setup",
      "./internal/graph-contract",
      "./internal/graph-runtime",
      "./internal/graph-server",
      "./internal/graph-types",
      "./internal/rpc-tags",
      "./internal/rpc-query-host",
      "./process",
    ]);

    for (const entry of Object.values(packageJson.exports)) {
      expect(entry.import).toMatch(/^\.\/dist\/.*\.js$/u);
      expect(entry.default).toBe(entry.import);
      expect(entry.types).toMatch(/^\.\/bundled-types\/.*\.d\.ts$/u);
      await expect(
        access(new URL(entry.types.slice(2), packageRoot)),
      ).resolves.toBeUndefined();
      expect(entry.source).toMatch(/^\.\/src\//u);
    }
  });
});
