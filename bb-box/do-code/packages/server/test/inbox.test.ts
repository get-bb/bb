import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definePlugin, type ServerApi, SYSTEM_CALLER, threads } from "@do-code/plugin";
import type { ThreadState, ThreadSummary, WorkspaceSettings } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateAppDatabase } from "../src/app/schema.ts";
import { openNodeAppDatabase } from "@do-code/runtime/node";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/** What the thread-level settle events said, as another plugin hears them. */
const heard: { event: string; threadId: string; by: string }[] = [];
const listener = definePlugin({
  manifest: { id: "settle-listener", name: "Settle listener" },
  server(bb: ServerApi) {
    bb.on(threads.settled, ({ threadId, by }) => {
      heard.push({ event: "settled", threadId, by });
    });
    bb.on(threads.unsettled, ({ threadId, by }) => {
      heard.push({ event: "unsettled", threadId, by });
    });
  },
});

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
const get = (who: string, threadId: string) =>
  bb.api<ThreadSummary>(who, "GET", `/api/v1/threads/${threadId}`);
const post = (who: string, threadId: string, door: string, body: unknown = {}) =>
  bb.api<ThreadSummary>(who, "POST", `/api/v1/threads/${threadId}/${door}`, body);
const status = async (who: string, method: string, path: string, body?: unknown) =>
  (await bb.request(who, method, path, body)).status;
const list = async (who: string, query: string) =>
  (await bb.api<{ threads: ThreadSummary[] }>(who, "GET", `/api/v1/threads?${query}`)).threads;
const ids = (found: ThreadSummary[]) => found.map((thread) => thread.id);

beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [listener] });
  for (const id of ["sawyer", "maya", "jon"]) await bb.person(id);
  team = { id: bb.workspaceId };
  await bb.person("jon", undefined, "owner");
});
afterAll(async () => {
  await bb.close();
});

