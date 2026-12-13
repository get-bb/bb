// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Metafile, type Plugin } from "esbuild";
import { afterAll, expect, it } from "vitest";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outdir = mkdtempSync(join(tmpdir(), "composer-startup-"));
const MARKDOWN_PARSER =
  /^(?:@bb\/markdown|micromark|mdast|remark|unified|unist|vfile)(?:[-/]|$)/u;

afterAll(() => rmSync(outdir, { recursive: true, force: true }));

const bundleOnlyTheSdkRoot: Plugin = {
  name: "bundle-only-the-sdk-root",
  setup(context) {
    context.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path === "@get-bb/plugin-sdk" || args.path.startsWith("@/")
        ? undefined
        : { path: args.path, external: true },
    );
  },
};

function staticallyLoadedOutputs(metafile: Metafile): string[] {
  const outputs = metafile.outputs;
  const entry = Object.keys(outputs).find((path) =>
    outputs[path]?.entryPoint?.endsWith("app.tsx"),
  );
  const loaded = new Set<string>();
  const queue = entry === undefined ? [] : [entry];
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    if (loaded.has(path)) continue;
    loaded.add(path);
    for (const imported of outputs[path]?.imports ?? []) {
      if (!imported.external && imported.kind === "import-statement")
        queue.push(imported.path);
    }
  }
  return [...loaded];
}

function parserImports(metafile: Metafile, paths: readonly string[]) {
  return paths.flatMap((path) =>
    (metafile.outputs[path]?.imports ?? []).flatMap((imported) =>
      imported.external && MARKDOWN_PARSER.test(imported.path)
        ? [imported.path]
        : [],
    ),
  );
}

it("keeps the Markdown parser out of the chunks the composer loads at startup", async () => {
  const { metafile } = await build({
    absWorkingDir: pluginRoot,
    entryPoints: ["app.tsx"],
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    loader: { ".css": "empty" },
    logLevel: "silent",
    metafile: true,
    outdir,
    plugins: [bundleOnlyTheSdkRoot],
    write: false,
  });

  const startup = staticallyLoadedOutputs(metafile);
  const lazy = Object.keys(metafile.outputs).filter(
    (path) => !startup.includes(path),
  );
  expect(startup.length).toBeGreaterThan(0);
  expect(parserImports(metafile, startup)).toEqual([]);
  expect(parserImports(metafile, lazy)).not.toEqual([]);
}, 60_000);
