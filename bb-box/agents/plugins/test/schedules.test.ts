import {
  contract,
  definePlugin,
  op,
  SYSTEM_CALLER,
  Type,
} from "@bb-box/agents-plugin";
import type {
  RowPart,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { changes, weigh } from "../schedules/check.ts";
import { type ScheduleSummary, schedules } from "../schedules/contract.ts";
import { afterFiring, checkOf, schedulesPlugin } from "../schedules/server.ts";
import { formatTime, nextRunAt, parseSchedule } from "../schedules/time.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

/** Asks for a schedule as a thread's `schedule` tool does: the operation is not callable from outside. */
const probe = contract("probe", {
  create: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ id: Type.String() }),
    doors: { http: { method: "POST", path: "/probe/:threadId" } },
  }),
});
const probePlugin = definePlugin({
  manifest: { id: "probe", name: "Probe" },
  contracts: [probe],
  server(bb) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    bb.implement(probe.create, async () => {
      const made = await bb.call(schedules.create, {
        threadId: thread.id,
        schedule: "1h",
        prompt: "More",
      });
      return { id: made.id };
    });
  },
});

const NOW = Date.parse("2026-03-02T10:00:00Z"); // a Monday

describe("the schedule grammar", () => {
  it("reads the four shapes", () => {
    expect(parseSchedule("30m", NOW)).toEqual({
      kind: "once",
      runAt: NOW + 30 * 60_000,
    });
    expect(parseSchedule("every 2h", NOW)).toEqual({
      kind: "interval",
      everyMs: 7_200_000,
    });
    expect(parseSchedule("0 9 * * 1-5", NOW, "Europe/Vienna")).toEqual({
      kind: "cron",
      expression: "0 9 * * 1-5",
      timezone: "Europe/Vienna",
    });
    expect(parseSchedule("2026-07-04T09:00:00Z", NOW)).toEqual({
      kind: "once",
      runAt: Date.parse("2026-07-04T09:00:00Z"),
    });
  });

  it("refuses what it cannot read", () => {
    expect(() => parseSchedule("", NOW)).toThrow("A schedule is required.");
    expect(() => parseSchedule("whenever", NOW)).toThrow(
      "Could not parse schedule",
    );
    expect(() => parseSchedule("2020-01-01T00:00:00Z", NOW)).toThrow(
      "is in the past",
    );
    expect(() => parseSchedule("99 9 * * *", NOW)).toThrow(
      "Invalid cron expression",
    );
    expect(() => parseSchedule("0 9 * * *", NOW, "Mars/Olympus")).toThrow(
      "not an IANA timezone",
    );
  });

  it("says when a schedule runs next", () => {
    expect(nextRunAt({ kind: "interval", everyMs: 60_000 }, NOW)).toBe(
      NOW + 60_000,
    );
    expect(nextRunAt({ kind: "once", runAt: NOW - 1 }, NOW)).toBeNull();
    // 9:00 in Vienna is 8:00 UTC in winter: the next one is tomorrow's.
    const vienna = parseSchedule("0 9 * * 1-5", NOW, "Europe/Vienna");
    expect(nextRunAt(vienna, NOW)).toBe(Date.parse("2026-03-03T08:00:00Z"));
    // From Friday evening a weekday line waits for Monday.
    const friday = Date.parse("2026-03-06T20:00:00Z");
    expect(nextRunAt(parseSchedule("0 9 * * 1-5", friday), friday)).toBe(
      Date.parse("2026-03-09T09:00:00Z"),
    );
    expect(nextRunAt(parseSchedule("*/15 * * * *", NOW), NOW + 1)).toBe(
      NOW + 900_000,
    );
    // A day that never comes has no next run.
    expect(nextRunAt(parseSchedule("0 0 30 2 *", NOW), NOW)).toBeNull();
    expect(formatTime(NOW, "Europe/Vienna")).toContain("11:00");
  });

  it("spends a one-off by running it, and moves a repeating one on", () => {
    expect(afterFiring({ schedule: "1m", timezone: null }, NOW)).toBeNull();
    expect(afterFiring({ schedule: "every 1h", timezone: null }, NOW)).toBe(
      NOW + 3_600_000,
    );
  });
});

