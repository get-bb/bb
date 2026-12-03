/**
 * `pnpm check:all`: the four suites from one build. The formatting, lint and type checks, then
 * `pnpm build` once; then `pnpm check`'s tests, `pnpm check:package`'s (it packs that build),
 * `pnpm check:do-code` and `pnpm check:do-code-web`, one after another, each run to its end so
 * that one failing does not hide another's. Each suite still runs alone as before.
 *
 * Built again inside: Do Code's daemon (by do-code/check.ts) and the platform and Do Code (by the
 * web app's `test:frame`), which those scripts do for themselves when run alone.
 *
 * Ports and engines as each suite takes them: `BB_BOX_TEST_PORT`, `BB_BOX_ENGINES`,
 * `DO_CODE_FRAME_PORT`, `DO_CODE_JOIN_PORT`.
 */
import { spawnSync } from "node:child_process";

const here = import.meta.dirname;
const started = Date.now();
const seconds = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)} s`;
const times: string[] = [];

const run = (what: string, command: string, args: string[]) => {
  const from = Date.now();
  const result = spawnSync(command, args, { cwd: here, stdio: "inherit" });
  const passed = result.status === 0;
  times.push(`${what}: ${passed ? "passed" : "FAILED"} in ${seconds(from)}`);
  console.log(`[check:all] ${times.at(-1)}`);
  return passed;
};

const report = (failed: boolean) => {
  console.log(`\n[check:all] ${failed ? "FAILED" : "passed"} in ${seconds(started)}`);
  for (const line of times) console.log(`  ${line}`);
  process.exit(failed ? 1 : 0);
};

// What every suite needs first: a failure here stops the rest.
for (const [what, script] of [
  ["format", "format:check"],
  ["lint", "lint"],
  ["types", "typecheck"],
  ["build", "build"],
] as const) {
  if (!run(what, "pnpm", ["run", script])) report(true);
}

const suites = [
  run("check (tests)", "pnpm", ["run", "test"]),
  run("check:package (without its build)", "node", ["package/check.ts"]),
  run("check:do-code", "node", ["do-code/check.ts"]),
  run("check:do-code-web", "node", ["do-code/check-web.ts"]),
];
report(suites.includes(false));
