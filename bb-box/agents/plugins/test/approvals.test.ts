import { definePlugin, type ServerApi, threads } from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadState } from "@bb-box/agents-protocol";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApprovalRule, RulesState } from "../approvals/contract.ts";
import { approvalsPlugin, MAX_RULES } from "../approvals/server.ts";
import type { Machine } from "../machines/contract.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
  toolsOf,
} from "./helpers.ts";

/**
 * A tool that starts a thread from the thread it is called in, which is the only way to make one
 * that no person wrote in: over HTTP a thread is always a person's.
 */
const SUB_TEXT = `/tool bash ${JSON.stringify({ command: "echo sub" })}`;

const spawnPlugin = definePlugin({
  manifest: {
    id: "spawn-test",
    name: "Spawn",
    description: "Starts a sub-thread, for tests.",
  },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    // Only the host writes in a sub-thread, so its message is sent from outside any call, which
    // is as the system: once the thread is up, and only into one that another thread started.
    bb.onStart(() => {
      const timer = setTimeout(() => {
        void thread
          .info()
          .then((info) =>
            info.parentId === null
              ? undefined
              : bb.call(threads.send, {
                  threadId: thread.id,
                  text: SUB_TEXT,
                  requestId: "sub-1",
                }),
          )
          .catch(() => {});
      }, 200);
      return () => clearTimeout(timer);
    });
    bb.agent.extend({
      tools: [
        defineTool({
          name: "spawn",
          description: "Start a sub-thread.",
          parameters: Type.Object({}),
          replay: "safe",
          execute: async () => {
            const made = await bb.call(threads.create, { parentId: thread.id });
            return { output: [{ type: "text" as const, text: made.id }] };
          },
        }),
      ],
    });
  },
});

/** What asks first with no rule set: a forced push overwrites what is on the remote. */
const ASKS = { "github:force-push": "ask" };

