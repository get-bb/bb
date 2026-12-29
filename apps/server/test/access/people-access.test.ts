import { removePerson, setHostSharing, setPrivate } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  addPerson,
  agentOf,
  callerWith,
  give,
  ownerOf,
} from "../helpers/people.js";
import {
  seedHost,
  seedProjectWithSource,
  seedThread,
  seedThreadFixture,
} from "../helpers/seed.js";
import {
  createTestDaemonHostKey,
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

let server: RunningTestServer;
let ids: {
  host: string;
  project: string;
  otherProject: string;
  thread: string;
  child: string;
  secret: string;
  elsewhere: string;
};

beforeEach(async () => {
  server = await startTestServer();
  const { host, project, thread } = seedThreadFixture(server);
  const other = seedProjectWithSource(server.deps, {
    hostId: host.id,
    name: "Other",
    path: "/tmp/other",
  }).project;
  const make = (projectId: string, extra: object = {}) =>
    seedThread(server.deps, { projectId, ...extra }).id;
  ids = {
    host: host.id,
    project: project.id,
    otherProject: other.id,
    thread: thread.id,
    child: make(project.id, { parentThreadId: thread.id }),
    secret: make(project.id),
    elsewhere: make(other.id),
  };
  setPrivate(server.db, { level: "thread", id: ids.secret, isPrivate: true });
});

afterEach(async () => {
  await server.close();
});

const threadIds = (body: { id: string }[]) => body.map(({ id }) => id).sort();

describe("what a person can reach", () => {
  it("hides everything from someone without a role, and gives the same answer as for something missing", async () => {
    const sam = addPerson(server, "Sam");
    expect((await sam.call("GET", "/threads")).body).toEqual([]);
    expect((await sam.call("GET", "/projects")).body).toEqual([]);
    const hidden = await sam.call("GET", `/threads/${ids.thread}`);
    const missing = await sam.call("GET", "/threads/thr_missing");
    expect(hidden.status).toBe(404);
    expect(hidden).toEqual(missing);
    for (const path of ["/plugins/updates", "/settings/machine-environment"])
      expect((await sam.call("GET", path)).status).toBe(403);
  });

  it("shows a viewer the project without its private threads, and lets them change nothing", async () => {
    const sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", ids.project, "viewer");
    expect(threadIds((await sam.call("GET", "/threads")).body)).toEqual(
      [ids.thread, ids.child].sort(),
    );
    expect((await sam.call("GET", "/threads/count")).body.total).toBe(2);
    expect((await sam.call("GET", `/threads/${ids.secret}`)).status).toBe(404);
    const send = await sam.call("POST", `/threads/${ids.thread}/send`, {
      input: [{ type: "text", text: "hi", mentions: [] }],
    });
    expect(send).toMatchObject({
      status: 403,
      body: { code: "access_denied" },
    });
    expect(
      (await sam.call("PATCH", `/threads/${ids.thread}`, { title: "x" }))
        .status,
    ).toBe(403);
    expect(
      (await sam.call("DELETE", `/threads/${ids.thread}`, {})).status,
    ).toBe(403);
    expect(
      (await sam.call("POST", "/files/list", { path: "/" })).status,
    ).not.toBe(200);
  });

  it("lets an editor rename and archive, but not delete or change the project", async () => {
    const sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", ids.project, "editor");
    const renamed = await sam.call("PATCH", `/threads/${ids.thread}`, {
      title: "New name",
    });
    expect(renamed).toMatchObject({ status: 200, body: { title: "New name" } });
    expect(
      (await sam.call("PATCH", `/projects/${ids.project}`, { name: "x" }))
        .status,
    ).toBe(403);
    expect(
      (await sam.call("DELETE", `/threads/${ids.thread}`, {})).status,
    ).toBe(403);
    expect(
      (
        await sam.call("PATCH", `/threads/${ids.thread}`, {
          parentThreadId: ids.elsewhere,
        })
      ).status,
    ).toBe(404);
  });

  it("shares one thread with its child threads and only the project's name", async () => {
    const sam = addPerson(server, "Sam");
    give(server.db, sam.id, "thread", ids.thread, "viewer");
    expect(threadIds((await sam.call("GET", "/threads")).body)).toEqual(
      [ids.thread, ids.child].sort(),
    );
    const projects = (await sam.call("GET", "/projects")).body;
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ id: ids.project, sources: [] });
    expect(
      (await sam.call("GET", `/projects/${ids.project}/files`)).status,
    ).toBe(404);
    expect(
      (await sam.call("GET", `/threads?projectId=${ids.otherProject}`)).status,
    ).toBe(404);
  });

  it("keeps read state, pins, sections, tabs and preferences apart", async () => {
    const sam = addPerson(server, "Sam");
    const owner = ownerOf(server);
    give(server.db, sam.id, "project", ids.project, "viewer");
    const section = await sam.call("POST", "/thread-sections", {
      name: "Mine",
    });
    expect(section.status).toBe(201);
    expect((await owner.call("GET", "/thread-sections")).body).toEqual([]);
    const pinned = await sam.call("POST", `/threads/${ids.thread}/pin`);
    expect(pinned.body.pinnedAt).toEqual(expect.any(Number));
    const moved = await sam.call("PATCH", `/threads/${ids.thread}`, {
      sectionId: section.body.id,
    });
    expect(moved).toMatchObject({
      status: 200,
      body: { sectionId: section.body.id },
    });
    const forOwner = (await owner.call("GET", `/threads/${ids.thread}`)).body;
    expect(forOwner).toMatchObject({ pinnedAt: null, sectionId: null });
    await owner.call("POST", `/threads/${ids.thread}/unread`);
    await sam.call("POST", `/threads/${ids.thread}/read`);
    expect(
      (await owner.call("GET", `/threads/${ids.thread}`)).body.lastReadAt,
    ).toBeNull();
    expect(
      (await sam.call("GET", `/threads/${ids.thread}`)).body.lastReadAt,
    ).toEqual(expect.any(Number));
    const tabs = await sam.call("PUT", `/threads/${ids.thread}/tabs`, {
      expectedRevision: 0,
      tabs: [],
    });
    expect(tabs.body.revision).toBe(1);
    expect(
      (await owner.call("GET", `/threads/${ids.thread}/tabs`)).body.revision,
    ).toBe(0);
  });

  it("starts threads outside projects only for people who work here, and only on shared machines", async () => {
    const sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", ids.project, "viewer");
    const start = (projectId: string) =>
      sam.call("POST", "/threads", {
        projectId,
        origin: "app",
        input: [{ type: "text", text: "hi", mentions: [] }],
        environment: { type: "project-default" },
      });
    expect((await start(PERSONAL_PROJECT_ID)).status).toBe(403);
    expect((await start(ids.project)).status).toBe(403);
    give(server.db, sam.id, "project", ids.project, "editor");
    setHostSharing(server.db, { hostId: ids.host, isShared: false });
    const refused = await start(ids.project);
    expect(refused.body.code).not.toBe(undefined);
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });

  it("shows people only their own devices", async () => {
    const sam = addPerson(server, "Sam");
    const lee = addPerson(server, "Lee");
    const [device] = (await sam.call("GET", "/access/credentials")).body
      .credentials;
    expect(device.label).toBe("Sam");
    expect(
      (await lee.call("DELETE", `/access/credentials/${device.id}`)).status,
    ).toBe(404);
    expect((await sam.call("GET", "/access/credentials")).status).toBe(200);
  });
});

