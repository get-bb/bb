import { definePlugin, type ServerApi } from "@do-code/plugin";
import {
  reduceThread,
  type ThreadEvent,
  type ThreadState,
  type ThreadSummary,
} from "@do-code/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestDeployment, TEST_USER_HEADER, type TestDeployment } from "../src/testing.ts";

/**
 * A thread followed over a socket is told what a stream of its events is told, and the socket
 * outlives the actor: unloaded under it, the thread tells it from a snapshot when it is next
 * loaded. That is what lets a thread someone has open be unloaded.
 */
let bb: TestDeployment | undefined;
afterEach(async () => {
  await bb?.close();
  bb = undefined;
});

type Follower = {
  frames: ThreadEvent[];
  state(): ThreadState | undefined;
  closed: number | undefined;
  /** As the other end closing it. */
  hangUp(): void;
};

async function follow(userId: string, threadId: string): Promise<Follower | undefined> {
  const admitted = await bb!.admitToThread(
    new Request(`http://docode.test/api/v1/threads/${threadId}/socket`, {
      headers: { [TEST_USER_HEADER]: userId, upgrade: "websocket" },
    }),
  );
  if (admitted === undefined) return undefined;
  const closing: Array<(code: number, reason: unknown) => void> = [];
  const follower: Follower = {
    frames: [],
    state: () => follower.frames.reduce<ThreadState | undefined>(reduceThread, undefined),
    closed: undefined,
    hangUp() {
      if (follower.closed !== undefined) return;
      follower.closed = 1000;
      for (const listener of closing) listener(1000, "");
    },
  };
  await bb!.connectThread(
    admitted.threadId,
    {
      get readyState() {
        return follower.closed === undefined ? 1 : 3;
      },
      send: (data) => void follower.frames.push(JSON.parse(data) as ThreadEvent),
      close(code) {
        follower.closed ??= code ?? 1005;
      },
      on(event: string, listener: never) {
        if (event === "close") closing.push(listener);
      },
    },
    admitted.request,
  );
  return follower;
}

const send = (threadId: string, text: string) =>
  bb!.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: crypto.randomUUID(),
  });
const texts = (state: ThreadState | undefined) =>
  (state?.messages ?? []).map((message) =>
    message.parts.map((part) => (part.type === "text" ? part.text : "")).join(""),
  );
const snapshots = (follower: Follower) =>
  follower.frames.filter((frame) => frame.type === "snapshot").length;
const streaming = (threadId: string) =>
  bb!.platform.db.all<{ user_id: string }>(
    "SELECT user_id FROM docode_thread_streams WHERE thread_id = ?",
    threadId,
  );

/** Unload the thread's actor, as a runtime may when nothing is asked of it. */
const unload = (threadId: string) =>
  vi.waitFor(async () =>
    expect(
      await (bb!.platform.threads as unknown as { evict(name: string): Promise<boolean> }).evict(
        threadId,
      ),
    ).toBe(true),
  );

async function resting(text = "hi"): Promise<string> {
  bb = await createTestDeployment();
  await bb.person("sawyer");
  const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text });
  await bb.follow("sawyer", thread.id, (state) => !state.busy && state.messages.length >= 2);
  return thread.id;
}

