import { definePlugin, type ServerApi, threads } from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askPlugin } from "../ask/server.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";

const WHERE = {
  question: "Where does bb-150k live?",
  choices: [
    "github.com/sawyer/bb-150k",
    "~/projects/bb-150k",
    "It is not cloned yet",
  ],
};

/**
 * A tool that starts a thread from the thread it is called in. The sub-thread is then told, as
 * the host would tell it, to ask a question.
 */
const SUB_TEXT = `/tool ask_user ${JSON.stringify(WHERE)}`;

const spawnPlugin = definePlugin({
  manifest: {
    id: "spawn-ask-test",
    name: "Spawn",
    description: "Starts a sub-thread that asks a question, for tests.",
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

describe("ask", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [askPlugin, spawnPlugin]);
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  const stateOf = (threadId: string, user = "sawyer") =>
    bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`);
  const answer = (
    threadId: string,
    requestId: string,
    body: object,
    user = "sawyer",
  ) =>
    bb.request(
      user,
      "POST",
      `/api/v1/ask/${threadId}/requests/${requestId}`,
      body,
    );
  /** The thread once the agent has had the turn an answer gives it, and has come to rest. */
  const afterAnswer = (threadId: string, user = "sawyer") =>
    bb.follow(
      user,
      threadId,
      (next) =>
        settled(next) &&
        next.messages.some((message) =>
          message.parts.some(
            (part) => part.type === "row" && part.kind === "ask.answered",
          ),
        ) &&
        // The echo model acknowledges the note and stops.
        JSON.stringify(next.messages.at(-1)!.parts).includes("Noted."),
    );
  /** A thread that has asked `WHERE`, and the request that made. */
  const asked = async (
    user = "sawyer",
    body: object = {},
    args: object = {},
  ) => {
    const thread = await newThread(bb, user, body);
    const { state, call } = await callTool(
      bb,
      thread.id,
      "ask_user",
      { ...WHERE, ...args },
      user,
    );
    expect(call.status).toBe("done");
    expect(state.requests).toHaveLength(1);
    return { threadId: thread.id, state, request: state.requests[0]! };
  };

  it("puts a question to the people of the thread, with its choices, and waits", async () => {
    const { threadId, state, request } = await asked();
    expect(request).toMatchObject({
      plugin: "ask",
      kind: "question",
      title: WHERE.question,
      data: { choices: WHERE.choices, allowOther: true },
      actions: [
        { id: "0", label: WHERE.choices[0] },
        { id: "1", label: WHERE.choices[1] },
        { id: "2", label: WHERE.choices[2] },
        { id: "dismiss", label: "Skip" },
      ],
      answer: "ask.answer",
    });
    expect(state.status).toBe("waiting");
    expect(JSON.stringify(state.messages)).toContain("stop and wait");

    // The same question again is the same request.
    const again = await callTool(bb, threadId, "ask_user", WHERE);
    expect(String(again.call.output)).toContain("already asked");
    expect(again.state.requests).toHaveLength(1);

    // And there is a limit to how many can be open at once.
    await callTool(bb, threadId, "ask_user", { question: "Two?" });
    await callTool(bb, threadId, "ask_user", { question: "Three?" });
    const fourth = await callTool(bb, threadId, "ask_user", {
      question: "Four?",
    });
    expect(fourth.call.status).toBe("error");
    expect(fourth.state.requests).toHaveLength(3);
    // A question with no choices is answered in the person's own words, or skipped.
    expect(fourth.state.requests[1]).toMatchObject({
      title: "Two?",
      data: { choices: [], allowOther: true },
      actions: [{ id: "dismiss", label: "Skip" }],
    });
  });

  it("takes a choice as the answer, tells the agent, and clears the question", async () => {
    const { threadId, request } = await asked();
    // Not a choice, and not from nobody.
    expect((await answer(threadId, request.id, { action: "7" })).status).toBe(
      400,
    );
    expect((await answer(threadId, request.id, {})).status).toBe(400);
    expect((await answer(threadId, "q-none", { action: "0" })).status).toBe(
      404,
    );

    expect((await answer(threadId, request.id, { action: "1" })).status).toBe(
      200,
    );
    const told = await afterAnswer(threadId);
    const text = JSON.stringify(told.messages);
    expect(text).toContain("Sawyer answered: ~/projects/bb-150k");
    expect(text).toContain(WHERE.question);
    expect(told.requests).toEqual([]);
    expect(told.status).toBe("idle");
    // It is answered once.
    expect((await answer(threadId, request.id, { action: "0" })).status).toBe(
      409,
    );
  });

  it("takes an answer in the person's own words, unless the question does not", async () => {
    const open = await asked();
    const typed = "It moved to github.com/tidewater/bb-150k last week";
    expect(
      (await answer(open.threadId, open.request.id, { text: typed })).status,
    ).toBe(200);
    expect(
      JSON.stringify((await afterAnswer(open.threadId)).messages),
    ).toContain(`Sawyer answered: ${typed}`);

    const closed = await asked("sawyer", {}, { allow_other: false });
    expect(closed.request.data).toEqual({
      choices: WHERE.choices,
      allowOther: false,
    });
    expect(
      (await answer(closed.threadId, closed.request.id, { text: typed }))
        .status,
    ).toBe(400);
    expect((await stateOf(closed.threadId)).requests).toHaveLength(1);
  });

  it("tells the agent when the person skips the question", async () => {
    const { threadId, request } = await asked();
    expect(
      (await answer(threadId, request.id, { action: "dismiss" })).status,
    ).toBe(200);
    const told = await afterAnswer(threadId);
    expect(JSON.stringify(told.messages)).toContain(
      "Sawyer skipped the question",
    );
    expect(told.requests).toEqual([]);
  });

  it("lets only the thread's creator answer, in a shared thread every member reads", async () => {
    const { threadId } = await asked("sawyer", { private: false });
    // Someone who is not a member cannot see the thread, let alone answer.
    const seen = await stateOf(threadId, "maya");
    expect(seen.requests).toHaveLength(1);
    const outside = await answer(
      threadId,
      seen.requests[0]!.id,
      { action: "0" },
      "jon",
    );
    expect(outside.status).toBeGreaterThanOrEqual(400);
    // Maya sees the question, and it is not hers to answer.
    const refused = await answer(
      threadId,
      seen.requests[0]!.id,
      { action: "0" },
      "maya",
    );
    expect([
      refused.status,
      ((await refused.json()) as { error: string }).error,
    ]).toEqual([403, "Only Sawyer, who created this thread, can write in it."]);
    expect((await stateOf(threadId)).requests).toHaveLength(1);
    expect(
      (await answer(threadId, seen.requests[0]!.id, { action: "0" })).status,
    ).toBe(200);
    const told = await afterAnswer(threadId);
    expect(JSON.stringify(told.messages)).toContain(
      `Sawyer answered: ${WHERE.choices[0]}`,
    );
    expect(told.requests).toEqual([]);
  });

  it("asks from a thread that another thread started for a person", async () => {
    const parent = await newThread(bb);
    const spawned = await callTool(bb, parent.id, "spawn", {});
    expect(spawned.call.status).toBe("done");
    const subId = String(spawned.call.output).trim();
    const sub = await bb.follow(
      "sawyer",
      subId,
      (next) => settled(next) && next.requests.length > 0,
    );
    expect(sub.status).toBe("waiting");
    expect(sub.requests).toHaveLength(1);
    expect(sub.requests[0]).toMatchObject({
      plugin: "ask",
      kind: "question",
      title: WHERE.question,
    });
  });

  it("takes back what was asked when the thread's work is stopped", async () => {
    const { threadId, request } = await asked();
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/stop`);
    expect((await stateOf(threadId)).requests).toEqual([]);
    // What was taken back cannot be answered.
    expect((await answer(threadId, request.id, { action: "0" })).status).toBe(
      409,
    );
  });
});
