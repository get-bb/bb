/**
 * Do Code's own check, run from bb-next/ as `pnpm check:do-code`: builds the daemon, type-checks
 * every carried package, and runs their tests one package at a time.
 *
 * The tests run with HOME set to an empty folder of their own: a machine that is "this computer"
 * looks for worktrees under `$HOME/worktrees/*` (plugins/git/shell.ts, `surveyScript`), and on a
 * person's own computer that is their work, which a test must not read or touch. Git is given a
 * name to commit with, since that HOME has no git config, and the Chromium the previews test uses
 * is looked up in the real HOME first.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dirname;
const packages = [
  "packages/protocol",
  "packages/plugin",
  "packages/runtime",
  "packages/sandbox",
  "packages/computers",
  "packages/isolate",
  "packages/server",
  "apps/daemon",
  "apps/server",
  "plugins",
].filter((dir) => existsSync(join(here, dir, "package.json")));

const chromium = (() => {
  const cache = join(homedir(), ".cache", "ms-playwright");
  const found = (existsSync(cache) ? readdirSync(cache) : [])
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort()
    .flatMap((name) => ["chrome-linux64", "chrome-linux"].map((dir) => join(cache, name, dir, "chrome")))
    .filter((path) => existsSync(path));
  return process.env["PLAYWRIGHT_CHROMIUM_PATH"] ?? found.at(-1);
})();

const run = (what: string, command: string, args: string[], cwd: string, env = process.env) => {
  const started = Date.now();
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`[check:do-code] ${what}: ${result.status === 0 ? "passed" : "FAILED"} in ${seconds} s`);
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const home = mkdtempSync(join(tmpdir(), "do-code-check-home-"));
try {
  run("daemon build", "pnpm", ["run", "build"], join(here, "apps/daemon"));
  for (const dir of packages) run(`${dir} types`, "pnpm", ["run", "check"], join(here, dir));
  const env = {
    ...process.env,
    HOME: home,
    GIT_AUTHOR_NAME: "Do Code test",
    GIT_AUTHOR_EMAIL: "test@do-code.invalid",
    GIT_COMMITTER_NAME: "Do Code test",
    GIT_COMMITTER_EMAIL: "test@do-code.invalid",
    ...(chromium === undefined ? {} : { PLAYWRIGHT_CHROMIUM_PATH: chromium }),
  };
  for (const dir of packages) run(`${dir} tests`, "pnpm", ["run", "test"], join(here, dir), env);
} finally {
  rmSync(home, { recursive: true, force: true });
}
