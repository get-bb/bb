import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";
import ts from "typescript";
import packageJson from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const external = [
  ...Object.keys(packageJson.peerDependencies),
  "@get-bb/plugin-sdk",
];
const entries = Object.values(packageJson.exports).map(({ source }) =>
  path.join(root, source),
);

/** Lets esbuild drop each top-level value that no published contract needs. */
function droppable(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  return source.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => [...declarationList.declarations])
    .reverse()
    .reduce((code, { initializer }) => {
      if (initializer === undefined || ts.isFunctionLike(initializer))
        return code;
      const [start, end] = [initializer.getStart(), initializer.end];
      return `${code.slice(0, start)}/* @__PURE__ */ (() => (${code.slice(start, end)}))()${code.slice(end)}`;
    }, text);
}

await rm(path.join(root, "dist"), { recursive: true, force: true });
await build({
  absWorkingDir: root,
  bundle: true,
  entryPoints: entries,
  format: "esm",
  legalComments: "none",
  outdir: "dist",
  platform: "neutral",
  plugins: [
    {
      name: "only-what-is-published",
      setup({ onLoad, onResolve }) {
        onResolve({ filter: /^[^.]/ }, ({ path }) =>
          external.includes(path)
            ? { path, external: true, sideEffects: false }
            : undefined,
        );
        onLoad({ filter: /\.ts$/ }, async ({ path: file }) => ({
          contents: droppable(file, await readFile(file, "utf8")),
          loader: "ts",
        }));
      },
    },
  ],
  target: "es2022",
});
const types = await rollup({
  input: entries,
  external,
  plugins: [
    dts({
      compilerOptions: { moduleResolution: ts.ModuleResolutionKind.Bundler },
      respectExternal: true,
    }),
  ],
  treeshake: { moduleSideEffects: false },
  onwarn(warning) {
    throw new Error(warning.message);
  },
});
await types.write({
  dir: path.join(root, "dist"),
  entryFileNames: "[name].d.ts",
  format: "es",
});
await types.close();
