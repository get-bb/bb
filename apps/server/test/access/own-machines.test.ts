import { getHost, setHostSharing } from "@bb/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clampPermissionModeToHost,
  getPermissionCeilingFor,
} from "../../src/services/hosts/permission-ceiling.js";
import {
  addPerson,
  agentOf,
  give,
  ownerOf,
  type TestCaller,
  type TestPerson,
} from "../helpers/people.js";
import { seedHost, seedThreadFixture } from "../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

let server: RunningTestServer;
let owner: TestCaller;
let sam: TestPerson;
let host: string;
let project: string;
let thread: string;

beforeEach(async () => {
  server = await startTestServer();
  const fixture = seedThreadFixture(server);
  host = fixture.host.id;
  project = fixture.project.id;
  thread = fixture.thread.id;
  owner = ownerOf(server);
  sam = addPerson(server, "Sam");
});

afterEach(async () => {
  await server.close();
});

const add = (from: TestCaller, extra: object = {}) =>
  from.call("POST", "/hosts", {
    machineProviderId: "manual",
    inputs: null,
    ...extra,
  });

describe("somebody's own machine", () => {
  it("is added by whoever works here, and is theirs alone", async () => {
    give(server.db, sam.id, "project", project, "viewer");
    expect((await add(sam)).status).toBe(403);
    give(server.db, sam.id, "project", project, "editor");
    const added = await add(sam, { key: "sams-laptop" });
    expect(added.status).toBe(201);
    const { id } = added.body;
    expect(getHost(server.db, id)).toMatchObject({
      ownerUserId: sam.id,
      isShared: false,
    });
    expect((await sam.call("GET", `/hosts/${id}`)).status).toBe(200);

    const lee = addPerson(server, "Lee");
    give(server.db, lee.id, "project", project, "editor");
    expect((await lee.call("GET", `/hosts/${id}`)).status).toBe(404);
    // The same key doesn't hand Sam's machine to somebody else.
    expect((await add(lee, { key: "sams-laptop" })).status).toBe(409);
    expect((await lee.call("DELETE", `/hosts/${id}`)).status).toBe(404);
    expect((await sam.call("DELETE", `/hosts/${id}`)).status).toBeLessThan(300);
  });

  it("can't be a new one that costs the owner money, or come from an agent", async () => {
    give(server.db, sam.id, "server", "", "editor");
    expect((await add(sam, { machineProviderId: "modal" })).status).toBe(403);
    expect((await add(sam, { ownerThreadId: thread })).status).toBe(403);
    expect((await add(agentOf(server, thread))).status).toBe(403);
    expect((await sam.call("POST", "/hosts/join-codes")).status).toBe(403);
  });

  it("stays the owner's when the owner adds one", async () => {
    const { body } = await add(owner);
    expect(getHost(server.db, body.id)).toMatchObject({
      ownerUserId: null,
      isShared: true,
    });
  });

  it("gets a checkout of a project from an Editor, and other machines don't", async () => {
    give(server.db, sam.id, "project", project, "editor");
    const laptop = seedHost(server.deps, { name: "Sam's laptop" }).id;
    const other = seedHost(server.deps, { name: "Office" }).id;
    setHostSharing(server.db, {
      hostId: laptop,
      ownerUserId: sam.id,
      isShared: false,
    });
    const at = (hostId: string) =>
      sam.call("POST", `/projects/${project}/sources`, {
        type: "local_path",
        hostId,
        path: "/home/sam/rockets",
      });
    expect((await at(other)).status).toBe(403);
    const { body: source, status } = await at(laptop);
    expect(status).toBe(201);

    const change = (sourceId: string, body: object) =>
      sam.call("PATCH", `/projects/${project}/sources/${sourceId}`, {
        type: "local_path",
        ...body,
      });
    expect((await change(source.id, { path: "/home/sam/r2" })).status).toBe(
      200,
    );
    expect((await change(source.id, { isDefault: true })).status).toBe(403);
    const { body } = await owner.call("GET", `/projects/${project}`);
    const first = body.sources.find(
      (one: { hostId: string }) => one.hostId === host,
    );
    expect((await change(first.id, { path: "/tmp/x" })).status).toBe(403);
    expect(
      (await sam.call("DELETE", `/projects/${project}/sources/${first.id}`))
        .status,
    ).toBe(403);
    expect(
      (await sam.call("DELETE", `/projects/${project}/sources/${source.id}`))
        .status,
    ).toBe(200);
  });
});

describe("the limit for other people on a machine", () => {
  const limit = (maxPermissionMode: string | null) =>
    owner.call("PUT", `/people/machines/${host}`, { maxPermissionMode });
  const allowed = (args: { senderUserId?: string } = {}) =>
    clampPermissionModeToHost(server.deps, {
      hostId: host,
      permissionMode: "full",
      threadId: thread,
      ...args,
    });

  it("counts from their first message, and not for the owner alone", async () => {
    expect((await limit("accept-edits")).status).toBe(200);
    expect(allowed()).toBe("full");
    expect(allowed({ senderUserId: sam.id })).toBe("accept-edits");
    expect(getPermissionCeilingFor(server.deps, host, sam.id)).toBe(
      "accept-edits",
    );
    expect(getPermissionCeilingFor(server.deps, host, undefined)).toBe("full");
    expect((await owner.call("GET", "/people/shared")).body.machines).toEqual([
      expect.objectContaining({
        id: host,
        shared: true,
        maxPermissionMode: "accept-edits",
      }),
    ]);
    await limit(null);
    expect(allowed({ senderUserId: sam.id })).toBe("full");
  });

  it("is set by whoever the machine belongs to", async () => {
    give(server.db, sam.id, "project", project, "editor");
    const mine = (body: object) =>
      sam.call("PUT", `/people/machines/${host}`, body);
    expect((await mine({ maxPermissionMode: null })).status).toBe(403);
    setHostSharing(server.db, { hostId: host, ownerUserId: sam.id });
    expect((await mine({})).status).toBe(400);
    expect((await mine({ maxPermissionMode: "accept-edits" })).status).toBe(
      200,
    );
    // Here the owner of the bb is one of the others.
    expect(allowed()).toBe("accept-edits");
  });
});
