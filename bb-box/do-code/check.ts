/**
 * Do Code's own check, run from bb-box/ as `pnpm check:do-code`: builds the daemon, type-checks
 * every carried package, and runs their tests, several packages at a time.
 *
 * The daemon is built first and alone: the build writes `packages/server/src/
 * daemon-bundle.generated.ts`, which the server's types and tests read. Then every package's
 * types at once (`tsc` with `noEmit`: nothing written). Then the tests, at most `AT_ONCE`
 * packages at a time, the longest first. What one step prints is held and printed whole when it
 * ends, under its line saying how it went, so that steps running side by side do not interleave.
 * A step that fails stops new ones from starting; those running are let finish, and the check
 * exits with the first failure's code.
 *
 * What the test steps could share, and how they are kept apart: ports (every test listens on
 * port 0, except `apps/server`'s previews and panels tests, on 20391 and 20392, both in one
 * package and so never two at once); the system's temporary folder (each test makes its own
 * folder there); and HOME, which each step is given empty and its own. A machine that is "this
 * computer" looks for worktrees under `$HOME/worktrees/*` (plugins/git/shell.ts, `surveyScript`),
 * and on a person's own computer that is their work, which a test must not read or touch. That
 * HOME has a git config that only names who commits, and the Chromium the previews test uses is
 * looked up in the real HOME first.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
/** How many packages' tests run at once. */
const AT_ONCE = 4;
/** The packages, their tests' longest first (about 55, 48 and 29 s; the rest under 10). */
const packages = [
  "packages/server",
  "apps/server",
  "plugins",
  "packages/computers",
  "packages/sandbox",
  "packages/runtime",
  "apps/daemon",
  "packages/plugin",
  "packages/protocol",
].filter((dir) => existsSync(join(here, dir, "package.json")));

const chromium = (() => {
  const cache = join(homedir(), ".cache", "ms-playwright");
  const found = (existsSync(cache) ? readdirSync(cache) : [])
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort()
    .flatMap((name) =>
      ["chrome-linux64", "chrome-linux"].map((dir) => join(cache, name, dir, "chrome")),
    )
    .filter((path) => existsSync(path));
  return process.env["PLAYWRIGHT_CHROMIUM_PATH"] ?? found.at(-1);
})();

const said = (what: string, status: number | null, started: number) =>
  console.log(
    `[check:do-code] ${what}: ${status === 0 ? "passed" : "FAILED"} in ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );

type Step = { what: string; dir: string; script: string; env?: NodeJS.ProcessEnv };

/** One step, its output held until it ends. Resolves to its exit code. */
const runStep = (step: Step): Promise<number> =>
  new Promise((resolve) => {
    const started = Date.now();
    const out: Buffer[] = [];
    const child = spawn("pnpm", ["run", step.script], {
      cwd: join(here, step.dir),
      env: { ...(step.env ?? process.env), ...(process.stdout.isTTY ? { FORCE_COLOR: "1" } : {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => out.push(chunk));
    const done = (status: number) => {
      process.stdout.write(Buffer.concat(out));
      said(step.what, status, started);
      resolve(status);
    };
    child.on("error", (error) => {
      out.push(Buffer.from(`${error.message}\n`));
      done(1);
    });
    child.on("close", (code) => done(code ?? 1));
  });

/** Runs the steps, at most `atOnce` at a time; the first failure's code, or 0. */
async function runSteps(steps: Step[], atOnce: number): Promise<number> {
  let next = 0;
  let failed = 0;
  const worker = async () => {
    while (failed === 0 && next < steps.length) {
      const status = await runStep(steps[next++]!);
      if (status !== 0 && failed === 0) failed = status;
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, steps.length) }, worker));
  return failed;
}

const homes: string[] = [];
const ownHome = () => {
  const home = mkdtempSync(join(tmpdir(), "do-code-check-home-"));
  homes.push(home);
  writeFileSync(
    join(home, ".gitconfig"),
    "[user]\n\tname = Do Code test\n\temail = test@do-code.invalid\n",
  );
  return home;
};

let status = 0;
try {
  const started = Date.now();
  const build = spawnSync("pnpm", ["run", "build"], {
    cwd: join(here, "apps/daemon"),
    stdio: "inherit",
  });
  said("daemon build", build.status, started);
  status = build.status ?? 1;
  if (status === 0) {
    const types = packages.map((dir) => ({ what: `${dir} types`, dir, script: "typecheck" }));
    status = await runSteps(types, types.length);
  }
  if (status === 0) {
    const tests = packages.map((dir) => ({
      what: `${dir} tests`,
      dir,
      script: "test",
      env: {
        ...process.env,
        HOME: ownHome(),
        ...(chromium === undefined ? {} : { PLAYWRIGHT_CHROMIUM_PATH: chromium }),
      },
    }));
    status = await runSteps(tests, AT_ONCE);
  }
} finally {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
}
process.exit(status);
