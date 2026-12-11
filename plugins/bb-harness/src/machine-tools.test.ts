import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommandStore, type CommandSnapshot } from "./command-store.js";
import {
  COMMAND_MEMO,
  createMachineTools,
  createStopLedger,
  leftTimeoutRefusal,
  MAX_TIMEOUT_REFUSAL,
  type MachineHostClient,
  type MachineToolsArgs,
} from "./machine-tools.js";
import { createMachines } from "./machines.js";

interface Call {
  method: string;
  input: unknown;
  hostId: string;
}

function tools(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const client = {
    call: async (
      method: string,
      input: unknown,
      options: { hostId: string },
    ) => {
      const call = { method, input, hostId: options.hostId };
      calls.push(call);
      return answer(call);
    },
  } as unknown as MachineHostClient;
  const made = createMachineTools({
    client,
    machines: createMachines(async () => []),
    stops: createStopLedger(),
    log: (message) => {
      logs.push(message);
    },
  });
  return { made, calls, logs };
}

const memo = {
  id: "0b0e3f0e-5a4c-4a39-9d5e-1f6f6f0b1a11",
  machineId: "host_1",
  machineName: "bee",
  at: Date.now(),
};

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("timed out");
    }
    await new Promise((done) => {
      setTimeout(done, 10);
    });
  }
}

describe("stopping what a leftover tool call started on a machine", () => {
  it("kills the command the task had started, by its id on its machine, and leaves other tasks alone", async () => {
    const { made, calls } = tools(() => ({ state: "running" }));
    made.stopLeftover({ "wait.startedAt": 12 });
    made.stopLeftover(undefined);
    made.stopLeftover({ [COMMAND_MEMO]: { id: "not a memo" } });
    made.stopLeftover({ [COMMAND_MEMO]: memo });
    await until(() => calls.length === 1);
    expect(calls).toEqual([
      { method: "commandKill", input: { id: memo.id }, hostId: "host_1" },
    ]);
    made.dispose();
  });

  it("keeps trying while the machine cannot be reached, and stops trying once it has been told", async () => {
    let failures = 2;
    const { made, calls, logs } = tools(() => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("Host is offline");
      }
      return { state: "running" };
    });
    made.stopLeftover({ [COMMAND_MEMO]: memo });
    await until(() => calls.length === 3);
    await new Promise((done) => {
      setTimeout(done, 1_200);
    });
    expect(calls).toHaveLength(3);
    expect(logs).toEqual([
      `the command ${memo.id} on bee could not be stopped yet`,
      `the command ${memo.id} on bee could not be stopped yet`,
    ]);
    made.dispose();
  });

  it("gives up on a command whose time limit has long passed", async () => {
    const { made, calls, logs } = tools(() => {
      throw new Error("Host is offline");
    });
    made.stopLeftover({
      [COMMAND_MEMO]: { ...memo, at: Date.now() - 24 * 60 * 60_000 },
    });
    await until(() => logs.length === 2);
    expect(calls).toHaveLength(1);
    expect(logs[1]).toBe(
      `the command ${memo.id} on bee was never told to stop: the machine was not reachable until its time limit had passed`,
    );
    made.dispose();
  });
});

interface Ran {
  isError?: boolean;
  output?: { text: string }[];
  structuredOutput?: { exitCode: number | null; output: string };
  details?: Record<string, unknown>;
}

function bash(
  answer: (call: Call) => unknown,
  more: Pick<
    MachineToolsArgs,
    "threadOf" | "projectOf" | "scriptDeadline" | "storageOf"
  > = {},
) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const memos = new Map<string, unknown>();
  const made = createMachineTools({
    client: {
      call: async (
        method: string,
        input: unknown,
        options: { hostId: string },
      ) => {
        const call = { method, input, hostId: options.hostId };
        calls.push(call);
        return answer(call);
      },
    } as unknown as MachineHostClient,
    machines: createMachines(async () => [
      {
        id: "host_1",
        name: "bee",
        status: "connected",
        maxPermissionMode: "full",
      },
    ]),
    stops: createStopLedger(),
    log: (message) => {
      logs.push(message);
    },
    ...more,
  });
  const tool = made.tools.find((entry) => entry.tool.name === "bash")?.tool;
  const api = {
    conversationId: "conversation_1",
    callId: "call_1",
    now: () => Date.now(),
    output: () => undefined,
    memo: async (name: string, candidate: unknown, context?: unknown) => {
      if (context !== undefined && !memos.has(name)) {
        memos.set(name, candidate);
      }
      return memos.get(name);
    },
  };
  const run = async (input: Record<string, unknown>): Promise<Ran> =>
    (await tool?.execute(
      { machine: "bee", ...input } as never,
      api as never,
      {} as never,
    )) as Ran;
  const started = (): unknown[] =>
    calls
      .filter((call) => call.method === "commandStart")
      .map((call) => call.input);
  return { run, calls, logs, started };
}

function ended(how: Partial<CommandSnapshot>): () => CommandSnapshot {
  return () => ({
    state: "exited",
    chunk: "",
    nextOffset: 0,
    cwd: "/home",
    exitCode: 0,
    startError: null,
    shell: "bash",
    timedOut: false,
    truncated: false,
    killed: false,
    durationMs: 1,
    ...how,
  });
}

