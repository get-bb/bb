import {
  createPendingInteraction,
  setPendingInteractionInterrupted,
  getOwnerUserId,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { turnRequestEventDataSchema } from "@bb/domain";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addPerson,
  agentOf,
  give,
  ownerOf,
  type TestCaller,
  type TestPerson,
} from "../helpers/people.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedThreadFixture, seedThreadRuntimeState } from "../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";
import {
  createQueuedThreadMessage,
  getQueuedThreadMessage,
} from "../helpers/message-queue.js";

let server: RunningTestServer;
let owner: TestCaller;
let sam: TestPerson;
let thread: string;
let project: string;

beforeEach(async () => {
  server = await startTestServer();
  const fixture = seedThreadFixture(server, {
    environment: { path: "/tmp/notes" },
    thread: { status: "idle" },
  });
  thread = fixture.thread.id;
  project = fixture.project.id;
  seedThreadRuntimeState(server.deps, {
    environmentId: fixture.environment.id,
    providerThreadId: "provider-notes",
    threadId: thread,
  });
  owner = ownerOf(server);
});

afterEach(async () => {
  await server.close();
});

const say = (from: TestCaller, text: string) =>
  from.call("POST", "/people/notes", { threadId: thread, text });

const queue = (senderUserId: string | null, text: string) =>
  createQueuedThreadMessage(server.db, server.deps.hub, {
    threadId: thread,
    content: textInput(text),
    senderUserId,
    model: "gpt-5",
    reasoningLevel: "medium",
    permissionMode: "full",
    serviceTier: "default",
    waitingOn: { kind: "thread-busy" },
    sendAt: null,
    payload: { kind: "inline" },
    systemNotice: null,
  }).id;

/** Sends a message to the agent, and returns what only the agent reads. */
async function tellAgent(text: string): Promise<string[]> {
  const id = queue(getOwnerUserId(server.db), text);
  const sent = await owner.call(
    "POST",
    `/threads/${thread}/queued-messages/${id}/send`,
    { mode: "auto" },
  );
  expect(sent.status).toBe(200);
  server.db
    .update(threads)
    .set({ status: "idle" })
    .where(eq(threads.id, thread))
    .run();
  const last = listEvents(server.db, { threadId: thread })
    .filter((event) => event.type === "client/turn/requested")
    .at(-1)!;
  return turnRequestEventDataSchema
    .parse(JSON.parse(last.data))
    .input.flatMap((part) =>
      part.type === "text" && part.visibility === "agent-only"
        ? [part.text]
        : [],
    );
}

describe("messages between people", () => {
  it("need somebody else, and a role that writes", async () => {
    expect((await say(owner, "Hello?")).body.code).toBe("nobody_else_here");
    sam = addPerson(server, "Sam");
    expect((await say(sam, "Hi")).status).toBe(404);
    give(server.db, sam.id, "project", project, "viewer");
    expect((await say(sam, "Hi")).status).toBe(403);
    expect((await say(agentOf(server, thread), "Hi")).status).toBe(403);
    expect((await say(owner, "   ")).status).toBe(400);
  });

  it("show in the timeline, start nothing, and reach the agent with the next message to it", async () => {
    sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", project, "editor");
    expect(await tellAgent("One")).toEqual([]);
    const before = listEvents(server.db, { threadId: thread }).filter(
      ({ type }) => type === "client/turn/requested",
    ).length;

    expect((await say(sam, "Is the **plan** ok?")).status).toBe(200);
    expect((await say(owner, "Yes, but keep the old API")).status).toBe(200);
    expect((await owner.call("GET", `/threads/${thread}`)).body.status).toBe(
      "idle",
    );
    expect(
      listEvents(server.db, { threadId: thread }).filter(
        ({ type }) => type === "client/turn/requested",
      ),
    ).toHaveLength(before);
    const { rows } = (await sam.call("GET", `/threads/${thread}/timeline`))
      .body;
    expect(
      rows
        .filter(
          (row: { senderUserId?: string; kind: string }) =>
            row.kind === "system" && row.senderUserId !== undefined,
        )
        .map((row: { detail: string; senderUserId: string }) => [
          row.senderUserId,
          row.detail,
        ]),
    ).toEqual([
      [sam.id, "Is the **plan** ok?"],
      [getOwnerUserId(server.db), "Yes, but keep the old API"],
    ]);

    const [heard, ...rest] = await tellAgent("Two");
    expect(rest).toEqual([]);
    expect(heard).toContain("Sam: Is the **plan** ok?");
    expect(heard).toContain("Yes, but keep the old API");
    expect(await tellAgent("Three")).toEqual([]);
  });

  it("make the thread unread for the others only", async () => {
    sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", project, "editor");
    const isUnread = async (caller: TestCaller) => {
      const { lastReadAt, latestAttentionAt } = (
        await caller.call("GET", `/threads/${thread}`)
      ).body;
      return (lastReadAt ?? 0) < latestAttentionAt;
    };
    for (const one of [owner, sam])
      await one.call("POST", `/threads/${thread}/read`);
    expect([await isUnread(owner), await isUnread(sam)]).toEqual([
      false,
      false,
    ]);
    await new Promise((done) => setTimeout(done, 3));
    await say(sam, "Look at this");
    expect([await isUnread(owner), await isUnread(sam)]).toEqual([true, false]);
    await new Promise((done) => setTimeout(done, 3));
    await owner.call("POST", `/threads/${thread}/read`);
    await say(owner, "Nice");
    expect([await isUnread(owner), await isUnread(sam)]).toEqual([false, true]);
  });
});

