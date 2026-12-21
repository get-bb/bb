import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import assert from "node:assert/strict";

const inputs = [
  [
    "0.6.304",
    "stable",
    "sha512-VOcrRPEMj+hpgI+W1mfZ3TdUGGguAroN3SQ/xUySd3UWYYrBeyPyW5awi7+3rBsZ+ws28q2tbVyOoReHI7x04w==",
  ],
  ["0.6.312", "early", "1e532e52f21a6e0185631af080e179f07e8944c0"],
  ["0.6.318", "unified", "d99673a206a61312edecf5d3484bf5bd8e836d42"],
  ["0.6.320", "unified", "bbd65d344541edad2be13560dd8e62bcdbb5437f"],
  ["0.6.321", "resources", "8f2bde8a9962d30e5bedfe465046560fdfcc5887"],
  ["0.6.324", "direct", "944ae675b52e17bb333f96a9823b3ed50edf47ce"],
];
const dir = import.meta.dirname;
const root = resolve(dir, "../../../../..");
for (const [version, entry, ref] of inputs) {
  if (process.argv[2] && process.argv[2] !== version) continue;
  const temp = mkdtempSync(join(dir, ".capture-"));
  try {
    const stable = entry === "stable";
    let archive;
    if (stable) {
      execFileSync(
        "npm",
        [
          "pack",
          "--ignore-scripts",
          "--silent",
          "@get-bb/plugin-sdk@" + version,
        ],
        { cwd: temp },
      );
      archive = readFileSync(
        join(temp, "get-bb-plugin-sdk-" + version + ".tgz"),
      );
      assert.equal(
        "sha512-" + createHash("sha512").update(archive).digest("base64"),
        ref,
      );
    } else {
      archive = execFileSync(
        "git",
        [
          "archive",
          ref,
          "packages/plugin-sdk/src",
          "packages/plugin-sdk/package.json",
        ],
        { cwd: root, maxBuffer: 32 * 1024 * 1024 },
      );
    }
    execFileSync("tar", [stable ? "-xzf" : "-xf", "-", "-C", temp], {
      input: archive,
    });
    const sdk = join(temp, stable ? "package" : "packages/plugin-sdk");
    assert.equal(
      JSON.parse(readFileSync(join(sdk, "package.json"), "utf8")).version,
      version,
    );
    const result = await build({
      entryPoints: [join(dir, entry + ".mjs")],
      define: { OLD_BUILDERS: String(entry === "early") },
      alias: stable
        ? {
            "@get-bb/plugin-sdk/app": join(sdk, "dist/app.js"),
            "@get-bb/plugin-sdk": join(sdk, "dist/index.js"),
          }
        : {
            "archived-sdk/next": join(sdk, "src/next.ts"),
            "@get-bb/plugin-sdk": join(sdk, "src/index.ts"),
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
    writeFileSync(
      join(dir, version + ".bundle"),
      result.outputFiles[0].contents,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
