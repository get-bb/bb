import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import packageJson from "../package.json" with { type: "json" };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
await rm(path.join(root, "dist"), { recursive: true, force: true });
const entries = Object.values(packageJson.exports).map(({ source }) => source);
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
  external: ["react", "zod", "drizzle-orm"],
  platform: "neutral",
  splitting: true,
  plugins: [
    {
      name: "bb-runtime",
      setup({ onResolve }) {
        // bb serves the first two at run time, so an error class or a component is
        // the same one that bb uses. The others stay one copy next to V1's names.
        onResolve(
          {
            filter:
              /^@get-bb\/plugin-sdk(\/(app|host|process|provider-bridge.*))?$/,
          },
          ({ path }) => ({ path, external: true }),
        );
      },
    },
  ],
});
await build({
  ...shared,
  entryPoints: forTests,
  packages: "external",
  platform: "node",
});
const tsc = createRequire(import.meta.url).resolve("typescript/lib/tsc.js");
execFileSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: "inherit",
});
