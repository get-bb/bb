import type { Plan, ThreadState, ThreadSummary } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApprovalRule } from "../approvals/contract.ts";
import { type Bb, callTool, deployment, newThread, settled } from "./helpers.ts";

describe("a thread's modes", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "stand-in" });
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  const ALLOW_ALL = { "tool:bash": "allow", "tool:files": "allow", "tool:read": "allow" } as const;
  const setRules = (change: Record<string, ApprovalRule>) =>
    bb.api("sawyer", "PUT", "/api/v1/approvals/rules", { rules: { ...ALLOW_ALL, ...change } });
  const stateOf = (threadId: string) =>
    bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  const summaryOf = (threadId: string) =>
    bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${threadId}`);
  const ASKED = "needs a person's approval first";
  const file = (name: string) => ({ path: `modes-${name}-${Date.now()}.txt`, content: "x" });
  let sent = 0;
  const say = async (threadId: string, text: string, extra: object = {}) => {
    const before = (await stateOf(threadId)).messages.length;
    const response = await bb.request("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text,
      requestId: `modes-${++sent}`,
      ...extra,
    });
    if (response.status !== 202) return { response, state: await stateOf(threadId) };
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
    expect(thread).toMatchObject({ interactionMode: "default" });
    const state = await stateOf(thread.id);
    expect(state.info).toMatchObject({ interactionMode: "default" });
    expect(state.plans).toEqual([]);
    const ran = await callTool(bb, thread.id, "bash", { command: "echo free" });
    expect(ran.call.output).toContain("free");
    const wrote = await callTool(bb, thread.id, "write", file("free"));
    expect(wrote.call.status).toBe("done");
    expect(wrote.state.requests).toEqual([]);
  });

  it("holds the workspace's ask and never", async () => {
    await setRules({ "tool:bash": "ask" });
    const free = await newThread(bb);
    const asked = await callTool(bb, free.id, "bash", { command: "echo ceiling" });
    expect(asked.call.output).toContain(ASKED);

    await setRules({ "tool:bash": "deny" });
    const thread = await newThread(bb);
    const refused = await callTool(bb, thread.id, "bash", { command: "echo never" });
    expect(refused.call.output).toContain("switched off for this workspace");
    expect(refused.state.requests).toEqual([]);
    await setRules({});
  });

  it("refuses to change anything in plan mode, and ends with a proposed plan", async () => {
    await setRules({});
    const thread = await newThread(bb, "sawyer", { interactionMode: "plan" });
    expect(thread.interactionMode).toBe("plan");
    const touched = `modes-plan-ran-${Date.now()}.txt`;
    const written = file("plan");
    for (const [name, args] of [
      ["bash", { command: `touch ${touched}` }],
      ["write", written],
      ["edit", { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] }],
    ] as const) {
      // Refused with the reason and what to do instead, and not as a tool that does not exist.
      const refused = await callTool(bb, thread.id, name, args);
      expect(refused.call.status).toBe("error");
      expect(refused.call.output).toContain(
        "This thread is in plan mode: it can read and plan, not change things",
      );
      expect(refused.call.output).toContain(`\`${name}\` was not run`);
      expect(refused.call.output).toContain("call the `plan` tool with your plan");
      expect(refused.call.output).not.toContain("is not available");
      expect(refused.state.requests).toEqual([]);
    }
    // A tool that is offered for its reading is refused by the guard where it would change things.
    const made0 = await callTool(bb, thread.id, "machines", { action: "add", name: "planned" });
    expect(made0.call.output).toContain("plan mode");
    const listed = await callTool(bb, thread.id, "machines", { action: "list" });
    expect(listed.call.output).not.toContain("plan mode");
    const prompt = await say(thread.id, "/prompt plans");
    expect(spoken(prompt.state)).toContain("This thread is in plan mode");
    expect((await summaryOf(thread.id)).facts?.hasPlan).toBe(false);

    const first = await callTool(bb, thread.id, "plan", {
      markdown: "# One\n\n1. Look",
      title: "One",
    });
    expect(first.call.status).toBe("done");
    expect(first.state.plans).toHaveLength(1);
    const made = first.state.plans[0]!;
    expect(made).toMatchObject({
      kind: "proposed",
      status: "active",
      markdown: "# One\n\n1. Look",
      title: "One",
      toolCallId: first.call.toolCallId,
    });
    expect(
      first.state.messages
        .find((message) => message.id === made.messageId)
        ?.parts.some((part) => part.type === "tool" && part.toolCallId === first.call.toolCallId),
    ).toBe(true);
    await expect.poll(async () => (await summaryOf(thread.id)).facts?.hasPlan).toBe(true);

    const second = await callTool(bb, thread.id, "plan", { markdown: "# Two" });
    expect(second.state.plans.map((plan) => [plan.kind, plan.status])).toEqual([
      ["proposed", "superseded"],
      ["proposed", "active"],
    ]);

    // Carrying it out: the plan is completed, the thread stops planning, and the model is
    // shown the plan with the message.
    await bb.evict();
    const active = second.state.plans[1]!;
    const stale = await say(thread.id, "Implement the plan", { planId: made.id });
    expect(stale.response.status).toBe(409);
    // The echo model says whether the note the server sent it with the message holds the plan.
    const asked = "/saw [The plan to carry out]\n# Two";
    const run = await say(thread.id, asked, { planId: active.id });
    expect(run.response.status).toBe(202);
    expect(spoken(run.state)).toBe("Seen.");
    // What the person sees of their message is what they wrote.
    const mine = run.state.messages.findLast((message) => message.role === "user")!;
    expect(mine.parts).toEqual([{ type: "text", text: asked }]);
    // Without a plan to carry out, no plan is sent.
    expect(spoken((await say(thread.id, asked)).state)).toBe("Not seen.");
    expect(run.state.info.interactionMode).toBe("default");
    expect(run.state.plans[1]).toMatchObject({ id: active.id, status: "completed" });
    const summary = await summaryOf(thread.id);
    expect(summary.interactionMode).toBe("default");
    expect(summary.facts?.hasPlan).toBe(false);
    const ran = await callTool(bb, thread.id, "bash", { command: "echo building" });
    expect(ran.call.output).toContain("building");
    // Nothing that was refused while planning was done.
    const left = await callTool(bb, thread.id, "bash", {
      command: `for f in ${touched} ${written.path}; do test -e "$f" && echo "there:$f"; done; echo looked`,
    });
    expect(left.call.output).toContain("looked");
    expect(left.call.output).not.toContain("there:");
    // Out of plan mode there is nobody waiting for a plan.
    const late = await callTool(bb, thread.id, "plan", { markdown: "# Three" });
    expect(late.call.status).toBe("error");
    expect(late.state.plans).toHaveLength(2);
  });

  it("keeps a to-do list that each call replaces, and completes it with its run", async () => {
    await setRules({});
    const thread = await newThread(bb);
    const todoOf = (state: ThreadState) =>
      state.plans.filter((plan): plan is Plan & { kind: "todo" } => plan.kind === "todo");
    const first = await callTool(bb, thread.id, "todo", {
      steps: [
        { id: "a", text: "Read", status: "running" },
        { text: "Write", status: "pending" },
      ],
      explanation: "Two steps",
    });
    expect(todoOf(first.state)).toHaveLength(1);
    expect(todoOf(first.state)[0]).toMatchObject({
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
    await bb.follow("sawyer", thread.id, (next) => todoOf(next).at(-1)?.status === "completed");
    const lists = todoOf(await stateOf(thread.id));
    expect(lists.map((list) => list.status)).toEqual(["superseded", "completed"]);
    expect(lists[1]!.steps).toEqual([{ id: "a", text: "Read", status: "completed" }]);
    expect(lists[1]!.toolCallId).toBe(second.call.toolCallId);
    await bb.evict();
    expect(todoOf(await stateOf(thread.id)).map((list) => list.status)).toEqual([
      "superseded",
      "completed",
    ]);
  });
});
