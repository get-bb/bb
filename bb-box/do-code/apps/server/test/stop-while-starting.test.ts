import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callTool, newThread, toolsOf } from "@do-code/builtin-plugins/test/helpers.ts";
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts";

/** The command lines of every process of this computer. */
const commandLines = () => execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).split("\n");

/**
 * Stop, pressed while the thread's sandbox is still being made: the run's first command has not
 * begun, since the sandbox it is for is a daemon that is still starting and has yet to dial in.
 * The run ends at once all the same, the command is never started, and the sandbox, which may
 * finish starting, is the one the thread's next message works on.
 */
describe("stopping a thread whose sandbox is still being made", () => {
  let at: SandboxServer;
  beforeAll(async () => {
    at = await sandboxServer();
  }, 120_000);
  // Long enough for every daemon to be ended, whatever a failed case left behind.
  afterAll(() => at.close(), 60_000);

  const state = (threadId: string) =>
    at.bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  const send = (threadId: string, text: string, requestId: string) =>
    at.bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, { text, requestId });

  /**
   * Send a first message whose command sleeps for `seconds`, and stop `afterMs` after the call
   * is seen running, which is when a person has a Stop button to press. The sandbox is being
   * made then: its daemon is a process that has yet to start and dial in.
   */
  const stopFirst = async (seconds: number, afterMs: number) => {
    const before = new Set(at.homes());
    const threadId = (await newThread(at.bb)).id;
    await send(
      threadId,
      `/tool bash ${JSON.stringify({ command: `echo began > began.txt; sleep ${seconds}` })}`,
      `first-${seconds}`,
    );
    await at.bb.follow(
      "sawyer",
      threadId,
      (next) => next.busy && toolsOf(next)[0]?.status === "running",
    );
    if (afterMs > 0) await new Promise((resolve) => setTimeout(resolve, afterMs));
    const pressed = Date.now();
    await at.bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/stop`);
    const rested = await at.bb.follow("sawyer", threadId, (next) => !next.busy, 8_000);
    return { threadId, rested, took: Date.now() - pressed, before };
  };
  const sandboxOf = (before: Set<string>) => at.homes().filter((one) => !before.has(one));

  // At once is while the sandbox is being made. The later ones are for the moments after: its
  // daemon dialling in, the thread settling on it, the command being handed to it. Whichever
  // of them a stop lands in, the run ends and no command is left running.
  it.each([0, 40, 90, 150, 250, 400])(
    "ends the run in a moment when stopped %i ms after the call began, and leaves no command running",
    async (afterMs) => {
      // An odd length, so that the command is told from any other on this computer.
      const seconds = 2417 + afterMs;
      const { threadId, rested, took, before } = await stopFirst(seconds, afterMs);
      expect(took).toBeLessThan(3_000);
      expect(rested.status).not.toBe("working");
      const call = toolsOf(rested)[0]!;
      expect(call.status).toBe("error");
      expect(call.aborted).toBe(true);
      expect(rested.messages.findLast((one) => one.role === "assistant")?.status).toBe("aborted");

      // The sandbox finishes starting all the same: one, with its daemon running.
      await expect.poll(() => sandboxOf(before), { timeout: 30_000 }).toHaveLength(1);
      const home = sandboxOf(before)[0]!;
      await expect.poll(() => at.running(home), { timeout: 30_000 }).toBe(true);

      // The next message runs on that sandbox, as if nothing had been stopped.
      const next = await callTool(at.bb, threadId, "bash", { command: "echo after-$((6*7)); pwd" });
      expect(next.call.status, String(next.call.output)).toBe("done");
      expect(next.call.output).toContain("after-42");
      expect(next.call.output).toContain(home);
      expect(sandboxOf(before)).toHaveLength(1);

      // Nothing of the stopped command is running, whether or not it had begun.
      expect(commandLines().filter((line) => line.includes(`sleep ${seconds}`))).toEqual([]);
      if (afterMs === 0) expect(existsSync(join(home, "began.txt"))).toBe(false);
      expect((await state(threadId)).busy).toBe(false);
    },
    90_000,
  );

  it("ends a command that was already running, and the sandbox is used again", async () => {
    const before = new Set(at.homes());
    const threadId = (await newThread(at.bb)).id;
    await send(
      threadId,
      `/tool bash ${JSON.stringify({ command: "echo $$ > began.pid; sleep 2419" })}`,
      "running",
    );
    await expect
      .poll(
        () => {
          const home = at.homes().find((one) => !before.has(one));
          return home !== undefined && existsSync(join(home, "began.pid"));
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    const home = at.homes().find((one) => !before.has(one))!;
    expect(commandLines().filter((line) => line.includes("sleep 2419"))).not.toEqual([]);
    const pressed = Date.now();
    await at.bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/stop`);
    await at.bb.follow("sawyer", threadId, (next) => !next.busy, 8_000);
    expect(Date.now() - pressed).toBeLessThan(3_000);
    await expect
      .poll(() => commandLines().filter((line) => line.includes("sleep 2419")), { timeout: 10_000 })
      .toEqual([]);
    expect(readFileSync(join(home, "began.pid"), "utf8").trim()).toMatch(/^\d+$/);
    const next = await callTool(at.bb, threadId, "bash", { command: "pwd" });
    expect(next.call.output).toContain(home);
  }, 90_000);
  /**
   * The same with a sub-thread: stopping the parent stops the thread it started, whose sandbox
   * is being made too. The parent's stop waits for that, within the budget a hook is given.
   */
  it("stops a sub-thread whose sandbox is still being made with its parent, in a moment", async () => {
    const before = new Set(at.homes());
    const parentId = (await newThread(at.bb)).id;
    const command = (seconds: number) =>
      `/tool bash ${JSON.stringify({ command: `echo began > began.txt; sleep ${seconds}` })}`;
    const started = await callTool(at.bb, parentId, "subthread", {
      action: "start",
      title: "Sleeper",
      task: command(2433),
    });
    const childId = /Started sub-thread (\S+),/.exec(started.call.output ?? "")?.[1];
    expect(childId, String(started.call.output)).toBeDefined();
    // The parent is put to work as well, and stopped as soon as its own call is running. Its
    // sub-thread began a moment earlier, and is at most a moment further on.
    await send(parentId, command(2439), "parent-sleeps");
    await at.bb.follow(
      "sawyer",
      parentId,
      (next) => next.busy && toolsOf(next).at(-1)?.status === "running",
    );
    const pressed = Date.now();
    await at.bb.api("sawyer", "POST", `/api/v1/threads/${parentId}/stop`);
    const took = Date.now() - pressed;
    // A hook on the stop has ten seconds: the sub-thread's stop is nowhere near them.
    expect(took).toBeLessThan(3_000);
    for (const threadId of [parentId, childId!]) {
      await expect.poll(async () => (await state(threadId)).busy, { timeout: 5_000 }).toBe(false);
    }
    const child = await state(childId!);
    expect(toolsOf(child).at(-1)).toMatchObject({ status: "error", aborted: true });
    // Both sandboxes finish starting, and neither command is running in them, then or later.
    await expect
      .poll(() => at.homes().filter((one) => !before.has(one)).length, { timeout: 30_000 })
      .toBe(2);
    for (const home of at.homes().filter((one) => !before.has(one))) {
      await expect.poll(() => at.running(home), { timeout: 30_000 }).toBe(true);
    }
    const next = await callTool(at.bb, parentId, "bash", { command: "echo after-$((6*7))" });
    expect(next.call.output).toContain("after-42");
    expect(commandLines().filter((line) => /sleep 24(33|39)/.test(line))).toEqual([]);
  }, 90_000);
});
