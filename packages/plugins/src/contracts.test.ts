import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import manifest from "../package.json" with { type: "json" };

type Files = Readonly<Record<string, string>>;
interface Kit {
  current(): Promise<Files>;
}
interface Contracts {
  plugins: Kit;
  releasedVersions(major: string, kit: Kit): Promise<string[]>;
  readArchive(version: string, kit: Kit): Promise<Files>;
  compareDeclarations(before: Files, after: Files, kit: Kit): Promise<string[]>;
  unexpected(version: string, problems: readonly string[], kit: Kit): string[];
}
const script = fileURLToPath(
  new URL("../../plugin/scripts/contracts.mjs", import.meta.url),
);
let contracts: Contracts;
let current: Files;

beforeAll(async () => {
  contracts = (await import(script)) as Contracts;
  current = await contracts.plugins.current();
}, 60_000);

async function change(entry: string, from: RegExp, to: string) {
  const file = `plugins/dist/${entry}.d.ts`;
  const text = current[file]!;
  expect(text).toMatch(from);
  return contracts.compareDeclarations(
    current,
    { ...current, [file]: text.replace(from, to) },
    contracts.plugins,
  );
}

describe(
  "the check that keeps the released services of bb's plugins working",
  { timeout: 60_000 },
  () => {
    it("keeps plugins written for every release of this major version working", async () => {
      const kit = contracts.plugins;
      const released = await contracts.releasedVersions(
        manifest.version.split(".")[0]!,
        kit,
      );
      expect(released).toContain(manifest.version);
      for (const version of released)
        expect({
          version,
          problems: contracts.unexpected(
            version,
            await contracts.compareDeclarations(
              await contracts.readArchive(version, kit),
              current,
              kit,
            ),
            kit,
          ),
        }).toEqual({ version, problems: [] });
    });

    it("rejects a removed method, and accepts a new one", async () => {
      expect(await change("tasks", /\bcreate: /, "add: ")).toEqual(
        expect.arrayContaining(["server.Tasks.create was removed"]),
      );
      expect(
        await change(
          "provider-retry",
          /readonly decision: _get_bb_plugin\.Method/,
          "readonly later: _get_bb_plugin.Method<{}>;\n readonly decision: _get_bb_plugin.Method",
        ),
      ).toEqual([]);
    });

    it("rejects a hook that listeners can no longer answer", async () => {
      expect(
        await change(
          "provider-usage",
          /resourceId: ([\w.]+)ZodString/,
          "resourceId: $1ZodNumber",
        ),
      ).toEqual([
        expect.stringMatching(
          /^ctx\.on\("bb--provider-usage\/read"\) no longer calls/,
        ),
      ]);
    });

    it("rejects a removed import", async () => {
      const manifestFile = "plugins/package.json";
      const { exports, ...rest } = JSON.parse(current[manifestFile]!) as {
        exports: Record<string, object>;
      };
      const { "./skills": _, ...left } = exports;
      expect(
        await contracts.compareDeclarations(
          current,
          {
            ...current,
            [manifestFile]: JSON.stringify({ ...rest, exports: left }),
          },
          contracts.plugins,
        ),
      ).toContain("@get-bb/plugins/skills was removed");
    });
  },
);