describe("what an agent can reach", () => {
  it("reaches everything while only the owner can write to its thread", async () => {
    const agent = agentOf(server, ids.thread);
    expect((await agent.call("GET", "/threads")).body.length).toBe(4);
    give(
      server.db,
      addPerson(server, "Sam").id,
      "project",
      ids.project,
      "viewer",
    );
    expect((await agent.call("GET", "/threads")).body.length).toBe(4);
  });

  it("reaches only what everyone who can write to its thread reaches, and says so", async () => {
    const sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", ids.project, "editor");
    const agent = agentOf(server, ids.thread);
    expect(threadIds((await agent.call("GET", "/threads")).body)).toEqual(
      [ids.thread, ids.child].sort(),
    );
    const refused = await agent.call("GET", `/threads/${ids.elsewhere}`);
    expect(refused.status).toBe(404);
    expect(refused.body.message).toContain("everyone who can write");
    expect((await agent.call("POST", "/access/pairings")).status).toBe(403);
    // The owner's private thread keeps the owner's full reach.
    expect(
      (await agentOf(server, ids.secret).call("GET", "/threads")).body.length,
    ).toBe(4);
  });
});

describe("live updates", () => {
  const open = async (headers: Record<string, string>) => {
    const socket = new WebSocket(`${server.baseUrl.replace("http", "ws")}/ws`, {
      headers,
    });
    const messages: any[] = [];
    let code: number | null = null;
    socket.on("message", (data) => messages.push(JSON.parse(String(data))));
    socket.on("close", (value) => (code = value));
    await new Promise((resolve) => socket.once("open", resolve));
    return {
      messages,
      code: () => code,
      send: (message: object) => socket.send(JSON.stringify(message)),
      close: () => socket.close(),
    };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  it("sends a person only what they can see, and only their own read state", async () => {
    const sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", ids.project, "viewer");
    const owner = ownerOf(server);
    const window = await open(sam.headers);
    window.send({ type: "subscribe", target: { kind: "thread-list" } });
    window.send({
      type: "subscribe",
      target: { kind: "thread-detail", threadId: ids.elsewhere },
    });
    await settle();
    await owner.call("PATCH", `/threads/${ids.elsewhere}`, { title: "a" });
    await owner.call("PATCH", `/threads/${ids.secret}`, { title: "b" });
    await settle();
    expect(window.messages).toEqual([]);
    await owner.call("PATCH", `/threads/${ids.thread}`, { title: "c" });
    await settle();
    expect(window.messages).toMatchObject([
      { entity: "thread", id: ids.thread },
    ]);
    window.close();
  });

  it("opens a thread only in the windows of the person who asked", async () => {
    const sam = addPerson(server, "Sam");
    give(server.db, sam.id, "project", ids.project, "viewer");
    const owner = ownerOf(server);
    const mine = await open(owner.headers);
    const sams = await open(sam.headers);
    await settle();
    const opened = await owner.call("POST", `/threads/${ids.thread}/open`, {
      file: null,
    });
    expect(opened.body).toEqual({ delivered: 1 });
    await settle();
    expect(mine.messages).toMatchObject([{ type: "thread-open" }]);
    expect(sams.messages).toEqual([]);
    mine.close();
    sams.close();
  });

  it("closes someone's windows when their access changes", async () => {
    const sam = addPerson(server, "Sam");
    const window = await open(sam.headers);
    await settle();
    server.deps.hub.closeWindows({ userId: sam.id });
    await settle();
    expect(window.code()).toBe(4403);
  });
});

it("lets a machine without a thread act as the person who owns it", async () => {
  const sam = addPerson(server, "Sam");
  give(server.db, sam.id, "project", ids.project, "viewer");
  const { id } = seedHost(server.deps, { name: "Sam's laptop" });
  const laptop = callerWith(server, {
    authorization: `Bearer ${createTestDaemonHostKey({ hostId: id })}`,
  });
  // Sam's agents could run there, so its key isn't the owner's.
  expect(await laptop.call("GET", "/threads")).toMatchObject({
    status: 403,
    body: { code: "machine_key_limited" },
  });
  setHostSharing(server.db, { hostId: id, isShared: false });
  expect((await laptop.call("GET", "/threads")).body).toHaveLength(4);
  setHostSharing(server.db, { hostId: id, ownerUserId: sam.id });
  expect((await laptop.call("GET", "/threads")).body).toHaveLength(2);
  expect((await laptop.call("GET", "/plugins/updates")).status).toBe(403);
  removePerson(server.db, sam.id);
  expect((await laptop.call("GET", "/threads")).status).toBe(401);
});
