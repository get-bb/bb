import { contract, definePlugin, op, type ServerApi, Type } from "@do-code/plugin";
import type { ThreadSummary } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { threadAccess } from "../src/app/teams.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/**
 * Losing a thread ends what is already open of it, and a private thread's people read what it
 * started, however deep. A workspace of four: Sawyer owns its threads, Maya is a member who is
 * invited to some of them, Jon is the workspace's owner and is invited to none, and Ada is a
 * member.
 */

/** A terminal that prints nothing and never exits: only its stream's own end is looked at. */
const terminals = contract("machines", {
  terminalRead: op({
    scope: "thread",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      terminalId: Type.String(),
      after: Type.Optional(Type.Number()),
      waitMs: Type.Optional(Type.Number()),
    }),
    output: Type.Any(),
    description: "Read what a terminal printed from an offset on",
    doors: { http: { method: "GET", path: "/threads/:threadId/terminals/:terminalId/output" } },
  }),
});
const quietTerminals = definePlugin({
  manifest: { id: "machines", name: "Machines", core: true },
  server(bb: ServerApi) {
    bb.implement(terminals.terminalRead, async ({ after, waitMs }) => {
      await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs ?? 0, 200)));
      return { offset: after ?? 0, next: after ?? 0, data: "", exit: null, cols: 80, rows: 24 };
    });
  },
});

let bb: TestDeployment;
let team: { id: string };

type Open = {
  status: number;
  frames: { type: string; reason?: string }[];
  /** Whether the stream has ended by itself. */
  ended: boolean;
  stop(): void;
};

/** Open a stream as a direct client of the API does, and keep what it says. */
async function open(who: string, path: string): Promise<Open> {
  const response = await bb.request(who, "GET", path);
  const held: Open = { status: response.status, frames: [], ended: false, stop: () => {} };
  if (response.status !== 200 || response.body === null) return held;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  held.stop = () => void reader.cancel().catch(() => undefined);
  void (async () => {
    let pending = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      const parts = pending.split("\n\n");
      pending = parts.pop()!;
      for (const part of parts) {
        if (part.startsWith("data: ")) held.frames.push(JSON.parse(part.slice(6)));
      }
    }
    held.ended = true;
  })().catch(() => undefined);
  return held;
}
/** A page following a thread's topic, as the platform holds the subscription. */
async function events(who: string, threadId: string): Promise<Open> {
  const held = await bb.subscribe(who, threadId);
  return {
    status: held.status,
    get frames() {
      return [
        ...held.events(),
        ...(held.ended() === undefined ? [] : [{ type: "ended", reason: "access" }]),
      ];
    },
    get ended() {
      return held.ended() !== undefined;
    },
    stop: held.stop,
  };
}
const terminal = (who: string, threadId: string) =>
  open(who, `/api/v1/threads/${threadId}/terminals/main/stream`);

/**
 * It ended by itself, and its last word says that the thread is no longer theirs: a terminal's
 * stream says `closed`, and the platform ends a topic's subscription with `ended`.
 */
const cut = async (stream: Open) => {
  await vi.waitFor(() => expect(stream.ended).toBe(true), { timeout: 5000 });
  expect(stream.frames.at(-1)).toMatchObject({
    type: expect.stringMatching(/^(closed|ended)$/),
    reason: "access",
  });
};
/** The stream is as it was: open, and never told that it is over. */
const untouched = (stream: Open) => {
  expect(stream.ended).toBe(false);
  expect(stream.frames.some((frame) => frame.type === "closed" || frame.type === "ended")).toBe(
    false,
  );
};
/** An events stream still hears of its thread: a new title reaches it. */
const hears = async (stream: Open, threadId: string, title: string) => {
  await bb.api("sawyer", "PATCH", `/api/v1/threads/${threadId}`, { title });
  await vi.waitFor(() => {
    expect(JSON.stringify(stream.frames)).toContain(title);
  });
  untouched(stream);
};
/**
 * A shared thread Maya was invited to while it was private: nobody is invited to a shared one,
 * but an invitation made before it was shared stands.
 */
