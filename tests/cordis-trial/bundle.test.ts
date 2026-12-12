import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { expect, it } from "vitest";

async function bundle(contents: string) {
  const { outputFiles, metafile } = await build({
    stdin: { contents, resolveDir: process.cwd(), loader: "ts" },
    platform: "browser",
    format: "esm",
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
    external: ["react", "react/jsx-runtime"],
    jsx: "automatic",
  });
  const code = outputFiles[0]!.contents;
  const copies = Object.keys(metafile.inputs).filter((path) =>
    path.endsWith("/cordis/lib/index.js"),
  );
  return {
    copies: copies.length,
    raw: code.byteLength,
    gzip: gzipSync(code).length,
  };
}

it("keeps the private native authoring helpers independent of Cordis", async () => {
  const scope = await bundle(
    'export {components,events} from "./native-scope.ts";',
  );
  expect(scope.copies).toBe(0);
  console.log("Native scope, browser ESM bytes", JSON.stringify(scope));
});

it("does not bundle the framework into the panel and includes it once in a shared browser host", async () => {
  const plugin = 'export {settings,mountPanel} from "./panel.tsx";';
  const root = 'import {Context} from "cordis";export const app=new Context();';
  const [panel, host, together] = await Promise.all([
    bundle(plugin),
    bundle(root),
    bundle(root + plugin),
  ]);
  expect(panel.copies).toBe(0);
  expect(host.copies).toBe(1);
  expect(together.copies).toBe(1);
  console.log(
    "Cordis trial, browser ESM bytes",
    JSON.stringify({ panel, host, together }),
  );
});