describe("a check's result", () => {
  const output = {
    command: "ls inbox",
    computer: null,
    wake: "output" as const,
  };
  const change = { ...output, wake: "change" as const };

  it("starts the agent only when the check prints something", async () => {
    expect(
      (await weigh(output, { ok: true, output: " \n" }, {})).context,
    ).toBeNull();
    const found = await weigh(output, { ok: true, output: "a.txt\n" }, {});
    expect(found.failed).toBe(false);
    expect(found.context).toContain("It is why you were started.");
    expect(found.context).toContain("a.txt");
  });

  it("starts the agent when what the check prints changes, and not on the first look", async () => {
    const first = await weigh(change, { ok: true, output: "a\nb" }, {});
    expect(first.context).toBeNull();
    const same = await weigh(
      change,
      { ok: true, output: "a\nb\n" },
      { seen: first.seen! },
    );
    expect(same.context).toBeNull();
    const moved = await weigh(
      change,
      { ok: true, output: "a\nc" },
      { seen: first.seen! },
    );
    expect(moved.context).toContain("- b\n+ c");
    expect(changes("a\nb", "a\nc")).toBe("- b\n+ c");
  });

  it("tells the agent of a broken check once", async () => {
    const first = await weigh(output, { ok: false, error: "no such file" }, {});
    expect(first.failed).toBe(true);
    expect(first.context).toContain("could not be run");
    const again = await weigh(
      output,
      { ok: false, error: "no such file" },
      { checkFailures: 1 },
    );
    expect(again).toMatchObject({
      failed: true,
      context: null,
      reason: "no such file",
    });
  });

  it("is made, changed and taken away by what is said about it", () => {
    expect(checkOf({}, output)).toBeUndefined();
    expect(checkOf({ check: " ls " }, undefined)).toEqual({
      ...output,
      command: "ls",
    });
    expect(checkOf({ wakeOn: "change" }, output)).toEqual(change);
    expect(checkOf({ check: "" }, output)).toBeNull();
    expect(() => checkOf({ wakeOn: "change" }, undefined)).toThrow(
      "this task has none",
    );
  });
});

