import type { StoredAuditRecord } from "@do-code/plugin";
import type { ThreadState, ThreadSummary, WorkspaceEvent } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readableFrom, readersOfThread, threadAccess } from "../src/app/teams.ts";
import { announceThread, threadRow } from "../src/gateway/directory.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/**
 * A private thread is its owner's and its collaborators'. Here a workspace of three has one:
 * Sawyer owns it, Maya is invited to it, and Jon, the workspace's owner, is not. Every way the
 * server tells a member about its threads is asked what Jon learns of it.
 */

let bb: TestDeployment;
let team: { id: string };

const rested = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant";

const start = async (who: string, text: string, more: Record<string, unknown> = {}) => {
  const thread = await bb.api<ThreadSummary>(who, "POST", "/api/v1/threads", {
    workspaceId: team.id,
    text,
    ...more,
  });
  await bb.follow(who, thread.id, rested);
  return thread;
};
const status = async (who: string, method: string, path: string, body?: unknown) =>
  (await bb.request(who, method, path, body)).status;
const list = async (who: string, query: string) =>
  (await bb.api<{ threads: ThreadSummary[] }>(who, "GET", `/api/v1/threads?${query}`)).threads;
const ids = (found: ThreadSummary[]) => found.map((thread) => thread.id);
/** Every list a person has of the team's threads, together. */
const everyList = async (who: string) => [
  ...(await list(who, `workspaceId=${team.id}`)),
  ...(await list(who, `workspaceId=${team.id}&archived=true`)),
  ...(await list(who, "scope=inbox")),
  ...(await list(who, "scope=inbox&archived=true")),
  ...(await list(who, `scope=inbox&workspaceId=${team.id}`)),
];

type Tab = {
  frames: WorkspaceEvent[];
  /** Everything this tab was sent, as one text to look for something in. */
  heard(): string;
};

/** An open tab of the workspace's, as the app holds one: its member's own topic, from now on. */
function tab(who: string): Tab {
  const from = bb.told(who).length;
  const tab: Tab = {
    get frames() {
      return bb
        .told(who)
        .slice(from)
        .map(({ event }) => event);
    },
    heard: () => JSON.stringify(tab.frames),
  };
  return tab;
}

let sawyer: Tab;
let maya: Tab;
let jon: Tab;

beforeAll(async () => {
  bb = await createTestDeployment();
  // Jon is the workspace's owner, the others are members.
  await bb.person("jon", "Jon", "owner");
  for (const id of ["sawyer", "maya"]) await bb.person(id);
  team = { id: bb.workspaceId };
  // Every one of them has called once, as a page does when it opens: the server knows them.
  for (const id of ["sawyer", "maya", "jon"]) await bb.op(id, "workspaces.list");
  sawyer = tab("sawyer");
  maya = tab("maya");
  jon = tab("jon");
});
afterAll(async () => {
  await bb.close();
});

