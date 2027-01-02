import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { constants, getPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createCommandStore,
  type CommandBounds,
  type CommandSnapshot,
  type CommandStore,
} from "./command-store.js";

const never = new AbortController().signal;
const NAP = `31.4159${String(process.pid).padStart(7, "0")}`;
let directory: string;
let clockOffset = 0;
let counter = 0;
let runners: ChildProcess[] = [];

function id(): string {
  counter += 1;
  return `command-${String(counter).padStart(4, "0")}`;
}

function store(
  bounds: Partial<CommandBounds> = {},
  runnerEnv: NodeJS.ProcessEnv = process.env,
): CommandStore {
  return createCommandStore({
    directory: join(directory, "commands"),
    bounds: { startGraceMs: 2_000, lostGraceMs: 500, ...bounds },
    nodePath: () => process.execPath,
    spawn: (command, args, options) => {
      const runner = spawn(command, args, { ...options, env: runnerEnv });
      runners.push(runner);
      return runner;
    },
    now: () => Date.now() + clockOffset,
  });
}

async function collect(
  commands: CommandStore,
  commandId: string,
  from = 0,
): Promise<{ output: string; chunks: string[]; last: CommandSnapshot }> {
  let offset = from;
  const chunks: string[] = [];
  for (;;) {
    const read = await commands.read(
      { id: commandId, offset, waitMs: 5_000 },
      never,
    );
    if (read.chunk.length > 0) {
      chunks.push(read.chunk);
    }
    offset = read.nextOffset;
    if (read.state !== "running") {
      return { output: chunks.join(""), chunks, last: read };
    }
  }
}

function start(
  commands: CommandStore,
  commandId: string,
  command: string,
  timeoutMs = 20_000,
  env: Record<string, string> = {},
): Promise<{ started: boolean }> {
  return commands.start({
    id: commandId,
    command,
    cwd: directory,
    env,
    timeoutMs,
  });
}

function napping(): boolean {
  return spawnSync("pgrep", ["-f", `sleep ${NAP}`]).status === 0;
}