it("lists what agents wait for, and whose message it is about", async () => {
  sam = addPerson(server, "Sam");
  const ask = (request: string) =>
    createPendingInteraction(server.db, {
      threadId: thread,
      turnId: "turn_1",
      providerId: "codex",
      providerThreadId: "provider-notes",
      providerRequestId: request,
      payload: "{}",
    }).id;
  const first = ask("one");
  const questions = async (from: TestCaller) =>
    (await from.call("GET", "/people/questions")).body.questions;
  expect(await questions(sam)).toEqual([]);
  expect(await questions(owner)).toEqual([
    expect.objectContaining({
      id: first,
      threadId: thread,
      personId: getOwnerUserId(server.db),
    }),
  ]);
  give(server.db, sam.id, "project", project, "editor");
  setPendingInteractionInterrupted(server.db, {
    id: first,
    statusReason: "done",
  });
  expect(await questions(sam)).toEqual([]);
  const id = queue(sam.id, "From Sam");
  await owner.call("POST", `/threads/${thread}/queued-messages/${id}/send`, {
    mode: "auto",
  });
  ask("two");
  expect(await questions(sam)).toEqual([
    expect.objectContaining({ threadId: thread, personId: sam.id }),
  ]);
});

it("lists waiting messages only of the threads that someone can see", async () => {
  sam = addPerson(server, "Sam");
  const id = queue(getOwnerUserId(server.db), "Not for everyone");
  const listed = async (from: TestCaller) => {
    const { status, body } = await from.call("GET", "/queued-messages");
    expect(status).toBe(200);
    return body.map((message: { id: string }) => message.id);
  };
  expect(await listed(owner)).toEqual([id]);
  expect(await listed(sam)).toEqual([]);
  give(server.db, sam.id, "project", project, "viewer");
  expect(await listed(sam)).toEqual([id]);
});

it("lets only the author or an Admin change a waiting message", async () => {
  sam = addPerson(server, "Sam");
  const lee = addPerson(server, "Lee");
  give(server.db, sam.id, "project", project, "editor");
  give(server.db, lee.id, "project", project, "editor");
  const id = queue(sam.id, "From Sam");
  const path = `/threads/${thread}/queued-messages/${id}`;
  const edit = async (from: TestCaller) =>
    (
      await from.call("PATCH", path, {
        input: textInput("Changed"),
        expectedUpdatedAt: getQueuedThreadMessage(server.db, id)!.updatedAt,
      })
    ).status;
  expect(await edit(lee)).toBe(403);
  expect((await lee.call("DELETE", path)).status).toBe(403);
  expect(await edit(sam)).toBe(200);
  expect(await edit(owner)).toBe(200);
  expect((await sam.call("DELETE", path)).status).toBe(200);
  const ofAgent = queue(null, "From an agent");
  expect(
    (await lee.call("DELETE", `/threads/${thread}/queued-messages/${ofAgent}`))
      .status,
  ).toBe(200);
});