describe("a row for each person and thread", () => {
  it("gives whoever starts a thread an owner's row, in their inbox and seen", async () => {
    const thread = await start("sawyer", "mine to begin with");
    const mine = await get("sawyer", thread.id);
    expect(mine.ownerId).toBe("sawyer");
    expect(mine.ownerName).toBe("Sawyer");
    expect(mine.viewer).toMatchObject({ role: "owner", settledAt: null, pinnedAt: null });
    expect(mine.viewer!.inboxAt).toBe(mine.createdAt);
    expect(mine).toMatchObject({ settledAt: null, settledBy: null, autoSettleDisabledAt: null });
    // A teammate reads it and has no row until they do something to it.
    const hers = await get("maya", thread.id);
    expect(hers.viewer).toMatchObject({ role: null, inboxAt: null, visitedAt: null });
    expect(hers.unread).toBe(true);
  });

  it("keeps a person's pin, order, snooze, settle and last look to themselves, by Do Code's rules", async () => {
    const thread = await start("sawyer", "a row of one's own");
    await post("maya", thread.id, "watch", { watching: true });

    // A look only ever moves forward, and marking unread forgets it.
    expect((await post("maya", thread.id, "visit", { at: 5_000 })).viewer!.visitedAt).toBe(5_000);
    expect((await post("maya", thread.id, "visit", { at: 4_000 })).viewer!.visitedAt).toBe(5_000);
    await bb.api("maya", "POST", `/api/v1/threads/${thread.id}/unread`);
    expect((await get("maya", thread.id)).viewer!.visitedAt).toBeNull();
    expect((await get("maya", thread.id)).unread).toBe(true);

    // Settling her row clears her pin and both of her order keys. It does not settle the thread.
    await post("maya", thread.id, "pin", { pinned: true, orderKey: "m" });
    await post("maya", thread.id, "reorder", { shelf: "active", orderKey: "bn" });
    let hers = (await post("maya", thread.id, "settle", { settled: true })).viewer!;
    expect(hers).toMatchObject({ pinnedAt: null, pinOrderKey: null, activeOrderKey: null });
    expect(hers.settledAt).toBeGreaterThan(0);
    expect(hers.unsettledAt).toBeNull();
    expect((await get("sawyer", thread.id)).settledAt).toBeNull();
    expect((await get("sawyer", thread.id)).viewer!.settledAt).toBeNull();

    // Snoozing, then pinning: the pin brings it back from settled and from snoozed.
    hers = (await post("maya", thread.id, "snooze", { until: 9_999_999_999_999 })).viewer!;
    expect(hers.snoozedUntil).toBe(9_999_999_999_999);
    expect(hers.snoozedAt).toBeGreaterThan(0);
    hers = (await post("maya", thread.id, "pin", { pinned: true, orderKey: "c" })).viewer!;
    expect(hers).toMatchObject({ settledAt: null, snoozedUntil: null, snoozedAt: null });
    expect(hers).toMatchObject({ pinOrderKey: "c" });
    expect((await get("maya", thread.id)).pinnedAt).toBe(hers.pinnedAt);
    hers = (await post("maya", thread.id, "reorder", { shelf: "pinned", orderKey: "d" })).viewer!;
    expect(hers.pinOrderKey).toBe("d");
    hers = (await post("maya", thread.id, "pin", { pinned: false })).viewer!;
    expect(hers).toMatchObject({ pinnedAt: null, pinOrderKey: null });

    // Waking a snooze says when, and un-settling says when.
    await post("maya", thread.id, "snooze", { until: 9_999_999_999_999 });
    hers = (await post("maya", thread.id, "snooze", { until: null })).viewer!;
    expect(hers).toMatchObject({ snoozedUntil: null, snoozedAt: null });
    expect(hers.lastSnoozeWakeAt).toBeGreaterThan(0);
    await post("maya", thread.id, "settle", { settled: true });
    hers = (await post("maya", thread.id, "settle", { settled: false })).viewer!;
    expect(hers.settledAt).toBeNull();
    expect(hers.unsettledAt).toBeGreaterThan(0);

    // An order key is letters only, and none of this touched the owner's row.
    expect(
      await status("maya", "POST", `/api/v1/threads/${thread.id}/reorder`, {
        shelf: "active",
        orderKey: "B2",
      }),
    ).toBe(400);
    expect((await get("sawyer", thread.id)).viewer).toMatchObject({
      pinnedAt: null,
      snoozedUntil: null,
      unsettledAt: null,
    });
  });

  it("settles the thread itself when its owner settles it, and tells other plugins", async () => {
    const thread = await start("sawyer", "the owner finishes it");
    const settled = await post("sawyer", thread.id, "settle", { settled: true });
    expect(settled).toMatchObject({ settledBy: "owner" });
    expect(settled.settledAt).toBeGreaterThan(0);
    // Everyone sees it settled, without a row of their own saying so.
    expect(await get("maya", thread.id)).toMatchObject({ settledBy: "owner" });
    expect((await get("maya", thread.id)).viewer!.settledAt).toBeNull();
    expect(heard).toContainEqual({ event: "settled", threadId: thread.id, by: "owner" });

    const back = await post("sawyer", thread.id, "settle", { settled: false });
    expect(back).toMatchObject({ settledAt: null, settledBy: null });
    expect(heard).toContainEqual({ event: "unsettled", threadId: thread.id, by: "owner" });
  });

  it("brings a person's row and the thread back when that person writes in it, and not when a queued message starts", async () => {
    const thread = await start("sawyer", "settled, then written in");
    await post("sawyer", thread.id, "snooze", { until: 9_999_999_999_999 });
    await post("sawyer", thread.id, "settle", { settled: true });
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "one more thing",
      requestId: "again-1",
    });
    await bb.follow("sawyer", thread.id, (state) => rested(state) && state.messages.length === 4);
    const mine = await get("sawyer", thread.id);
    expect(mine).toMatchObject({ settledAt: null, settledBy: null });
    expect(mine.viewer).toMatchObject({ settledAt: null, snoozedUntil: null, snoozedAt: null });
    expect(mine.viewer!.lastSnoozeWakeAt).toBeGreaterThan(0);
    expect(heard).toContainEqual({ event: "unsettled", threadId: thread.id, by: "message" });

    // Two messages, the second of them queued. Settling after both are sent holds: the queued
    // one starting later is not a person writing.
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "first",
      requestId: "again-2",
    });
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "second, to wait",
      requestId: "again-3",
      delivery: "queue",
    });
    await post("sawyer", thread.id, "settle", { settled: true });
    await bb.follow("sawyer", thread.id, (state) => rested(state) && state.messages.length >= 8);
    expect((await get("sawyer", thread.id)).settledBy).toBe("owner");
    expect((await get("sawyer", thread.id)).viewer!.settledAt).toBeGreaterThan(0);
  });

  it("carries rows from before over: a read mark, a pin, and an owner's row for whoever started a thread", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dc-inbox-"));
    const { app } = openNodeAppDatabase(join(dir, "app.sqlite"));
    await migrateAppDatabase(app, 3);
    const thread = (id: string, by: string | null, parent: string | null) =>
      app.run(
        `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by, parent_id,
           model, thinking, created_at, updated_at) VALUES (?, 'w', 'chat', 't', 'idle', 0, ?, ?, 'echo/echo-1', 'medium', 10, 20)`,
        id,
        by,
        parent,
      );
    await thread("old", "sawyer", null);
    await thread("unseen", "maya", null);
    await thread("child", null, "old");
    await app.run(
      "INSERT INTO docode_thread_users (thread_id, user_id, read_at, pinned_at) VALUES ('old', 'sawyer', 15, 12), ('old', 'maya', 0, NULL)",
    );
    await migrateAppDatabase(app);
    const rows = await app.all<Record<string, unknown>>(
      "SELECT thread_id, user_id, role, inbox_at, visited_at, pinned_at FROM docode_thread_users ORDER BY thread_id, user_id",
    );
    expect(rows).toEqual([
      // A member who had only looked keeps a row with no part in the thread. Unread is no look.
      {
        thread_id: "old",
        user_id: "maya",
        role: null,
        inbox_at: null,
        visited_at: null,
        pinned_at: null,
      },
      {
        thread_id: "old",
        user_id: "sawyer",
        role: "owner",
        inbox_at: 10,
        visited_at: 15,
        pinned_at: 12,
      },
      {
        thread_id: "unseen",
        user_id: "maya",
        role: "owner",
        inbox_at: 10,
        visited_at: null,
        pinned_at: null,
      },
    ]);
    const owners = await app.all<{ id: string; owner_id: string | null }>(
      "SELECT id, owner_id FROM docode_threads ORDER BY id",
    );
    expect(owners).toEqual([
      { id: "child", owner_id: "sawyer" },
      { id: "old", owner_id: "sawyer" },
      { id: "unseen", owner_id: "maya" },
    ]);
  });
});

