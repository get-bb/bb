import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import type { ActorHost } from "@bb-box/agents-runtime";
import { afterEach, describe, expect, it } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(
  what: () => boolean | Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("Waited too long");
    await sleep(10);
  }
}

/** What a test holds a thread by: a tool that does not answer, and a wake-up slow to say when. */
const held = {
  tool: Promise.withResolvers<void>(),
  holding: 0,
  next: undefined as PromiseWithResolvers<void> | undefined,
  asked: 0,
};
const plugin = definePlugin({
  manifest: { id: "held", name: "held", core: true },
  server(bb: ServerApi) {
    bb.agent.extend({
      tools: [
        defineTool({
          name: "hold",
          description: "Answers when the test lets it",
          parameters: Type.Object({}),
          execute: async () => {
            held.holding++;
            await held.tool.promise;
            return { output: [{ type: "text", text: "let go" }] };
          },
        }),
      ],
    });
    bb.wake({
      tick: () => {},
      // The first to ask while a test holds it waits; whoever asks after is answered at once.
      next: async () => {
        const wait = held.next;
        held.next = undefined;
        held.asked++;
        await wait?.promise;
        return null;
      },
    });
  },
});

let bb: TestDeployment | undefined;
let dataDir = "";
afterEach(async () => {
  held.tool.resolve();
  held.next?.resolve();
  await bb?.close();
  bb = undefined;
  held.tool = Promise.withResolvers<void>();
  held.holding = 0;
  held.asked = 0;
});

async function deployment(
  env: Record<string, string> = {},
  threadHost?: (host: ActorHost) => ActorHost,
): Promise<TestDeployment> {
  dataDir = mkdtempSync(join(tmpdir(), "agents-alarm-"));
  bb = await createTestDeployment({
    plugins: [plugin],
    dataDir,
    env,
    ...(threadHost === undefined ? {} : { threadHost }),
  });
  await bb.person("sawyer");
  return bb;
}

/** The thread's pending wake-up as the runtime has it recorded, read without waking the thread. */
function alarmOf(threadId: string): number | null {
  const index = new DatabaseSync(join(dataDir, "threads", "_alarms.sqlite"), {
    readOnly: true,
  });
  try {
    const row = index
      .prepare("SELECT at FROM alarms WHERE name = ?")
      .get(threadId) as { at: number } | undefined;
    return row?.at ?? null;
  } finally {
    index.close();
  }
}

const state = (threadId: string) =>
  bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
const send = (threadId: string, text: string) =>
  bb!.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: crypto.randomUUID(),
  });

/** A thread whose first message has been answered, with no wake-up near. */
async function restingThread(): Promise<string> {
  const thread = await bb!.api<ThreadSummary>(
    "sawyer",
    "POST",
    "/api/v1/threads",
    { text: "hi" },
  );
  await until(async () => {
    const found = await state(thread.id);
    return !found.busy && found.status !== "working";
  });
  await until(() => {
    const at = alarmOf(thread.id);
    return at === null || at > Date.now() + 60_000;
  });
  return thread.id;
}

describe("the wake-up that keeps a thread's run going", () => {
  it("is recorded before a message's send has answered, once the run is stored", async () => {
    await deployment();
    const threadId = await restingThread();
    // The directory is slow to hear that the thread is working: the run is stored by then, and
    // the send has not answered. An actor replaced now must leave a wake-up behind.
    const db = bb!.platform.db;
    const run = db.run.bind(db);
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    db.run = async (sql, ...params) => {
      if (
        sql.startsWith("UPDATE agents_threads") &&
        params.includes("working")
      ) {
        reached.resolve();
        await release.promise;
      }
      return run(sql, ...params);
    };
    try {
      const sent = send(threadId, "again");
      await reached.promise;
      const at = alarmOf(threadId);
      expect(at).not.toBeNull();
      expect(at!).toBeLessThanOrEqual(Date.now() + 20_000);
      release.resolve();
      await sent;
    } finally {
      release.resolve();
      db.run = run;
    }
  });

  it("is not cleared or put off by a look at the thread that began before the run was stored", async () => {
    await deployment();
    const threadId = await restingThread();
    // A request ends by setting the wake-up from what it reads of the thread: this one has read
    // that nothing is live, and is waiting for a plugin to say when it wants to be woken.
    held.next = Promise.withResolvers<void>();
    const slow = held.next;
    const asked = held.asked;
    const looked = state(threadId);
    await until(() => held.asked > asked);
    // A message starts a run meanwhile, whose tool does not answer: the run stays live.
    const sent = send(threadId, "/tool hold {}");
    await until(() => held.holding > 0);
    slow.resolve();
    await Promise.all([looked, sent]);
    await sleep(50);
    const at = alarmOf(threadId);
    expect(at).not.toBeNull();
    expect(at!).toBeLessThanOrEqual(Date.now() + 20_000);
    held.tool.resolve();
    await until(async () => !(await state(threadId)).busy);
  });

  it("is set by the thread itself when its store fails as it wakes, and brings the run back", async () => {
    // The thread's store, out of reach while the test says so, and every wake-up the thread sets.
    let broken = false;
    const set: Array<{ at: number | null; broken: boolean }> = [];
    await deployment({ AGENTS_KEEPALIVE_MS: "200" }, (host) => ({
      ...host,
      sql: new Proxy(host.sql, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (typeof value !== "function") return value;
          return (...given: unknown[]) => {
            if (broken) throw new Error("The store is out of reach");
            return (value as (...given: unknown[]) => unknown).apply(
              target,
              given,
            );
          };
        },
      }),
      setAlarm: async (at, options) => {
        set.push({ at, broken });
        await host.setAlarm(at, options);
      },
    }));
    const threadId = await restingThread();
    await send(threadId, "/tool hold {}");
    await until(() => held.holding > 0);
    broken = true;
    await sleep(1_500);
    // A runtime gives up on a wake-up whose handler keeps failing: the thread has to have set
    // one of its own, or a run that is stored would have nothing left to bring it back.
    expect(
      set.filter((one) => one.broken && one.at !== null).length,
    ).toBeGreaterThan(0);
    broken = false;
    held.tool.resolve();
    // Nothing is asked of the thread from here on: only its own wake-up can bring it back.
    const status = async () =>
      (
        await bb!.platform.db.get<{ status: string }>(
          "SELECT status FROM agents_threads WHERE id = ?",
          threadId,
        )
      )?.status;
    expect(await status()).toBe("working");
    await until(async () => (await status()) !== "working", 20_000);
  }, 40_000);
});
