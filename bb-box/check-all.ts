/** Run the requested suites against one clean build. GATE_LOG_DIR keeps a log per suite for
 * the remote runner; otherwise show the commands live. Always collect all child exit codes. */
import { spawn } from "node:child_process";
import { appendFileSync, openSync, closeSync } from "node:fs";
import { join } from "node:path";
const here = import.meta.dirname;
const out = process.env.GATE_LOG_DIR;
const run = async (name: string, command: string, args: string[]) => {
  const start = Date.now();
  const fd = out ? openSync(join(out, `${name}.log`), "w") : undefined;
  try {
    const proc = spawn(command, args, {
      cwd: here,
      stdio: ["ignore", fd ?? "inherit", fd ?? "inherit"],
    });
    const rc = await new Promise<number>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", (code) => resolve(code ?? 1));
    });
    const line = `${name}=${rc} ${((Date.now() - start) / 1000).toFixed(1)}s`;
    console.log(line);
    if (out) appendFileSync(join(out, "status"), line + "\n");
    return rc;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};
const commands: Record<string, [string, string[]]> = {
  check: ["pnpm", ["check:built"]],
  package: ["node", ["package/check.ts"]],
  docode: ["node", ["do-code/check.ts"]],
  web: ["node", ["do-code/check-web.ts", "--built"]],
};
const selected =
  process.argv.length > 2 ? process.argv.slice(2) : Object.keys(commands);
for (const name of selected)
  if (!Object.hasOwn(commands, name)) throw new Error(`Unknown suite: ${name}`);
if (await run("build", "pnpm", ["build"])) process.exit(1);
const results = await Promise.all(
  selected.map((name) => run(name, ...commands[name]!)),
);
process.exitCode = results.some((code) => code !== 0) ? 1 : 0;
