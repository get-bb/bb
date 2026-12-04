import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shellJobs } from "../src/index.ts";
import { localSandbox } from "../src/testing.ts";
import { RUN_FROM_FD3, spawnShell } from "../src/node-shell.ts";
import { boundedArgv } from "../src/remote.ts";
import { concealedScript } from "../src/shell-fs.ts";

/** Runs `argv` and says what it printed and how it ended, with `stdin` as its input. */
function run(
  argv: string[],
  stdin = "",
): Promise<{ output: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1));
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ output, code }));
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}

/** A pattern no other process on the computer has in its arguments. */
const marker = () => `docode-self-kill-${crypto.randomUUID()}`;
/** A command that kills every process whose arguments hold its own text, then says it lived. */
const selfKill = (pattern = marker()) =>
  `pkill -f "${pattern}"; echo "survived $?"`;

/** Commands that `bash -c` and the ways here around it must run alike. */
const SAMPLES = [
  "echo out; echo err >&2; exit 3",
  'echo "$0" "$#" "[$1]"',
  "if",
  "echo a\nif",
  "return 4",
  "cat | tr a-z A-Z",
  "printf '%s\\n' \"it's\" 'héllo ✓' \"$((6 * 7))\"",
  "",
  "echo one\n\n\necho four; false",
  "set -u; echo $NOT_SET_ANYWHERE",
];

describe("a command's text is not in its shell's arguments", () => {
  it("is run by `concealedScript` exactly as `bash -c` runs it", async () => {
    for (const command of SAMPLES) {
      const plain = await run(["bash", "-c", command], "piped in\n");
      const concealed = await run(
        ["bash", "-c", concealedScript(command)],
        "piped in\n",
      );
      // A syntax error is reported as from `eval` where it was `-c`; nothing else differs.
      expect(concealed.output.replaceAll("eval:", "-c:"), command).toBe(
        plain.output,
      );
      expect(concealed.code, command).toBe(plain.code);
    }
  });

  it("is run from fd 3 exactly as `bash -c` runs it", async () => {
    for (const command of SAMPLES) {
      const plain = await run(["bash", "-c", command], "piped in\n");
      const fromFd = await new Promise<{ output: string; code: number | null }>(
        (resolve) => {
          const child = spawnShell("bash", command);
          let output = "";
          child.stdout!.on("data", (chunk) => (output += chunk));
          child.stderr!.on("data", (chunk) => (output += chunk));
          child.on("close", (code) => resolve({ output, code }));
          child.stdin!.on("error", () => {});
          child.stdin!.end("piped in\n");
        },
      );
      expect(fromFd.output.replaceAll("eval:", "-c:"), command).toBe(
        plain.output,
      );
      expect(fromFd.code, command).toBe(plain.code);
    }
    expect(RUN_FROM_FD3).not.toContain("pkill");
  });

  it("so `pkill -f` in a bounded command does not kill its own shell", async () => {
    // As it was: the shell running the command is killed by it, before it can say it lived.
    const pattern = marker();
    const before = await run(["bash", "-c", selfKill(pattern)]);
    // (Killed by the signal; a shell around it would say 143.)
    expect(before.code).toBe(null);
    expect(before.output).toBe("");

    const after = await run(boundedArgv(selfKill(), 10_000));
    expect(after).toEqual({ output: "survived 1\n", code: 0 });
    expect(boundedArgv(selfKill(pattern), 10_000).join(" ")).not.toContain(
      pattern,
    );
  });

  it("so `pkill -f` in a command on the local machine does not kill its own shell", async () => {
    const sandbox = localSandbox({
      home: mkdtempSync(join(tmpdir(), "docode-pkill-")),
    });
    expect(await sandbox.exec(selfKill())).toEqual({
      exitCode: 0,
      output: "survived 1\n",
      timedOut: false,
    });
  });

  it("so `pkill -f` in a job does not kill the job's shell", async () => {
    const sandbox = localSandbox({
      home: mkdtempSync(join(tmpdir(), "docode-pkill-")),
    });
    const jobs = shellJobs(sandbox, "agent");
    const command = `${selfKill()}\necho "it's héllo ✓"`;
    const done = await jobs.start(
      { id: "a", command, lifeMs: 60_000 },
      { waitMs: 10_000 },
    );
    expect(done).toMatchObject({
      state: "exited",
      exitCode: 0,
      output: "survived 1\nit's héllo ✓\n",
    });
    // What it ran is on record as it was given.
    const kept = await sandbox.fs.readFile(
      `${sandbox.home}/.do-code/jobs/agent/a/command`,
    );
    expect(new TextDecoder().decode(kept)).toBe(`${command}\n`);
  });
});

describe("a command in a directory that is not there", () => {
  it("says so, on the local machine", async () => {
    const sandbox = localSandbox({
      home: mkdtempSync(join(tmpdir(), "docode-cwd-")),
    });
    const gone = `${sandbox.home}/deleted-worktree`;
    expect(await sandbox.exec("echo hi", { cwd: gone })).toEqual({
      exitCode: 1,
      output: `The working directory ${gone} does not exist.\n`,
      timedOut: false,
    });
    await sandbox.fs.writeFile(`${sandbox.home}/file`, new Uint8Array());
    expect(
      (await sandbox.exec("echo hi", { cwd: `${sandbox.home}/file` })).output,
    ).toBe(`The working directory ${sandbox.home}/file is not a directory.\n`);
  });
});
