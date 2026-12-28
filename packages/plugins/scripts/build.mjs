import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";
import packageJson from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const external = Object.keys(packageJson.peerDependencies);
const entries = Object.values(packageJson.exports).map(({ source }) =>
  path.join(root, source),
);
await rm(path.join(root, "dist"), { recursive: true, force: true });
await build({
  absWorkingDir: root,
  bundle: true,
  entryPoints: entries,
  external,
  format: "esm",
  legalComments: "none",
  outdir: "dist",
  platform: "neutral",
  target: "es2022",
});
const types = await rollup({
  input: entries,
  external,
  plugins: [dts({ respectExternal: true })],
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
