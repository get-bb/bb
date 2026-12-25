import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { buildPluginHost } from "./build-plugin-host.js";
import * as imports from "./source-imports.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

vi.mock("node:fs/promises", { spy: true });

it("shares package probes across host inputs without analyzing imported names", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "host-imports-")));
  try {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "bb-plugin-host-imports",
        version: "1.0.0",
        engines: { bb: ">=0.0" },
        bb: {
          name: "Host imports",
          description: "Exercises parallel host loads.",
          branding: { icon: "Cpu" },
          server: "./server.ts",
          host: "./host.ts",
        },
      }),
    );
    await writeFile(join(root, "server.ts"), "export default {}");
    const entries = [];
    for (const subdir of ["left", "right"]) {
      await mkdir(join(root, "shared", subdir), { recursive: true });
      for (const name of ["a", "b", "c"]) {
        const path = `shared/${subdir}/${name}.ts`;
        await writeFile(join(root, path), "export default 1;");
        entries.push(`import "./${path}";`);
      }
    }
    await writeFile(join(root, "host.ts"), entries.join("\n"));
    const tools = await resolvePluginBuildToolchain(join(root, ".toolchain"));
    const fullAnalysis = vi.spyOn(imports, "sourceImports");
    await buildPluginHost(root, "0.9.0-test", tools);

    const reads = vi.mocked(readFile).mock.calls.map(([path]) => path);
    for (const path of ["shared", "shared/left", "shared/right"]) {
      const manifest = join(root, path, "package.json");
      expect.soft(reads.filter((file) => file === manifest)).toHaveLength(1);
    }
    expect(fullAnalysis).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
});

it("preserves specifiers across trivia, escaped strings and identifier boundaries", () => {
  const source = [
    'import\uFEFF"side"; export { a } from\u00a0"mod";',
    'import type { X } from /* skip */ "@bb/private";',
    'require /* skip */ ( // skip\n "foo\\\\bar" );',
    'import(\u2028"dyn\\"amic");',
    'import `require("ignored")` "after"; // import "no"',
    'import\x01"no"; $import("no"); require2("no"); _from "no";',
    '/* from "no" */ import "end',
  ].join("\n");
  const expected = imports
    .sourceImports(source)
    .map((entry) => entry.specifier);
  expect(expected).toEqual([
    "side",
    "mod",
    "@bb/private",
    "foo\\bar",
    'dyn"amic',
    "after",
    "end",
  ]);
  expect(imports.sourceImportSpecifiers(source)).toEqual(expected);
});
