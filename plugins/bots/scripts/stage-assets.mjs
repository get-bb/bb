import { build } from "esbuild";
import { resolve } from "node:path";

await build({
  absWorkingDir: resolve(import.meta.dirname, ".."),
  entryPoints: ["src/memory-worker.ts"],
  outfile: "dist/memory-worker.js",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  minify: true,
});
