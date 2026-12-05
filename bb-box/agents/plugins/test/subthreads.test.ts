import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  definePlugin,
  type ServerApi,
  threadHost,
} from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type {
  Resource,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { machines } from "../machines/contract.ts";
import type { SubThread } from "../subthreads/contract.ts";
import {
  MAX_WORKING_SUBTHREADS,
  noteOf,
  REPORTED,
  subthreadsPlugin,
} from "../subthreads/server.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
  toolsOf,
} from "./helpers.ts";

const stateOf = (bb: Bb, threadId: string) =>
  bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);

const subsOf = async (bb: Bb, threadId: string) =>
  (
    await bb.api<{ subthreads: SubThread[] }>(
      "sawyer",
      "GET",
      `/api/v1/subthreads/${threadId}`,
    )
  ).subthreads;

/** The rows sub-threads' word became in a thread, in order. */
const rowsOf = (state: ThreadState) =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "row" && part.kind === REPORTED ? [part] : [],
    ),
  );

const textOf = (message: ThreadState["messages"][number] | undefined) =>
  (message?.parts ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

/** The thread once `count` reports have arrived and the agent has had its turn for the last. */
const reported = (bb: Bb, threadId: string, count: number) =>
  bb.follow(
    "sawyer",
    threadId,
    (state) =>
      settled(state) &&
      rowsOf(state).length >= count &&
      textOf(state.messages.at(-1)) === "Noted.",
  );

const start = async (bb: Bb, threadId: string, title: string, task: string) => {
  const { call } = await callTool(bb, threadId, "subthread", {
    action: "start",
    title,
    task,
  });
  const id = /Started sub-thread (\S+),/.exec(call.output ?? "")?.[1];
  return { call, id: id! };
};

/** Reads a picture as the web app does for a reply's `![](path)`, in this thread or another. */
const pictures = definePlugin({
  manifest: { id: "pictures-under-test" },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    bb.agent.extend({
      tools: [
        defineTool({
          name: "file_media",
          description: "Read a picture",
          parameters: Type.Object({
            path: Type.String(),
            kept: Type.Optional(Type.Boolean()),
            threadId: Type.Optional(Type.String()),
          }),
          execute: async ({ threadId, ...input }) => ({
            output: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  await bb.call(machines.readMedia, {
                    threadId: threadId ?? thread.id,
                    ...input,
                  }),
                ),
              },
            ],
          }),
        }),
      ],
    });
  },
});

// A command that is waited for, so that the sub-thread running it stays at work.
const SLOW = `/tool bash ${JSON.stringify({ command: "sleep 8" })}`;
/** Outlasts starting a full set of sub-threads one by one; each is stopped before it ends. */
const SLOWER = `/tool bash ${JSON.stringify({ command: "sleep 120" })}`;