function shown(ran: Ran): string {
  return (ran.output ?? []).map((part) => part.text).join("");
}

describe("what a script gets back from a command", () => {
  it("refuses a time limit over the most a command may run, naming it, and starts nothing", async () => {
    const { run, calls } = bash(() => {
      throw new Error("nothing may be asked of the machine");
    });
    const ran = await run({ command: "sleep 700", timeout_seconds: 900 });
    expect(ran.isError).toBe(true);
    expect(shown(ran)).toBe(MAX_TIMEOUT_REFUSAL);
    expect(ran.structuredOutput).toBeUndefined();
    expect(calls).toEqual([]);
    expect(
      (await run({ command: "true", timeout_seconds: 600.5 })).isError,
    ).toBe(true);
    expect(calls).toEqual([]);
  });

  it("lets a command of a script that can go to the background run as long as the script has left, and refuses more, naming what is left", async () => {
    const hour = 3_600_000;
    const { run, started, calls } = bash(ended({}), {
      scriptDeadline: () => Date.now() + 2 * hour,
    });
    const long = await run({ command: "make all", timeout_seconds: 5400 });
    expect(long.isError).toBe(false);
    expect(started()).toEqual([
      expect.objectContaining({ command: "make all", timeoutMs: 5_400_000 }),
    ]);
    const asked = calls.length;

    const more = bash(
      () => {
        throw new Error("nothing may be asked of the machine");
      },
      { scriptDeadline: () => Date.now() + 2 * hour },
    );
    const refused = await more.run({ command: "make", timeout_seconds: 9000 });
    expect(refused.isError).toBe(true);
    expect(shown(refused)).toMatch(
      /^timeout_seconds is at most (7199|7200) here, so the command was not run: that is the time this script has left\. A script has 1 hour unless `timeout_ms` in the options of its first line asks for more, at most 4 hours\.$/u,
    );
    expect(more.calls).toEqual([]);
    expect(calls).toHaveLength(asked);
  });

  it("gives a command of a script with little time left the 600 seconds any command may ask for, and no more than 4 hours however long the script has", async () => {
    const short = bash(ended({}), { scriptDeadline: () => Date.now() + 5_000 });
    expect(
      (await short.run({ command: "true", timeout_seconds: 600 })).isError,
    ).toBe(false);
    const refused = await short.run({ command: "true", timeout_seconds: 601 });
    expect(shown(refused)).toBe(leftTimeoutRefusal(600));

    const endless = bash(ended({}), {
      scriptDeadline: () => Date.now() + 100 * 3_600_000,
    });
    expect(
      shown(await endless.run({ command: "true", timeout_seconds: 14_401 })),
    ).toBe(leftTimeoutRefusal(14_400));
    expect(
      (await endless.run({ command: "true", timeout_seconds: 14_400 })).isError,
    ).toBe(false);
  });

  it("asks for exactly the most a command may run when given it", async () => {
    const { run, started } = bash(ended({}));
    await run({ command: "true", timeout_seconds: 600 });
    expect(started()).toEqual([
      expect.objectContaining({ command: "true", timeoutMs: 600_000 }),
    ]);
  });

  it("leaves the output of a command that exited 0 as the command wrote it", async () => {
    const { run } = bash(ended({ chunk: "all good", nextOffset: 8 }));
    const ran = await run({ command: "true" });
    expect(ran.isError).toBe(false);
    expect(ran.structuredOutput).toEqual({
      exitCode: 0,
      output: "all good",
      timedOut: false,
    });
    expect(shown(ran)).toBe("all good\nExit code: 0.");
  });

  it.each<[string, Partial<CommandSnapshot>, string]>([
    [
      "exited with an error",
      { exitCode: 2, chunk: "no such file", nextOffset: 12 },
      "no such file\n[Exit code: 2.]\n",
    ],
    [
      "was killed by a signal before it wrote anything",
      { exitCode: null },
      "[Exit code: none (killed by a signal).]\n",
    ],
    [
      "ran past its time limit",
      { exitCode: null, timedOut: true, chunk: "begun\n", nextOffset: 6 },
      "begun\n[The command was stopped because it ran past its time limit of 45 seconds.]\n",
    ],
    [
      "failed under sh on a machine with no bash",
      { exitCode: 2, shell: "sh" },
      "[Exit code: 2. This machine has no bash, so the command ran with sh.]\n",
    ],
    [
      "exited 0 but had its output cut",
      { truncated: true, chunk: "xxxx", nextOffset: 4 },
      "xxxx\n[Exit code: 0. The output was cut at its size limit.]\n",
    ],
  ])(
    "ends the output of a command that %s with a line saying so",
    async (_how, how, output) => {
      const { run } = bash(ended(how));
      const ran = await run({ command: "any", timeout_seconds: 45 });
      expect(ran.structuredOutput?.output).toBe(output);
      expect(ran.structuredOutput?.exitCode).toBe(
        "exitCode" in how ? how.exitCode : 0,
      );
      expect(ran.details?.output).toBe(how.chunk ?? "");
    },
  );

  it("says nothing of sh when the command exited 0 under it", async () => {
    const { run } = bash(ended({ shell: "sh", chunk: "ok\n", nextOffset: 3 }));
    const ran = await run({ command: "true" });
    expect(ran.structuredOutput?.output).toBe("ok\n");
    expect(shown(ran)).toBe("ok\nExit code: 0.");
  });

  it("tells the command which thread and project it runs for", async () => {
    const { run, started } = bash(ended({}), {
      threadOf: async () => "thr_1",
      projectOf: async (threadId) => `proj_of_${threadId}`,
    });
    await run({ command: "bb status" });
    expect(started()).toEqual([
      expect.objectContaining({
        env: { BB_THREAD_ID: "thr_1", BB_PROJECT_ID: "proj_of_thr_1" },
      }),
    ]);
  });

  it.each([
    ["on the machine that holds it", "host_1", true],
    ["only on that machine", "host_2", false],
  ])(
    "tells the command its thread storage %s",
    async (_how, storageHostId, told) => {
      const { run, started } = bash(ended({}), {
        threadOf: async () => "thr_1",
        storageOf: async () => ({
          hostId: storageHostId,
          storageRootPath: "/data/thread-storage/thr_1",
        }),
      });
      await run({ command: "ls" });
      expect(started()).toEqual([
        expect.objectContaining({
          env: {
            BB_THREAD_ID: "thr_1",
            ...(told
              ? { BB_THREAD_STORAGE: "/data/thread-storage/thr_1" }
              : {}),
          },
        }),
      ]);
    },
  );

  it("still runs the command, told its thread only, when the thread's project cannot be read", async () => {
    const { run, started, logs } = bash(ended({}), {
      threadOf: async () => "thr_1",
      projectOf: async () => {
        throw new Error("HTTP 500");
      },
    });
    expect((await run({ command: "bb status" })).isError).toBe(false);
    expect(started()).toEqual([
      expect.objectContaining({ env: { BB_THREAD_ID: "thr_1" } }),
    ]);
    expect(logs).toEqual([
      "the project of thread thr_1 could not be read, so its commands are not told BB_PROJECT_ID",
    ]);
  });

  it("sets neither for a conversation with no thread", async () => {
    const { run, started } = bash(ended({}), {
      threadOf: async () => undefined,
    });
    await run({ command: "true" });
    expect(started()).toEqual([expect.objectContaining({ env: {} })]);
  });
});

