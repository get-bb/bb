import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import packageJson from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
await rm(path.join(root, "dist"), { recursive: true, force: true });
const entries = Object.values(packageJson.exports).map(({ source }) => source);
// Tests share the fake host with the SDK package, so they must not bundle it.
const forTests = entries.filter((file) => file.includes("testing"));
const shared = {
  absWorkingDir: root,
  bundle: true,
  format: "esm",
  legalComments: "none",
  outdir: "dist",
  outbase: "src",
  target: "es2022",
};
await build({
  ...shared,
  conditions: ["source"],
  entryPoints: entries.filter((file) => !forTests.includes(file)),
  external: ["react", "zod"],
  platform: "neutral",
  splitting: true,
});
await build({
  ...shared,
  entryPoints: forTests,
  packages: "external",
  platform: "node",
});
execFileSync(
  path.join(root, "node_modules/.bin/tsrs"),
  ["-p", "tsconfig.build.json"],
  { cwd: root, stdio: "inherit" },
);
