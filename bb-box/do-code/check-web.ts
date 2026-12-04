/**
 * The web app's own check, run from bb-box/ as `pnpm check:do-code-web`: type-checks
 * packages/client, packages/shared and apps/web, runs their unit and component tests (the web
 * app's in Node and in headless Chromium), and then the frame tests (apps/web/test/frame): the
 * app built for `/apps/do-code/` and opened from a real platform's shell in Chromium (all three engines with `check:do-code-web:all`), alone (inbox.test.ts, its platform on 20290 unless `DO_CODE_FRAME_PORT` says otherwise)
 * and on its real backend, `apps/do-code` with the echo model (join.test.ts, on 20292 unless
 * `DO_CODE_JOIN_PORT` does).
 */
import { spawn } from "node:child_process";
import { join } from "node:path";

if (process.argv.includes("--all-engines"))
  process.env.BB_BOX_ENGINES = "chromium,firefox,webkit";

const here = import.meta.dirname;
const packages = ["packages/client", "packages/shared", "apps/web"];

const run = async (what: string, args: string[], cwd: string) => {
  const started = Date.now();
  const child = spawn("pnpm", args, { cwd, stdio: "inherit" });
  const status = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `[check:do-code-web] ${what}: ${status === 0 ? "passed" : "FAILED"} in ${seconds} s`,
  );
  return status;
};

for (const dir of packages) {
  const status = await run(
    `${dir} types`,
    ["run", "typecheck"],
    join(here, dir),
  );
  if (status !== 0) process.exit(status);
}
for (const dir of packages.slice(0, -1)) {
  const status = await run(`${dir} tests`, ["run", "test"], join(here, dir));
  if (status !== 0) process.exit(status);
}
const web = join(here, "apps/web");
const built = process.argv.includes("--built");
const units = () => run("apps/web tests", ["run", "test"], web);
const frame = () =>
  run(
    "apps/web in the frame",
    built
      ? [
          "exec",
          "vp",
          "test",
          "run",
          "--config",
          "test/frame/vite.config.ts",
          ...(process.env.BBX_PAIRED_COPY === "1" ? ["--maxWorkers", "2"] : []),
        ]
      : ["run", "test:frame"],
    web,
  );
// The component runner and real frame use different ports and already-built artifacts.
// Only overlap them inside the paired (4 CPUs/copy) proof, where they were the long pole.
// Limit the extra frame workers to two per copy so both runs fit the same desktop.
if (
  built &&
  process.env.BBX_PAIRED_COPY === "1" &&
  process.env.BB_BOX_EXTENDED !== "1"
) {
  const results = await Promise.all([units(), frame()]);
  process.exitCode = results.find((code) => code !== 0) ?? 0;
} else {
  const first = await units();
  process.exitCode = first || (await frame());
}
