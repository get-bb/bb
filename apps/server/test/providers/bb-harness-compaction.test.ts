import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { environments, hosts, threads } from "@bb/db";
import { runStartupRecoverySweep } from "../../src/services/system/periodic-sweeps.js";
import {
  BB_HARNESS_PROVIDER_ID,
  installBbHarness,
  listen,
  setIdleCompactTokens,
  setSeam,
  type EchoAsked,
  type TestSeam,
} from "../helpers/bb-harness.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  getThread,
  send,
  storedRows,
  timelineText,
  waitFor,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 40_000;
vi.setConfig({ testTimeout: 90_000 });

const SUMMARY_ASK = "Write a checkpoint that you will continue from";
const OWN_ASK = "Create a structured context checkpoint summary";
const PADDING = "The quick brown fox jumps over the lazy dog. ".repeat(40);

function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content)
    ? content
        .map((block: { type?: string; text?: string }) =>
          block.type === "text" ? (block.text ?? "") : "",
        )
        .join("")
    : "";
}

describe("bb harness: compacting a thread at rest and on request", () => {
  let harness: TestAppHarness;
  let stopListening: () => Promise<void>;
  let summaries: EchoAsked["options"][];
  let ownSummaries: number;

  function seam(fields: Omit<TestSeam, "echo">, longCache = true): TestSeam {
    return {
      keepRecentTokens: 40,
      ...fields,
      echo: {
        ...(longCache ? { longCacheSeconds: 3600 } : {}),
        answer: (asked) => {
          const last = textOf(
            asked.messages.filter((message) => message.role === "user").at(-1)
              ?.content,
          );
          if (last.includes(SUMMARY_ASK)) {
            summaries.push(asked.options);
            return undefined;
          }
          if (last.includes(OWN_ASK)) {
            ownSummaries += 1;
            return undefined;
          }
          return last.startsWith("You create concise titles")
            ? undefined
            : { text: "ok" };
        },
      },
    };
  }

  async function boot(fields: Omit<TestSeam, "echo">, longCache = true) {
    setSeam(seam(fields, longCache));
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    stopListening = await listen(harness);
    await installBbHarness(harness, "direct");
  }

  beforeEach(() => {
    summaries = [];
    ownSummaries = 0;
  });

  afterEach(async () => {
    vi.useRealTimers();
    setSeam({});
    await stopListening();
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  async function talked(messages = 3): Promise<string> {
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      `message 1: ${PADDING}`,
    );
    for (let index = 1; index <= messages; index += 1) {
      if (index > 1) {
        await send(harness, thread.id, `message ${index}: ${PADDING}`);
      }
      await waitFor(
        `turn ${index} to end`,
        () => completedTurns(harness, thread.id).length === index,
        SLOW,
      );
      await waitForStatus(harness, thread.id, "idle", SLOW);
    }
    return thread.id;
  }

  function rowsOf(threadId: string, type: string) {
    return storedRows(harness, threadId).filter((row) => row.type === type);
  }

  function attention(threadId: string) {
    return harness.db
      .select({
        latestAttentionAt: threads.latestAttentionAt,
        status: threads.status,
      })
      .from(threads)
      .where(eq(threads.id, threadId))
      .get();
  }

  function lastTurnId(threadId: string): string | null {
    return rowsOf(threadId, "turn/started").at(-1)?.turnId ?? null;
  }

  it("at rest: the notice is one thread/compacted on the turn that came last, the thread stays idle and read, and the next message starts from the summary", async () => {
    await boot({ idleAfterMs: 1_000 });
    await setIdleCompactTokens(harness, 100);
    const threadId = await talked();
    const before = attention(threadId);
    expect(before?.status).toBe("idle");
    expect(rowsOf(threadId, "thread/compacted")).toEqual([]);
    const [compacted] = await waitFor(
      "the notice",
      () => {
        const rows = rowsOf(threadId, "thread/compacted");
        return rows.length > 0 ? rows : null;
      },
      SLOW,
    );

    expect(attention(threadId)).toEqual(before);
    expect(compacted?.turnId).toBe(lastTurnId(threadId));
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ cacheRetention: "long" });
    expect(ownSummaries).toBe(0);
    expect(rowsOf(threadId, "turn/started")).toHaveLength(3);
    expect(completedTurns(harness, threadId)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
    expect((await getThread(harness, threadId)).status).toBe("idle");
    expect(await timelineText(harness, threadId)).toContain(
      "Context compacted",
    );
    const usage = rowsOf(threadId, "thread/contextWindowUsage/updated").at(-1);
    expect(usage?.data.contextWindowUsage).toMatchObject({ estimated: true });

    await new Promise((done) => setTimeout(done, 800));
    expect(rowsOf(threadId, "thread/compacted")).toHaveLength(1);
    expect(summaries).toHaveLength(1);
    expect(attention(threadId)).toEqual(before);

    await send(harness, threadId, "and what came of it?");
    await waitFor(
      "the next turn to end",
      () => completedTurns(harness, threadId).length === 4,
      SLOW,
    );
    expect(rowsOf(threadId, "turn/started")).toHaveLength(4);
  });

  it("at rest: a thread with a message waiting is looked at again later, and an archived one is left alone", async () => {
    await boot({ idleAfterMs: 200 });
    await setIdleCompactTokens(harness, 100);
    const waiting = await talked();
    const held = await api<{
      delivery: string;
      queuedMessage?: { id: string };
    }>(harness, "POST", `/threads/${waiting}/send`, {
      input: textInput("for tomorrow"),
      mode: "auto",
      sendAt: Date.now() + 24 * 60 * 60_000,
    });
    expect(held.delivery).toBe("queued");
    const archived = await talked();
    await api(harness, "POST", `/threads/${archived}/archive-all`);

    await new Promise((done) => setTimeout(done, 1_500));
    expect(rowsOf(waiting, "thread/compacted")).toEqual([]);
    expect(rowsOf(archived, "thread/compacted")).toEqual([]);
    expect(summaries).toEqual([]);

    const queued = await api<{ id: string }[]>(
      harness,
      "GET",
      `/threads/${waiting}/queued-messages`,
    );
    expect(queued).toHaveLength(1);
    const removed = await harness.app.request(
      `/api/v1/threads/${waiting}/queued-messages/${queued[0]?.id}`,
      { method: "DELETE" },
    );
    expect(removed.ok).toBe(true);
    await waitFor(
      "the notice",
      () => rowsOf(waiting, "thread/compacted").length === 1,
      SLOW,
    );
    await api(harness, "POST", `/threads/${archived}/unarchive`);
    await new Promise((done) => setTimeout(done, 800));
    expect(rowsOf(archived, "thread/compacted")).toEqual([]);
    expect(summaries).toHaveLength(1);
  });

  for (const kind of ["a clean stop", "a crash"] as const) {
    it(`at rest: a thread whose time comes while the server is down for ${kind} is compacted once it is back, with its notice on the turn stored before`, async () => {
      await boot({ idleAfterMs: 60_000 });
      await setIdleCompactTokens(harness, 100);
      const threadId = await talked();
      const turn = lastTurnId(threadId);
      await new Promise((done) => setTimeout(done, 300));
      expect(summaries).toEqual([]);

      setSeam(seam({ idleAfterMs: 60_000, crashOnClose: kind === "a crash" }));
      await stopListening();
      await harness.shutdown();
      vi.useFakeTimers({
        toFake: ["Date"],
        shouldAdvanceTime: true,
        now: Date.now() + 90_000,
      });
      setSeam(seam({ idleAfterMs: 60_000 }));
      const first = harness;
      harness = await createTestAppHarness({
        seedFirstPartyProviders: false,
        restartOn: { dataDir: first.config.dataDir, db: first.db },
      });
      stopListening = await listen(harness);
      await runStartupRecoverySweep(harness.deps);
      await harness.pluginService.reload();

      const [compacted] = await waitFor(
        "the notice",
        () => {
          const rows = rowsOf(threadId, "thread/compacted");
          return rows.length > 0 ? rows : null;
        },
        SLOW,
      );
      expect(compacted?.turnId).toBe(turn);
      expect(summaries).toHaveLength(1);
      expect(rowsOf(threadId, "turn/started")).toHaveLength(3);
      expect((await getThread(harness, threadId)).status).toBe("idle");
      await new Promise((done) => setTimeout(done, 500));
      expect(rowsOf(threadId, "thread/compacted")).toHaveLength(1);
    });
  }

  it("on request: POST /threads/:id/compact is a turn of its own with bb's compaction notice, and the thread goes on from the summary", async () => {
    await boot({ idleAfterMs: 60_000 });
    const threadId = await talked();
    await api(harness, "POST", `/threads/${threadId}/compact`);
    await waitFor(
      "the compaction to end",
      () => completedTurns(harness, threadId).length === 4,
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);

    const turn = lastTurnId(threadId);
    const inTurn = storedRows(harness, threadId).filter(
      (row) => row.turnId === turn,
    );
    expect(
      inTurn
        .filter((row) => row.type.startsWith("item/"))
        .map((row) => [row.type, (row.data.item as { type: string }).type]),
    ).toEqual([
      ["item/started", "contextCompaction"],
      ["item/completed", "contextCompaction"],
    ]);
    expect(
      inTurn.filter((row) => row.type === "thread/compacted"),
    ).toHaveLength(1);
    expect(completedTurns(harness, threadId).at(-1)).toBe("completed");
    expect(summaries).toHaveLength(1);
    expect(ownSummaries).toBe(0);
    expect(await timelineText(harness, threadId)).toContain(
      "Context compacted",
    );

    await send(harness, threadId, "and what came of it?");
    await waitFor(
      "the next turn to end",
      () => completedTurns(harness, threadId).length === 5,
      SLOW,
    );
    expect(completedTurns(harness, threadId).at(-1)).toBe("completed");
  });

  it("on request: a message sent with compactFirst is delivered after the compaction, by pi-durable's summarizer where the model keeps no long cache", async () => {
    await boot({ idleAfterMs: 60_000 }, false);
    const threadId = await talked();
    await api(harness, "POST", `/threads/${threadId}/send`, {
      input: textInput("after the compaction"),
      mode: "auto",
      compactFirst: true,
    });
    await waitFor(
      "the compaction and the message's turn to end",
      () => completedTurns(harness, threadId).length === 5,
      SLOW,
    );
    expect(completedTurns(harness, threadId).slice(-2)).toEqual([
      "completed",
      "completed",
    ]);
    expect(rowsOf(threadId, "thread/compacted")).toHaveLength(1);
    expect(summaries).toEqual([]);
    expect(ownSummaries).toBe(1);
    const order = storedRows(harness, threadId).map((row) => row.type);
    expect(order.indexOf("thread/compacted")).toBeLessThan(
      order.lastIndexOf("turn/started"),
    );
  });

  it("on request: a thread with nothing to compact yet says so and is left as it is", async () => {
    await boot({ idleAfterMs: 60_000, keepRecentTokens: 100_000 });
    const short = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      "hello",
    );
    await waitFor(
      "the first turn to end",
      () => completedTurns(harness, short.id).length === 1,
      SLOW,
    );
    await waitForStatus(harness, short.id, "idle", SLOW);
    await api(harness, "POST", `/threads/${short.id}/compact`);
    await waitFor(
      "the compaction to end",
      () => completedTurns(harness, short.id).length === 2,
      SLOW,
    );
    expect(completedTurns(harness, short.id).at(-1)).toBe("completed");
    expect(rowsOf(short.id, "thread/compacted")).toEqual([]);
    expect(
      rowsOf(short.id, "provider/warning").map((row) => row.data.category),
    ).toEqual(["compaction-skipped"]);
    expect(summaries).toEqual([]);
    expect(ownSummaries).toBe(0);
    expect((await getThread(harness, short.id)).status).toBe("idle");
  });
});
