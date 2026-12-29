import {
  getOwnerUserId,
  setExperiments,
  setHostSharing,
  setRequireSignIn,
} from "@bb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  addPerson,
  agentOf,
  callerWith,
  give,
  ownerOf,
  turnSharingOn,
  type TestCaller,
} from "../helpers/people.js";
import {
  seedHost,
  seedProjectWithSource,
  seedThread,
  seedThreadFixture,
} from "../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

let server: RunningTestServer;
let owner: TestCaller;
let stranger: TestCaller;
let project: string;
let otherProject: string;
let thread: string;
let host: string;

beforeAll(async () => {
  server = await startTestServer();
  owner = ownerOf(server);
  stranger = callerWith(server, { origin: server.baseUrl });
  const fixture = seedThreadFixture(server);
  project = fixture.project.id;
  thread = fixture.thread.id;
  host = fixture.host.id;
  otherProject = seedProjectWithSource(server.deps, {
    hostId: host,
    name: "Other",
    path: "/tmp/other",
  }).project.id;
});
beforeEach(() => turnSharingOn(server.db));
afterAll(() => server.close());

const invite = async (from: TestCaller, request: object) =>
  from.call("POST", "/people/invites", { role: "viewer", ...request });

/** Joins in a browser of its own. */
async function join(token: string, name: string) {
  const response = await fetch(`${server.baseUrl}/api/v1/people/join`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: server.baseUrl },
    body: JSON.stringify({ kind: "browser", token, name }),
  });
  const body = await response.json();
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  return {
    status: response.status,
    body: body as any,
    ...callerWith(server, { cookie, origin: server.baseUrl }),
  };
}

function open(caller: TestCaller) {
  const heard: string[] = [];
  const socket = new WebSocket(`${server.baseUrl.replace("http", "ws")}/ws`, {
    headers: caller.headers,
  });
  const closed = new Promise<number>((resolve) =>
    socket.once("close", resolve),
  );
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.type === "changed") heard.push(...message.changes);
  });
  const ready = new Promise<void>((resolve) =>
    socket.once("open", () => {
      socket.send(
        JSON.stringify({ type: "subscribe", target: { kind: "system" } }),
      );
      resolve();
    }),
  );
  return {
    socket,
    heard,
    closed,
    ready,
    watch: (threadId: string) =>
      socket.send(
        JSON.stringify({
          type: "subscribe",
          target: {
            kind: "thread-timeline",
            threadId,
            segmentLimit: null,
            deferContent: false,
          },
        }),
      ),
  };
}

