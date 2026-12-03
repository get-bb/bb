import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadSummary } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDeployment, type TestDeployment, type TopicFaults } from "../src/testing.ts";

/**
 * Whoever loses a thread hears nothing more of it, whatever the platform does with the revoke
 * that ends their subscription: the thread's publishing is held from before the change is
 * written until the platform has taken the revoke of each person who lost it, and the hold is
 * found again after a restart. Ada owns the threads; Jon and Maya are members.
 */

const dataDir = mkdtempSync(join(tmpdir(), "docode-losing-"));
/** Which revokes the platform refuses for now. */
let refusing: (threadId: string, userId: string | null) => boolean = () => false;
/** How many revokes the platform was asked for, by thread and person (`*` for everyone). */
const tries = new Map<string, number>();
const tried = (threadId: string, userId: string | null) =>
  tries.get(`${threadId}/${userId ?? "*"}`) ?? 0;
const faults: TopicFaults = {
  revoke: (threadId, userId) => {
    const key = `${threadId}/${userId ?? "*"}`;
    tries.set(key, (tries.get(key) ?? 0) + 1);
    return refusing(threadId, userId);
  },
};

let bb: TestDeployment;
const open = async () => {
  bb = await createTestDeployment({ dataDir, faults });
  for (const id of ["ada", "jon", "maya"]) await bb.person(id);
};
beforeAll(open);
afterAll(async () => {
  await bb.close();
});

const start = (title: string, body: Record<string, unknown> = {}) =>
  bb.api<ThreadSummary>("ada", "POST", "/api/v1/threads", {
    workspaceId: bb.workspaceId,
    title,
    ...body,
  });
const retitle = (threadId: string, title: string) =>
  bb.api("ada", "PATCH", `/api/v1/threads/${threadId}`, { title });
const titleOf = async (threadId: string) =>
  (await bb.api<ThreadSummary>("ada", "GET", `/api/v1/threads/${threadId}`)).title;
/** Waits as long as a test may: what is waited for is the platform's tries, not a time. */
const long = { timeout: 60_000, interval: 50 };

