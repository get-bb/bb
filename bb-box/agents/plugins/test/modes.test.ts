import { definePlugin, doc } from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import type { JsonObject } from "@earendil-works/pi-durable";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApprovalRule } from "../approvals/contract.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";

/**
 * What a thread from before plan mode was cut keeps: `interactionMode: "plan"` in its record,
 * and a proposed plan in its plans. Written straight into the two documents.
 */
const planModeThread = definePlugin({
  manifest: {
    id: "plan-mode-thread",
    name: "Plan mode thread",
    description: "Ages a thread.",
  },
  server(bb) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const record = thread.doc(doc<JsonObject>("agents.thread", () => ({})));
    const plans = thread.doc(
      doc<JsonObject>("plans.list", () => ({ plans: [], todo: null })),
    );
    bb.agent.extend({
      tools: [
        defineTool({
          name: "age_into_plan_mode",
          description:
            "Make this thread one saved in plan mode with a proposed plan.",
          parameters: Type.Object({}),
          execute: async (_args, api) => {
            await record.update((one) => {
              one.interactionMode = "plan";
            });
            await plans.update((one) => {
              (one.plans as JsonObject[]).push({
                id: "pold",
                kind: "proposed",
                markdown: "# Old plan",
                status: "active",
                toolCallId: api.callId,
                createdAt: 1,
                updatedAt: 1,
              });
            });
            return { output: [{ type: "text", text: "Aged." }] };
          },
        }),
      ],
    });
  },
});

describe("a thread's rules and to-do lists", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ AGENTS_SANDBOX: "stand-in" }, [planModeThread]);
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  const ALLOW_ALL = {
    "tool:bash": "allow",
    "tool:files": "allow",
    "tool:read": "allow",
  } as const;
  const setRules = (change: Record<string, ApprovalRule>) =>
    bb.api("sawyer", "PUT", "/api/v1/approvals/rules", {
      rules: { ...ALLOW_ALL, ...change },
    });
  const stateOf = (threadId: string) =>
    bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  const summaryOf = (threadId: string) =>
    bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${threadId}`);
  const ASKED = "needs a person's approval first";
  const file = (name: string) => ({
    path: `modes-${name}-${Date.now()}.txt`,
    content: "x",
  });
  let sent = 0;
  const say = async (threadId: string, text: string, extra: object = {}) => {
    const before = (await stateOf(threadId)).messages.length;
    const response = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/threads/${threadId}/messages`,
      {
        text,
        requestId: `modes-${++sent}`,
        ...extra,
      },
    );
    if (response.status !== 202)
      return { response, state: await stateOf(threadId) };
    const state = await bb.follow(
      "sawyer",
      threadId,
      (next) => settled(next) && next.messages.length > before + 1,
    );
    return { response, state };
  };
  const spoken = (state: ThreadState) =>
    state.messages
      .at(-1)!
      .parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n");

  it("starts a thread doing, and asks for nothing the rules allow", async () => {
    await setRules({});
    const thread = await newThread(bb);
    expect((await stateOf(thread.id)).plans).toEqual([]);
    const ran = await callTool(bb, thread.id, "bash", { command: "echo free" });
    expect(ran.call.output).toContain("free");
    const wrote = await callTool(bb, thread.id, "write", file("free"));
    expect(wrote.call.status).toBe("done");
    expect(wrote.state.requests).toEqual([]);
  });

  it("holds the workspace's ask and never", async () => {
    await setRules({ "tool:bash": "ask" });
    const free = await newThread(bb);
    const asked = await callTool(bb, free.id, "bash", {
      command: "echo ceiling",
    });
    expect(asked.call.output).toContain(ASKED);

    await setRules({ "tool:bash": "deny" });
    const thread = await newThread(bb);
    const refused = await callTool(bb, thread.id, "bash", {
      command: "echo never",
    });
    expect(refused.call.output).toContain("switched off for this workspace");
    expect(refused.state.requests).toEqual([]);
    await setRules({});
  });

  it("opens a thread saved in plan mode with a proposed plan, and does the work", async () => {
    await setRules({});
    const thread = await newThread(bb);
    // What such a thread kept: its mode in its record, and the plan beside its to-do lists.
    const aged = await callTool(bb, thread.id, "age_into_plan_mode", {});
    expect(aged.call.status).toBe("done");
    const state = await stateOf(thread.id);
    expect(state.info).not.toHaveProperty("interactionMode");
    expect(state.plans).toEqual([]);
    expect(await summaryOf(thread.id)).not.toHaveProperty("interactionMode");
    const ran = await callTool(bb, thread.id, "bash", {
      command: "echo building",
    });
    expect(ran.call.output).toContain("building");
    const prompt = await say(thread.id, "/prompt plans");
    expect(spoken(prompt.state)).not.toContain("plan mode");
  });

  it("keeps a to-do list that each call replaces, and completes it with its run", async () => {
    await setRules({});
    const thread = await newThread(bb);
    const first = await callTool(bb, thread.id, "todo", {
      steps: [
        { id: "a", text: "Read", status: "running" },
        { text: "Write", status: "pending" },
      ],
      explanation: "Two steps",
    });
    expect(first.state.plans).toHaveLength(1);
    expect(first.state.plans[0]).toMatchObject({
      status: "active",
      explanation: "Two steps",
      steps: [
        { id: "a", text: "Read", status: "running" },
        { id: "s2", text: "Write", status: "pending" },
      ],
    });
    await bb.evict();
    // The run ended with a step left: the list stays as it was, and the next run's is a new one.
    const second = await callTool(bb, thread.id, "todo", {
      steps: [{ id: "a", text: "Read", status: "completed" }],
    });
    await bb.follow(
      "sawyer",
      thread.id,
      (next) => next.plans.at(-1)?.status === "completed",
    );
    const lists = (await stateOf(thread.id)).plans;
    expect(lists.map((list) => list.status)).toEqual([
      "superseded",
      "completed",
    ]);
    expect(lists[1]!.steps).toEqual([
      { id: "a", text: "Read", status: "completed" },
    ]);
    expect(lists[1]!.toolCallId).toBe(second.call.toolCallId);
    await bb.evict();
    expect((await stateOf(thread.id)).plans.map((list) => list.status)).toEqual(
      ["superseded", "completed"],
    );
  });
});