describe("approvals", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ AGENTS_SANDBOX: "stand-in" }, [
      approvalsPlugin,
      spawnPlugin,
    ]);
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  const ALLOW_ALL = {
    "tool:bash": "allow",
    "tool:files": "allow",
    "tool:read": "allow",
  } as const;

  /** Set the server's rules back to allowing everything, then to `change`. */
  const setRules = (change: Record<string, ApprovalRule>) =>
    bb.api<RulesState>("sawyer", "PUT", "/api/v1/approvals/rules", {
      rules: { ...ALLOW_ALL, ...change },
    });
  const stateOf = (threadId: string, user = "sawyer") =>
    bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`);
  const answer = (
    threadId: string,
    requestId: string,
    action: string,
    user = "sawyer",
  ) =>
    bb.request(
      user,
      "POST",
      `/api/v1/approvals/${threadId}/requests/${requestId}`,
      { action },
    );
  const callsOf = (state: ThreadState) => toolsOf(state).length;
  /** The thread once the agent has had the turn an answer gives it, and has come to rest. */
  const afterAnswer = (
    threadId: string,
    _callsBefore: number,
    user = "sawyer",
  ) =>
    bb.follow(
      user,
      threadId,
      (next) =>
        settled(next) &&
        next.messages.some((message) =>
          message.parts.some(
            (part) => part.type === "row" && part.kind === "approvals.answered",
          ),
        ) &&
        // The echo model acknowledges the note and stops.
        JSON.stringify(next.messages.at(-1)!.parts).includes("Noted."),
    );

  it("allows everything until a rule says otherwise, and says what a rule can be set for", async () => {
    const state = await setRules({});
    expect(state.rules).toEqual(ASKS);
    expect(
      state.subjects.map((subject) => [subject.id, subject.label]),
    ).toEqual(
      expect.arrayContaining([
        ["tool:bash", "Run commands"],
        ["tool:files", "Create and change files"],
        ["tool:read", "Read files"],
      ]),
    );
    const thread = await newThread(bb);
    const ran = await callTool(bb, thread.id, "bash", { command: "echo free" });
    expect(ran.call.status).toBe("done");
    expect(ran.call.output).toContain("free");
    expect(ran.state.requests).toEqual([]);

    const bad = await bb.request("sawyer", "PUT", "/api/v1/approvals/rules", {
      rules: { "connector:x": "ask" },
    });
    expect(bad.status).toBe(400);
  });

  it("refuses a call that must be asked about, once, and lets the next one through when allowed once", async () => {
    await setRules({ "tool:bash": "ask" });
    const thread = await newThread(bb);
    const first = await callTool(bb, thread.id, "bash", {
      command: "echo asked",
    });
    expect(first.call.output).toContain(
      "needs a person's approval first (Run commands)",
    );
    expect(first.call.output).not.toContain("asked\n");
    expect(first.state.status).toBe("waiting");
    expect(first.state.requests).toHaveLength(1);
    expect(first.state.requests[0]).toMatchObject({
      plugin: "approvals",
      kind: "approval",
      title: "Run commands",
      detail: "echo asked",
      answer: "approvals.answer",
    });
    expect(
      first.state.requests[0]!.actions?.map((action) => action.id),
    ).toEqual(["once", "always", "deny"]);

    // The same call again is the same question.
    const again = await callTool(bb, thread.id, "bash", {
      command: "echo asked",
    });
    expect(again.call.output).toContain("needs a person's approval first");
    expect(again.state.requests).toHaveLength(1);

    // The answer is told to the agent, which is given a turn.
    const turns = callsOf(again.state);
    const request = again.state.requests[0]!;
    expect((await answer(thread.id, request.id, "once")).status).toBe(200);
    const told = await afterAnswer(thread.id, turns);
    expect(told.requests).toEqual([]);
    expect(JSON.stringify(told.messages)).toContain(
      "Sawyer allowed: Run commands",
    );
    // It is answered once.
    expect((await answer(thread.id, request.id, "once")).status).toBe(409);

    // Exactly the next call goes through, and the one after asks.
    const allowed = (
      await callTool(bb, thread.id, "bash", { command: "echo asked" })
    ).call;
    expect(allowed.status).toBe("done");
    expect(allowed.output).toContain("asked");
    const after = await callTool(bb, thread.id, "bash", {
      command: "echo asked",
    });
    expect(after.call.output).toContain("needs a person's approval first");
    expect(after.state.requests).toHaveLength(1);
  });

  it("stops asking in every thread of the person's when the answer is always", async () => {
    // A rule about changing files governs commands too, which can change files.
    await setRules({ "tool:files": "ask" });
    const thread = await newThread(bb);
    const asked = await callTool(bb, thread.id, "bash", {
      command: "echo always",
    });
    expect(asked.call.output).toContain("needs a person's approval first");
    const turns = callsOf(asked.state);
    expect(
      (await answer(thread.id, asked.state.requests[0]!.id, "always")).status,
    ).toBe(200);
    await afterAnswer(thread.id, turns);

    const rules = await bb.api<RulesState>(
      "sawyer",
      "GET",
      "/api/v1/approvals/rules",
    );
    expect(rules.rules).toEqual(ASKS);
    const other = await newThread(bb);
    const ran = await callTool(bb, other.id, "bash", {
      command: "echo always",
    });
    expect(ran.call.status).toBe("done");
    expect(ran.state.requests).toEqual([]);
    const here = await callTool(bb, thread.id, "write", {
      path: "a.txt",
      content: "a",
    });
    expect(here.call.status).toBe("done");
  });

  it("keeps the agent from what a person said no to", async () => {
    await setRules({ "tool:bash": "ask" });
    const thread = await newThread(bb);
    const asked = await callTool(bb, thread.id, "bash", { command: "echo no" });
    const turns = callsOf(asked.state);
    expect(
      (await answer(thread.id, asked.state.requests[0]!.id, "deny")).status,
    ).toBe(200);
    const refused = asked.state.requests[0]!.id;
    const told = await afterAnswer(thread.id, turns);
    expect(JSON.stringify(told.messages)).toContain(
      "Sawyer did not allow: Run commands",
    );
    // Nothing is let through: the next try is refused, and is a new question.
    const retry = await callTool(bb, thread.id, "bash", { command: "echo no" });
    expect(retry.call.output).toContain("needs a person's approval first");
    expect(toolsOf(retry.state).every((call) => call.status !== "done")).toBe(
      true,
    );
    expect(retry.state.requests).toHaveLength(1);
    expect(retry.state.requests[0]!.id).not.toBe(refused);
  });

  it("takes back what was asked when the thread's work is stopped", async () => {
    await setRules({ "tool:bash": "ask" });
    const thread = await newThread(bb);
    const asked = await callTool(bb, thread.id, "bash", {
      command: "echo stop",
    });
    expect(asked.state.requests).toHaveLength(1);
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/stop`);
    expect((await stateOf(thread.id)).requests).toEqual([]);
    // What was taken back cannot be answered.
    expect(
      (await answer(thread.id, asked.state.requests[0]!.id, "once")).status,
    ).toBe(409);
  });

  it("refuses what is switched off without asking anyone", async () => {
    await setRules({ "tool:files": "deny" });
    const thread = await newThread(bb);
    const wrote = await callTool(bb, thread.id, "write", {
      path: "b.txt",
      content: "b",
    });
    expect(wrote.call.output).toContain("switched off");
    expect(wrote.call).toMatchObject({ status: "error", notRun: true });
    expect(wrote.state.requests).toEqual([]);
    const ran = await callTool(bb, thread.id, "bash", {
      command: "echo b > b.txt",
    });
    expect(ran.call.output).toContain("switched off");
    expect(ran.call).toMatchObject({ status: "error", notRun: true });
    // Reading is another matter.
    const read = await callTool(bb, thread.id, "read", { path: "b.txt" });
    expect(read.call.output).not.toContain("switched off");
    expect(read.call.notRun).toBeUndefined();
  });

  it("holds a rule on a machine over everything done there, reading included", async () => {
    await setRules({});
    const first = await newThread(bb);
    await callTool(bb, first.id, "bash", { command: "echo here > seen.txt" });
    const { machines } = await bb.api<{ machines: Machine[] }>(
      "sawyer",
      "GET",
      "/api/v1/machines",
    );
    const name = machines[0]!.name;
    const subject = `machine:${name}`;

    const state = await setRules({ [subject]: "ask" });
    expect(state.rules).toEqual({ ...ASKS, [subject]: "ask" });
    expect(state.subjects).toContainEqual(
      expect.objectContaining({
        id: subject,
        label: `Work on ${name}`,
        kind: "machine",
      }),
    );
    // A call that names no machine still runs on the one the thread works on.
    const thread = await newThread(bb);
    const read = await callTool(bb, thread.id, "read", { path: "seen.txt" });
    expect(read.call.output).toContain(
      "needs a person's approval first (Read files)",
    );
    const named = await callTool(bb, thread.id, "bash", {
      command: "ls",
      machine: name,
    });
    expect(named.call.output).toContain(`(Run commands on ${name})`);
    expect(named.state.requests.map((request) => request.title)).toEqual([
      "Read files",
      `Run commands on ${name}`,
    ]);
    await setRules({ [subject]: "allow" });
  });

  it("asks from a thread that another thread started for a person, where it refused before", async () => {
    await setRules({});
    const parent = await newThread(bb);
    await setRules({ "tool:bash": "ask" });
    const spawned = await callTool(bb, parent.id, "spawn", {});
    expect(spawned.call.status).toBe("done");
    const subId = String(spawned.call.output).trim();
    const sub = await bb.follow(
      "sawyer",
      subId,
      (next) =>
        settled(next) &&
        JSON.stringify(next.messages).includes("needs a person's approval"),
    );
    // Asked, not allowed: the command did not run, and the request waits for a person.
    expect(toolsOf(sub).at(-1)!.output).toContain(
      "needs a person's approval first (Run commands)",
    );
    expect(sub.status).toBe("waiting");
    expect(sub.requests).toHaveLength(1);
    expect(sub.requests[0]).toMatchObject({
      plugin: "approvals",
      kind: "approval",
    });
  });

  it("keeps a bounded number of rules, a person's own and the server's", async () => {
    const made = (from: number, count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `tool:made-up ${from + index}`,
          "ask",
        ]),
      );
    const personal = (rules: Record<string, string>) =>
      bb.request("maya", "PUT", "/api/v1/approvals/rules", {
        scope: "personal",
        rules,
      });
    expect((await personal(made(0, MAX_RULES))).status).toBe(200);
    // One more is refused, and what was kept is as it was.
    const refused = await personal(made(MAX_RULES, 1));
    expect(refused.status).toBe(400);
    const kept = await bb.api<RulesState>(
      "maya",
      "GET",
      "/api/v1/approvals/rules?scope=personal",
    );
    expect(Object.keys(kept.rules)).toHaveLength(MAX_RULES);
    // Taking one away makes room.
    expect(
      (await personal({ "tool:made-up 0": "allow", ...made(MAX_RULES, 1) }))
        .status,
    ).toBe(200);
    await personal(
      Object.fromEntries(
        Object.keys(made(0, MAX_RULES + 1)).map((subject) => [
          subject,
          "allow",
        ]),
      ),
    );
    const everyones = await bb.request(
      "sawyer",
      "PUT",
      "/api/v1/approvals/rules",
      {
        rules: made(0, MAX_RULES + 1),
      },
    );
    expect(everyones.status).toBe(400);
  });

  it("lets only the thread's creator answer, in a shared thread every member reads", async () => {
    await setRules({});
    const everyones = await setRules({ "tool:bash": "ask" });
    expect(everyones.rules).toMatchObject({ "tool:bash": "ask" });
    // The rules are the server's: the person's own are as they were.
    const mine = await bb.api<RulesState>(
      "sawyer",
      "GET",
      "/api/v1/approvals/rules?scope=personal",
    );
    expect(mine.rules["tool:bash"]).toBeUndefined();

    const thread = await newThread(bb, "sawyer", { private: false });
    const asked = await callTool(bb, thread.id, "bash", {
      command: "echo team",
    });
    expect(asked.state.requests).toHaveLength(1);
    // Maya sees the request, and answering it is not hers: only the thread's creator acts in it.
    const seen = await stateOf(thread.id, "maya");
    expect(seen.requests).toHaveLength(1);
    const refused = await answer(
      thread.id,
      seen.requests[0]!.id,
      "once",
      "maya",
    );
    expect([
      refused.status,
      ((await refused.json()) as { error: string }).error,
    ]).toEqual([403, "Only Sawyer, who created this thread, can write in it."]);
    expect((await stateOf(thread.id)).requests).toHaveLength(1);
    const turns = callsOf(seen);
    expect((await answer(thread.id, seen.requests[0]!.id, "once")).status).toBe(
      200,
    );
    const told = await afterAnswer(thread.id, turns);
    expect(JSON.stringify(told.messages)).toContain(
      "Sawyer allowed: Run commands",
    );
    expect(told.requests).toEqual([]);
    // Someone who is not a member cannot.
    expect(
      (await callTool(bb, thread.id, "bash", { command: "echo team" })).call
        .status,
    ).toBe("done");
    const more = await callTool(bb, thread.id, "bash", {
      command: "echo more",
    });
    const outsider = await answer(
      thread.id,
      more.state.requests[0]!.id,
      "once",
      "jon",
    );
    expect(outsider.status).toBeGreaterThanOrEqual(400);
    expect((await stateOf(thread.id)).requests).toHaveLength(1);
  });
});

