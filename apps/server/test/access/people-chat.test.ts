import {
  createPendingInteraction,
  setPendingInteractionInterrupted,
  createQueuedThreadMessage,
  getOwnerUserId,
  getQueuedThreadMessage,
  threads,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { turnRequestEventDataSchema } from "@bb/domain";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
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
  installTestBuiltinPlugin,
  type RunningTestServer,
} from "../helpers/test-app.js";

let server: RunningTestServer;
let owner: TestCaller;
let sam: TestPerson;
let thread: string;
let project: string;

beforeEach(async () => {
  server = await startTestServer();
  const fixture = seedThreadFixture(server, {
    environment: { path: "/tmp/chat" },
    thread: { status: "idle" },
  });
  thread = fixture.thread.id;
  project = fixture.project.id;
  seedThreadRuntimeState(server.deps, {
    environmentId: fixture.environment.id,
    providerThreadId: "provider-chat",
    threadId: thread,
  });
  owner = ownerOf(server);
});

afterEach(async () => {
  await server.close();
});

const say = (from: TestCaller, text: string) =>
  from.call("POST", "/plugins/services/call", {
    service: "bb--share",
    member: "sendMessage",
    input: { threadId: thread, text },
  });

const read = (from: TestCaller, id = thread, before?: number) =>
  from.call("POST", "/plugins/services/call", {
    service: "bb--share",
    ...(before === undefined
      ? { member: "room", id }
      : { member: "earlier", input: { threadId: id, before } }),
  });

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

describe("human-only chat", () => {
  beforeEach(async () => {
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    await installTestBuiltinPlugin(server, "share");
  });

  it("checks membership, read-only access and the caller on both pages", async () => {
    expect((await say(owner, "Hello?")).status).toBe(409);
    sam = addPerson(server, "Sam");
    expect((await read(sam)).status).toBe(404);
    expect((await say(sam, "Hi")).status).toBe(404);
    give(server.db, sam.id, "project", project, "viewer");
    expect((await read(sam)).status).toBe(200);
    expect((await say(sam, "Hi")).status).toBe(403);
    const agent = agentOf(server, thread);
    expect((await read(agent)).status).toBe(403);
    expect((await read(agent, thread, 5)).status).toBe(403);
    expect((await say(agent, "Hi")).status).toBe(403);
    expect((await say(owner, "   ")).status).toBe(400);
    expect(
      (
        await owner.call("POST", "/people/notes", {
          threadId: thread,
          text: "obsolete",
        })
      ).status,
    ).toBe(404);
  });

  it("persists separately without touching the timeline, unread state, or future prompts", async () => {
    sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", project, "editor");
    const history = () => listEvents(server.db, { threadId: thread });
    const before = history();
    const attention = async () =>
      (await owner.call("GET", `/threads/${thread}`)).body.latestAttentionAt;
    const unreadBefore = await attention();
    expect((await say(sam, "  Humans only  ")).status).toBe(200);
    const sdk = createBbSdk({
      transport: createHttpTransport({
        runtime: "node",
        baseUrl: server.baseUrl,
        fetch: async (input, init) => {
          const req = new Request(input, init);
          for (const [name, value] of Object.entries(owner.headers))
            req.headers.set(name, value);
          return fetch(req);
        },
      }),
    });
    expect(
      await sdk.experimental_people.writeNote({
        threadId: thread,
        text: "Sounds good",
      }),
    ).toEqual({ ok: true, progress: "complete" });
    expect(history()).toEqual(before);
    expect(await attention()).toEqual(unreadBefore);
    expect(await tellAgent("Continue")).toEqual([]);
    expect(JSON.stringify(history())).not.toContain("Humans only");
    await server.pluginService.setEnabled("bb--share", false);
    expect((await read(owner)).status).not.toBe(200);
    await server.pluginService.setEnabled("bb--share", true);
    expect((await read(sam)).body.result).toEqual({
      hasMore: false,
      messages: [
        expect.objectContaining({ authorId: sam.id, text: "Humans only" }),
        expect.objectContaining({
          authorId: getOwnerUserId(server.db),
          text: "Sounds good",
        }),
      ],
    });
    const other = seedThreadFixture(server).thread.id;
    expect((await read(owner, other)).body.result.messages).toEqual([]);
  });

  it("keeps images in the human room, with permission and thread checks on each fetch", async () => {
    sam = addPerson(server, "Sam");
    const content =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const file = { name: "tiny.png", content };
    const send = (caller: TestCaller, images: (typeof file)[], text = "") =>
      caller.call("POST", "/plugins/services/call", {
        service: "bb--share",
        member: "sendMessage",
        input: { threadId: thread, text, images },
      });
    const before = listEvents(server.db, { threadId: thread });
    expect(
      (
        await send(
          owner,
          [file, { ...file, content: "bm90IGFuIGltYWdl" }],
          "invalid",
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await send(
          owner,
          Array.from({ length: 5 }, () => file),
        )
      ).status,
    ).toBe(400);
    expect((await send(owner, [file])).status).toBe(200);
    expect(
      (
        await send(
          owner,
          [file, { ...file, name: "another.png" }],
          "Two images",
        )
      ).status,
    ).toBe(200);
    expect(listEvents(server.db, { threadId: thread })).toEqual(before);
    await server.pluginService.setEnabled("bb--share", false);
    await server.pluginService.setEnabled("bb--share", true);
    const page = (await read(owner)).body.result.messages;
    expect(page).toHaveLength(2);
    expect(page[0].images[0]).toEqual({
      id: expect.any(Number),
      name: file.name,
      width: 1,
      height: 1,
    });
    expect(page[1].images.map((item: { name: string }) => item.name)).toEqual([
      file.name,
      "another.png",
    ]);
    expect(JSON.stringify(page)).not.toContain(content);
    const get = (caller: TestCaller, threadId = thread) =>
      caller.call("POST", "/plugins/services/call", {
        service: "bb--share",
        member: "image",
        input: { threadId, id: page[0].images[0].id },
      });
    expect((await get(sam)).status).toBe(404);
    give(server.db, sam.id, "project", project, "viewer");
    expect((await send(sam, [file])).status).toBe(403);
    expect((await get(sam)).body.result).toEqual({
      mime: "image/png",
      content,
    });
    expect((await get(agentOf(server, thread))).status).toBe(403);
    expect((await get(owner, seedThreadFixture(server).thread.id)).status).toBe(
      404,
    );
  });

  it("pages backward with no gaps while new messages arrive", async () => {
    addPerson(server, "Sam");
    for (let i = 1; i <= 51; i++)
      expect((await say(owner, String(i))).status).toBe(200);
    const recent = (await read(owner)).body.result;
    expect(recent.hasMore).toBe(true);
    expect(recent.messages[0].text).toBe("2");
    expect(recent.messages.at(-1).text).toBe("51");
    await say(owner, "52");
    const first = (await read(owner, thread, recent.messages[0].id)).body
      .result;
    expect(first).toEqual({
      hasMore: false,
      messages: [expect.objectContaining({ text: "1" })],
    });
  });
});

it("lists what agents wait for, and whose message it is about", async () => {
  sam = addPerson(server, "Sam");
  const ask = (request: string) =>
    createPendingInteraction(server.db, {
      threadId: thread,
      turnId: "turn_1",
      providerId: "codex",
      providerThreadId: "provider-chat",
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