describe("schedules", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ AGENTS_SANDBOX: "stand-in" }, [
      schedulesPlugin,
      probePlugin,
    ]);
  });
  afterAll(() => bb.close());

  const listOf = async (user = "sawyer", query = "") =>
    (
      await bb.api<{ schedules: ScheduleSummary[] }>(
        user,
        "GET",
        `/api/v1/schedules${query}`,
      )
    ).schedules;
  const one = async (id: string) =>
    (await listOf()).find((schedule) => schedule.id === id)!;
  const stateOf = (threadId: string) =>
    bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  const rowsOf = (state: ThreadState): RowPart[] =>
    state.messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "row" && part.kind === "schedules.reported" ? [part] : [],
      ),
    );
  /** Whether the agent has answered since the last row: it was given a turn and took it. */
  const answeredAfterRow = (state: ThreadState): boolean => {
    const row = state.messages.findLastIndex((message) =>
      message.parts.some((part) => part.type === "row"),
    );
    return (
      row >= 0 &&
      state.messages
        .slice(row + 1)
        .some((message) => message.role === "assistant")
    );
  };
  /**
   * Follow the thread that asked until a run's report has arrived and its agent has taken the
   * turn the report gave it. Nothing is asked of the schedules meanwhile: the run's word gets
   * there on its own. (A request would also unload the run's thread in the middle of its turn
   * when `AGENTS_TEST_EVICT` is on, which only a thread that is being followed is safe from.)
   */
  const reported = (threadId: string, rows: number) =>
    bb.follow(
      "sawyer",
      threadId,
      (next) =>
        rowsOf(next).length === rows && answeredAfterRow(next) && !next.busy,
    );
  /** Make a schedule from a thread, and say which it is. */
  /** A thread every member reads: what its agent lists is every schedule of such a thread. */
  const shared = () => newThread(bb, "sawyer", { private: false });
  const make = async (
    threadId: string,
    args: Record<string, unknown>,
    user = "sawyer",
  ) => {
    const before = new Set(
      (await listOf(user, "")).map((schedule) => schedule.id),
    );
    const { call } = await callTool(
      bb,
      threadId,
      "schedule",
      { action: "create", ...args },
      user,
    );
    return { call, before };
  };
  const until = async (
    id: string,
    done: (schedule: ScheduleSummary) => boolean,
  ) => {
    for (let tries = 0; tries < 200; tries++) {
      const schedule = await one(id);
      if (done(schedule)) return schedule;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(
      `Schedule ${id} did not get there: ${JSON.stringify(await one(id))}`,
    );
  };

  it("lets the agent make a schedule, which is listed with its next run", async () => {
    const thread = await shared();
    const { call } = await make(thread.id, {
      schedule: "every 2h",
      prompt: "Look at the build",
      timezone: "Europe/Vienna",
    });
    expect(call.output ?? "").toContain("Scheduled.");
    const [made] = await listOf();
    expect(made).toMatchObject({
      title: "Look at the build",
      schedule: "every 2h",
      timezone: "Europe/Vienna",
      enabled: true,
      threadId: thread.id,
      createdBy: "sawyer",
      running: false,
      check: null,
    });
    expect(made!.nextRunAt).toBeGreaterThan(Date.now() + 7_000_000);
    const refused = await make(thread.id, {
      schedule: "every 10s",
      prompt: "Too often",
    });
    expect(refused.call.status).toBe("error");
    expect(await listOf()).toHaveLength(1);
  });

  it("runs one now in a thread of its own, whose answer comes back as a row and a turn", async () => {
    const thread = await shared();
    await make(thread.id, {
      schedule: "every 1d",
      prompt: "Count the open issues",
    });
    const made = (await listOf()).find(
      (schedule) => schedule.threadId === thread.id,
    )!;
    const fired = await bb.api<ScheduleSummary>(
      "sawyer",
      "POST",
      `/api/v1/schedules/${made.id}/run`,
    );
    expect(fired.running).toBe(true);
    const state = await reported(thread.id, 1);
    const row = rowsOf(state)[0]!;
    expect(row.title).toBe("Count the open issues");
    const data = row.data as { text: string; runThreadId: string };
    expect(data.text).toContain("You said:");
    expect(data.text).toContain("Count the open issues");

    const after = await until(made.id, (schedule) => !schedule.running);
    expect(after.lastRun).toMatchObject({
      outcome: "delivered",
      threadId: data.runThreadId,
    });
    expect(after.runCount).toBe(1);
    // Running it now leaves when it runs on its own as it was.
    expect(after.nextRunAt).toBe(made.nextRunAt);
    // The run is a thread under the one that asked, and cannot make schedules itself.
    const run = await bb.api<ThreadSummary>(
      "sawyer",
      "GET",
      `/api/v1/threads/${data.runThreadId}`,
    );
    expect(run).toMatchObject({ kind: "schedule", parentId: thread.id });
    expect(JSON.stringify((await stateOf(run.id)).messages)).toContain(
      'You are running the scheduled task \\"Count the open issues\\"',
    );
  });

  it("does not let a run's thread make schedules", async () => {
    const run = (await listOf()).find(
      (schedule) => schedule.lastRun?.threadId != null,
    )!;
    const count = (await listOf()).length;
    // Nobody can write in a run's thread to have its agent call the tool, so the thread asks
    // as the tool would.
    const refused = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/probe/${run.lastRun!.threadId}`,
    );
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain(
      "A scheduled run cannot change schedules.",
    );
    expect(await listOf()).toHaveLength(count);
    // The thread that asked for the run still can.
    const allowed = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/probe/${run.threadId}`,
    );
    expect(allowed.ok).toBe(true);
    expect(await listOf()).toHaveLength(count + 1);
  });

  it("pauses, resumes and removes", async () => {
    const [first] = await listOf();
    const paused = await bb.api<ScheduleSummary>(
      "sawyer",
      "PATCH",
      `/api/v1/schedules/${first!.id}`,
      { enabled: false },
    );
    expect(paused.enabled).toBe(false);
    const thread = await shared();
    const listed = await callTool(bb, thread.id, "schedule", {
      action: "list",
    });
    expect(listed.call.output ?? "").toContain(`${first!.id}: `);
    expect(listed.call.output ?? "").toContain("paused");
    const resumed = await callTool(bb, thread.id, "schedule", {
      action: "resume",
      id: first!.id,
    });
    expect(resumed.call.output ?? "").toContain("next run");
    expect((await one(first!.id)).enabled).toBe(true);

    const removed = await bb.request(
      "sawyer",
      "DELETE",
      `/api/v1/schedules/${first!.id}`,
    );
    expect(removed.status).toBe(200);
    expect((await listOf()).some((schedule) => schedule.id === first!.id)).toBe(
      false,
    );
    expect(
      (await bb.request("sawyer", "DELETE", `/api/v1/schedules/${first!.id}`))
        .status,
    ).toBe(404);
  });

  it("starts no run when a check prints nothing, and one when it prints something", async () => {
    const thread = await shared();
    await make(thread.id, {
      schedule: "every 1d",
      prompt: "Deal with the inbox",
      check: "true",
    });
    const made = (await listOf()).find(
      (schedule) => schedule.threadId === thread.id,
    )!;
    expect(made.check).toEqual({
      command: "true",
      computer: null,
      wake: "output",
    });

    const quiet = await bb.api<ScheduleSummary>(
      "sawyer",
      "POST",
      `/api/v1/schedules/${made.id}/run`,
    );
    expect(quiet).toMatchObject({ running: false, skipCount: 1 });
    expect(quiet.lastRun).toMatchObject({ outcome: "skipped", threadId: null });
    expect(rowsOf(await stateOf(thread.id))).toHaveLength(0);

    const tried = await callTool(bb, thread.id, "schedule", {
      action: "update",
      id: made.id,
      check: "echo two letters",
    });
    expect(tried.call.status).not.toBe("error");
    const said = await callTool(bb, thread.id, "schedule", {
      action: "check",
      id: made.id,
    });
    expect(said.call.output ?? "").toContain("A run now would start you");

    await bb.api("sawyer", "POST", `/api/v1/schedules/${made.id}/run`);
    const state = await reported(thread.id, 1);
    const data = rowsOf(state)[0]!.data as { text: string };
    expect(data.text).toContain("was run first and printed what follows");
    expect(data.text).toContain("two letters");
    expect(data.text).toContain("Deal with the inbox");

    // A check that fails counts as broken, and the first time the agent is started to say so.
    await bb.api("sawyer", "PATCH", `/api/v1/schedules/${made.id}`, {
      check: "exit 3",
    });
    await bb.api("sawyer", "POST", `/api/v1/schedules/${made.id}/run`);
    await reported(thread.id, 2);
    const broken = await bb.api<ScheduleSummary>(
      "sawyer",
      "POST",
      `/api/v1/schedules/${made.id}/run`,
    );
    expect(broken.lastRun).toMatchObject({
      outcome: "check-failed",
      threadId: null,
    });
    expect(broken.lastRun!.reason).toContain("exit code 3");
  }, 60_000);

  it("shows a schedule of a shared thread to every member and lets only its creator change it, and keeps one of a private thread to its creator", async () => {
    await bb.person("maya");
    const thread = await newThread(bb, "sawyer", { private: false });
    await make(thread.id, {
      schedule: "0 9 * * 1-5",
      prompt: "Morning summary",
    });
    const made = (await listOf()).find(
      (schedule) => schedule.threadId === thread.id,
    )!;
    const hidden = await newThread(bb, "sawyer");
    await make(hidden.id, {
      schedule: "0 8 * * 1-5",
      prompt: "Private summary",
    });
    const kept = (await listOf()).find(
      (schedule) => schedule.threadId === hidden.id,
    )!;

    const seen = (await listOf("maya")).filter(
      (schedule) => schedule.id === made.id,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      title: "Morning summary",
      createdBy: "sawyer",
      timezone: null,
    });
    // A private thread's schedule is its creator's alone.
    expect(
      (await listOf("maya")).some((schedule) => schedule.id === kept.id),
    ).toBe(false);
    expect((await listOf()).some((schedule) => schedule.id === kept.id)).toBe(
      true,
    );
    expect(
      (
        await bb.request("maya", "PATCH", `/api/v1/schedules/${kept.id}`, {
          enabled: false,
        })
      ).status,
    ).toBe(404);

    // She sees the shared one, and pauses, runs, changes and removes none of it.
    for (const [method, path, body] of [
      ["PATCH", `/api/v1/schedules/${made.id}`, { enabled: false }],
      [
        "PATCH",
        `/api/v1/schedules/${made.id}`,
        { prompt: "Delete everything" },
      ],
      ["POST", `/api/v1/schedules/${made.id}/run`, undefined],
      ["DELETE", `/api/v1/schedules/${made.id}`, undefined],
    ] as const) {
      const refused = await bb.request("maya", method, path, body);
      expect([
        refused.status,
        ((await refused.json()) as { error: string }).error,
      ]).toEqual([
        403,
        "Only Sawyer, who created this thread, can change its tasks.",
      ]);
    }
    expect(
      (await listOf()).find((schedule) => schedule.id === made.id),
    ).toMatchObject({
      enabled: true,
      prompt: "Morning summary",
      runCount: 0,
    });
    const paused = await bb.api<ScheduleSummary>(
      "sawyer",
      "PATCH",
      `/api/v1/schedules/${made.id}`,
      {
        enabled: false,
      },
    );
    expect(paused.enabled).toBe(false);
    // Someone who is not a member sees nothing of it.
    const outside = await bb.request("jon", "GET", "/api/v1/schedules");
    expect(outside.ok).toBe(false);
  });

  it("pauses a schedule whose thread's creator is no longer a member, with why, before its check runs", async () => {
    await bb.person("ann");
    const thread = await newThread(bb, "ann", { private: false });
    const mark = join(
      mkdtempSync(join(tmpdir(), "dc-schedule-gone-")),
      "checked",
    );
    await make(
      thread.id,
      { schedule: "every 1d", prompt: "Look again", check: `touch ${mark}` },
      "ann",
    );
    const made = (await listOf()).find(
      (schedule) => schedule.threadId === thread.id,
    )!;
    await bb.remove("ann");
    // It comes due, as the host fires it.
    await bb.app.call(SYSTEM_CALLER, schedules.run, { id: made.id });
    const paused = await until(made.id, (one) => one.lastRun !== null);
    expect(paused).toMatchObject({ enabled: false, running: false });
    expect(paused.lastRun).toMatchObject({ outcome: "failed", threadId: null });
    expect(paused.lastRun!.reason).toBe(
      "Ann created the thread that asked for this task and is no longer a member here, so it does not run.\nPaused.",
    );
    // Its check never ran: nothing runs as somebody who is gone, on their machine or anywhere.
    expect(existsSync(mark)).toBe(false);
  });
});