describe("a private thread, to a member who is not in it", () => {
  let secret: ThreadSummary;

  it("is not told to their open tabs: not its id, its title, its status or its facts", async () => {
    secret = await start("sawyer", "the merger is on for March", { private: true });
    await bb.api("sawyer", "POST", `/api/v1/threads/${secret.id}/collaborators`, {
      userId: "maya",
    });
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${secret.id}`, { title: "Project Kestrel" });
    await bb.api("maya", "POST", `/api/v1/threads/${secret.id}/visit`, { at: Date.now() });

    const told = (one: Tab) =>
      one.frames.filter((frame) => frame.type === "thread" && frame.thread.id === secret.id);
    await vi.waitFor(() => {
      expect(told(maya).at(-1)).toMatchObject({ thread: { title: "Project Kestrel" } });
    });
    expect(told(sawyer).at(-1)).toMatchObject({
      thread: { title: "Project Kestrel", private: true },
    });
    expect(jon.heard()).not.toContain(secret.id);
    expect(jon.heard()).not.toContain("Project Kestrel");
    // What is one person's own row goes to that person's tabs.
    expect(sawyer.heard()).toContain('"thread.viewer"');
    expect(jon.heard()).not.toContain('"thread.viewer"');
  });

  it("is told to nobody when who may read it cannot be found, not to everyone", async () => {
    const thread = await start("sawyer", "The board pack", { private: true });
    const row = (await threadRow(bb.platform, thread.id))!;
    const jon = tab("jon");
    const own = tab("sawyer");
    // A row of a thread that is gone, as a late change to it would carry.
    const gone = { ...row, id: "thr_gone", title: "The board pack, gone" };
    await announceThread(bb.platform, gone);
    await announceThread(bb.platform, row);
    await vi.waitFor(() => expect(own.heard()).toContain(thread.id));
    expect(jon.heard()).not.toContain("thr_gone");
    expect(own.heard()).not.toContain("thr_gone");
  });

  it("is in none of their lists, and cannot be read, followed or watched by its id", async () => {
    for (const who of ["sawyer", "maya"]) {
      expect(ids(await list(who, `workspaceId=${team.id}`))).toContain(secret.id);
      expect(await status(who, "GET", `/api/v1/threads/${secret.id}`)).toBe(200);
      expect(await status(who, "GET", `/api/v1/threads/${secret.id}/state`)).toBe(200);
      expect(await status(who, "GET", `/api/v1/threads/${secret.id}/collaborators`)).toBe(200);
    }
    expect(ids(await list("sawyer", "scope=inbox"))).toContain(secret.id);
    expect(JSON.stringify(await everyList("jon"))).not.toContain(secret.id);
    // Nor may he follow its topic: the platform asks, and the answer is no.
    expect(await bb.mayRead(bb.member("jon")!, secret.id)).toBe(false);
    for (const path of ["", "/state", "/collaborators"]) {
      const answer = await bb.request("jon", "GET", `/api/v1/threads/${secret.id}${path}`);
      expect(answer.status).toBe(404);
      expect(await answer.text()).not.toContain("Kestrel");
    }
    // An id that names no thread is answered the same way: nothing says this one is there.
    expect(await status("jon", "GET", "/api/v1/threads/thr_nosuchthread")).toBe(404);
    for (const door of ["watch", "visit", "pin", "settle"]) {
      const body = { watching: true, at: 1, pinned: true, settled: true };
      expect(await status("jon", "POST", `/api/v1/threads/${secret.id}/${door}`, body)).toBe(404);
    }
    expect(
      // Asked as it must be: a call its contract refuses is refused for that first, wherever.
      await status("jon", "POST", `/api/v1/threads/${secret.id}/messages`, {
        text: "let me in",
        requestId: "r1",
      }),
    ).toBe(404);
    expect(
      await bb.platform.db.all(
        "SELECT user_id FROM docode_thread_users WHERE thread_id = ? AND user_id = 'jon'",
        secret.id,
      ),
    ).toEqual([]);
    expect(await threadAccess(bb.platform.db, "jon", secret.id)).toBeUndefined();
    expect((await readersOfThread(bb.platform.db, secret.id))?.only?.toSorted()).toEqual([
      "maya",
      "sawyer",
    ]);
  });

  it("is shown in a thread everyone reads as before", async () => {
    const open = await start("maya", "lunch at one");
    await vi.waitFor(() => {
      expect(
        jon.frames.some((frame) => frame.type === "thread" && frame.thread.id === open.id),
      ).toBe(true);
    });
  });

  it("stops being theirs to see when a thread they watch is made private, with what it started", async () => {
    const plan = await start("sawyer", "the offsite, before it is announced");
    await bb.api("jon", "POST", `/api/v1/threads/${plan.id}/watch`, { watching: true });
    await bb.api("jon", "POST", `/api/v1/threads/${plan.id}/pin`, { pinned: true });
    // A thread that one started, as a sub-agent's is: it keeps no people of its own.
    await bb.platform.db.run(
      `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by, owner_id,
         parent_id, model, thinking, created_at, updated_at)
       VALUES ('thr_offsite_child', ?, 'sub', 'Book the lighthouse', 'idle', 0, NULL, 'sawyer', ?, 'echo',
         'off', 1, 1)`,
      team.id,
      plan.id,
    );
    expect(ids(await list("jon", "scope=inbox"))).toEqual(
      expect.arrayContaining([plan.id, "thr_offsite_child"]),
    );

    // Under a private thread a thread is private, even where its own row has not been told.
    await bb.platform.db.run("UPDATE docode_threads SET private = 1 WHERE id = ?", plan.id);
    expect(await threadAccess(bb.platform.db, "jon", "thr_offsite_child")).toBeUndefined();
    expect(await threadAccess(bb.platform.db, "sawyer", "thr_offsite_child")).toMatchObject({
      private: true,
      part: "owner",
    });
    expect(JSON.stringify(await everyList("jon"))).not.toContain("thr_offsite");
    expect(ids(await list("sawyer", `workspaceId=${team.id}`))).toContain("thr_offsite_child");
    await bb.platform.db.run("UPDATE docode_threads SET private = 0 WHERE id = ?", plan.id);

    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, { private: true });
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, { title: "Offsite in Lisbon" });
    const lists = JSON.stringify(await everyList("jon"));
    expect(lists).not.toContain(plan.id);
    expect(lists).not.toContain("thr_offsite_child");
    expect(await status("jon", "GET", `/api/v1/threads/${plan.id}`)).toBe(404);
    expect(await status("jon", "GET", "/api/v1/threads/thr_offsite_child")).toBe(404);
    expect(await status("jon", "GET", "/api/v1/threads/thr_offsite_child/state")).toBe(404);
    expect(
      await bb.platform.db.get("SELECT private FROM docode_threads WHERE id = 'thr_offsite_child'"),
    ).toEqual({ private: 1 });
    // He was told it is gone from his list, and nothing of it since.
    expect(jon.frames).toContainEqual({ type: "thread.deleted", threadId: plan.id });
    expect(jon.heard()).not.toContain("Lisbon");
    // Its owner still has both, and so does whoever is invited from here on.
    expect(ids(await list("sawyer", "scope=inbox"))).toEqual(
      expect.arrayContaining([plan.id, "thr_offsite_child"]),
    );
    await bb.api("sawyer", "POST", `/api/v1/threads/${plan.id}/collaborators`, { userId: "maya" });
    expect(await status("maya", "GET", "/api/v1/threads/thr_offsite_child")).toBe(200);
    expect(ids(await list("maya", `workspaceId=${team.id}`))).toEqual(
      expect.arrayContaining([plan.id, "thr_offsite_child"]),
    );

    // Made open again, it is his to watch as before: his row was kept.
    await bb.platform.db.run("DELETE FROM docode_threads WHERE id = 'thr_offsite_child'");
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, { private: false });
    expect(ids(await list("jon", "scope=inbox"))).toContain(plan.id);
  });

  it("may be named in another thread only if everyone who reads that one reads it", async () => {
    const db = bb.platform.db;
    const open = await start("jon", "anyone may read this");
    const mayas = await start("maya", "maya alone", { private: true });
    expect(await readableFrom(db, open.id, secret.id)).toBe(true);
    // Sawyer reads the open thread, and so does Jon: the private one is not carried into it.
    expect(await readableFrom(db, secret.id, open.id)).toBe(false);
    // Maya reads both private threads, but Sawyer reads only the first.
    expect(await readableFrom(db, mayas.id, secret.id)).toBe(false);
    expect(await readableFrom(db, secret.id, mayas.id)).toBe(true);
    expect(await readableFrom(db, secret.id, secret.id)).toBe(true);
    expect(await readableFrom(db, "thr_nosuchthread", open.id)).toBe(false);
  });

  it("is not read by the workspace's owner through the audit log", async () => {
    const audit = async (who: string, query = "") =>
      (
        await bb.api<{ records: StoredAuditRecord[] }>(
          who,
          "GET",
          `/api/v1/audit?workspaceId=${team.id}&limit=500${query}`,
        )
      ).records;
    // The log is written a moment after what it records: wait for what Jon may read of it.
    await vi.waitFor(async () => {
      expect(JSON.stringify(await audit("jon"))).toContain("lunch at one");
    });
    const his = await audit("jon");
    expect(his.some((record) => record.caller.user === "sawyer")).toBe(true);
    expect(JSON.stringify(his)).not.toContain(secret.id);
    expect(JSON.stringify(his)).not.toContain("the merger is on for March");
    expect(JSON.stringify(his)).not.toContain("Project Kestrel");
    expect(
      await status("jon", "GET", `/api/v1/audit?workspaceId=${team.id}&threadId=${secret.id}`),
    ).toBe(404);
    // Only the owner reads the log at all.
    expect(await status("sawyer", "GET", `/api/v1/audit?workspaceId=${team.id}`)).toBe(403);
  });

  it("ends without their tabs hearing that there was one", async () => {
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${secret.id}`);
    await vi.waitFor(() => {
      expect(maya.frames).toContainEqual({ type: "thread.deleted", threadId: secret.id });
    });
    expect(sawyer.frames).toContainEqual({ type: "thread.deleted", threadId: secret.id });
    // What the plugins were told of it reaches every tab after it: wait for something that does.
    const open = await start("maya", "after the end");
    await vi.waitFor(() => {
      expect(jon.heard()).toContain(open.id);
    });
    expect(jon.heard()).not.toContain(secret.id);
    expect(jon.heard()).not.toContain("Kestrel");
    expect(jon.heard()).not.toContain("merger");
  });
});
