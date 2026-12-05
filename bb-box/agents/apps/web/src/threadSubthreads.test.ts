// agents: the sub-threads a thread started, read from its own state (threadSubthreads.ts). Each
// case's snapshot is what Agents' projection said of its sub-agents (`projectThread`'s
// `subagents`, field for field), taken while that was still made; it was deleted with step 2.3.
import {
  createIdAliases,
  threadRunsOfAliases,
} from "@bb-box/agents-client/page/aliases";
import type {
  ChatMessage,
  PendingRequest,
  ThreadState,
} from "@bb-box/agents-protocol";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { subthreadsOf } from "./threadSubthreads";

const T0 = Date.UTC(2026, 10, 10);
const at = (seconds: number) => T0 + seconds * 1_000;
const user = (id: string, s: number): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: id }],
  status: "done",
  createdAt: at(s),
});
const call = (
  id: string,
  args: object,
  details: object | undefined,
  s: number,
  status: "done" | "error" = "done",
) => ({
  type: "tool" as const,
  toolCallId: id,
  name: "subthread",
  args: args as never,
  status,
  startedAt: at(s),
  endedAt: at(s + 1),
  ...(details === undefined ? {} : { details: details as never }),
});
const reply = (
  id: string,
  s: number,
  parts: ChatMessage["parts"],
): ChatMessage => ({
  id,
  role: "assistant",
  parts: [...parts, { type: "text", text: "ok" }],
  status: "done",
  createdAt: at(s),
  endedAt: at(s + 2),
});
const start = (id: string, child: string, s: number, extra: object = {}) =>
  call(
    id,
    { action: "start", title: `Title ${child}`, task: `Do ${child}` },
    { childId: child, title: child, ...extra },
    s,
  );
const reported = (
  child: string,
  s: number,
  outcome = "reported",
  text = "All done",
): ChatMessage => ({
  id: `report_${child}_${s}`,
  role: "notice",
  parts: [
    {
      type: "row",
      kind: "subthreads.reported",
      title: `${child} reported`,
      data: { childId: child, outcome, text, at: at(s) },
    },
  ],
  status: "done",
  createdAt: at(s),
});

const stateOf = (messages: ChatMessage[], requests: PendingRequest[] = []) =>
  ({
    messages,
    busy: false,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: "idle",
    resources: [],
    requests,
    plans: [],
    panels: [],
  }) as unknown as ThreadState;
const summary = {
  id: "thr_1",
  createdAt: T0,
  updatedAt: T0,
  model: "echo/echo-1",
  thinking: "medium",
  title: "t",
  parentId: null,
} as never;

function both(state: ThreadState) {
  const runs = threadRunsOfAliases(state, summary, createIdAliases());
  return { subthreads: subthreadsOf("thr_1", state, runs) };
}

const iso = (value: DateTime.Utc | null) =>
  value === null ? null : DateTime.formatIso(value);
const fields = (one: {
  id: string;
  threadId: string;
  runId: string | null;
  childThreadId: string | null;
  title: string | null;
  prompt: string;
  model: string | null;
  status: string;
  result: string | null;
  startedAt: DateTime.Utc | null;
  completedAt: DateTime.Utc | null;
  updatedAt: DateTime.Utc;
}) => ({
  id: one.id,
  threadId: one.threadId,
  runId: one.runId,
  childThreadId: one.childThreadId,
  title: one.title,
  prompt: one.prompt,
  model: one.model,
  status: one.status,
  result: one.result,
  startedAt: iso(one.startedAt),
  completedAt: iso(one.completedAt),
  updatedAt: iso(one.updatedAt),
});

const CASES: Record<string, ThreadState> = {
  "none started": stateOf([user("u1", 1), reply("a1", 2, [])]),
  "one at work": stateOf([
    user("u1", 1),
    reply("a1", 2, [start("c1", "thr_a", 2, { model: "anthropic/claude" })]),
  ]),
  "one that reported": stateOf([
    user("u1", 1),
    reply("a1", 2, [start("c1", "thr_a", 2)]),
    reported("thr_a", 9),
  ]),
  "one that failed, one stopped": stateOf([
    user("u1", 1),
    reply("a1", 2, [start("c1", "thr_a", 2), start("c2", "thr_b", 3)]),
    reported("thr_a", 9, "failed", "Crashed"),
    reported("thr_b", 10, "stopped", ""),
  ]),
  "one given more to do after it reported": stateOf([
    user("u1", 1),
    reply("a1", 2, [start("c1", "thr_a", 2)]),
    reported("thr_a", 9),
    user("u2", 20),
    reply("a2", 21, [
      call(
        "c3",
        { action: "message", id: "thr_a", text: "more" },
        undefined,
        21,
      ),
    ]),
  ]),
  "one waiting on a person": stateOf(
    [user("u1", 1), reply("a1", 2, [start("c1", "thr_a", 2)])],
    [
      {
        id: "r1",
        plugin: "ask",
        kind: "question",
        title: "?",
        threadId: "thr_a",
        createdAt: at(3),
      },
    ],
  ),
  "a start that was refused": stateOf([
    user("u1", 1),
    reply("a1", 2, [
      call(
        "c1",
        { action: "start", title: "x", task: "y" },
        undefined,
        2,
        "error",
      ),
    ]),
  ]),
  "one named only by its output": stateOf([
    user("u1", 1),
    reply("a1", 2, [
      {
        ...call("c1", { action: "start", task: "y" }, undefined, 2),
        output: "Started sub-thread thr_z, it works on y",
      },
    ]),
  ]),
};

describe("the sub-threads a thread started", () => {
  for (const [name, state] of Object.entries(CASES)) {
    it(`are its projection's sub-agents: ${name}`, () => {
      const { subthreads } = both(state);
      expect(subthreads.map(fields)).toMatchSnapshot();
      expect(subthreads.length > 0).toBe(!/none|refused/.test(name));
    });
  }

  it("give back what did not change as it was", () => {
    const state = CASES["one that failed, one stopped"]!;
    const { subthreads } = both(state);
    const runs = threadRunsOfAliases(state, summary, createIdAliases());
    expect(subthreadsOf("thr_1", state, runs, subthreads)).toBe(subthreads);
    const more = stateOf([
      ...state.messages,
      reported("thr_b", 30, "reported", "Now done"),
    ]);
    const next = subthreadsOf(
      "thr_1",
      more,
      threadRunsOfAliases(more, summary, createIdAliases()),
      subthreads,
    );
    expect(next[0]).toBe(subthreads[0]);
    expect(next[1]).not.toBe(subthreads[1]);
    expect(next[1]).toMatchObject({ status: "completed", result: "Now done" });
  });
});
