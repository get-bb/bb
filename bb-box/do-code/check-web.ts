/**
 * The web app's own check, run from bb-box/ as `pnpm check:do-code-web`: type-checks
 * packages/client, packages/shared and apps/web, runs their unit and component tests (the web
 * app's in Node and in headless Chromium), and then the frame tests (apps/web/test/frame): the
 * app built for `/apps/do-code/` and opened from a real platform's shell in Chromium (all three engines with `check:do-code-web:all`), alone (inbox.test.ts, its platform on 20290 unless `DO_CODE_FRAME_PORT` says otherwise)
 * and on its real backend, `apps/do-code` with the echo model (join.test.ts, on 20292 unless
 * `DO_CODE_JOIN_PORT` does).
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

if (process.argv.includes("--all-engines")) process.env.BB_BOX_ENGINES = "chromium,firefox,webkit";

const here = import.meta.dirname;
const packages = ["packages/client", "packages/shared", "apps/web"];

const run = (what: string, args: string[], cwd: string) => {
  const started = Date.now();
  const result = spawnSync("pnpm", args, { cwd, stdio: "inherit" });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `[check:do-code-web] ${what}: ${result.status === 0 ? "passed" : "FAILED"} in ${seconds} s`,
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
};

for (const dir of packages) run(`${dir} types`, ["run", "typecheck"], join(here, dir));
for (const dir of packages) run(`${dir} tests`, ["run", "test"], join(here, dir));
run(
  "apps/web in the frame",
  process.argv.includes("--built")
    ? ["exec", "vp", "test", "run", "--config", "test/frame/vite.config.ts"]
    : ["run", "test:frame"],
  join(here, "apps/web"),
);
