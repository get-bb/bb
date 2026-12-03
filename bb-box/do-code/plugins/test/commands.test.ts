import type { JobSummary, Resource, RowPart, ThreadState, ThreadSummary } from "@do-code/protocol";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CommandEnded } from "../commands/contract.ts";
import { commandsPlugin } from "../commands/server.ts";
import { type Bb, callTool, deployment, newThread, settled, toolsOf } from "./helpers.ts";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const stateOf = (bb: Bb, threadId: string) =>
  bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);

/** Word that a background command ended, as the thread shows it. */
const rowsOf = (state: ThreadState): RowPart[] =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "row" && part.kind === "commands.ended" ? [part] : [],
    ),
  );

/** Whether the agent has answered since the last row: it was given a turn and took it. */
const answeredAfterRow = (state: ThreadState): boolean => {
  const row = state.messages.findLastIndex((message) =>
    message.parts.some((part) => part.type === "row"),
  );
  return row >= 0 && state.messages.slice(row + 1).some((message) => message.role === "assistant");
};

let said = 0;

/**
 * Say something plain in a thread and wait for the answer. The echo model answers a turn nobody
 * typed, such as the one a command's end gives it, by going back to the last thing a person
 * said: after this that is no longer the `/tool` message, which would run the tool again.
 */
async function say(bb: Bb, threadId: string, text: string): Promise<void> {
  await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: `say-${++said}`,
  });
  await bb.follow(
    "sawyer",
    threadId,
    (state) =>
      settled(state) &&
      state.messages
        .findLast((message) => message.role === "user")
        ?.parts.some((part) => part.type === "text" && part.text === text) === true,
  );
}

const commandsOf = async (bb: Bb, threadId: string): Promise<Resource[]> =>
  (
    await bb.api<{ resources: Resource[] }>("sawyer", "GET", `/api/v1/resources/${threadId}`)
  ).resources.filter((resource) => resource.kind === "command");

const jobsOf = async (bb: Bb, threadId: string): Promise<JobSummary[]> =>
  (await bb.api<{ jobs: JobSummary[] }>("sawyer", "GET", `/api/v1/commands/${threadId}`)).jobs;

/**
 * Run commands with `bash`, one that succeeds and one that does not, and resolve with what the
 * deployment reported meanwhile about a tool's structured output. pi-durable reports a tool
 * that returns `structuredOutput` without declaring a schema for it, or the other way round.
 */
async function structuredOutputReports(bb: Bb): Promise<string[]> {
  const reported = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const thread = await newThread(bb);
    const fine = await callTool(bb, thread.id, "bash", { command: "echo fine" });
    expect(fine.call.status).toBe("done");
    expect(fine.call.output).toContain("fine");
    const not = await callTool(bb, thread.id, "bash", { command: "echo not-fine; exit 3" });
    expect(not.call.status).toBe("error");
    expect(not.call.output).toContain("not-fine");
    return reported.mock.calls
      .map((call) => call.map(String).join(" "))
      .filter((line) => line.includes("structuredOutput"));
  } finally {
    reported.mockRestore();
  }
}

