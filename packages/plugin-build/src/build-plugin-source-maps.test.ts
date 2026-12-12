import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { buildPluginHost } from "./build-plugin-host.js";
import { buildPluginServer } from "./build-plugin-server.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

it.each([
  ["server", buildPluginServer],
  ["host", buildPluginHost],
] as const)(
  "resolves %s map sources from the published artifact",
  async (kind, build) => {
    const root = await mkdtemp(
      join(await realpath(tmpdir()), "bb-plugin-source-map-"),
    );
    try {
      const src = join(root, "src");
      await mkdir(src);
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: "bb-plugin-map-fixture",
          version: "1.0.0",
          bb: {
            name: "Map fixture",
            description: "Checks source map resolution.",
            branding: { icon: "Cpu" },
            server: "./src/entry.ts",
            ...(kind === "host" ? { host: "./src/entry.ts" } : {}),
          },
        }),
      );
      const entry = join(src, "entry.ts");
      const helper = join(src, "helper.ts");
      await writeFile(
        entry,
        'import { value } from "./helper"; export default () => value();\n',
      );
      await writeFile(helper, 'export const value = () => "fixture";\n');

      const toolchain = await resolvePluginBuildToolchain(
        join(root, ".toolchain"),
      );
      const { mapPath } = await build(root, "0.0.0-test", toolchain);
      const map = JSON.parse(await readFile(mapPath, "utf8")) as {
        sources: string[];
      };

      expect(
        map.sources.map((source) => resolve(dirname(mapPath), source)).sort(),
      ).toEqual([entry, helper].sort());
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
