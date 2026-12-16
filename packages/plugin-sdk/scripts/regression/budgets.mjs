import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { inventory } from "../api-parity.mjs";
import {
  mixedCoverage,
  serviceCoverage,
  serviceEntries,
  migrationReport,
} from "../service-coverage.mjs";
import {
  checkAdoptionAssignments,
  compareCoverage,
  compareEntries,
  compareSurface,
} from "./limits.mjs";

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
const current = serviceEntries(root);
issues.push(
  ...checkAdoptionAssignments(
    read(join(import.meta.dirname, "adoption.json")),
    current,
  ),
);
const services = serviceCoverage(rows);
const mixed = mixedCoverage(current);
issues.push(...services.issues, ...mixed.issues);
const total = (status) =>
  services.paths.filter((row) => row.status === status).length;
console.log(
  "Service coverage: " +
    total("implemented") +
    " implemented, " +
    total("partial") +
    " partial, " +
    total("open") +
    " open; " +
    mixed.mixed.length +
    " mixed entries",
);
const decisions = "packages/plugin-sdk/scripts/parity-decisions.json";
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
      [
        "archive",
        "-o",
        tar,
        sha,
        "plugins",
        "package.json",
        migrationReport,
        decisions,
      ],
      { cwd: root },
    );
    execFileSync("tar", ["-xf", tar, "-C", temp]);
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
        adopted.filter((entry) => entry.usesLegacy).length +
        " with legacy",
    );
    issues.push(
      ...compareCoverage(read(join(temp, decisions)), rows),
      ...compareEntries(serviceEntries(temp), current),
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
