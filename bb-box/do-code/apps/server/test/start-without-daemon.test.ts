import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { machines } from "@do-code/builtin-plugins/machines/contract.ts";
import { callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import { definePlugin, type ServerApi } from "@do-code/plugin";
import { defineTool, Type } from "@do-code/plugin/agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reach, type SandboxServer, sandboxServer } from "./sandbox-server.ts";

/** Stops a machine, then asks for it to be started as many times at once as it is told. */
const wakers = definePlugin({
  manifest: { id: "wakers-under-test" },
  server(bb: ServerApi) {
    if (bb.realm !== "thread" || bb.thread === null) return;
    bb.agent.extend({
      tools: [
        defineTool({
          name: "wake_at_once",
          description: "Stop a machine and start it several times at once",
          parameters: Type.Object({ machineId: Type.String(), times: Type.Number() }),
          execute: async ({ machineId, times }) => {
            await bb.call(machines.power, { machineId, to: "stopped" });
            const all = await Promise.allSettled(
              Array.from({ length: times }, () =>
                bb.call(machines.power, { machineId, to: "running" }),
              ),
            );
            const text = all.map((one) => one.status).join(" ");
            return { output: [{ type: "text" as const, text }] };
          },
        }),
      ],
    });
  },
});

const real = fileURLToPath(new URL("../../daemon/dist/daemon.cjs", import.meta.url));

/** How long a daemon is waited for in all: half of it for each of the two times it is started. */
const START_MS = 8_000;

/**
 * A sandbox whose daemon is started and never dials in: it was refused, or hung before it
 * reached the server, or never ran. The start ends in bounded time all the same. The daemon is
 * started once more; when that one arrives the call runs as if nothing had happened, and when
 * it does not the call fails in words, nothing is left running, and the thread carries on.
 */
describe("a sandbox whose daemon does not dial in", () => {
  let at: SandboxServer;
  // The daemon the sandboxes run: silent for as many starts as the file beside it says, then
  // the real one.
  const dir = mkdtempSync(join(tmpdir(), "docode-silent-daemon-"));
  const silences = join(dir, "silences");
  const starts = join(dir, "starts");
  const silentFor = (count: number) => {
    writeFileSync(silences, String(count));
    writeFileSync(starts, "");
  };
  beforeAll(async () => {
    const script = join(dir, "daemon.cjs");
    writeFileSync(
      script,
      `const fs = require("node:fs")
fs.appendFileSync(${JSON.stringify(starts)}, "x")
const left = Number(fs.readFileSync(${JSON.stringify(silences)}, "utf8"))
if (left > 0) {
  fs.writeFileSync(${JSON.stringify(silences)}, String(left - 1))
  setInterval(() => {}, 1_000)
} else {
  require(${JSON.stringify(real)})
}
`,
    );
    chmodSync(script, 0o755);
    silentFor(0);
    // The harness builds the daemon and points the sandboxes at it: these run ours instead.
    at = await sandboxServer(
      { DOCODE_MACHINE_START_MS: String(START_MS), DOCODE_DAEMON_PATH: script },
      [reach, wakers],
    );
  }, 120_000);
  afterAll(() => at.close(), 60_000);

  const started = () => readFileSync(starts, "utf8").length;

  it("starts the daemon once more when the first never arrives, and the call then runs", async () => {
    silentFor(1);
    const before = new Set(at.homes());
    const threadId = (await newThread(at.bb)).id;
    const began = Date.now();
    const { call } = await callTool(at.bb, threadId, "bash", { command: "echo up-$((6*7))" });
    expect(call.status, String(call.output)).toBe("done");
    expect(String(call.output)).toContain("up-42");
    // Half the wait for the one that stayed silent, then the second arrives in a moment.
    expect(Date.now() - began).toBeGreaterThan(START_MS / 2 - 500);
    expect(Date.now() - began).toBeLessThan(START_MS + 4_000);
    // The silent one, then the real one (which starts a worker of its own).
    expect(readFileSync(silences, "utf8")).toBe("0");
    expect(started()).toBeGreaterThanOrEqual(2);
    // One sandbox, and the silent daemon is not left running beside the one that answered.
    const made = at.homes().filter((one) => !before.has(one));
    expect(made).toHaveLength(1);
    expect(at.running(made[0]!)).toBe(true);
  }, 60_000);

  it("starts one daemon for a machine that two callers ask to be started at once", async () => {
    silentFor(0);
    const threadId = (await newThread(at.bb)).id;
    const first = await callTool(at.bb, threadId, "bash", { command: "echo here" });
    expect(first.call.status, String(first.call.output)).toBe("done");
    const machineId = /"machineId":"([^"]+)"/.exec(JSON.stringify(first.state))?.[1];
    expect(machineId).toBeDefined();
    // What one start writes, then what two at once write: the same, since they are one start.
    // Each start gives the machine a token of its own, so a second would refuse the first's.
    const startsOf = async (times: number) => {
      const before = started();
      const { call } = await callTool(at.bb, threadId, "wake_at_once", { machineId, times });
      expect(String(call.output)).toBe(Array.from({ length: times }, () => "fulfilled").join(" "));
      return started() - before;
    };
    const one = await startsOf(1);
    expect(one).toBeGreaterThan(0);
    expect(await startsOf(2)).toBe(one);
    const after = await callTool(at.bb, threadId, "bash", { command: "echo still-$((6*7))" });
    expect(String(after.call.output)).toContain("still-42");
  }, 60_000);

  it("fails the call in words when the second does not arrive either, leaves nothing, and can be tried again", async () => {
    silentFor(1_000);
    const before = new Set(at.homes());
    const threadId = (await newThread(at.bb)).id;
    const began = Date.now();
    const { call, state } = await callTool(at.bb, threadId, "bash", { command: "echo never" });
    expect(Date.now() - began).toBeLessThan(START_MS + 6_000);
    expect(call.status).toBe("error");
    expect(String(call.output)).toContain("could not start a sandbox");
    expect(String(call.output)).toContain("was started twice and did not dial in");
    expect(String(call.output)).toContain("Nothing was left running; the call can be tried again");
    expect(started()).toBe(2);
    expect(state.busy).toBe(false);
    // No sandbox is left that no thread owns, and no daemon of one.
    expect(at.homes().filter((one) => !before.has(one))).toEqual([]);

    // The thread carries on: the same call, later, gets a sandbox and runs.
    silentFor(0);
    const next = await callTool(at.bb, threadId, "bash", { command: "echo later-$((6*7))" });
    expect(next.call.status, String(next.call.output)).toBe("done");
    expect(String(next.call.output)).toContain("later-42");
    expect(at.homes().filter((one) => !before.has(one))).toHaveLength(1);
  }, 90_000);
});