describe("a thread followed over a socket", () => {
  it("is told a snapshot and then what a stream is told", async () => {
    const threadId = await resting();
    const follower = (await follow("sawyer", threadId))!;
    expect(follower.frames[0]?.type).toBe("snapshot");
    expect(await streaming(threadId)).toEqual([{ user_id: "sawyer" }]);
    await send(threadId, "again");
    const streamed = await bb!.follow(
      "sawyer",
      threadId,
      (state) => !state.busy && state.messages.length >= 4,
    );
    await vi.waitFor(() => {
      const state = follower.state();
      expect(state?.busy).toBe(false);
      expect(texts(state)).toEqual(texts(streamed));
    });
    expect(snapshots(follower)).toBe(1);
    follower.hangUp();
    await vi.waitFor(async () => expect(await streaming(threadId)).toEqual([]));
  });

  it("outlives the actor, and is told from a snapshot by the next one", async () => {
    const threadId = await resting();
    const follower = (await follow("sawyer", threadId))!;
    // Unloaded with the socket open: a stream would have held it.
    await unload(threadId);
    expect(follower.closed).toBeUndefined();
    expect(await streaming(threadId)).toEqual([{ user_id: "sawyer" }]);
    const before = follower.frames.length;
    await send(threadId, "after");
    await vi.waitFor(() => {
      expect(snapshots(follower)).toBe(2);
      const state = follower.state();
      expect(state?.busy).toBe(false);
      expect(texts(state).filter((text) => text.includes("after"))).toHaveLength(2);
    });
    // What the new actor said began with the snapshot: nothing is said on what it never held.
    expect(follower.frames[before]?.type).toBe("snapshot");
  });

  it("is not given to someone who may not read the thread", async () => {
    const threadId = await resting();
    await bb!.person("mallory");
    expect(await follow("mallory", threadId)).toBeUndefined();
    expect(await follow("sawyer", "no-such-thread")).toBeUndefined();
  });

  it("is ended when its person may no longer read, whether or not the actor is loaded", async () => {
    const threadId = await resting();
    const cut = () =>
      bb!.platform.threads.get(threadId).fetch(
        new Request("http://thread/cut", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ drop: ["sawyer"] }),
        }),
      );
    const loaded = (await follow("sawyer", threadId))!;
    expect(await (await cut()).json()).toEqual({ ok: true, ended: 1 });
    expect(loaded.frames.at(-1)).toEqual({ type: "closed", reason: "access" });
    expect(loaded.closed).toBe(4403);
    expect(await streaming(threadId)).toEqual([]);

    const unloaded = (await follow("sawyer", threadId))!;
    await unload(threadId);
    expect(await (await cut()).json()).toEqual({ ok: true, ended: 1 });
    expect(unloaded.frames.at(-1)).toEqual({ type: "closed", reason: "access" });
    expect(unloaded.closed).toBe(4403);
  });
});

describe("a plugin's work that runs somewhere else", () => {
  const far = { working: false, next: null as number | null };
  const plugin = definePlugin({
    manifest: { id: "far", name: "far", core: true },
    server(api: ServerApi) {
      if (api.realm !== "thread") return;
      api.wake({ tick: () => {}, working: () => far.working, next: () => far.next });
    },
  });
  const alarms: (number | null)[] = [];

  async function thread(): Promise<string> {
    alarms.length = 0;
    bb = await createTestDeployment({
      plugins: [plugin],
      threadHost: (host) => ({
        ...host,
        setAlarm: async (at) => {
          alarms.push(at);
          await host.setAlarm(at);
        },
      }),
    });
    await bb.person("sawyer");
    const made = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text: "hi" });
    await bb.follow("sawyer", made.id, (state) => !state.busy && state.messages.length >= 2);
    return made.id;
  }
  const look = (threadId: string) => bb!.api("sawyer", "GET", `/api/v1/threads/${threadId}/state`);

  it("wakes the thread when the plugin next wants to look, and not every few seconds", async () => {
    far.working = false;
    far.next = null;
    const threadId = await thread();
    far.working = true;
    far.next = Date.now() + 10 * 60_000;
    alarms.length = 0;
    await look(threadId);
    await vi.waitFor(() => expect(alarms.at(-1)).toBe(far.next));
    expect(alarms.every((at) => at === far.next)).toBe(true);
  });

  it("keeps the thread awake for a plugin that is at work and names no time", async () => {
    far.working = false;
    far.next = null;
    const threadId = await thread();
    far.working = true;
    alarms.length = 0;
    const asked = Date.now();
    await look(threadId);
    await vi.waitFor(() => expect(alarms.length).toBeGreaterThan(0));
    expect(alarms.at(-1)).toBeGreaterThanOrEqual(asked);
    expect(alarms.at(-1)).toBeLessThanOrEqual(Date.now() + 20_000);
  });
});
