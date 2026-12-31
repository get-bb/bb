import { copyFile, mkdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const outDir = path.join(pluginRoot, "dist");
const installed = (name) =>
  realpath(path.join(pluginRoot, "node_modules", name));
const codemodeRoot = await installed("@earendil-works/pi-codemode");
const fromCodemode = createRequire(path.join(codemodeRoot, "package.json"));
const fromBuildTools = createRequire(
  path.join(await installed("@bb/plugin-build"), "package.json"),
);
const esbuild = fromBuildTools("esbuild");

await mkdir(outDir, { recursive: true });
await esbuild.build({
  entryPoints: [path.join(codemodeRoot, "dist/runtime/worker.js")],
  outfile: path.join(outDir, "codemode-worker.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  minify: true,
  legalComments: "none",
});
await esbuild.build({
  entryPoints: [path.join(pluginRoot, "src/picture-worker.ts")],
  outfile: path.join(outDir, "picture-worker.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  minify: true,
  legalComments: "none",
  banner: {
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      "const require = __createRequire(import.meta.url);",
    ].join("\n"),
  },
});
await copyFile(
  fromCodemode.resolve("quickjs-wasi/quickjs.wasm"),
  path.join(outDir, "quickjs.wasm"),
);