describe("who may do what in a thread", () => {
  it("lets every member read and write in a shared thread; who sees it, and deleting it, stay its owner's", async () => {
    const thread = await start("sawyer", "the workspace's");
    const at = `/api/v1/threads/${thread.id}`;
    // Reading: a member who is nothing in the thread, and an admin.
    for (const who of ["maya", "jon"]) {
      for (const door of ["", "/state", "/history", "/collaborators"]) {
        expect(await status(who, "GET", `${at}${door}`)).toBe(200);
      }
    }
    // Writing: a member who was never invited writes in it, and her message says it is hers.
    await bb.api("maya", "POST", `${at}/messages`, { text: "and from me", requestId: "maya-1" });
    const state = await bb.follow(
      "maya",
      thread.id,
      (next) => rested(next) && next.messages.length === 4,
    );
    expect(state.messages[2]!.author).toEqual({ id: "maya", name: "Maya" });
    // She and an admin stop it, resume its queue, rename it and set it to settle or not.
    for (const who of ["maya", "jon"]) {
      expect(await status(who, "POST", `${at}/stop`, {})).toBe(200);
      expect(await status(who, "POST", `${at}/queue/resume`, {})).toBe(200);
      expect(await status(who, "PATCH", at, { title: `Renamed by ${who}` })).toBe(200);
      expect(
        (await post(who, thread.id, "auto-settle", { enabled: false })).autoSettleDisabledAt,
      ).toBeGreaterThan(0);
      expect(
        (await post(who, thread.id, "auto-settle", { enabled: true })).autoSettleDisabledAt,
      ).toBeNull();
    }
    // Who sees it and who is invited to it are the owner's, and nobody is invited to a shared
    // thread: everyone writes in it already. Deleting it is the owner's or an admin's.
    expect(await status("maya", "PATCH", at, { private: true })).toBe(403);
    expect(await status("maya", "POST", `${at}/collaborators`, { userId: "jon" })).toBe(403);
    expect(await status("sawyer", "POST", `${at}/collaborators`, { userId: "maya" })).toBe(409);
    expect(await status("maya", "DELETE", at)).toBe(403);
    const people = await bb.api<{ people: unknown[] }>("jon", "GET", `${at}/collaborators`);
    expect(people.people).toEqual([{ userId: "sawyer", name: "Sawyer", role: "owner" }]);
    // Writing put it in her inbox as a thread she watches: she may stop watching it.
    expect((await get("maya", thread.id)).viewer!.role).toBe("watcher");
    expect(ids(await list("maya", "scope=inbox"))).toContain(thread.id);
    // Her settle is her own: the thread stays as it was.
    await post("maya", thread.id, "settle", { settled: true });
    expect((await get("sawyer", thread.id)).settledAt).toBeNull();
    expect(await status("maya", "POST", `${at}/watch`, { watching: false })).toBe(200);
    expect(ids(await list("maya", "scope=inbox"))).not.toContain(thread.id);
    // Someone outside the workspace is let through to nothing, whatever they ask.
    expect(await status("priya", "GET", at)).toBe(401);
    expect(await status("priya", "POST", `${at}/watch`, { watching: true })).toBe(401);

    // An admin archives and deletes what is not theirs; a member archives a shared thread too.
    expect(await status("maya", "POST", `${at}/archive`)).toBe(200);
    expect(await status("jon", "POST", `${at}/unarchive`)).toBe(200);
    expect(await status("jon", "DELETE", at)).toBe(200);
    expect(await status("sawyer", "GET", at)).toBe(404);
  });

  it("lets only a private thread's owner and those they invited write, and the owner alone invite", async () => {
    const thread = await start("sawyer", "written by few", { private: true });
    const at = `/api/v1/threads/${thread.id}`;
    // Invited, Maya reads and writes, stops, renames and sets auto-settle. She invites nobody.
    await bb.api("sawyer", "POST", `${at}/collaborators`, { userId: "maya" });
    // Invited but silent, it is not in her inbox yet.
    expect(ids(await list("maya", "scope=inbox"))).not.toContain(thread.id);
    await bb.api("maya", "POST", `${at}/messages`, { text: "now I may", requestId: "yes-1" });
    await bb.follow("maya", thread.id, (state) => rested(state) && state.messages.length === 4);
    expect(await status("maya", "POST", `${at}/stop`, {})).toBe(200);
    expect(await status("maya", "PATCH", at, { title: "Ours" })).toBe(200);
    expect(
      (await post("maya", thread.id, "auto-settle", { enabled: false })).autoSettleDisabledAt,
    ).toBeGreaterThan(0);
    expect(await status("maya", "POST", `${at}/collaborators`, { userId: "jon" })).toBe(403);
    expect(await status("maya", "PATCH", at, { private: false })).toBe(403);
    expect(await status("maya", "DELETE", at)).toBe(403);
    const people = await bb.api<{ people: unknown[] }>("maya", "GET", `${at}/collaborators`);
    expect(people.people).toEqual([
      { userId: "sawyer", name: "Sawyer", role: "owner" },
      { userId: "maya", name: "Maya", role: "collaborator" },
    ]);
    // Writing put it in her inbox, as hers to write in. She cannot un-watch it; she settles it.
    expect((await get("maya", thread.id)).viewer!.role).toBe("collaborator");
    expect(ids(await list("maya", "scope=inbox"))).toContain(thread.id);
    expect(await status("maya", "POST", `${at}/watch`, { watching: false })).toBe(409);
    await post("maya", thread.id, "settle", { settled: true });
    expect((await get("sawyer", thread.id)).settledAt).toBeNull();
    // An admin who is not invited does not see it, so writes nothing there either.
    expect(await status("jon", "POST", `${at}/stop`, {})).toBe(404);

    // Only a member of the workspace can be invited, and taking the invitation back ends it.
    expect(await status("sawyer", "POST", `${at}/collaborators`, { userId: "priya" })).toBe(400);
    await bb.api("sawyer", "DELETE", `${at}/collaborators/maya`);
    expect(await status("maya", "POST", `${at}/stop`, {})).toBe(404);
    expect(ids(await list("maya", "scope=inbox"))).not.toContain(thread.id);
  });

  it("keeps a private thread to its owner and its collaborators", async () => {
    const thread = await start("sawyer", "between us", { private: true });
    const at = `/api/v1/threads/${thread.id}`;
    expect(await status("maya", "GET", at)).toBe(404);
    expect(await status("jon", "GET", `${at}/state`)).toBe(404);
    expect(await status("maya", "POST", `${at}/watch`, { watching: true })).toBe(404);
    expect(ids(await list("jon", `workspaceId=${team.id}`))).not.toContain(thread.id);
    await bb.api("sawyer", "POST", `${at}/collaborators`, { userId: "maya" });
    expect(await status("maya", "GET", `${at}/state`)).toBe(200);
    expect(ids(await list("maya", `workspaceId=${team.id}`))).toContain(thread.id);
    expect(await status("jon", "GET", at)).toBe(404);
  });

  it("leaves a personal workspace as it was: its one person does everything", async () => {
    const thread = await bb.api<ThreadSummary>("maya", "POST", "/api/v1/threads", {
      text: "alone",
    });
    await bb.follow("maya", thread.id, rested);
    const at = `/api/v1/threads/${thread.id}`;
    expect(await status("maya", "PATCH", at, { title: "Mine" })).toBe(200);
    expect(await status("maya", "POST", `${at}/archive`)).toBe(200);
    expect(await status("maya", "DELETE", at)).toBe(200);
  });
});