const invitedThenShared = async (title: string) => {
  const thread = await start(title, { private: true });
  await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/collaborators`, { userId: "maya" });
  await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, { private: false });
  return thread;
};
const status = async (who: string, path: string) => (await bb.request(who, "GET", path)).status;
const start = (title: string, body: Record<string, unknown> = {}) =>
  bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
    workspaceId: team.id,
    title,
    ...body,
  });
const streaming = async (threadId: string) =>
  (
    await bb.platform.db.all<{ user_id: string }>(
      "SELECT user_id FROM docode_thread_streams WHERE thread_id = ? ORDER BY user_id",
      threadId,
    )
  ).map((row) => row.user_id);
const ids = async (who: string, query: string) =>
  (await bb.api<{ threads: ThreadSummary[] }>(who, "GET", `/api/v1/threads?${query}`)).threads.map(
    (thread) => thread.id,
  );
/** A thread another thread started, as a sub-agent's is: its own row is never told it is private. */
const under = async (title: string, parentId: string) => {
  const thread = await start(title);
  await bb.platform.db.run(
    "UPDATE docode_threads SET parent_id = ?, kind = 'sub', created_by = NULL WHERE id = ?",
    parentId,
    thread.id,
  );
  await bb.platform.db.run("DELETE FROM docode_thread_users WHERE thread_id = ?", thread.id);
  return thread.id;
};
/** The same as a row alone, with no thread behind it: enough for a list and for a summary. */
const row = (id: string, parentId: string) =>
  bb.platform.db.run(
    `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by, owner_id,
       parent_id, model, thinking, created_at, updated_at)
     VALUES (?, ?, 'sub', ?, 'idle', 0, NULL, 'sawyer', ?, 'echo', 'off', 1, 1)`,
    id,
    team.id,
    id,
    parentId,
  );

beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [quietTerminals] });
  for (const id of ["sawyer", "maya", "jon", "ada"]) await bb.person(id);
  team = { id: bb.workspaceId };
  await bb.person("jon", undefined, "owner");
});
afterAll(async () => {
  await bb.close();
});

describe("a stream that is open when its reader loses the thread", () => {
  it("ends when the thread is made private, for the events and for a terminal; a writer's goes on", async () => {
    // Maya was invited while it was private, and stays invited.
    const thread = await invitedThenShared("The harbour survey");
    const his = [await events("jon", thread.id), await terminal("jon", thread.id)];
    const hers = [await events("maya", thread.id), await terminal("maya", thread.id)];
    const own = [await events("sawyer", thread.id), await terminal("sawyer", thread.id)];
    for (const stream of [...his, ...hers, ...own]) expect(stream.status).toBe(200);
    expect(await streaming(thread.id)).toEqual(["jon", "maya", "sawyer"]);

    await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, { private: true });
    for (const stream of his) await cut(stream);
    for (const stream of [...hers, ...own]) untouched(stream);
    await hears(hers[0]!, thread.id, "The survey, kept quiet");
    await hears(own[0]!, thread.id, "The survey, kept quieter");
    untouched(hers[1]!);
    untouched(own[1]!);
    // Asking again is answered as for a thread that is not there, and nothing of him is kept.
    // The platform asks again, and is told no.
    expect((await events("jon", thread.id)).status).toBe(403);
    expect((await terminal("jon", thread.id)).status).toBe(404);
    await vi.waitFor(async () => expect(await streaming(thread.id)).toEqual(["maya", "sawyer"]));
    for (const stream of [...hers, ...own]) stream.stop();
    await vi.waitFor(async () => expect(await streaming(thread.id)).toEqual([]));
  });

  it("ends every reader's, when the platform did not take the first revoke the first time", async () => {
    const thread = await start("The quarterly figures");
    const theirs = [await events("jon", thread.id), await events("ada", thread.id)];
    for (const stream of theirs) expect(stream.status).toBe(200);
    let refused = 0;
    bb.faults.revoke = (_threadId, userId) => userId !== null && refused++ === 0;
    try {
      await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, { private: true });
      for (const stream of theirs) await cut(stream);
      expect(refused).toBeGreaterThan(2);
    } finally {
      bb.faults.revoke = undefined;
    }
  });

  it("ends when a collaborator on a private thread is taken out of it; the owner's goes on", async () => {
    const thread = await start("The tender", { private: true });
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/collaborators`, {
      userId: "maya",
    });
    const hers = [await events("maya", thread.id), await terminal("maya", thread.id)];
    const own = [await events("sawyer", thread.id), await terminal("sawyer", thread.id)];
    for (const stream of [...hers, ...own]) expect(stream.status).toBe(200);

    await bb.api("sawyer", "DELETE", `/api/v1/threads/${thread.id}/collaborators/maya`);
    for (const stream of hers) await cut(stream);
    await hears(own[0]!, thread.id, "The tender, alone");
    untouched(own[1]!);
    expect((await events("maya", thread.id)).status).toBe(403);
    for (const stream of own) stream.stop();
  });

  it("is left alone when a collaborator is taken out of a thread everyone reads", async () => {
    const thread = await invitedThenShared("The open day");
    const hers = [await events("maya", thread.id), await terminal("maya", thread.id)];
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${thread.id}/collaborators/maya`);
    await hears(hers[0]!, thread.id, "The open day, still open");
    untouched(hers[1]!);
    for (const stream of hers) stream.stop();
  });

  it("ends when its reader is removed from the workspace; a remaining reader's goes on", async () => {
    const thread = await start("The rota");
    const other = await start("The rota, next month");
    const gone = [
      await events("ada", thread.id),
      await terminal("ada", thread.id),
      await events("ada", other.id),
    ];
    const stays = [await events("jon", thread.id), await terminal("jon", thread.id)];
    for (const stream of [...gone, ...stays]) expect(stream.status).toBe(200);

    await bb.remove("ada");
    for (const stream of gone) await cut(stream);
    await hears(stays[0]!, thread.id, "The rota, without Ada");
    untouched(stays[1]!);
    // She is not a member: the platform lets nothing of hers through.
    expect((await events("ada", thread.id)).status).toBe(403);
    expect((await terminal("ada", thread.id)).status).toBe(401);
    for (const stream of stays) stream.stop();
  });
});

describe("what a private thread started, and what that started in turn", () => {
  let root: ThreadSummary;
  let child: string;
  let grandchild: string;
  const doors = (id: string) => [`/api/v1/threads/${id}`, `/api/v1/threads/${id}/state`];

  beforeAll(async () => {
    root = await start("The merger", { private: true });
    child = await under("Read the filings", root.id);
    grandchild = await under("Find the footnote", child);
    await bb.api("sawyer", "POST", `/api/v1/threads/${root.id}/collaborators`, { userId: "maya" });
  });

  it("is listed to and read by a collaborator on the first thread, and by its owner", async () => {
    for (const who of ["maya", "sawyer"]) {
      expect(await ids(who, `workspaceId=${team.id}`), who).toEqual(
        expect.arrayContaining([root.id, child, grandchild]),
      );
      for (const id of [child, grandchild]) {
        for (const door of doors(id)) {
          const stream = await open(who, door);
          expect(stream.status, `${who} ${door}`).toBe(200);
          stream.stop();
        }
      }
    }
    expect(await threadAccess(bb.platform.db, "maya", grandchild)).toMatchObject({
      private: true,
      part: "collaborator",
      writes: true,
    });
    // A row of her own from when she only watched one of them does not make her less than she
    // is in the thread above.
    await bb.platform.db.run(
      `INSERT INTO docode_thread_users (thread_id, user_id, role, inbox_at, created_at, updated_at)
       VALUES (?, 'maya', 'watcher', 1, 1, 1)`,
      child,
    );
    expect(await threadAccess(bb.platform.db, "maya", child)).toMatchObject({ writes: true });
    expect(await threadAccess(bb.platform.db, "maya", grandchild)).toMatchObject({ writes: true });
    expect(await ids("maya", "scope=inbox")).toEqual(expect.arrayContaining([child, grandchild]));
    await bb.platform.db.run(
      "DELETE FROM docode_thread_users WHERE thread_id = ? AND user_id = 'maya'",
      child,
    );
  });

  it("is neither listed to nor read by a member who is not invited, an admin included", async () => {
    for (const query of [
      `workspaceId=${team.id}`,
      "scope=inbox",
      `workspaceId=${team.id}&archived=true`,
    ]) {
      const listed = await ids("jon", query);
      for (const id of [root.id, child, grandchild]) expect(listed).not.toContain(id);
    }
    for (const id of [child, grandchild]) {
      for (const door of doors(id)) expect(await status("jon", door), door).toBe(404);
      expect((await events("jon", id)).status).toBe(403);
    }
  });

  it("follows the first thread's collaborators: invited, they read all of it; taken out, none, and what they had open ends", async () => {
    expect(await status("jon", `/api/v1/threads/${grandchild}`)).toBe(404);
    await bb.api("sawyer", "POST", `/api/v1/threads/${root.id}/collaborators`, { userId: "jon" });
    expect(await ids("jon", `workspaceId=${team.id}`)).toEqual(
      expect.arrayContaining([root.id, child, grandchild]),
    );
    const his = [
      await events("jon", child),
      await events("jon", grandchild),
      await terminal("jon", grandchild),
    ];
    const hers = await events("maya", grandchild);
    for (const stream of [...his, hers]) expect(stream.status).toBe(200);

    await bb.api("sawyer", "DELETE", `/api/v1/threads/${root.id}/collaborators/jon`);
    for (const stream of his) await cut(stream);
    untouched(hers);
    hers.stop();
    const listed = await ids("jon", `workspaceId=${team.id}`);
    for (const id of [root.id, child, grandchild]) {
      expect(listed).not.toContain(id);
      expect(await status("jon", `/api/v1/threads/${id}`)).toBe(404);
    }
  });

  it("ends a reader's streams of what a thread started when that thread is made private", async () => {
    const plan = await start("The offsite");
    const below = await under("Book the lighthouse", plan.id);
    const deeper = await under("Ask about the ferry", below);
    const his = [await events("jon", below), await events("jon", deeper)];
    for (const stream of his) expect(stream.status).toBe(200);
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, { private: true });
    for (const stream of his) await cut(stream);
  });

  it("is private, and is found to end, where the chain of parents is longer than is followed or turns on itself", async () => {
    // Twelve threads, each started by the one before, under the private one.
    let above = grandchild;
    for (let depth = 0; depth < 12; depth++) {
      await row(`thr_chain_${depth}`, above);
      above = `thr_chain_${depth}`;
    }
    expect(await status("jon", `/api/v1/threads/${above}`)).toBe(404);
    expect(await ids("jon", `workspaceId=${team.id}`)).not.toContain(above);
    // Two threads that each say the other started them, neither private: nobody is shown them
    // but their owner, and asking ends.
    await row("thr_loop_a", "thr_loop_b");
    await row("thr_loop_b", "thr_loop_a");
    expect(await status("jon", "/api/v1/threads/thr_loop_a")).toBe(404);
    expect(await status("sawyer", "/api/v1/threads/thr_loop_a")).toBe(200);
    expect(await ids("jon", `workspaceId=${team.id}`)).not.toContain("thr_loop_a");
    expect(await ids("sawyer", `workspaceId=${team.id}`)).toContain("thr_loop_a");
  });
});