describe("background commands on a machine with real programs", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment(
      // A command is waited for this long, and running ones are looked at this often.
      { DOCODE_SANDBOX: "local", DOCODE_FOREGROUND_MS: "1500", DOCODE_COMMANDS_LOOK_MS: "250" },
      [commandsPlugin],
    );
  });
  afterAll(() => bb.close());

  it("answers for a quick command as it always did, and stops one at its timeout", async () => {
    const thread = await newThread(bb);
    const quick = await callTool(bb, thread.id, "bash", { command: "echo quick-$((40 + 2))" });
    expect(quick.call.status).toBe("done");
    expect(quick.call.output).toContain("quick-42");
    const named = await callTool(bb, thread.id, "bash", {
      command: "echo on-the-named-one",
      machine: "machine",
    });
    expect(named.call.status).toBe("done");
    expect(named.call.output).toContain("on-the-named-one");
    const failing = await callTool(bb, thread.id, "bash", { command: "echo oops; exit 3" });
    expect(failing.call.status).toBe("error");
    expect(failing.call.output).toContain("oops");
    expect(failing.call.output).toContain("exited with code 3");
    // A command the agent waits for with a timeout is stopped at the end of it, not kept.
    const slow = await callTool(bb, thread.id, "bash", { command: "sleep 20", timeout: 1 });
    expect(slow.call.status).toBe("error");
    expect(slow.call.output).toContain("timed out after 1 seconds");
    expect(await jobsOf(bb, thread.id)).toEqual([]);
    expect(rowsOf(slow.state)).toEqual([]);
  }, 40_000);

  it("starts a command in the background when asked, and gives the agent a turn when it ends", async () => {
    const thread = await newThread(bb);
    const started = await callTool(bb, thread.id, "bash", {
      command: "echo first; sleep 6; echo finished",
      run_in_background: true,
      // What it does, in the agent's words: kept with it as one line, for people to be shown.
      description: "  Say first,\n then finished ",
    });
    // It returned while the command was still running.
    expect(started.call.status).toBe("done");
    expect(started.call.output).toContain('Started in the background as b1 on "machine"');
    expect(started.call.output).toContain("first");
    expect(started.call.output).not.toContain("finished");

    const [resource] = await commandsOf(bb, thread.id);
    expect(resource).toMatchObject({
      kind: "command",
      ownership: "owned",
      title: "echo first; sleep 6; echo finished",
      detail: "machine",
      data: { jobId: "b1", machine: "machine", description: "Say first, then finished" },
      state: { status: "running" },
    });
    expect(await jobsOf(bb, thread.id)).toMatchObject([
      { id: "b1", computer: "machine", status: "running" },
    ]);

    await say(bb, thread.id, "carry on");
    // Word of its end arrives in the thread, and the agent answers it.
    const after = await bb.follow(
      "sawyer",
      thread.id,
      (state) => rowsOf(state).length > 0 && settled(state) && answeredAfterRow(state),
    );
    expect(toolsOf(after)).toHaveLength(1);
    const [row] = rowsOf(after);
    expect(row).toMatchObject({ kind: "commands.ended", status: "done" });
    // The reply to it is a turn nobody sent a message for, and says so: a client begins a run
    // there, so the answer to "carry on" stays the last word of its own run.
    const at = after.messages.findIndex((message) =>
      message.parts.some((part) => part.type === "row" && part.kind === "commands.ended"),
    );
    const replies = after.messages.filter((message) => message.role === "assistant");
    const woken = after.messages.slice(at).find((message) => message.role === "assistant");
    expect(woken).toMatchObject({ wake: true });
    expect(replies.filter((message) => message.wake === true)).toEqual([woken]);
    expect(row!.title).toBe("echo first; sleep 6; echo finished");
    expect(row!.detail).toMatch(/^Finished in \d+s on machine$/);
    const data = row!.data as CommandEnded;
    expect(data).toMatchObject({ id: "b1", machine: "machine", status: "done", exitCode: 0 });
    expect(data.output).toContain("finished");
    // Once only, however often it is looked at again.
    await pause(700);
    expect(rowsOf(await stateOf(bb, thread.id))).toHaveLength(1);
    expect((await commandsOf(bb, thread.id))[0]!.state).toMatchObject({
      status: "done",
      exitCode: 0,
    });
    expect(await jobsOf(bb, thread.id)).toMatchObject([{ id: "b1", status: "done", exitCode: 0 }]);
  }, 40_000);

  it("stops what a thread left running when its creator is removed", async () => {
    await bb.person("ann");
    const thread = await newThread(bb, "ann", { private: false });
    // A number of seconds nothing else here sleeps for, to find it among the processes by.
    const command = "sleep 2741";
    const started = await callTool(
      bb,
      thread.id,
      "bash",
      { command, run_in_background: true },
      "ann",
    );
    expect(started.call.output).toContain("Started in the background as b1");
    const alive = () => {
      try {
        execFileSync("pgrep", ["-f", command]);
        return true;
      } catch {
        return false;
      }
    };
    expect(alive()).toBe(true);
    try {
      await bb.remove("ann");
      for (let tries = 0; alive() && tries < 200; tries++) await pause(50);
      expect(alive()).toBe(false);
      expect(await jobsOf(bb, thread.id)).toMatchObject([{ id: "b1", status: "stopped" }]);
    } finally {
      // Not left behind by a run of this test that fails.
      if (alive()) execFileSync("pkill", ["-f", command]);
    }
  }, 40_000);

  it("moves a slow command to the background, and tells the agent of one that failed", async () => {
    const thread = await newThread(bb);
    const moved = await callTool(bb, thread.id, "bash", {
      command: "echo early; sleep 6; echo late; exit 7",
    });
    expect(moved.call.status).toBe("done");
    expect(moved.call.output).toContain("early");
    expect(moved.call.output).toContain("moved to the background as b1");
    expect(moved.call.output).not.toContain("late");
    await say(bb, thread.id, "carry on");
    const after = await bb.follow(
      "sawyer",
      thread.id,
      (state) => rowsOf(state).length > 0 && settled(state) && answeredAfterRow(state),
    );
    const [row] = rowsOf(after);
    expect(row).toMatchObject({ status: "error" });
    expect(row!.data).toMatchObject({ id: "b1", status: "failed", exitCode: 7 });
    expect((row!.data as CommandEnded).output).toContain("late");
  }, 40_000);

  it("lists background commands for the agent, shows what one printed, and stops it", async () => {
    const thread = await newThread(bb);
    const none = await callTool(bb, thread.id, "background", { action: "list" });
    expect(none.call.output).toContain("No commands are running in the background");
    await callTool(bb, thread.id, "bash", {
      command: "sleep 2; echo later; sleep 30",
      run_in_background: true,
    });
    const listed = await callTool(bb, thread.id, "background", { action: "list" });
    expect(listed.call.output).toContain('b1 on "machine": is still running');
    expect(listed.call.output).toContain("sleep 2; echo later; sleep 30");
    await pause(2_000);
    const shown = await callTool(bb, thread.id, "background", { action: "output", id: "b1" });
    expect(shown.call.output).toContain("later");
    expect(shown.call.output).toContain("b1 is still running");
    // What it has been shown once it is not shown again.
    const again = await callTool(bb, thread.id, "background", { action: "output", id: "b1" });
    expect(again.call.output).toContain("Nothing new was printed");
    const stopped = await callTool(bb, thread.id, "background", { action: "stop", id: "b1" });
    expect(stopped.call.status).toBe("done");
    expect(stopped.call.output).toContain("Stopped b1");
    const after = await callTool(bb, thread.id, "background", { action: "list" });
    expect(after.call.output).toContain('b1 on "machine": was stopped');
    // The agent stopped it and so knows: nothing is said in the thread.
    expect(rowsOf(after.state)).toEqual([]);
    expect((await commandsOf(bb, thread.id))[0]!.state).toMatchObject({ status: "stopped" });
    const twice = await callTool(bb, thread.id, "background", { action: "stop", id: "b1" });
    expect(twice.call.status).toBe("error");
    expect(twice.call.output).toContain("b1 is not running");
    const missing = await callTool(bb, thread.id, "background", { action: "output", id: "b9" });
    expect(missing.call.status).toBe("error");
    expect(missing.call.output).toContain('no background command "b9"');
  }, 60_000);

  it("lets a person list commands, read what one printed, and stop it", async () => {
    const thread = await newThread(bb);
    await callTool(bb, thread.id, "bash", {
      command: "echo for-a-person; sleep 30",
      run_in_background: true,
    });
    await callTool(bb, thread.id, "bash", { command: "sleep 31", run_in_background: true });
    const jobs = await jobsOf(bb, thread.id);
    expect(jobs).toMatchObject([
      { id: "b1", command: "echo for-a-person; sleep 30", status: "running" },
      { id: "b2", command: "sleep 31", status: "running" },
    ]);
    const path = `/api/v1/commands/${thread.id}`;
    type Read = { output: string; next: number; status: string };
    const end = await bb.api<Read>("sawyer", "GET", `${path}/b1/output`);
    expect(end).toMatchObject({ output: "for-a-person\n", status: "running" });
    expect(end.next).toBe("for-a-person\n".length);
    const rest = await bb.api<Read>("sawyer", "GET", `${path}/b1/output?from=4`);
    expect(rest.output).toBe("a-person\n");
    expect((await bb.request("sawyer", "GET", `${path}/b9/output`)).status).toBe(404);

    const stopped = await bb.api<JobSummary>("sawyer", "POST", `${path}/b1/stop`);
    expect(stopped).toMatchObject({ id: "b1", status: "stopped" });
    expect((await bb.request("sawyer", "POST", `${path}/b1/stop`)).ok).toBe(false);
    // The other is stopped from the list of resources.
    const second = (await commandsOf(bb, thread.id)).find(
      (resource) => (resource.data as { jobId: string }).jobId === "b2",
    )!;
    await bb.api("sawyer", "POST", `/api/v1/resources/${thread.id}/${second.id}/actions/stop`);
    expect(await jobsOf(bb, thread.id)).toMatchObject([
      { id: "b1", status: "stopped" },
      { id: "b2", status: "stopped" },
    ]);
    // The thread is sent word of each, and the agent is not given a turn for it.
    const state = await stateOf(bb, thread.id);
    expect(rowsOf(state).map((row) => (row.data as CommandEnded).status)).toEqual([
      "stopped",
      "stopped",
    ]);
    expect(answeredAfterRow(state)).toBe(false);
    for (const resource of await commandsOf(bb, thread.id)) {
      expect(resource.state).toMatchObject({ status: "stopped" });
    }
  }, 60_000);

  it("returns nothing for programs that its bash does not declare", async () => {
    expect(await structuredOutputReports(bb)).toEqual([]);
  }, 30_000);

  it("shows a command a person stopped as stopped, and its run as interrupted", async () => {
    const thread = await newThread(bb);
    // One left running in the background ends while the next is waited for: word of it is a
    // row written in the middle of that run, which is still the run that is stopped. It ends
    // once the next has begun, and not after a while: on a busy machine the next took longer.
    const begun = join(mkdtempSync(join(tmpdir(), "docode-commands-")), "begun");
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: `/tool bash ${JSON.stringify({
        command: `until [ -e ${begun} ]; do sleep 0.1; done`,
        run_in_background: true,
      })}`,
      requestId: "left-running",
    });
    await bb.follow(
      "sawyer",
      thread.id,
      (state) => !state.busy && state.messages.at(-1)?.role === "assistant",
    );
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: `/tool bash ${JSON.stringify({
        command: `echo started; touch ${begun}; sleep 600`,
        timeout: 900,
      })}`,
      requestId: "stop-a-command",
      messageId: "stopped-command",
    });
    await bb.follow(
      "sawyer",
      thread.id,
      (state) =>
        rowsOf(state).length === 1 &&
        toolsOf(state).some(
          (call) => call.status === "running" && call.output?.includes("started"),
        ),
    );
    const before = Date.now();
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`);
    const after = Date.now();
    const check = (state: ThreadState) => {
      expect(state.busy).toBe(false);
      const began = state.messages.findIndex((message) => message.clientId === "stopped-command");
      const earlier = state.messages.slice(0, began).filter((one) => one.role === "assistant");
      const replies = state.messages.slice(began).filter((one) => one.role === "assistant");
      // What was said before that run is as it was.
      expect(earlier.length).toBeGreaterThan(0);
      expect(earlier.every((reply) => reply.status === "done")).toBe(true);
      // The row came after the reply, in the run that was stopped.
      expect(
        state.messages.findLastIndex((one) => one.parts.some((part) => part.type === "row")),
      ).toBeGreaterThan(state.messages.indexOf(replies[0]!));
      expect(replies).toHaveLength(1);
      expect(replies[0]!.status).toBe("aborted");
      expect(replies[0]!.endedAt).toBeGreaterThanOrEqual(before);
      expect(replies[0]!.endedAt).toBeLessThanOrEqual(after);
      const call = toolsOf(state).at(-1);
      expect(call).toMatchObject({ name: "bash", status: "error", aborted: true });
      // What it had printed is kept.
      expect(call!.output).toContain("started");
      expect(call!.endedAt).toBeGreaterThanOrEqual(before);
      expect(call!.endedAt).toBeLessThanOrEqual(replies[0]!.endedAt!);
    };
    check(await stateOf(bb, thread.id));
    const summary = await bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${thread.id}`);
    expect(summary.facts!.latestRun).toMatchObject({
      id: "stopped-command",
      status: "interrupted",
    });
    expect(summary.facts!.latestRun!.endedAt).toBeGreaterThanOrEqual(before);
    // Read again from what is stored.
    await bb.evict();
    check(await stateOf(bb, thread.id));
    // The command went with the call: nothing is left running.
    expect((await jobsOf(bb, thread.id)).map((job) => job.status)).not.toContain("running");
  }, 30_000);
});

describe("background commands on the built-in shell", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [commandsPlugin]);
  });
  afterAll(() => bb.close());

  it("says so where a machine cannot keep a command running", async () => {
    const thread = await newThread(bb);
    const quick = await callTool(bb, thread.id, "bash", { command: "echo still-works" });
    expect(quick.call.status).toBe("done");
    expect(quick.call.output).toContain("still-works");
    const refused = await callTool(bb, thread.id, "bash", {
      command: "sleep 5",
      run_in_background: true,
    });
    expect(refused.call.status).toBe("error");
    expect(refused.call.output).toContain("cannot run commands in the background");
    expect(await jobsOf(bb, thread.id)).toEqual([]);
  }, 30_000);

  it("returns nothing for programs that its bash does not declare", async () => {
    expect(await structuredOutputReports(bb)).toEqual([]);
  }, 30_000);
});
