import {
  contract,
  definePlugin,
  op,
  type ServerApi,
  Type,
} from "@bb-box/agents-plugin";
import type { ThreadSummary } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { threadAccess } from "../src/app/access.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

/**
 * Losing a thread ends what is already open of it, and a private thread's creator alone reads
 * what it started, however deep. Four members: Sawyer creates the threads, Maya and Ada are
 * members, and Jon is the server's owner.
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
    doors: {
      http: {
        method: "GET",
        path: "/threads/:threadId/terminals/:terminalId/output",
      },
    },
  }),
});
const quietTerminals = definePlugin({
  manifest: { id: "machines", name: "Machines", core: true },
  server(bb: ServerApi) {
    bb.implement(terminals.terminalRead, async ({ after, waitMs }) => {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(waitMs ?? 0, 200)),
      );
      return {
        offset: after ?? 0,
        next: after ?? 0,
        data: "",
        exit: null,
        cols: 80,
        rows: 24,
      };
    });
  },
});

let bb: TestDeployment;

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
  const held: Open = {
    status: response.status,
    frames: [],
    ended: false,
    stop: () => {},
  };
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
        if (part.startsWith("data: "))
          held.frames.push(JSON.parse(part.slice(6)));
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
        ...(held.ended() === undefined
          ? []
          : [{ type: "ended", reason: "access" }]),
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
  expect(
    stream.frames.some(
      (frame) => frame.type === "closed" || frame.type === "ended",
    ),
  ).toBe(false);
};
/** An events stream still hears of its thread: a new title reaches it. */
const hears = async (stream: Open, threadId: string, title: string) => {
  await bb.api("sawyer", "PATCH", `/api/v1/threads/${threadId}`, { title });
  await vi.waitFor(() => {
    expect(JSON.stringify(stream.frames)).toContain(title);
  });
  untouched(stream);
};
const status = async (who: string, path: string) =>
  (await bb.request(who, "GET", path)).status;
const start = (title: string, body: Record<string, unknown> = {}) =>
  bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
    title,
    ...body,
  });
const streaming = async (threadId: string) =>
  (
    await bb.platform.db.all<{ user_id: string }>(
      "SELECT user_id FROM agents_thread_streams WHERE thread_id = ? ORDER BY user_id",
      threadId,
    )
  ).map((row) => row.user_id);
const ids = async (who: string, query: string) =>
  (
    await bb.api<{ threads: ThreadSummary[] }>(
      who,
      "GET",
      `/api/v1/threads?${query}`,
    )
  ).threads.map((thread) => thread.id);
/** A thread another thread started, as a sub-agent's is: its own row is never told it is private. */
const under = async (title: string, parentId: string) => {
  const thread = await start(title);
  await bb.platform.db.run(
    "UPDATE agents_threads SET parent_id = ?, kind = 'sub', created_by = NULL WHERE id = ?",
    parentId,
    thread.id,
  );
  await bb.platform.db.run(
    "DELETE FROM agents_thread_users WHERE thread_id = ?",
    thread.id,
  );
  return thread.id;
};
/** The same as a row alone, with no thread behind it: enough for a list and for a summary. */
const row = (id: string, parentId: string) =>
  bb.platform.db.run(
    `INSERT INTO agents_threads (id, kind, title, status, private, created_by, owner_id,
       parent_id, model, thinking, created_at, updated_at)
     VALUES (?, 'sub', ?, 'idle', 0, NULL, 'sawyer', ?, 'echo', 'off', 1, 1)`,
    id,
    id,
    parentId,
  );

beforeAll(async () => {
  bb = await createTestDeployment({ plugins: [quietTerminals] });
  for (const id of ["sawyer", "maya", "jon", "ada"]) await bb.person(id);
  await bb.person("jon", undefined, "owner");
});
afterAll(async () => {
  await bb.close();
});

