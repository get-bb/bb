import { describe, expect, it } from "vitest";
import {
  COMMAND_MEMO,
  createMachineTools,
  createStopLedger,
  type MachineHostClient,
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

describe("rows of work on a machine", () => {
  it("names the machine on the rows of a command and of a file read", () => {
    const { made } = tools(() => ({}));
    const presenter = (name: string) =>
      made.tools.find((entry) => entry.tool.name === name)?.presenter;
    const call = (args: Record<string, string>) => ({
      callId: "c1",
      name: "any",
      arguments: args,
    });
    expect(
      presenter("bash")?.open(call({ machine: "bee", command: "echo hi" })),
    ).toEqual({
      type: "command",
      command: "echo hi",
      cwd: "bee:~",
      description: "bee$ echo hi",
    });
    expect(
      presenter("read")?.presentation?.(
        call({ machine: "ant", path: "/tmp/a.txt" }),
      ).label,
    ).toEqual({ pending: "Reading on ant", completed: "Read on ant" });
  });
});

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
