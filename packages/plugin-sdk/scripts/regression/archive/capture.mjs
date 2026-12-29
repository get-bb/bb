import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const version = "0.6.304";
const integrity =
  "sha512-VOcrRPEMj+hpgI+W1mfZ3TdUGGguAroN3SQ/xUySd3UWYYrBeyPyW5awi7+3rBsZ+ws28q2tbVyOoReHI7x04w==";
const dir = import.meta.dirname;
const temp = mkdtempSync(join(dir, ".capture-"));
try {
  execFileSync(
    "npm",
    ["pack", "--ignore-scripts", "--silent", "@get-bb/plugin-sdk@" + version],
    { cwd: temp },
  );
  const archive = readFileSync(
    join(temp, "get-bb-plugin-sdk-" + version + ".tgz"),
  );
  assert.equal(
    "sha512-" + createHash("sha512").update(archive).digest("base64"),
    integrity,
  );
  execFileSync("tar", ["-xzf", "-", "-C", temp], { input: archive });
  const sdk = join(temp, "package");
  const result = await build({
    entryPoints: [join(dir, "stable.mjs")],
    alias: {
      "@get-bb/plugin-sdk/app": join(sdk, "dist/app.js"),
      "@get-bb/plugin-sdk": join(sdk, "dist/index.js"),
    },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    write: false,
    minify: true,
    metafile: true,
    legalComments: "none",
  });
  const [output] = Object.values(result.metafile.outputs);
  assert.deepEqual(output.imports, []);
  writeFileSync(join(dir, version + ".bundle"), result.outputFiles[0].contents);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
