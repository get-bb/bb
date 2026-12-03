// do-code: a thread's plans read from its own state, run for run (threadPlans.ts).
import type { ChatMessage, Plan, ThreadState } from "@do-code/protocol";
import { describe, expect, it } from "vite-plus/test";

import {
  activePlanOf,
  composerTasksPlanOf,
  hasActionablePlan,
  latestProposedPlanOf,
} from "./threadPlans";

const T0 = Date.UTC(2026, 10, 10);
const user = (id: string, at: number): ChatMessage => ({
  id: `entry_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: id }],
  status: "done",
  createdAt: at,
});
const writing = (
  id: string,
  at: number,
  calls: { id: string; name: string }[],
  done = true,
): ChatMessage => ({
  id,
  role: "assistant",
  parts: [
    ...calls.map((call) => ({
      type: "tool" as const,
      toolCallId: call.id,
      name: call.name,
      args: {},
      status: "done" as const,
      endedAt: at + 5,
    })),
    { type: "text" as const, text: "Done." },
  ],
  status: done ? "done" : "streaming",
  createdAt: at,
  endedAt: at + 10,
});
const todo = (id: string, call: string, status: Plan["status"], steps: string[]): Plan =>
  ({
    id,
    kind: "todo",
    status,
    messageId: "",
    toolCallId: call,
    createdAt: T0,
    updatedAt: T0,
    steps: steps.map((text, index) => ({
      id: `s${index}`,
      text,
      status: index === 0 ? "completed" : index === 1 ? "running" : "pending",
    })),
  }) as unknown as Plan;
const proposed = (id: string, call: string, status: Plan["status"]): Plan =>
  ({
    id,
    kind: "proposed",
    status,
    messageId: "",
    toolCallId: call,
    createdAt: T0,
    updatedAt: T0,
    markdown: `# ${id}`,
  }) as unknown as Plan;

const stateOf = (messages: ChatMessage[], plans: Plan[], busy = false) =>
  ({
    messages,
    busy,
    queued: [],
    usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
    info: {},
    status: busy ? "working" : "idle",
    resources: [],
    requests: [],
    plans,
    panels: [],
  }) as unknown as ThreadState;
const chat = { createdAt: T0 };

describe("a thread's to-do list", () => {
  const state = stateOf(
    [
      user("u1", T0 + 1_000),
      writing("a1", T0 + 2_000, [{ id: "c1", name: "todo" }]),
      user("u2", T0 + 3_000),
      writing("a2", T0 + 4_000, [{ id: "c2", name: "todo" }], false),
    ],
    [
      todo("p1", "c1", "completed", ["one"]),
      todo("p2", "c2", "active", ["first", "second", "third"]),
    ],
    true,
  );

  it("is the one of the run asked for, in the run its call was made in", () => {
    const plan = activePlanOf(state, chat, "run:u2" as never)!;
    expect(plan.runId).toBe("run:u2");
    expect(plan.steps).toEqual([
      { step: "first", status: "completed" },
      { step: "second", status: "inProgress" },
      { step: "third", status: "pending" },
    ]);
    expect(composerTasksPlanOf(plan, "run:u2" as never, false)).toBe(plan);
    expect(composerTasksPlanOf(plan, "run:u2" as never, true)).toBeNull();
  });

  it("is the latest run's where none is the run asked for, and none that was superseded", () => {
    expect(activePlanOf(state, chat, "run:other" as never)?.runId).toBe("run:u2");
    const superseded = stateOf(state.messages, [
      todo("p1", "c1", "active", ["one"]),
      todo("p2", "c2", "superseded", ["x"]),
    ]);
    expect(activePlanOf(superseded, chat, undefined)?.runId).toBe("run:u1");
  });
});

describe("a thread's proposed plan", () => {
  const state = stateOf(
    [
      user("u1", T0 + 1_000),
      writing("a1", T0 + 2_000, [{ id: "c1", name: "plan" }]),
      user("u2", T0 + 3_000),
      writing("a2", T0 + 4_000, [{ id: "c2", name: "plan" }]),
    ],
    [proposed("p1", "c1", "superseded"), proposed("p2", "c2", "active")],
  );

  it("is the latest run's, with when its call ended, and is acted on while active", () => {
    const plan = latestProposedPlanOf(state, chat, "run:u1")!;
    expect(plan).toMatchObject({
      id: "p1",
      runId: "run:u1",
      status: "superseded",
      planMarkdown: "# p1",
    });
    expect(plan.updatedAt).toBe(new Date(T0 + 2_005).toISOString());
    expect(latestProposedPlanOf(state, chat, null)).toMatchObject({ id: "p2", runId: "run:u2" });
    expect(hasActionablePlan(state)).toBe(true);
    expect(hasActionablePlan(stateOf(state.messages, [proposed("p1", "c1", "completed")]))).toBe(
      false,
    );
  });
});