describe("a thread someone loses", () => {
  it("says nothing to them once it is made private, however long the platform refuses to end their subscription", async () => {
    const thread = await start("The merger");
    const his = await bb.subscribe("jon", thread.id);
    const hers = await bb.subscribe("ada", thread.id);
    expect([his.status, hers.status]).toEqual([200, 200]);
    refusing = (threadId, userId) => threadId === thread.id && userId === "jon";
    try {
      await bb.api("ada", "PATCH", `/api/v1/threads/${thread.id}`, { private: true });
      // Written: Jon may not read it from now on.
      expect((await bb.request("jon", "GET", `/api/v1/threads/${thread.id}`)).status).toBe(404);
      await retitle(thread.id, "The merger, its terms");
      // The platform has refused more often than a few tries would ask it.
      await vi.waitFor(() => expect(tried(thread.id, "jon")).toBeGreaterThan(4), long);
      expect(his.ended()).toBeUndefined();
      expect(JSON.stringify(his.events())).not.toContain("its terms");
    } finally {
      refusing = () => false;
    }
    // The platform takes it: his subscription ends, and then the thread says what it held.
    await vi.waitFor(() => expect(his.ended()).toMatchObject({ name: "Forbidden" }), long);
    // Ada's page is told to read it again: what was held is in the state, not item by item.
    await vi.waitFor(() => expect(hers.events().at(-1)).toEqual({ type: "reread" }), long);
    expect(await titleOf(thread.id)).toBe("The merger, its terms");
    await retitle(thread.id, "The merger, signed");
    await vi.waitFor(() => expect(JSON.stringify(hers.events())).toContain("signed"), long);
    expect(JSON.stringify(his.events())).not.toMatch(/its terms|signed/);
  }, 300_000);

  it("says nothing to a collaborator taken out of a private thread until the platform ends their subscription", async () => {
    const thread = await start("The tender", { private: true });
    await bb.api("ada", "POST", `/api/v1/threads/${thread.id}/collaborators`, { userId: "maya" });
    const hers = await bb.subscribe("maya", thread.id);
    const own = await bb.subscribe("ada", thread.id);
    expect([hers.status, own.status]).toEqual([200, 200]);
    refusing = (threadId, userId) => threadId === thread.id && userId === "maya";
    try {
      await bb.api("ada", "DELETE", `/api/v1/threads/${thread.id}/collaborators/maya`);
      await retitle(thread.id, "The tender, the bids");
      await vi.waitFor(() => expect(tried(thread.id, "maya")).toBeGreaterThan(4), long);
      expect(JSON.stringify(hers.events())).not.toContain("the bids");
    } finally {
      refusing = () => false;
    }
    await vi.waitFor(() => expect(hers.ended()).toMatchObject({ name: "Forbidden" }), long);
    await vi.waitFor(() => expect(own.events().at(-1)).toEqual({ type: "reread" }), long);
    expect(await titleOf(thread.id)).toBe("The tender, the bids");
    await retitle(thread.id, "The tender, awarded");
    await vi.waitFor(() => expect(JSON.stringify(own.events())).toContain("awarded"), long);
    expect(JSON.stringify(hers.events())).not.toMatch(/the bids|awarded/);
  }, 300_000);

  it("says nothing of a thread made again under a deleted one's id to those who followed the deleted one", async () => {
    const id = "thr_reused";
    const first = await start("The first", { id, requestId: "first" });
    expect(first.id).toBe(id);
    const his = await bb.subscribe("jon", id);
    expect(his.status).toBe(200);
    // Every revoke of that id: of everyone while it is gone, of each who may not read the one
    // made after.
    refusing = (threadId) => threadId === id;
    try {
      await bb.api("ada", "DELETE", `/api/v1/threads/${id}`);
      // Made again with the same id, private, by its owner.
      await start("The second, private", { id, requestId: "second", private: true });
      await retitle(id, "The second, private and named");
      await vi.waitFor(
        () => expect(tried(id, null) + tried(id, "jon") + tried(id, "maya")).toBeGreaterThan(5),
        long,
      );
      expect(JSON.stringify(his.events())).not.toContain("The second");
    } finally {
      refusing = () => false;
    }
    await vi.waitFor(() => expect(his.ended()).toMatchObject({ name: "Forbidden" }), long);
    const hers = await bb.subscribe("ada", id);
    await retitle(id, "The second, at last");
    await vi.waitFor(() => expect(JSON.stringify(hers.events())).toContain("at last"), long);
    expect(JSON.stringify(his.events())).not.toContain("The second");
  }, 300_000);

  it("is held after a restart until the revoke the last process did not see through goes", async () => {
    const thread = await start("The audit");
    expect((await bb.subscribe("jon", thread.id)).status).toBe(200);
    refusing = (threadId, userId) => threadId === thread.id && userId === "jon";
    await bb.api("ada", "PATCH", `/api/v1/threads/${thread.id}`, { private: true });
    await vi.waitFor(() => expect(tried(thread.id, "jon")).toBeGreaterThan(1), long);
    await bb.close();

    // The same data, a new process. The platform still refuses at first.
    const before = tried(thread.id, "jon");
    await open();
    // It tries again by itself, with nobody asking anything of the thread.
    await vi.waitFor(() => expect(tried(thread.id, "jon")).toBeGreaterThan(before + 2), long);
    // The thread is woken and says something: nothing of it is published yet.
    await retitle(thread.id, "The audit, its findings");
    await vi.waitFor(() => expect(tried(thread.id, "jon")).toBeGreaterThan(before + 3), long);
    expect(bb.published(thread.id)).toEqual([]);
    refusing = () => false;
    // Once the platform takes it, the thread says to read it again, and goes on.
    await vi.waitFor(() => expect(bb.published(thread.id).length).toBeGreaterThan(0), long);
    expect(bb.published(thread.id)[0]!.event.type).toBe("reread");
    const own = await bb.subscribe("ada", thread.id);
    await retitle(thread.id, "The audit, signed");
    await vi.waitFor(() => expect(JSON.stringify(own.events())).toContain("signed"), long);
  }, 300_000);
});