/**
 * The echo model does not act on being told of an answer: it says "Noted." and stops, so the
 * tests above send the call again themselves. A model that reads what it is told does not need
 * that. This one stands in for it: it runs the command it was asked for, stops when the call is
 * refused for approval, and runs it again when it reads that a person approved.
 */
describe("approvals, with a model that acts on the answer", () => {
  let bb: Bb;
  /** What the model was given as its turn each time it was asked: the last message's text. */
  const turns: string[] = [];
  beforeAll(async () => {
    bb = await deployment({ AGENTS_SANDBOX: "stand-in" }, [approvalsPlugin]);
    type Block = { type: string; text?: string };
    type Asked = { messages: { role: string; content: string | Block[] }[] };
    const textOf = (content: string | Block[] | undefined) =>
      typeof content === "string"
        ? content
        : (content ?? [])
            .map((block) => (block.type === "text" ? (block.text ?? "") : ""))
            .join("");
    const model = (context: Asked) => {
      const last = context.messages.findLast(
        (message) => message.role !== "system",
      );
      const text = textOf(last?.content);
      turns.push(`${last?.role}: ${text}`);
      const command = /run `([^`]+)`/.exec(
        textOf(
          context.messages.findLast(
            (message) =>
              message.role === "user" &&
              textOf(message.content).includes("run `"),
          )?.content,
        ),
      )?.[1];
      const run = () =>
        fauxAssistantMessage(
          [fauxToolCall("bash", { command: command ?? "echo nothing" })],
          {
            stopReason: "toolUse",
          },
        );
      if (last?.role === "toolResult") {
        return fauxAssistantMessage(
          text.includes("needs a person's approval first")
            ? "I need approval to run that, and have asked."
            : `It printed: ${text}`,
        );
      }
      // Word of an answer is a note for the model alone: nobody typed it.
      if (text.includes('<meta kind="report">')) {
        return text.includes("approved this")
          ? run()
          : fauxAssistantMessage("I will not run it.");
      }
      return run();
    };
    const faux = bb.platform.models.faux!;
    faux.setResponses(Array.from({ length: 64 }, () => model as never));
  });
  afterAll(() => bb.close());

  const people = (state: ThreadState) =>
    state.messages.filter((message) => message.role === "user").length;
  const answered = (state: ThreadState) =>
    state.messages.findIndex((message) =>
      message.parts.some(
        (part) => part.type === "row" && part.kind === "approvals.answered",
      ),
    );

  for (const action of ["once", "always"] as const) {
    it(`gives the agent a turn when a person allows ${action}, and its own retry goes through`, async () => {
      await bb.api("sawyer", "PUT", "/api/v1/approvals/rules", {
        rules: { "tool:bash": "ask" },
      });
      const thread = await newThread(bb);
      await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
        text: `Please run \`echo retried-${action}\` for me.`,
        requestId: `ask-${action}`,
      });
      const asked = await bb.follow(
        "sawyer",
        thread.id,
        (state) => settled(state) && state.requests.length === 1,
      );
      expect(asked.status).toBe("waiting");
      expect(toolsOf(asked)).toHaveLength(1);
      expect(toolsOf(asked)[0]!.output).toContain(
        "needs a person's approval first",
      );
      expect(JSON.stringify(asked.messages.at(-1)!.parts)).toContain(
        "I need approval",
      );
      const before = turns.length;

      // The person only answers. Nothing more is written in the thread.
      const response = await bb.request(
        "sawyer",
        "POST",
        `/api/v1/approvals/${thread.id}/requests/${asked.requests[0]!.id}`,
        { action },
      );
      expect(response.status).toBe(200);
      const done = await bb.follow(
        "sawyer",
        thread.id,
        (state) =>
          settled(state) &&
          toolsOf(state).length === 2 &&
          toolsOf(state)[1]!.status !== "running",
      );
      // The answer began a run of the agent's own: it was told who approved and what to do.
      expect(turns[before]).toContain(
        'user: <meta kind="report">Approved: Run commands',
      );
      expect(turns[before]).toContain("Sawyer approved this");
      expect(turns[before]).toContain("Do it now");
      // Its retry, which nobody asked for again, went through.
      expect(people(done)).toBe(1);
      expect(toolsOf(done)[1]).toMatchObject({ name: "bash", status: "done" });
      expect(toolsOf(done)[1]!.output).toContain(`retried-${action}`);
      expect(done.requests).toEqual([]);
      expect(done.status).toBe("idle");
      // In the order it happened: refused, answered, run, reported.
      const row = answered(done);
      expect(row).toBeGreaterThan(0);
      expect(
        done.messages
          .slice(0, row)
          .flatMap((message) => toolsOf({ ...done, messages: [message] })),
      ).toHaveLength(1);
      expect(JSON.stringify(done.messages.at(-1)!.parts)).toContain(
        `It printed: retried-${action}`,
      );
    }, 30_000);
  }

  it("gives the agent a turn when a person says no, and nothing is run", async () => {
    await bb.api("sawyer", "PUT", "/api/v1/approvals/rules", {
      rules: { "tool:bash": "ask" },
    });
    const thread = await newThread(bb);
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "Please run `echo never` for me.",
      requestId: "ask-deny",
    });
    const asked = await bb.follow(
      "sawyer",
      thread.id,
      (state) => settled(state) && state.requests.length === 1,
    );
    const response = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/approvals/${thread.id}/requests/${asked.requests[0]!.id}`,
      { action: "deny" },
    );
    expect(response.status).toBe(200);
    const done = await bb.follow(
      "sawyer",
      thread.id,
      (state) =>
        settled(state) &&
        JSON.stringify(state.messages.at(-1)!.parts).includes("I will not run"),
    );
    expect(toolsOf(done)).toHaveLength(1);
    expect(people(done)).toBe(1);
  }, 30_000);
});
