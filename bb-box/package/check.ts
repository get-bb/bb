/**
 * `pnpm check:package`, after `pnpm build`: packs `package/dist` with npm, installs the tarball
 * with npm in an empty folder outside the repository (so nothing resolves from the workspace),
 * and runs against that install, started with its one command:
 *
 * package/test: the command's own refusals, and stopping and starting again; and the two-person
 * scenario on Do Code, the app the package holds, in each engine the run uses (`BB_BOX_ENGINES`,
 * all three when unset; scenario.test.ts), which must have run and passed once in each, by name.
 *
 * Ports: thirty, from 60 above `BB_BOX_TEST_PORT` (so 20960 to 20989 by default), just past
 * the sixty `pnpm check` takes from the same variable.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { engines } from "../platform/test/browsers.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const { name } = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
/** The scenario's test (scenario.test.ts), by its name. */
const scenario =
  "Ada invites Bea; a thread in Do Code reaches each of them live";
const started = Date.now();
const seconds = (from: number) =>
  `${((Date.now() - from) / 1000).toFixed(1)} s`;

const work = mkdtempSync(join(tmpdir(), "bb-box-package-"));
let failed = false;
try {
  const packed = execFileSync(
    "npm",
    ["pack", "--pack-destination", work, "--silent"],
    {
      cwd: join(here, "dist"),
      encoding: "utf8",
    },
  ).trim();
  const tarball = join(work, packed);
  const install = join(work, "install");
  const installing = Date.now();
  execFileSync("mkdir", [install]);
  execFileSync(
    "npm",
    ["install", "--no-audit", "--no-fund", "--silent", tarball],
    {
      cwd: install,
      stdio: "inherit",
    },
  );
  console.log(
    `packed ${packed} (${(statSync(tarball).size / 1024).toFixed(0)} KB), ` +
      `installed in ${install} in ${seconds(installing)}`,
  );

  const env = {
    ...process.env,
    BB_BOX_PACKAGE_DIR: install,
    BB_BOX_TEST_PORT: String(
      Number(process.env["BB_BOX_TEST_PORT"] ?? 20900) + 60,
    ),
  };
  const vitest = (cwd: string, args: string[]) => {
    const from = Date.now();
    const result = spawnSync("pnpm", ["exec", "vitest", "run", ...args], {
      cwd,
      env,
      stdio: "inherit",
    });
    console.log(`${cwd.slice(root.length + 1)}: ${seconds(from)}`);
    if (result.status !== 0) failed = true;
  };
  // The scenario must have run and passed once in each engine the run uses, by name, not been
  // filtered away (by a renamed test, say).
  const report = join(work, "scenario.json");
  vitest(here, [
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${report}`,
  ]);
  const results: Array<{ fullName: string; status: string }> = JSON.parse(
    readFileSync(report, "utf8"),
  ).testResults.flatMap(
    (file: { assertionResults: unknown[] }) => file.assertionResults,
  );
  const passed = results
    .filter((test) => test.status === "passed")
    .map((test) => test.fullName);
  const passedIn = engines.filter((engine) =>
    passed.includes(`${engine} ${scenario}`),
  );
  console.log(`the scenario passed in: ${passedIn.join(", ") || "none"}`);
  if (passedIn.length !== engines.length) {
    console.log(
      `the scenario did not pass in: ${engines.filter((e) => !passedIn.includes(e)).join(", ")}`,
    );
    failed = true;
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(
  `${name}: check:package ${failed ? "FAILED" : "passed"} in ${seconds(started)}`,
);
process.exit(failed ? 1 : 0);