describe("whose a thread is when no person started it", () => {
  it("is the person's the host names, and under a parent is the parent's owner's", async () => {
    const host = { ...SYSTEM_CALLER, workspace: team.id };
    const run = (await bb.app.call(host, threads.create, {
      workspaceId: team.id,
      kind: "schedule",
      ownerId: "maya",
    })) as ThreadSummary;
    // A schedule's run is its maker's: theirs to manage, in their inbox, and not yet seen.
    const hers = await get("maya", run.id);
    expect(hers).toMatchObject({ createdBy: null, ownerId: "maya", ownerName: "Maya" });
    expect(hers.viewer).toMatchObject({ role: "owner", visitedAt: null });
    expect(ids(await list("maya", "scope=inbox"))).toContain(run.id);
    expect(await status("maya", "POST", `/api/v1/threads/${run.id}/archive`)).toBe(200);

    // A thread another thread started is its parent's owner's, whoever the agent was answering,
    // keeps no people of its own, and is listed in the owner's inbox under its parent.
    const parent = await start("sawyer", "a parent");
    const child = (await bb.app.call(host, threads.create, {
      workspaceId: team.id,
      parentId: parent.id,
      ownerId: "maya",
    })) as ThreadSummary;
    expect(child).toMatchObject({ parentId: parent.id, ownerId: "sawyer", kind: "sub" });
    expect((await get("sawyer", child.id)).viewer!.role).toBeNull();
    expect(ids(await list("sawyer", "scope=inbox"))).toEqual(
      expect.arrayContaining([parent.id, child.id]),
    );
    expect(ids(await list("maya", "scope=inbox"))).not.toContain(child.id);
    // A scheduled run is its maker's even under the thread that asked for it: on their sign-in.
    const ran = (await bb.app.call(host, threads.create, {
      workspaceId: team.id,
      parentId: parent.id,
      kind: "schedule",
      ownerId: "maya",
    })) as ThreadSummary;
    expect(ran).toMatchObject({ parentId: parent.id, ownerId: "maya", kind: "schedule" });
    // Under a shared parent it is the workspace's: a teammate manages it as its owner does.
    expect(await status("maya", "POST", `/api/v1/threads/${child.id}/archive`)).toBe(200);
    expect(await status("sawyer", "POST", `/api/v1/threads/${child.id}/unarchive`)).toBe(200);
    expect(await status("sawyer", "POST", `/api/v1/threads/${child.id}/archive`)).toBe(200);
  });
});

