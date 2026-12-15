import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import packageJson from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
await rm(path.join(root, "dist"), { recursive: true, force: true });
await build({
  absWorkingDir: root,
  bundle: true,

  conditions: ["source"],
  entryPoints: Object.values(packageJson.exports).map(({ source }) => source),
  external: ["react", "zod"],
  format: "esm",
  legalComments: "none",
  outdir: "dist",
  outbase: "src",
  platform: "neutral",
  splitting: true,
  target: "es2022",
});