describe("sub-threads", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment(
      { AGENTS_SANDBOX: "stand-in", AGENTS_FOREGROUND_MS: "30000" },
      [subthreadsPlugin, pictures],
    );
  });
  afterAll(() => bb.close());

  it("starts a thread of its own, lists it, and brings its report back with a turn", async () => {
    const parent = await newThread(bb);
    const task = "Count the files in /workspace/bb and report the number.";
    const started = await start(bb, parent.id, "Count files", task);
    expect(started.call.status).toBe("done");
    expect(started.call.output).toContain('"Count files"');
    expect(started.call.output).toContain("Do not wait for it.");

    const child = await bb.api<ThreadSummary>(
      "sawyer",
      "GET",
      `/api/v1/threads/${started.id}`,
    );
    expect(child).toMatchObject({
      kind: "sub",
      parentId: parent.id,
      createdBy: "sawyer",
      title: "Count files",
    });
    const { threads } = await bb.api<{ threads: ThreadSummary[] }>(
      "sawyer",
      "GET",
      "/api/v1/threads",
    );
    expect(threads.find((thread) => thread.id === started.id)?.parentId).toBe(
      parent.id,
    );

    // The report arrives by itself: a row for people, and a turn for the agent.
    const state = await reported(bb, parent.id, 1);
    const rows = rowsOf(state);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: "Count files reported",
      detail: expect.stringContaining(`You said: ${task}`),
    });
    // What the agent was told is not shown to people: its "Noted." is the turn the note gave it.
    expect(textOf(state.messages.at(-1))).toBe("Noted.");

    expect(state.resources).toHaveLength(1);
    expect(state.resources[0]).toMatchObject({
      kind: "thread",
      ownership: "owned",
      title: "Count files",
      data: { threadId: started.id },
      state: { status: "done" },
    });
    const listed = await subsOf(bb, parent.id);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: started.id,
      status: "done",
      reports: 1,
      task,
    });
    const tool = await callTool(bb, parent.id, "subthread", { action: "list" });
    expect(tool.call.output).toBe(`- ${started.id} [done] Count files`);

    // The sub-thread got the task and nothing else, and is not a person's to write in.
    const theirs = await stateOf(bb, started.id);
    expect(
      theirs.messages.filter((message) => message.role === "user").map(textOf),
    ).toEqual([task]);
    const written = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/threads/${started.id}/messages`,
      {
        text: "hello",
        requestId: "person-1",
      },
    );
    expect(written.status).toBe(409);

    // More to do goes to the same thread, and its next answer is reported like the first.
    const more = await callTool(bb, parent.id, "subthread", {
      action: "message",
      id: started.id,
      task: "Now count the folders.",
    });
    expect(more.call.status).toBe("done");
    const again = await reported(bb, parent.id, 2);
    expect(rowsOf(again).map((row) => row.detail)).toEqual([
      expect.stringContaining(`You said: ${task}`),
      expect.stringContaining("You said: Now count the folders."),
    ]);
    expect((await subsOf(bb, parent.id))[0]).toMatchObject({
      status: "done",
      reports: 2,
    });
    expect(
      (await stateOf(bb, started.id)).messages.filter(
        (message) => message.role === "user",
      ),
    ).toHaveLength(2);
  });

  it("shows the pictures a report names in the thread that passes it on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agents-report-shots-"));
    const relayed = join(dir, "relayed.png");
    const looked = join(dir, "looked.png");
    writeFileSync(relayed, "\x89PNG relayed");
    writeFileSync(looked, "\x89PNG looked");
    const parent = await newThread(bb);
    // The echo model's report repeats its task, so it shows both pictures, which it keeps.
    const started = await start(
      bb,
      parent.id,
      "Shots",
      `![one](${relayed}) ![two](${looked})`,
    );
    await reported(bb, parent.id, 1);
    const media = async (input: {
      path: string;
      kept?: boolean;
      threadId?: string;
    }) =>
      JSON.parse(
        (await callTool(bb, parent.id, "file_media", input)).call
          .output as string,
      ) as {
        data: string | null;
      };
    const text = (read: { data: string | null }) =>
      read.data === null
        ? null
        : Buffer.from(read.data, "base64").toString("utf8");
    for (let tries = 0; tries < 40; tries++) {
      if (
        (await media({ path: looked, kept: true, threadId: started.id }))
          .data !== null
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // The files go: only what the sub-thread kept is left of them.
    rmSync(dir, { recursive: true });
    expect(text(await media({ path: relayed, kept: true }))).toBeNull();

    // A reply that passes the report on keeps its pictures from what the sub-thread kept.
    await bb.api("sawyer", "POST", `/api/v1/threads/${parent.id}/messages`, {
      text: `![one](${relayed})`,
      requestId: "relay-pictures",
    });
    await bb.follow("sawyer", parent.id, settled);
    let kept: string | null = null;
    for (let tries = 0; tries < 40 && kept === null; tries++) {
      kept = text(await media({ path: relayed, kept: true }));
      if (kept === null)
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(kept).toBe("\x89PNG relayed");
    // One a reply of its own did not keep is found there when it is looked at.
    expect(text(await media({ path: looked }))).toBe("\x89PNG looked");
    expect(text(await media({ path: join(dir, "never.png") }))).toBeNull();
  });

  it("tells the agent whose word it is, and that the person has not seen it", () => {
    const report = {
      childId: "thr_1",
      title: "Count files",
      text: "There are 12.",
    };
    const reportedNote = noteOf({ ...report, outcome: "reported" });
    expect(reportedNote).toContain(
      '[Your sub-thread "Count files" (id thr_1) has reported back. This is its report.]\n\nThere are 12.',
    );
    expect(reportedNote).toContain("The user has not read it");
    expect(noteOf({ ...report, outcome: "failed", text: "No key." })).toContain(
      '[Your sub-thread "Count files" (id thr_1) failed before it could report: No key.]',
    );
  });

  it("lists the models there are, and starts a sub-thread on the one it is given", async () => {
    const parent = await newThread(bb);
    const listed = await callTool(bb, parent.id, "subthread", {
      action: "models",
    });
    expect(listed.call.status).toBe("done");
    expect(listed.call.output).toBe(
      "Default: echo/echo-1\n- echo/echo-1 (Echo)",
    );

    const { call } = await callTool(bb, parent.id, "subthread", {
      action: "start",
      task: "Say hello.",
      model: "echo/echo-1",
      thinking: "off",
    });
    expect(call.status).toBe("done");
    const id = /Started sub-thread (\S+),/.exec(call.output ?? "")?.[1];
    const child = await bb.api<ThreadSummary>(
      "sawyer",
      "GET",
      `/api/v1/threads/${id}`,
    );
    expect(child).toMatchObject({
      parentId: parent.id,
      model: "echo/echo-1",
      thinking: "off",
    });
    await reported(bb, parent.id, 1);
  });

  it("refuses a model that is not offered, and starts nothing", async () => {
    const parent = await newThread(bb);
    const { call } = await callTool(bb, parent.id, "subthread", {
      action: "start",
      task: "Say hello.",
      model: "nobody/no-such-model",
    });
    expect(call.status).toBe("error");
    expect(call.output).toContain('Unknown model "nobody/no-such-model"');
    expect(call.output).toContain('Use action "models"');
    expect(await subsOf(bb, parent.id)).toEqual([]);
    const { threads } = await bb.api<{ threads: ThreadSummary[] }>(
      "sawyer",
      "GET",
      "/api/v1/threads",
    );
    expect(threads.filter((thread) => thread.parentId === parent.id)).toEqual(
      [],
    );
  });

  it("reports a sub-thread that failed as a failure", async () => {
    const parent = await newThread(bb);
    await start(bb, parent.id, "Broken", "/fail the model fell over");
    const state = await reported(bb, parent.id, 1);
    expect(rowsOf(state)[0]).toMatchObject({
      title: "Broken failed",
      status: "error",
    });
    expect(rowsOf(state)[0]!.detail).toContain("the model fell over");
    expect(state.resources[0]).toMatchObject({
      kind: "thread",
      state: { status: "failed" },
    });
    expect((await subsOf(bb, parent.id))[0]).toMatchObject({
      status: "failed",
    });
  });

  it("does not let a sub-thread start sub-threads of its own", async () => {
    const parent = await newThread(bb);
    const task = `/tool subthread ${JSON.stringify({ action: "start", task: "Go deeper" })}`;
    const started = await start(bb, parent.id, "Nested", task);
    await reported(bb, parent.id, 1);
    const call = toolsOf(await stateOf(bb, started.id)).at(-1)!;
    expect(call.status).toBe("error");
    expect(call.output).toContain(
      "A sub-thread cannot start sub-threads of its own",
    );
    expect(await subsOf(bb, started.id)).toEqual([]);
  });

  it("deletes a sub-thread with the thread that started it, at work or not, and breaks nothing", async () => {
    const parent = await newThread(bb);
    const task = `/tool bash ${JSON.stringify({ command: "sleep 2; echo late" })}`;
    const started = await start(bb, parent.id, "Orphan", task);
    const done = await start(bb, parent.id, "Done already", "Say hello");
    await bb.follow("sawyer", done.id, settled);
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${parent.id}`);
    // Neither is left: a sub-thread is in nobody's list, so nobody could have deleted it after.
    for (const id of [started.id, done.id]) {
      expect(
        (await bb.request("sawyer", "GET", `/api/v1/threads/${id}`)).status,
      ).toBe(404);
      expect(
        (await bb.request("sawyer", "GET", `/api/v1/threads/${id}/state`))
          .status,
      ).toBe(404);
    }
    const gone = await bb.request(
      "sawyer",
      "GET",
      `/api/v1/subthreads/${parent.id}`,
    );
    expect(gone.status).toBe(404);
    const other = await newThread(bb);
    await start(bb, other.id, "Still works", "Say hello");
    expect(rowsOf(await reported(bb, other.id, 1))).toHaveLength(1);
  });

  it("lets only so many work at once, and stops one for the agent or a person", async () => {
    const parent = await newThread(bb);
    const ids: string[] = [];
    for (let index = 0; index < MAX_WORKING_SUBTHREADS; index++) {
      const started = await start(bb, parent.id, `Slow ${index}`, SLOWER);
      expect(started.call.status).toBe("done");
      ids.push(started.id);
    }
    expect((await subsOf(bb, parent.id)).map((sub) => sub.status)).toEqual(
      ids.map(() => "working"),
    );
    const over = await callTool(bb, parent.id, "subthread", {
      action: "start",
      task: "One more",
    });
    expect(over.call.status).toBe("error");
    expect(over.call.output).toContain(
      `There are already ${MAX_WORKING_SUBTHREADS} sub-threads at work`,
    );

    // The agent stops one: it is told in the tool's result, and people get a row.
    const stopped = await callTool(bb, parent.id, "subthread", {
      action: "stop",
      id: ids[0],
    });
    expect(stopped.call.output).toContain(
      `Stopped sub-thread ${ids[0]}, "Slow 0".`,
    );
    expect(rowsOf(stopped.state).map((row) => row.title)).toEqual([
      "Slow 0 was stopped",
    ]);
    expect(stopped.state.resources[0]).toMatchObject({
      state: { status: "stopped" },
    });
    await bb.follow(
      "sawyer",
      ids[0]!,
      (state) => !state.busy && state.status !== "working",
    );

    // A person stops one from the app, by the operation and by the resource's action.
    const byHand = await bb.api<SubThread>(
      "sawyer",
      "POST",
      `/api/v1/subthreads/${parent.id}/${ids[1]}/stop`,
    );
    expect(byHand).toMatchObject({ id: ids[1], status: "stopped" });
    const resource = (await stateOf(bb, parent.id)).resources.find(
      (one: Resource) =>
        (one.data as { threadId?: string }).threadId === ids[2],
    )!;
    await bb.api(
      "sawyer",
      "POST",
      `/api/v1/resources/${parent.id}/${resource.id}/actions/stop`,
    );
    expect((await subsOf(bb, parent.id)).map((sub) => sub.status)).toEqual(
      ids.map((_, index) => (index < 3 ? "stopped" : "working")),
    );
    const missing = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/subthreads/${parent.id}/nope/stop`,
    );
    expect(missing.status).toBe(404);

    // With room again, another starts. A stop gives the agent no turn of its own.
    const next = await start(bb, parent.id, "After", "Say hello");
    expect(next.call.status).toBe("done");
    const state = await reported(bb, parent.id, 4);
    expect(rowsOf(state).map((row) => row.title)).toEqual([
      "Slow 0 was stopped",
      "Slow 1 was stopped",
      "Slow 2 was stopped",
      "After reported",
    ]);
    expect(
      state.messages.map(textOf).filter((text) => text === "Noted."),
    ).toHaveLength(1);
    for (const id of ids.slice(3)) {
      await bb.api(
        "sawyer",
        "POST",
        `/api/v1/subthreads/${parent.id}/${id}/stop`,
      );
    }
    // It starts MAX_WORKING_SUBTHREADS threads: ~28 s on an idle machine, past 30 s on a busy one.
  }, 90_000);
});

/** Whether sub-threads have a question for a person, for the test below. */
let asking = false;

/** Stands in for a plugin whose request a sub-thread can wait on. */
const askPlugin = definePlugin({
  manifest: {
    id: "ask",
    name: "Ask",
    description: "Has sub-threads wait, for tests.",
  },
  server(bb) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    bb.add(threadHost.requests, {
      id: "ask",
      list: async () =>
        asking && (await thread.info()).parentId !== null
          ? [
              {
                id: "ask-1",
                plugin: "ask",
                kind: "question",
                title: "May I?",
                createdAt: 0,
              },
            ]
          : [],
      watch: async () => () => {},
    });
  },
});

describe("a sub-thread that waits on a person", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [subthreadsPlugin, askPlugin]);
  });
  afterAll(() => bb.close());

  it("is listed as waiting without waking the thread that started it", async () => {
    asking = true;
    const parent = await newThread(bb);
    const started = await start(bb, parent.id, "Needs a yes", "Say hello");

    // The sub-thread comes to rest with a question for a person.
    const theirs = await bb.follow(
      "sawyer",
      started.id,
      (state) => state.status === "waiting",
    );
    expect(theirs.requests).toHaveLength(1);
    let listed = await subsOf(bb, parent.id);
    for (
      let tries = 0;
      listed[0]?.status !== "waiting" && tries < 100;
      tries++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      listed = await subsOf(bb, parent.id);
    }
    expect(listed[0]).toMatchObject({
      id: started.id,
      status: "waiting",
      reports: 0,
    });
    const state = await stateOf(bb, parent.id);
    expect(state.resources[0]).toMatchObject({
      kind: "thread",
      state: { status: "waiting" },
    });
    expect(rowsOf(state)).toEqual([]);
    expect(state.messages.map(textOf)).not.toContain("Noted.");

    // Once nothing is waited for, its next answer is reported as any other.
    asking = false;
    await callTool(bb, parent.id, "subthread", {
      action: "message",
      id: started.id,
      task: "Carry on",
    });
    const after = await reported(bb, parent.id, 1);
    expect(rowsOf(after).map((row) => row.title)).toEqual([
      "Needs a yes reported",
    ]);
    expect((await subsOf(bb, parent.id))[0]).toMatchObject({
      status: "done",
      reports: 1,
    });
  });
});

describe("what a sub-thread asks a person, and stopping", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({
      AGENTS_SANDBOX: "stand-in",
      AGENTS_FOREGROUND_MS: "30000",
    });
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  const setRules = (rules: Record<string, string>) =>
    bb.api("sawyer", "PUT", "/api/v1/approvals/rules", { rules });
  /** The thread once it lists `count` requests and says that it waits on a person. */
  const asking = (threadId: string, count: number) =>
    bb.follow(
      "sawyer",
      threadId,
      (state) => state.requests.length === count && state.status === "waiting",
    );
  const QUESTION = { question: "Which branch?", choices: ["main", "next"] };

  it("asks a sub-thread's approval on the thread that started it, and takes the answer for it", async () => {
    const parent = await newThread(bb);
    await setRules({ "tool:bash": "ask" });
    const started = await start(
      bb,
      parent.id,
      "Runs a command",
      `/tool bash ${JSON.stringify({ command: "echo from-the-child" })}`,
    );
    // Asked, not allowed and not refused for good: the request waits, listed on the parent.
    const waiting = await asking(parent.id, 1);
    expect(waiting.status).toBe("waiting");
    const request = waiting.requests[0]!;
    expect(request).toMatchObject({
      plugin: "approvals",
      kind: "approval",
      title: "Run commands",
      detail: "echo from-the-child",
      answer: "approvals.answer",
      threadId: started.id,
      from: "Runs a command",
    });
    const child = await stateOf(bb, started.id);
    expect(child.requests.map((one) => one.id)).toEqual([request.id]);
    expect(JSON.stringify(child.messages)).not.toContain("from-the-child\\n");
    // The sub-thread's own row says so a moment after its request is listed.
    await vi.waitFor(async () =>
      expect((await subsOf(bb, parent.id))[0]).toMatchObject({
        status: "waiting",
        reports: 0,
      }),
    );
    expect(rowsOf(waiting)).toEqual([]);

    // Someone who may not write in the parent may not answer for its sub-thread.
    const path = `/api/v1/approvals/${started.id}/requests/${request.id}`;
    const stranger = await bb.request("maya", "POST", path, { action: "once" });
    expect([403, 404]).toContain(stranger.status);
    // The answer is given in the sub-thread, which is told and carries on; then it reports.
    expect(
      (await bb.request("sawyer", "POST", path, { action: "once" })).status,
    ).toBe(200);
    const after = await reported(bb, parent.id, 1);
    expect(after.requests).toEqual([]);
    expect(rowsOf(after).map((row) => row.title)).toEqual([
      "Runs a command reported",
    ]);
    expect(JSON.stringify((await stateOf(bb, started.id)).messages)).toContain(
      "Sawyer allowed: Run commands",
    );
    expect((await subsOf(bb, parent.id))[0]).toMatchObject({
      status: "done",
      reports: 1,
    });
    await setRules({ "tool:bash": "allow" });
  });

  it("asks a sub-thread's question on the thread that started it", async () => {
    const parent = await newThread(bb);
    const started = await start(
      bb,
      parent.id,
      "Has a question",
      `/tool ask_user ${JSON.stringify(QUESTION)}`,
    );
    const waiting = await asking(parent.id, 1);
    const request = waiting.requests[0]!;
    expect(request).toMatchObject({
      plugin: "ask",
      kind: "question",
      title: QUESTION.question,
      answer: "ask.answer",
      threadId: started.id,
      from: "Has a question",
    });
    const path = `/api/v1/ask/${started.id}/requests/${request.id}`;
    expect(
      (await bb.request("sawyer", "POST", path, { action: "1" })).status,
    ).toBe(200);
    const after = await reported(bb, parent.id, 1);
    expect(after.requests).toEqual([]);
    expect(JSON.stringify((await stateOf(bb, started.id)).messages)).toContain(
      "answered: next",
    );
  });

  it("stops a thread's sub-threads when the thread is stopped, working or waiting", async () => {
    const parent = await newThread(bb);
    const slow = await start(bb, parent.id, "Slow one", SLOW);
    const asks = await start(
      bb,
      parent.id,
      "Asks one",
      `/tool ask_user ${JSON.stringify(QUESTION)}`,
    );
    await asking(parent.id, 1);
    // The question is listed as soon as it is asked; the sub-thread then comes to rest on it.
    await bb.follow("sawyer", asks.id, (next) => next.status === "waiting");
    let listed = await subsOf(bb, parent.id);
    for (
      let tries = 0;
      listed[1]?.status !== "waiting" && tries < 100;
      tries++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      listed = await subsOf(bb, parent.id);
    }
    expect(listed.map((sub) => sub.status)).toEqual(["working", "waiting"]);

    await bb.api("sawyer", "POST", `/api/v1/threads/${parent.id}/stop`);
    expect((await subsOf(bb, parent.id)).map((sub) => sub.status)).toEqual([
      "stopped",
      "stopped",
    ]);
    const state = await stateOf(bb, parent.id);
    expect(state.requests).toEqual([]);
    expect(rowsOf(state).map((row) => row.title)).toEqual([
      "Slow one was stopped",
      "Asks one was stopped",
    ]);
    expect(rowsOf(state)[0]!.detail).toBe(
      "It was stopped with the thread that started it.",
    );
    // The sub-threads themselves came to rest: the command was cut short, the question withdrawn.
    const stopped = await bb.follow(
      "sawyer",
      slow.id,
      (next) => !next.busy && next.status !== "working",
    );
    expect(
      stopped.messages.findLast((message) => message.role === "assistant")
        ?.status,
    ).toBe("aborted");
    expect((await stateOf(bb, asks.id)).requests).toEqual([]);
    // Nobody is woken for a stop.
    expect(state.messages.map(textOf)).not.toContain("Noted.");
  });

  it("does not take a person's message in a sub-thread", async () => {
    const parent = await newThread(bb);
    const started = await start(bb, parent.id, "Says hello", "Say hello");
    await reported(bb, parent.id, 1);
    const sent = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/threads/${started.id}/messages`,
      {
        text: "And another thing",
        requestId: "by-hand-1",
      },
    );
    expect(sent.status).toBe(409);
    expect(JSON.stringify(await sent.json())).toContain(
      "Only the thread that started this one writes in it",
    );
    expect(
      JSON.stringify((await stateOf(bb, started.id)).messages),
    ).not.toContain("And another thing");
  });
});