describe("the inbox and the Team page", () => {
  it("lists a person's own threads across their workspaces, and a workspace's threads to anyone in it", async () => {
    const theirs = await start("sawyer", "on the team page");
    const watched = await start("sawyer", "watched by Maya");
    const own = await bb.api<ThreadSummary>("maya", "POST", "/api/v1/threads", { text: "at home" });
    await bb.follow("maya", own.id, rested);
    await post("maya", watched.id, "watch", { watching: true });

    // Her inbox: what she started, in her own workspace, and what she watches in the team.
    const inbox = await list("maya", "scope=inbox");
    expect(ids(inbox)).toContain(own.id);
    expect(ids(inbox)).toContain(watched.id);
    expect(ids(inbox)).not.toContain(theirs.id);
    const row = inbox.find((thread) => thread.id === watched.id)!;
    expect(row.viewer).toMatchObject({ role: "watcher" });
    expect(row).toMatchObject({ ownerId: "sawyer", ownerName: "Sawyer", settledAt: null });
    expect(row.facts?.latestRun?.status).toBe("completed");
    // Narrowed to one workspace, and never one she is not in.
    const narrowed = ids(await list("maya", `scope=inbox&workspaceId=${team.id}`));
    expect(narrowed).toContain(watched.id);
    expect(narrowed).not.toContain(own.id);
    expect(await status("maya", "GET", "/api/v1/threads?scope=inbox&workspaceId=ws_other")).toBe(
      404,
    );
    expect(await status("priya", "GET", `/api/v1/threads?scope=inbox&workspaceId=${team.id}`)).toBe(
      401,
    );

    // The Team page: every thread of the workspace she may read, with her row where she has one.
    const page = await list("maya", `scope=workspace&workspaceId=${team.id}`);
    expect(ids(page)).toEqual(expect.arrayContaining([theirs.id, watched.id]));
    expect(page.find((thread) => thread.id === theirs.id)!.viewer!.role).toBeNull();
    expect(page.find((thread) => thread.id === watched.id)!.viewer!.role).toBe("watcher");
    // No scope is the workspace, as before.
    expect(ids(await list("maya", `workspaceId=${team.id}`))).toEqual(ids(page));

    // Archived ones are out of the inbox unless asked for, and un-watching takes one out.
    await bb.api("sawyer", "POST", `/api/v1/threads/${watched.id}/archive`);
    expect(ids(await list("maya", "scope=inbox"))).not.toContain(watched.id);
    expect(ids(await list("maya", "scope=inbox&archived=true"))).toContain(watched.id);
    await bb.api("sawyer", "POST", `/api/v1/threads/${watched.id}/unarchive`);
    const gone = await post("maya", watched.id, "watch", { watching: false });
    expect(gone.viewer).toMatchObject({ role: null, inboxAt: null });
    expect(ids(await list("maya", "scope=inbox"))).not.toContain(watched.id);
  });
});