describe("inviting", () => {
  it("lets the owner ask before sign-in is on, and says what is missing", async () => {
    setRequireSignIn(server.db, false);
    expect((await owner.call("GET", "/people/me")).body).toMatchObject({
      sharing: "needs-sign-in",
      mayInvite: true,
    });
    const { body, status } = await invite(owner, { projectId: project });
    expect([status, body.code]).toEqual([409, "sharing_needs_sign_in"]);
  });

  it("lets someone new in with one link, once", async () => {
    const { body, status } = await invite(owner, {
      projectId: project,
      role: "editor",
      note: "Ann from work",
    });
    expect(status).toBe(200);
    expect(body.path).toBe(`/join#${body.token}`);
    expect(JSON.stringify(body.invite)).not.toContain(body.token);

    const preview = await stranger.call("POST", "/people/join/preview", {
      token: body.token,
    });
    expect(preview.body).toMatchObject({
      place: { level: "project", id: project },
      role: "editor",
      signedInAs: null,
    });
    const ann = await join(body.token, "Ann");
    expect(ann.body.person).toMatchObject({ name: "Ann", isOwner: false });
    expect((await ann.call("GET", "/people/me")).body).toMatchObject({
      person: { name: "Ann" },
      role: null,
      several: true,
      mayInvite: false,
    });
    expect((await ann.call("GET", `/threads/${thread}`)).status).toBe(200);
    expect((await join(body.token, "Second")).status).toBe(404);
    const { invites } = (await owner.call("GET", "/people/invites")).body;
    expect(invites).toEqual([]);
  });

  it("lets someone in with their bb account through bb connect", async () => {
    const marker = { "x-bb-tunnel-marker": server.deps.access.tunnelMarker };
    const throughGate = (headers: Record<string, string>) =>
      callerWith(server, { ...marker, ...headers });
    const sam = throughGate({
      "x-bb-gate-auth": "account",
      "x-bb-gate-account-id": "acc_sam",
      "x-bb-gate-account-name": "S%C3%A4m",
    });
    expect((await sam.call("GET", "/people/me")).status).toBe(401);
    const { body } = await invite(owner, {
      projectId: project,
      role: "editor",
    });
    expect(
      (await sam.call("POST", "/people/join/preview", { token: body.token }))
        .body,
    ).toMatchObject({ signedInAs: null, accountName: "Säm" });

    const joined = await fetch(`${server.baseUrl}/api/v1/people/join`, {
      method: "POST",
      headers: { ...sam.headers, "content-type": "application/json" },
      body: JSON.stringify({ kind: "browser", token: body.token }),
    });
    expect(joined.headers.get("x-bb-gate-joined")).toBe("1");
    expect(joined.headers.get("set-cookie")).toBeNull();
    const { person } = (await joined.json()) as { person: { id: string } };
    expect((await sam.call("GET", "/people/me")).body).toMatchObject({
      person: { id: person.id, name: "Säm", isOwner: false },
    });
    expect((await sam.call("GET", "/plugins")).status).not.toBe(401);
    expect((await sam.call("GET", "/people/invites")).status).toBe(403);

    // Only the tunnel can say whose account it is.
    expect(
      (
        await callerWith(server, {
          "x-bb-gate-auth": "account",
          "x-bb-gate-account-id": "acc_sam",
          origin: server.baseUrl,
        }).call("GET", "/people/me")
      ).status,
    ).toBe(401);

    const machine = throughGate({
      "x-bb-gate-auth": "machine",
      "x-bb-gate-machine-id": "mch_1",
      "x-bb-gate-account-id": "acc_sam",
    });
    expect((await machine.call("GET", "/people/invites")).status).toBe(403);
    expect((await machine.call("GET", `/projects/${project}`)).status).toBe(
      200,
    );
    expect(
      (await machine.call("GET", `/projects/${otherProject}`)).status,
    ).toBe(404);

    await owner.call("DELETE", `/people/${person.id}`);
    expect(await sam.call("GET", "/people/me")).toMatchObject({
      status: 401,
      body: { code: "person_removed" },
    });
    expect((await sam.call("GET", "/access/session")).body).toMatchObject({
      authenticated: false,
      problem: "person_removed",
    });
    expect((await machine.call("GET", "/projects")).status).toBe(401);
  });

  it("refuses links that are revoked, wrong or for something gone", async () => {
    const { body } = await invite(owner, { projectId: project });
    await owner.call("DELETE", `/people/invites/${body.invite.id}`);
    expect((await join(body.token, "Late")).status).toBe(404);
    expect((await join("nonsense", "Guess")).status).toBe(404);
    const { people } = (await owner.call("GET", "/people")).body;
    expect(people.map(({ name }: { name: string }) => name)).not.toContain(
      "Late",
    );
  });

  it("adds to what someone has, and never takes away", async () => {
    const kim = addPerson(server, "Kim");
    give(server.db, kim.id, "project", project, "editor");
    const add = async (request: object) => {
      const { token } = (await invite(owner, request)).body;
      return kim.call("POST", "/people/join", { kind: "browser", token });
    };
    expect(await add({ projectId: project, role: "viewer" })).toMatchObject({
      status: 200,
      body: { person: { id: kim.id }, signIn: null },
    });
    await add({ projectId: otherProject, role: "viewer" });
    const role = async (projectId: string) =>
      (await kim.call("GET", `/people/access?projectId=${projectId}`)).body
        .role;
    expect([await role(project), await role(otherProject)]).toEqual([
      "editor",
      "viewer",
    ]);
  });

  it("is for the owner and for Admins of the whole bb", async () => {
    const lee = addPerson(server, "Lee");
    give(server.db, lee.id, "project", project, "admin");
    expect((await invite(lee, { projectId: project })).status).toBe(403);
    give(server.db, lee.id, "server", "", "admin");
    expect((await invite(lee, { projectId: project })).status).toBe(200);
    expect(
      (await lee.call("GET", "/people/invites")).body.invites,
    ).toHaveLength(1);
    const { token } = (await invite(lee, {})).body;
    expect(
      (await owner.call("POST", "/people/join", { kind: "browser", token }))
        .body.code,
    ).toBe("invite_already_owner");
  });

  it("needs the experiment and sign-in, and stops both from going away", async () => {
    const mia = addPerson(server, "Mia");
    const code = async () => (await invite(owner, {})).body.code;
    expect((await mia.call("GET", "/people/me")).status).toBe(200);
    expect(
      (await owner.call("PUT", "/access/require-sign-in", { enabled: false }))
        .body.code,
    ).toBe("sign_in_needed_for_people");

    setExperiments(server.db, { sharing: false });
    expect(await code()).toBe("sharing_off");
    const refused = await mia.call("GET", "/people/me");
    expect([refused.status, refused.body.code]).toEqual([401, "sharing_off"]);
    expect((await mia.call("GET", "/access/session")).body.authenticated).toBe(
      false,
    );
    turnSharingOn(server.db);
    setRequireSignIn(server.db, false);
    expect(await code()).toBe("sharing_needs_sign_in");
  });

  it("needs no other experiment for sign-in, and keeps it while people are here", async () => {
    const isRequired = async () =>
      (await owner.call("GET", "/access/session")).body.requireSignIn;
    addPerson(server, "Noor");
    setExperiments(server.db, { serverRoutes: false, sharing: true });
    expect(await isRequired()).toBe(true);
    setRequireSignIn(server.db, false);
    expect(
      (await owner.call("PUT", "/access/require-sign-in", { enabled: true }))
        .body.requireSignIn,
    ).toBe(true);
    expect(
      (await owner.call("PUT", "/settings/experiments", { sharing: false }))
        .status,
    ).toBe(200);
    expect(await isRequired()).toBe(true);
  });
});