describe("a stream that is open when its reader loses the thread", () => {
  it("ends when the thread is made private, for every reader; its creator's goes on", async () => {
    const thread = await start("The harbour survey");
    const theirs = [
      await events("jon", thread.id),
      await events("maya", thread.id),
    ];
    const own = [
      await events("sawyer", thread.id),
      await terminal("sawyer", thread.id),
    ];
    for (const stream of [...theirs, ...own]) expect(stream.status).toBe(200);
    // A reader never reaches the creator's machine, the server's owner included.
    expect((await terminal("jon", thread.id)).status).toBe(403);
    // Only a terminal's stream is kept here: the platform carries the events.
    expect(await streaming(thread.id)).toEqual(["sawyer"]);

    await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, {
      private: true,
    });
    for (const stream of theirs) await cut(stream);
    await hears(own[0]!, thread.id, "The survey, kept quiet");
    untouched(own[1]!);
    // Asking again is answered as for a thread that is not there, and nothing of theirs is
    // kept. The platform asks again, and is told no.
    expect((await events("jon", thread.id)).status).toBe(403);
    expect((await terminal("jon", thread.id)).status).toBe(404);
    for (const stream of own) stream.stop();
    await vi.waitFor(async () =>
      expect(await streaming(thread.id)).toEqual([]),
    );
  });

  it("ends every reader's, when the platform did not take the first revoke the first time", async () => {
    const thread = await start("The quarterly figures");
    const theirs = [
      await events("jon", thread.id),
      await events("ada", thread.id),
    ];
    for (const stream of theirs) expect(stream.status).toBe(200);
    let refused = 0;
    bb.faults.revoke = (_threadId, userId) =>
      userId !== null && refused++ === 0;
    try {
      await bb.api("sawyer", "PATCH", `/api/v1/threads/${thread.id}`, {
        private: true,
      });
      for (const stream of theirs) await cut(stream);
      expect(refused).toBeGreaterThan(2);
    } finally {
      bb.faults.revoke = undefined;
    }
  });

  it("ends when its reader is removed; a remaining reader's goes on", async () => {
    const thread = await start("The rota");
    const other = await start("The rota, next month");
    const gone = [
      await events("ada", thread.id),
      await events("ada", other.id),
    ];
    const stays = await events("jon", thread.id);
    for (const stream of [...gone, stays]) expect(stream.status).toBe(200);

    await bb.remove("ada");
    for (const stream of gone) await cut(stream);
    await hears(stays, thread.id, "The rota, without Ada");
    // She is not a member: the platform lets nothing of hers through.
    expect((await events("ada", thread.id)).status).toBe(403);
    expect((await terminal("ada", thread.id)).status).toBe(401);
    stays.stop();
  });
});

describe("what a private thread started, and what that started in turn", () => {
  let root: ThreadSummary;
  let child: string;
  let grandchild: string;
  const doors = (id: string) => [
    `/api/v1/threads/${id}`,
    `/api/v1/threads/${id}/state`,
  ];

  beforeAll(async () => {
    root = await start("The merger", { private: true });
    child = await under("Read the filings", root.id);
    grandchild = await under("Find the footnote", child);
  });

  it("is listed to and read by the first thread's creator, who writes in all of it", async () => {
    expect(await ids("sawyer", "scope=all")).toEqual(
      expect.arrayContaining([root.id, child, grandchild]),
    );
    for (const id of [child, grandchild]) {
      for (const door of doors(id)) {
        const stream = await open("sawyer", door);
        expect(stream.status, door).toBe(200);
        stream.stop();
      }
    }
    expect(
      await threadAccess(bb.platform.db, "sawyer", grandchild),
    ).toMatchObject({
      private: true,
      part: "owner",
      writes: true,
    });
  });

  it("is nobody else's for a row left from when people were invited, or from watching", async () => {
    await bb.platform.db.run(
      `INSERT INTO agents_thread_users (thread_id, user_id, role, inbox_at, created_at, updated_at)
       VALUES (?, 'maya', 'collaborator', 1, 1, 1), (?, 'maya', 'watcher', 1, 1, 1)`,
      root.id,
      child,
    );
    try {
      for (const id of [root.id, child, grandchild]) {
        expect(await threadAccess(bb.platform.db, "maya", id)).toBeUndefined();
      }
      for (const query of ["scope=all", "scope=inbox"]) {
        const listed = await ids("maya", query);
        for (const id of [root.id, child, grandchild])
          expect(listed).not.toContain(id);
      }
    } finally {
      await bb.platform.db.run(
        "DELETE FROM agents_thread_users WHERE user_id = 'maya' AND thread_id IN (?, ?)",
        root.id,
        child,
      );
    }
  });

  it("is neither listed to nor read by another member, the server's owner included", async () => {
    for (const query of [
      "scope=all",
      "scope=inbox",
      "scope=all&archived=true",
    ]) {
      const listed = await ids("jon", query);
      for (const id of [root.id, child, grandchild])
        expect(listed).not.toContain(id);
    }
    for (const id of [child, grandchild]) {
      for (const door of doors(id))
        expect(await status("jon", door), door).toBe(404);
      expect((await events("jon", id)).status).toBe(403);
    }
  });

  it("ends a reader's streams of what a thread started when that thread is made private", async () => {
    const plan = await start("The offsite");
    const below = await under("Book the lighthouse", plan.id);
    const deeper = await under("Ask about the ferry", below);
    const his = [await events("jon", below), await events("jon", deeper)];
    for (const stream of his) expect(stream.status).toBe(200);
    await bb.api("sawyer", "PATCH", `/api/v1/threads/${plan.id}`, {
      private: true,
    });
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
    expect(await ids("jon", "scope=all")).not.toContain(above);
    // Two threads that each say the other started them, neither private: nobody is shown them
    // but their owner, and asking ends.
    await row("thr_loop_a", "thr_loop_b");
    await row("thr_loop_b", "thr_loop_a");
    expect(await status("jon", "/api/v1/threads/thr_loop_a")).toBe(404);
    expect(await status("sawyer", "/api/v1/threads/thr_loop_a")).toBe(200);
    expect(await ids("jon", "scope=all")).not.toContain("thr_loop_a");
    expect(await ids("sawyer", "scope=all")).toContain("thr_loop_a");
  });
});