describe.skipIf(process.platform === "win32")(
  "a command owned by its id on the machine",
  () => {
    beforeEach(async () => {
      clockOffset = 0;
      runners = [];
      directory = await mkdtemp(join(tmpdir(), "bb-command-store-"));
    });

    afterEach(async () => {
      spawnSync("pkill", ["-f", `sleep ${NAP}`]);
      await rm(directory, { recursive: true, force: true });
    });

    it("is started once however often it is asked for, and its output and exit code can be read again from any offset", async () => {
      const commands = store();
      const first = id();
      const marker = join(directory, "ran.txt");
      const command = `echo ran >> ${marker}; printf one; sleep 0.3; printf two; exit 3`;

      expect(await start(commands, first, command)).toEqual({ started: true });
      expect(await start(commands, first, command)).toEqual({ started: false });
      expect(await start(store(), first, command)).toEqual({ started: false });

      const whole = await collect(commands, first);
      expect(whole.output).toBe("onetwo");
      expect(whole.last).toMatchObject({
        state: "exited",
        exitCode: 3,
        startError: null,
        timedOut: false,
        truncated: false,
        killed: false,
        cwd: directory,
      });
      expect((await collect(store(), first)).output).toBe("onetwo");
      expect((await collect(commands, first, 3)).output).toBe("two");
      expect(await readFile(marker, "utf8")).toBe("ran\n");
      expect(
        await commands.read(
          { id: "never-started", offset: 0, waitMs: 0 },
          never,
        ),
      ).toMatchObject({ state: "unknown", chunk: "" });
    });

    const belowNormal = constants.priority.PRIORITY_BELOW_NORMAL;

    it("lowers CPU priority for the runner, shell and child, not the host", async () => {
      const parent = getPriority(0);
      const expected = Math.max(parent, belowNormal);
      const commands = store();
      const commandId = id();
      const probe = `
        const { getPriority } = require("node:os");
        const runner = Number(process.argv[1]);
        console.log(getPriority(runner), getPriority(process.ppid), getPriority(0));
      `;
      const command = `"${process.execPath}" -e '${probe}' "$PPID"; exit $?`;
      await start(commands, commandId, command);
      expect((await collect(commands, commandId)).output).toBe(
        `${expected} ${expected} ${expected}\n`,
      );
      expect(getPriority(0)).toBe(parent);
    });

    it.each([
      [belowNormal - 1, `0:${belowNormal}`],
      [belowNormal, "unchanged"],
      [belowNormal + 1, "unchanged"],
    ])(
      "only attempts to lower priority and tolerates denial (nice %i)",
      async (nice, expected) => {
        const preload = join(directory, "priority.cjs");
        const source = `
          const os = require("node:os");
          os.getPriority = () => ${nice};
          os.setPriority = (pid, value) => {
            process.env.ATTEMPT = pid + ":" + value;
            throw new Error("denied");
          };
        `;
        await writeFile(preload, source);
        const commands = store(
          {},
          {
            ...process.env,
            ATTEMPT: "unchanged",
            NODE_OPTIONS: `--require="${preload}"`,
          },
        );
        const commandId = id();
        await start(commands, commandId, 'echo "$ATTEMPT"');
        expect((await collect(commands, commandId)).output).toBe(
          `${expected}\n`,
        );
      },
    );

    it("runs the command with bash, as a script of any number of lines", async () => {
      const commands = store();
      const commandId = id();
      const command = [
        "set -o pipefail",
        "echo a{1,2}",
        "cat <<< here",
        "diff <(echo same) <(echo same) && echo alike",
        "word=a-b-c; echo ${word//-/+}",
        "cat <<EOF",
        "  kept as written",
        "EOF",
        "false | true",
        'echo "pipe $?"',
      ].join("\n");
      await start(commands, commandId, command);
      const read = await collect(commands, commandId);
      expect(read.output).toBe(
        "a1 a2\nhere\nalike\na+b+c\n  kept as written\npipe 1\n",
      );
      expect(read.last).toMatchObject({
        state: "exited",
        exitCode: 0,
        shell: "bash",
      });
    });

    it("falls back to sh where bash is not on the PATH, and records that it did", async () => {
      const empty = join(directory, "no-bash");
      await mkdir(empty);
      const commands = store({}, { ...process.env, PATH: empty });
      const commandId = id();
      await start(commands, commandId, "echo ran; exit 2");
      const read = await collect(commands, commandId);
      expect(read.output).toBe("ran\n");
      expect(read.last).toMatchObject({
        state: "exited",
        exitCode: 2,
        shell: "sh",
      });
    });

    it("keeps the command out of every process's arguments, so pkill -f and pgrep -f cannot match the shell that runs them", async () => {
      const commands = store();
      const commandId = id();
      const pattern = `own-shell-${NAP}`;
      const command = `pgrep -f '${pattern}'; echo "found $?"; pkill -f '${pattern}'; echo "killed $?"`;
      await start(commands, commandId, command);
      const read = await collect(commands, commandId);
      expect(read.output).toBe("found 1\nkilled 1\n");
      expect(read.last).toMatchObject({ state: "exited", exitCode: 0 });
      const record = commands.directoryOf(commandId);
      expect(await readFile(join(record, "command"), "utf8")).toBe(command);
      expect((await stat(join(record, "command"))).mode & 0o777).toBe(0o600);
      expect(await readFile(join(record, "meta.json"), "utf8")).not.toContain(
        pattern,
      );
    });

    it("gives the command the variables it was started with, over the machine's own", async () => {
      const commands = store({}, { ...process.env, BB_THREAD_ID: "thr_stale" });
      const commandId = id();
      await start(
        commands,
        commandId,
        'echo "$BB_THREAD_ID $BB_PROJECT_ID"',
        20_000,
        { BB_THREAD_ID: "thr_own", BB_PROJECT_ID: "proj_own" },
      );
      expect((await collect(commands, commandId)).output).toBe(
        "thr_own proj_own\n",
      );
    });

    it("ends when the shell ends, with all it wrote, though a process left in the background still holds its output", async () => {
      const commands = store();
      const commandId = id();
      await start(
        commands,
        commandId,
        `sleep ${NAP} & head -c 150000 /dev/zero | tr '\\0' x; exit 5`,
      );
      const startedAt = Date.now();
      const read = await collect(commands, commandId);
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      expect(read.output).toBe("x".repeat(150_000));
      expect(read.last).toMatchObject({
        state: "exited",
        exitCode: 5,
        timedOut: false,
        killed: false,
      });
      expect(napping()).toBe(true);
    });

    it("a time limit also stops a process the shell left behind that ignores being asked", async () => {
      const commands = store({ killGraceMs: 300 });
      const commandId = id();
      await start(
        commands,
        commandId,
        `(trap '' TERM; exec sleep ${NAP}) & echo begun; wait`,
        400,
      );
      const read = await collect(commands, commandId);
      expect(read.output).toBe("begun\n");
      expect(read.last).toMatchObject({ state: "exited", timedOut: true });
      expect(read.last.durationMs).toBeGreaterThanOrEqual(650);
      expect(napping()).toBe(false);
    });

    it("a read waits for output and returns as soon as some is there", async () => {
      const commands = store();
      const commandId = id();
      await start(commands, commandId, "sleep 0.6; echo late; sleep 5");
      const startedAt = Date.now();
      const read = await commands.read(
        { id: commandId, offset: 0, waitMs: 5_000 },
        never,
      );
      expect(read).toMatchObject({ state: "running", chunk: "late\n" });
      expect(Date.now() - startedAt).toBeLessThan(3_000);

      const waitedFrom = Date.now();
      const quiet = await commands.read(
        { id: commandId, offset: read.nextOffset, waitMs: 300 },
        never,
      );
      expect(quiet).toMatchObject({ state: "running", chunk: "" });
      expect(Date.now() - waitedFrom).toBeGreaterThanOrEqual(250);
      await commands.kill({ id: commandId });
      expect((await collect(commands, commandId)).last.killed).toBe(true);
    });

    it("never cuts a character in half between two reads", async () => {
      const commands = store({ readChunkBytes: 4 });
      const commandId = id();
      const textOut = "aé€😀b€€é";
      await start(commands, commandId, `printf '%s' '${textOut}'`);
      const read = await collect(commands, commandId);
      expect(read.output).toBe(textOut);
      expect(read.chunks.length).toBeGreaterThan(3);
      expect(read.chunks.join("")).not.toContain("\uFFFD");
    });

    it("keeps at most its output bound and says the output was cut", async () => {
      const commands = store({ maxOutputBytes: 10 });
      const commandId = id();
      await start(commands, commandId, "printf 0123456789abcdef; echo more");
      const read = await collect(commands, commandId);
      expect(read.output).toBe("0123456789");
      expect(read.last).toMatchObject({
        state: "exited",
        exitCode: 0,
        truncated: true,
      });
    });

    it("kill stops a running command by its id", async () => {
      const commands = store({ killPollMs: 50, killGraceMs: 300 });
      const commandId = id();
      await start(commands, commandId, `echo begun; sleep ${NAP}; echo ended`);
      await commands.read({ id: commandId, offset: 0, waitMs: 5_000 }, never);
      const startedAt = Date.now();
      expect(await commands.kill({ id: commandId })).toEqual({
        state: "running",
      });
      const read = await collect(commands, commandId);
      expect(Date.now() - startedAt).toBeLessThan(3_000);
      expect(read.output).toBe("begun\n");
      expect(read.last).toMatchObject({ state: "exited", killed: true });
      expect(await commands.kill({ id: commandId })).toEqual({
        state: "exited",
      });
      expect(napping()).toBe(false);
    });

    it("stops a command that runs past its time limit", async () => {
      const commands = store({ killGraceMs: 300 });
      const commandId = id();
      await start(commands, commandId, `echo begun; sleep ${NAP}`, 400);
      const read = await collect(commands, commandId);
      expect(read.last).toMatchObject({ state: "exited", timedOut: true });
      expect(read.output).toBe("begun\n");
    });

    it("a directory that does not exist is a start error", async () => {
      const commands = store();
      const commandId = id();
      await commands.start({
        id: commandId,
        command: "echo hi",
        cwd: join(directory, "missing"),
        env: {},
        timeoutMs: 5_000,
      });
      expect((await collect(commands, commandId)).last).toMatchObject({
        state: "exited",
        startError: `The directory ${join(directory, "missing")} does not exist`,
      });
    });

    it("a command whose runner is killed is lost: its output so far is still read, and it is never started again", async () => {
      const commands = store();
      const commandId = id();
      const command = `echo begun; sleep ${NAP}; echo ended`;
      await start(commands, commandId, command);
      const first = await commands.read(
        { id: commandId, offset: 0, waitMs: 5_000 },
        never,
      );
      expect(first.chunk).toBe("begun\n");
      expect(
        await readFile(join(commands.directoryOf(commandId), "pid"), "utf8"),
      ).toBe(String(runners.at(-1)?.pid));
      expect(runners.at(-1)?.kill("SIGKILL")).toBe(true);

      const again = await collect(store(), commandId);
      expect(again.output).toBe("begun\n");
      expect(again.last).toMatchObject({ state: "lost", exitCode: null });
      expect(await start(store(), commandId, command)).toEqual({
        started: false,
      });
    });

    it("an id that was claimed but never started is lost after a grace, not run later", async () => {
      const commands = store({ startGraceMs: 100 });
      const commandId = id();
      await mkdir(commands.directoryOf(commandId), { recursive: true });
      expect(
        await commands.read({ id: commandId, offset: 0, waitMs: 0 }, never),
      ).toMatchObject({ state: "running" });
      const read = await collect(commands, commandId);
      expect(read.last.state).toBe("lost");
      expect(await start(commands, commandId, "echo late")).toEqual({
        started: false,
      });
    });

    it("drops the output of finished commands past its count and age bounds, keeps how they ended for a while, then forgets them", async () => {
      const bounds = {
        keepFinished: 2,
        keepFinishedMs: 60_000,
        keepDroppedMs: 600_000,
        sweepEveryMs: 3_600_000,
      };
      const commands = store(bounds);
      const ids = [id(), id(), id(), id()];
      for (const [index, commandId] of ids.entries()) {
        await start(commands, commandId, `echo ${index}; exit ${index}`);
        await collect(commands, commandId);
      }
      const running = id();
      await start(commands, running, `echo begun; sleep ${NAP}`);
      await commands.read({ id: running, offset: 0, waitMs: 5_000 }, never);

      await commands.sweep();
      const states = async (): Promise<string[]> =>
        Promise.all(
          [...ids, running].map(
            async (commandId) =>
              (
                await commands.read(
                  { id: commandId, offset: 0, waitMs: 0 },
                  never,
                )
              ).state,
          ),
        );
      expect(await states()).toEqual([
        "dropped",
        "dropped",
        "running",
        "running",
        "running",
      ]);
      expect((await collect(commands, ids[3]!)).output).toBe("3\n");
      expect(
        await commands.read({ id: ids[1]!, offset: 0, waitMs: 0 }, never),
      ).toMatchObject({ state: "dropped", chunk: "", exitCode: 1 });
      expect(existsSync(join(commands.directoryOf(ids[1]!), "output"))).toBe(
        false,
      );
      expect(
        existsSync(join(commands.directoryOf(ids[1]!), "runner.cjs")),
      ).toBe(false);
      expect(
        existsSync(join(commands.directoryOf(ids[3]!), "runner.cjs")),
      ).toBe(true);

      clockOffset = 120_000;
      await commands.sweep();
      expect((await states()).slice(0, 4)).toEqual([
        "dropped",
        "dropped",
        "dropped",
        "dropped",
      ]);
      expect(await start(commands, ids[0]!, "echo again")).toEqual({
        started: false,
      });

      clockOffset = 700_000;
      await commands.sweep();
      expect((await states()).slice(0, 4)).toEqual([
        "unknown",
        "unknown",
        "unknown",
        "unknown",
      ]);
      await commands.kill({ id: running });
    });
  },
);