describe("settling by itself", () => {
  let quick: TestDeployment;
  const settledBy = async (threadId: string) =>
    (await quick.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${threadId}`)).settledBy;
  const begin = async (text: string) => {
    const thread = await quick.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text });
    await quick.follow("sawyer", thread.id, rested);
    return thread;
  };
  const settings = (body: Partial<WorkspaceSettings>) =>
    quick.api<WorkspaceSettings>(
      "sawyer",
      "PATCH",
      `/api/v1/workspaces/${encodeURIComponent("personal:sawyer")}/settings`,
      body,
    );
  /** Long enough for a thread due to settle to have done so several times over. */
  const pause = () => new Promise((resolve) => setTimeout(resolve, 900));

  beforeAll(async () => {
    // What a workspace counts in days, this deployment counts as a fifth of a second.
    quick = await createTestDeployment({ env: { DOCODE_AUTO_SETTLE_MS: "200" } });
    await quick.person("sawyer");
  });
  afterAll(async () => {
    await quick.close();
  });

  it("settles a thread at rest that nobody has written in for the workspace's time, from its own alarm", async () => {
    const thread = await begin("left alone");
    expect(await settledBy(thread.id)).toBeNull();
    await vi.waitFor(async () => expect(await settledBy(thread.id)).toBe("auto"), {
      timeout: 5_000,
    });
    // The person's own row is not what settled: the thread is.
    const mine = await quick.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${thread.id}`);
    expect(mine.settledAt).toBeGreaterThan(0);
    expect(mine.viewer!.settledAt).toBeNull();

    // Writing in it brings it back, and it settles again after the same time.
    await quick.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "not done after all",
      requestId: "auto-1",
    });
    expect(await settledBy(thread.id)).toBeNull();
    await vi.waitFor(async () => expect(await settledBy(thread.id)).toBe("auto"), {
      timeout: 5_000,
    });
  });

  it("waits for its sub-threads at work, however deep, before settling by itself", async () => {
    // Its sub-threads are there before it first comes to rest, so that it is never due without.
    const parent = await quick.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "handed off",
    });
    const db = quick.platform.db;
    /** A sub-thread's row alone: all the directory reads of it. */
    const sub = (id: string, parentId: string, status: string) =>
      db.run(
        `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by,
           owner_id, parent_id, model, thinking, created_at, updated_at)
         VALUES (?, ?, 'sub', ?, ?, 0, NULL, 'sawyer', ?, 'echo', 'off', 1, 1)`,
        id,
        parent.workspaceId,
        id,
        status,
        parentId,
      );
    await sub(`${parent.id}-a`, parent.id, "idle");
    await sub(`${parent.id}-b`, `${parent.id}-a`, "working");
    await quick.follow("sawyer", parent.id, rested);
    await pause();
    expect(await settledBy(parent.id)).toBeNull();
    // A sub-thread waiting on a person holds it as well.
    await db.run("UPDATE docode_threads SET status = 'waiting' WHERE id = ?", `${parent.id}-b`);
    await pause();
    expect(await settledBy(parent.id)).toBeNull();
    // Once the last of them has come to rest, the thread settles when it next looks.
    await db.run("UPDATE docode_threads SET status = 'idle' WHERE id = ?", `${parent.id}-b`);
    await vi.waitFor(async () => expect(await settledBy(parent.id)).toBe("auto"), {
      timeout: 5_000,
    });
  });

  it("leaves a thread its owner brought back, until somebody writes in it again", async () => {
    const thread = await begin("brought back");
    await vi.waitFor(async () => expect(await settledBy(thread.id)).toBe("auto"), {
      timeout: 5_000,
    });
    await quick.api("sawyer", "POST", `/api/v1/threads/${thread.id}/settle`, { settled: false });
    await pause();
    expect(await settledBy(thread.id)).toBeNull();
    await quick.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "and on",
      requestId: "auto-2",
    });
    await vi.waitFor(async () => expect(await settledBy(thread.id)).toBe("auto"), {
      timeout: 5_000,
    });
  });

  it("never settles a thread set not to, an archived one, or any in a workspace that turned it off", async () => {
    const kept = await begin("never by itself");
    await quick.api("sawyer", "POST", `/api/v1/threads/${kept.id}/auto-settle`, { enabled: false });
    const shelved = await begin("archived");
    await quick.api("sawyer", "POST", `/api/v1/threads/${shelved.id}/archive`);
    await pause();
    expect(await settledBy(kept.id)).toBeNull();
    expect(await settledBy(shelved.id)).toBeNull();

    // The workspace's own setting: three days and on merge unless it says otherwise.
    expect(await settings({})).toEqual({ autoSettleAfterDays: 3, autoSettleOnMerge: true });
    expect(await settings({ autoSettleAfterDays: null, autoSettleOnMerge: false })).toEqual({
      autoSettleAfterDays: null,
      autoSettleOnMerge: false,
    });
    const off = await begin("in a workspace that does not");
    await pause();
    expect(await settledBy(off.id)).toBeNull();
    // Turned back on, a thread that is set to settle does, once it is next looked at.
    await settings({ autoSettleAfterDays: 3 });
    await quick.api("sawyer", "POST", `/api/v1/threads/${kept.id}/auto-settle`, { enabled: true });
    await vi.waitFor(async () => expect(await settledBy(kept.id)).toBe("auto"), { timeout: 5_000 });
  });
});