describe("who may do what", () => {
  it("shows who can reach a place and why, and where commands run", async () => {
    const nia = addPerson(server, "Nia");
    const oli = addPerson(server, "Oli");
    give(server.db, nia.id, "project", project, "viewer");
    give(server.db, oli.id, "thread", thread, "editor");
    const { body } = await owner.call(
      "GET",
      `/people/access?threadId=${thread}`,
    );
    expect(body).toMatchObject({
      place: { level: "thread", id: thread },
      role: "admin",
      private: false,
      mayBePrivate: true,
      threadCount: 1,
    });
    expect(body.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          personId: getOwnerUserId(server.db),
          role: "admin",
          from: "owner",
        }),
        { personId: nia.id, role: "viewer", from: "project", machines: [] },
        { personId: oli.id, role: "editor", from: "here", machines: [] },
      ]),
    );
    const ofProject = await owner.call(
      "GET",
      `/people/access?projectId=${project}`,
    );
    expect(ofProject.body.machines).toEqual([
      expect.objectContaining({ id: host }),
    ]);
    // A person with one thread doesn't learn about the rest.
    expect(
      (await oli.call("GET", `/people/access?projectId=${otherProject}`))
        .status,
    ).toBe(404);
    expect((await oli.call("GET", "/people/access")).status).toBe(403);
    expect((await nia.call("GET", "/people/log")).status).toBe(403);
  });

  it("gives a thread's agents machines along with somebody's role", async () => {
    const box = seedHost(server.deps, { name: "box" }).id;
    const ada = addPerson(server, "Ada");
    const shared = seedThread(server.deps, { projectId: project }).id;
    const agent = agentOf(server, shared);
    const set = (change: object, from: TestCaller = owner) =>
      from.call("PUT", "/people/access", {
        personId: ada.id,
        threadId: shared,
        ...change,
      });
    const hosts = async (caller: TestCaller) =>
      (await caller.call("GET", "/hosts")).body.map(
        ({ id }: { id: string }) => id,
      );
    const machinesOfAda = ({ body }: { body: any }) =>
      body.people.find(({ personId }: any) => personId === ada.id).machines;

    const without = await set({ role: "editor" });
    expect(without.body.machinesToGive).toContainEqual({
      id: box,
      name: "box",
    });
    expect(await hosts(agent)).toEqual([]);

    const given = await set({ role: "editor", hostIds: [box] });
    expect(machinesOfAda(given)).toEqual([
      { id: box, name: "box", given: true },
    ]);
    expect(await hosts(agent)).toEqual([box]);
    expect(await hosts(ada)).toEqual([]);
    // Another role keeps them, and Viewer takes them away.
    expect(machinesOfAda(await set({ role: "admin" }))).toHaveLength(1);
    const { entries } = (await owner.call("GET", "/people/log?limit=2")).body;
    expect(entries).toMatchObject([
      { action: "role-given", role: "admin" },
      { action: "thread-machines", subject: { name: "Ada" } },
    ]);
    expect(entries[1].detail).toContain(": box");
    // An Admin of the thread can't give away a machine of somebody else.
    const own = await ada.call("GET", `/people/access?threadId=${shared}`);
    expect(own.body.machinesToGive).toEqual([]);
    const bob = addPerson(server, "Bob");
    expect(
      await set({ personId: bob.id, role: "editor", hostIds: [box] }, ada),
    ).toMatchObject({ status: 409, body: { code: "machine_not_shareable" } });
    expect(await set({ role: "viewer", hostIds: [box] })).toMatchObject({
      status: 400,
      body: { code: "machines_need_editor" },
    });
    await set({ role: "viewer" });
    expect(machinesOfAda(await set({ role: "editor" }))).toEqual([]);
    expect(
      (
        await owner.call("PUT", "/people/access", {
          personId: ada.id,
          projectId: project,
          role: "editor",
          hostIds: [box],
        })
      ).status,
    ).toBe(400);
    setHostSharing(server.db, { hostId: box, isShared: false });
  });

  it("gives them with an invite too", async () => {
    const box = seedHost(server.deps, { name: "invited box" }).id;
    const shared = seedThread(server.deps, { projectId: project }).id;
    const { body } = await invite(owner, {
      threadId: shared,
      role: "editor",
      hostIds: [box],
    });
    expect(body.invite.hostIds).toEqual([box]);
    expect((await join(body.token, "Zoe")).status).toBe(200);
    const hosts = await agentOf(server, shared).call("GET", "/hosts");
    expect(hosts.body.map(({ id }: { id: string }) => id)).toEqual([box]);
    setHostSharing(server.db, { hostId: box, isShared: false });
  });

  it("gives, changes and takes away a role at once", async () => {
    const pam = addPerson(server, "Pam");
    const set = (from: TestCaller, change: object) =>
      from.call("PUT", "/people/access", { personId: pam.id, ...change });
    const window = open(pam);
    await window.ready;
    expect((await pam.call("GET", `/threads/${thread}`)).status).toBe(404);
    expect(
      (await set(owner, { threadId: thread, role: "viewer" })).status,
    ).toBe(200);
    expect(await window.closed).toBe(4403);
    expect((await pam.call("GET", `/threads/${thread}`)).status).toBe(200);
    // A Viewer can't make themselves more.
    expect((await set(pam, { threadId: thread, role: "admin" })).status).toBe(
      403,
    );
    expect((await set(pam, { projectId: project, role: "admin" })).status).toBe(
      404,
    );
    await set(owner, { threadId: thread, role: null });
    expect((await pam.call("GET", `/threads/${thread}`)).status).toBe(404);
    expect(
      (
        await owner.call("PUT", "/people/access", {
          personId: getOwnerUserId(server.db),
          projectId: project,
          role: "viewer",
        })
      ).status,
    ).toBe(409);
    const { entries } = (await owner.call("GET", "/people/log?limit=2")).body;
    expect(entries).toMatchObject([
      { action: "role-removed", subject: { name: "Pam" }, role: "viewer" },
      { action: "role-given", subject: { name: "Pam" }, role: "viewer" },
    ]);
  });

  it("makes a thread private for everyone who wasn't given it", async () => {
    const quin = addPerson(server, "Quin");
    const rae = addPerson(server, "Rae");
    const secret = seedThread(server.deps, { projectId: project }).id;
    give(server.db, quin.id, "project", project, "editor");
    give(server.db, rae.id, "thread", secret, "viewer");
    const setPrivate = (from: TestCaller, isPrivate: boolean) =>
      from.call("PUT", "/people/private", {
        threadId: secret,
        private: isPrivate,
      });
    expect((await setPrivate(quin, true)).status).toBe(403);
    expect((await setPrivate(owner, true)).body.private).toBe(true);
    expect((await quin.call("GET", `/threads/${secret}`)).status).toBe(404);
    expect((await rae.call("GET", `/threads/${secret}`)).status).toBe(200);
    await setPrivate(owner, false);
    expect((await quin.call("GET", `/threads/${secret}`)).status).toBe(200);
    expect(
      (await owner.call("PUT", "/people/private", { private: true })).status,
    ).toBe(409);
  });

  it("removes a person with all their sign-ins, and keeps their name", async () => {
    const { token } = (await invite(owner, { projectId: project })).body;
    const sue = await join(token, "Sue");
    const id = sue.body.person.id;
    const window = open(sue);
    await window.ready;
    expect(
      (await sue.call("DELETE", `/people/${getOwnerUserId(server.db)}`)).status,
    ).toBe(403);
    expect((await owner.call("DELETE", `/people/${id}`)).status).toBe(200);
    await window.closed;
    expect((await sue.call("GET", "/people/me")).status).toBe(401);
    const { people } = (await owner.call("GET", "/people")).body;
    expect(people.find((one: { id: string }) => one.id === id)).toMatchObject({
      name: "Sue",
      removedAt: expect.any(Number),
    });
    expect(
      (await owner.call("DELETE", `/people/${getOwnerUserId(server.db)}`))
        .status,
    ).toBe(409);
  });

  it("lets people rename themselves, and only themselves", async () => {
    const tom = addPerson(server, "Tom");
    expect(
      (await tom.call("PATCH", `/people/${tom.id}`, { name: "Thomas" })).body
        .name,
    ).toBe("Thomas");
    expect(
      (
        await tom.call("PATCH", `/people/${getOwnerUserId(server.db)}`, {
          name: "Boss",
        })
      ).status,
    ).toBe(403);
  });

  it("keeps a machine for its owner", async () => {
    const uma = addPerson(server, "Uma");
    give(server.db, uma.id, "project", project, "editor");
    const share = (from: TestCaller, shared: boolean) =>
      from.call("PUT", `/people/machines/${host}`, { shared });
    const listed = async () => (await uma.call("GET", "/hosts")).body.length;
    expect(await listed()).toBe(1);
    expect((await share(uma, false)).status).toBe(403);
    expect((await share(owner, false)).status).toBe(200);
    const create = await uma.call("POST", "/environments", {
      projectId: project,
      hostId: host,
    });
    expect([403, 404]).toContain(create.status);
    await share(owner, true);
  });
});

describe("who is here", () => {
  it("shows open threads only to people who can see them", async () => {
    const vic = addPerson(server, "Vic");
    const wes = addPerson(server, "Wes");
    give(server.db, vic.id, "project", project, "viewer");
    give(server.db, wes.id, "project", otherProject, "viewer");
    const [vics, wess] = [open(vic), open(wes)];
    await Promise.all([vics.ready, wess.ready]);
    vics.watch(thread);
    await expect.poll(() => wess.heard).toContain("presence-changed");
    const seenBy = async (caller: TestCaller) =>
      (await caller.call("GET", "/people/presence")).body.people.find(
        (one: { personId: string }) => one.personId === vic.id,
      );
    await expect
      .poll(async () => (await seenBy(owner))?.threadIds)
      .toEqual([thread]);
    expect(await seenBy(wes)).toEqual({ personId: vic.id, threadIds: [] });
    vics.socket.close();
    wess.socket.close();
    await expect.poll(async () => await seenBy(owner)).toBeUndefined();
  });
});
