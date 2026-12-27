import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { inventory } from "../api-parity.mjs";
import { compareCoverage, compareEntries, compareSurface } from "./limits.mjs";

const sdk = resolve(import.meta.dirname, "../..");
const root = resolve(sdk, "../..");
const {
  values: { base },
} = parseArgs({ options: { base: { type: "string" } } });
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const limits = read(join(import.meta.dirname, "budgets.json"));
const bytes = new Map();
for (const [entry, { import: file }] of Object.entries(
  read(join(sdk, "package.json")).exports,
)) {
  if (entry !== "./next" && !entry.startsWith("./next/")) continue;
  const data = readFileSync(join(sdk, file));
  console.log(
    entry +
      ": " +
      data.length +
      " bytes, " +
      gzipSync(data, { level: 9 }).length +
      " gzip",
  );
  if (Object.hasOwn(limits, entry)) {
    const runtime = await import("@get-bb/plugin-sdk" + entry.slice(1));
    assert.deepEqual(
      Object.keys(runtime).sort(),
      [...limits[entry].values].sort(),
      entry + " built runtime exports",
    );
  }
  bytes.set(entry, data.length);
}
const { issues, rows, preview } = inventory();
issues.push(...compareSurface(limits, bytes, preview));
const runtime = rows.filter(
  (row) => row.kind === "method" || row.kind === "property",
);
const count = (predicate) => runtime.filter(predicate).length;
console.log(
  rows.length +
    " stable declarations; " +
    runtime.length +
    " runtime paths: " +
    count((row) => row.availability === "available") +
    " available, " +
    count((row) => row.availability === "partial") +
    " partial, " +
    count((row) => row.implementation === "shared") +
    " shared, " +
    count((row) => row.tests.length > 0) +
    " test-linked",
);
const report = "scripts/plugin-sdk-migration-report.mjs";
const decisions = "packages/plugin-sdk/scripts/parity-decisions.json";
function entries(cwd) {
  return JSON.parse(
    execFileSync(process.execPath, [report, "--json"], {
      cwd,
      encoding: "utf8",
    }),
  ).entries;
}
if (base) {
  const sha = execFileSync(
    "git",
    ["rev-parse", "--verify", "--end-of-options", base + "^{commit}"],
    { cwd: root, encoding: "utf8" },
  ).trim();
  const temp = mkdtempSync(join(sdk, ".budget-"));
  try {
    const tar = join(temp, "base.tar");
    execFileSync(
      "git",
      ["archive", "-o", tar, sha, "plugins", "package.json", report, decisions],
      { cwd: root },
    );
    execFileSync("tar", ["-xf", tar, "-C", temp]);
    const current = entries(root);
    const adopted = current.filter(
      (entry) => entry.kind === "context-preview.1",
    );
    console.log(
      "Compared with " +
        sha +
        ": " +
        adopted.length +
        "/" +
        current.length +
        " Next entries, " +
        current.filter((entry) => entry.kind === "plugin.1").length +
        " on @get-bb/plugin, " +
        adopted.filter((entry) => entry.usesLegacy).length +
        " with legacy",
    );
    issues.push(
      ...compareCoverage(read(join(temp, decisions)), rows),
      ...compareEntries(entries(temp), current),
    );
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
} else {
  console.log(
    "No base specified: checking SDK inventory and runtime budgets only",
  );
}
if (issues.length)
  throw Error("SDK regression checks failed:\n" + issues.join("\n"));