describe.skipIf(process.platform === "win32")(
  "a command run on a machine through the tool",
  () => {
    const NAP = `27.1828${String(process.pid).padStart(7, "0")}`;
    let directory: string;

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), "bb-machine-tools-"));
    });

    afterEach(async () => {
      spawnSync("pkill", ["-f", `sleep ${NAP}`]);
      await rm(directory, { recursive: true, force: true });
    });

    function onMachine() {
      const store = createCommandStore({
        directory: join(directory, "commands"),
        bounds: { killGraceMs: 300 },
        nodePath: () => process.execPath,
        spawn: (command, args, options) => spawn(command, args, options),
      });
      const never = new AbortController().signal;
      return bash(
        (call) => {
          const input = call.input as {
            id: string;
            command: string;
            env: Record<string, string>;
            timeoutMs: number;
            offset: number;
            waitMs: number;
          };
          return call.method === "commandStart"
            ? store.start({ ...input, cwd: directory })
            : store.read(input, never);
        },
        {
          threadOf: async () => "thr_own",
          projectOf: async () => "proj_own",
        },
      );
    }

    it("a script that uses bash syntax, asks which thread it is and fails, sees all of it in the output alone", async () => {
      const ran = await onMachine().run({
        command:
          'set -o pipefail; echo a{1,2}; echo "$BB_THREAD_ID in $BB_PROJECT_ID"; false | cat',
      });
      expect(ran.structuredOutput).toEqual({
        exitCode: 1,
        output: "a1 a2\nthr_own in proj_own\n[Exit code: 1.]\n",
        timedOut: false,
      });
    });

    it("a pkill -f whose pattern is in the command leaves the rest of the command to run", async () => {
      const ran = await onMachine().run({
        command: `sleep ${NAP} &
          until pgrep -P "$$" -f 'sleep ${NAP}' > /dev/null; do
            sleep 0.02
          done
          pkill -f 'sleep ${NAP}'
          echo "stopped $?"`,
        timeout_seconds: 10,
      });
      expect(ran.structuredOutput).toEqual({
        exitCode: 0,
        output: expect.stringMatching(/^stopped 0$/m),
        timedOut: false,
      });
    });

    it("a command past its time limit ends its output saying which limit", async () => {
      const ran = await onMachine().run({
        command: `echo begun; sleep ${NAP}`,
        timeout_seconds: 1,
      });
      expect(ran.structuredOutput).toEqual({
        exitCode: null,
        output:
          "begun\n[The command was stopped because it ran past its time limit of 1 second.]\n",
        timedOut: true,
      });
    });
  },
);
