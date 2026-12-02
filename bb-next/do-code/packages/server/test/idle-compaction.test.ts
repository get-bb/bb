import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadFlight } from "@do-code/plugin";
import type { ThreadState, ThreadSummary } from "@do-code/protocol";
import type {
  AssistantMessage,
  Context as ModelContext,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import {
  BACKOFF_MS,
  CACHE_MARGIN_MS,
  cacheLifetimeMs,
  decide,
  failedLately,
  type IdleCompactionRecord,
  type IdleFacts,
  IDLE_TOKENS,
  idleThreshold,
  idleTokensOf,
  isSummary,
  restDecision,
  summaryRequest,
} from "../src/thread/idle-compaction.ts";
import { type SentMessage, shapeRequest, withholdTools } from "../src/thread/limits.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const HOUR = 60 * 60_000;

describe("how long a model's long cache lasts", () => {
  const model = (fields: Partial<Model<string>>) =>
    ({
      id: "m",
      provider: "p",
      api: "openai-completions",
      baseUrl: "https://example.com/v1",
      contextWindow: 200_000,
      maxTokens: 8_000,
      ...fields,
    }) as Model<string>;

  it("is an hour for Claude, from Anthropic or through OpenRouter", () => {
    expect(
      cacheLifetimeMs(
        model({
          api: "anthropic-messages",
          provider: "anthropic",
          promptCache: { short: 300, long: 3600 },
        }),
      ),
    ).toBe(HOUR);
    expect(
      cacheLifetimeMs(
        model({ api: "anthropic-messages", provider: "x", baseUrl: "https://api.anthropic.com" }),
      ),
    ).toBe(HOUR);
    // The deployment's default: Claude through OpenRouter, on both of pi-ai's interfaces to it.
    expect(
      cacheLifetimeMs(
        model({
          api: "anthropic-messages",
          provider: "openrouter",
          id: "anthropic/claude-sonnet-5.5",
        }),
      ),
    ).toBe(HOUR);
    expect(
      cacheLifetimeMs(model({ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" })),
    ).toBe(HOUR);
  });

  it("is a day for OpenAI's GPT-5 and GPT-4.1, from OpenAI or through OpenRouter", () => {
    const openAi = (id: string) => model({ api: "openai-responses", provider: "openai", id });
    expect(cacheLifetimeMs(openAi("gpt-5.1"))).toBe(24 * HOUR);
    expect(cacheLifetimeMs(openAi("gpt-4.1-mini"))).toBe(24 * HOUR);
    expect(cacheLifetimeMs(model({ provider: "openrouter", id: "openai/gpt-5.1" }))).toBe(
      24 * HOUR,
    );
  });

  it("is not known for OpenAI's other models, Azure, or other providers behind the same interfaces", () => {
    for (const id of ["gpt-4o", "o3"]) {
      expect(cacheLifetimeMs(model({ api: "openai-responses", provider: "openai", id }))).toBe(
        undefined,
      );
      expect(cacheLifetimeMs(model({ provider: "openrouter", id: `openai/${id}` }))).toBe(
        undefined,
      );
    }
    expect(
      cacheLifetimeMs(
        model({
          api: "azure-openai-responses",
          provider: "azure",
          id: "gpt-5.1",
          baseUrl: "https://x.openai.azure.com/openai/v1",
        }),
      ),
    ).toBeUndefined();
    expect(
      cacheLifetimeMs(
        model({
          api: "anthropic-messages",
          provider: "minimax",
          id: "MiniMax-M2",
          baseUrl: "https://api.minimax.io/anthropic",
        }),
      ),
    ).toBeUndefined();
    expect(
      cacheLifetimeMs(model({ provider: "openrouter", id: "meta/muse-spark" })),
    ).toBeUndefined();
  });

  it("is not long enough where the cache is kept for minutes, and is what the model says otherwise", () => {
    expect(
      cacheLifetimeMs(
        model({
          api: "openai-responses",
          provider: "openai",
          id: "gpt-5.6",
          compat: { supportsExplicitPromptCacheMode: true },
        } as never),
      ),
    ).toBeUndefined();
    expect(cacheLifetimeMs(model({ promptCache: { short: 300, long: 300 } }))).toBeUndefined();
    expect(cacheLifetimeMs(model({ promptCache: { long: 7200 } }))).toBe(2 * HOUR);
  });
});

describe("the size at which a thread at rest is compacted", () => {
  it("is the deployment's number of tokens on a 1M window, and 70% of a smaller one", () => {
    expect(idleThreshold(IDLE_TOKENS, 1_000_000)).toBe(250_000);
    expect(idleThreshold(300_000, 1_000_000)).toBe(300_000);
    expect(idleThreshold(IDLE_TOKENS, 200_000)).toBe(140_000);
  });

  it("is read from DOCODE_IDLE_COMPACT_TOKENS, where 0 or off is never", () => {
    expect(idleTokensOf(undefined)).toBe(IDLE_TOKENS);
    expect(idleTokensOf("")).toBe(IDLE_TOKENS);
    expect(idleTokensOf("300000")).toBe(300_000);
    expect(idleTokensOf("0")).toBe(0);
    expect(idleTokensOf("off")).toBe(0);
    expect(idleTokensOf("lots")).toBe(IDLE_TOKENS);
  });
});

describe("what is asked for, and what is taken as a summary", () => {
  it("asks for pi-durable's form with where the work is and what still runs", () => {
    const asked = summaryRequest({ count: 2, opening: "second second" });
    expect(asked).toContain(
      'Its last 2 messages stay as they are, from the one that begins "second second"',
    );
    expect(asked).toContain("## Where the work is");
    expect(asked).toContain("## Still running");
    expect(asked).toContain("## Next Steps");
    expect(asked).toContain("## Critical Context");
  });

  it("takes only text in that form as a summary", () => {
    expect(isSummary(SUMMARY)).toBe(true);
    expect(isSummary("Sure, the report is done. Anything else?")).toBe(false);
    expect(isSummary("## Goal\nOnly a start.")).toBe(false);
  });

  it("is not asked for again for an hour after it failed", () => {
    const record = (summarized: boolean, at: number) =>
      ({ summarized, at }) as IdleCompactionRecord;
    const now = 1_800_000_000_000;
    expect(failedLately([record(false, now - BACKOFF_MS + 1)], now)).toBe(true);
    expect(failedLately([record(false, now - BACKOFF_MS)], now)).toBe(false);
    expect(failedLately([record(true, now)], now)).toBe(false);
  });
});

describe("whether a quiet thread is compacted", () => {
  const NOW = 1_800_000_000_000;
  const facts = (more: Partial<IdleFacts> = {}): IdleFacts => ({
    resting: true,
    watched: false,
    settled: false,
    last: { inputTokens: 300_000, at: NOW - 10 * 60_000 },
    sameModel: true,
    threshold: 250_000,
    cacheLifetimeMs: HOUR,
    now: NOW,
    ...more,
  });

  it("is so when everything holds", () => {
    expect(decide(facts())).toBe("compact");
    expect(decide(facts({ last: { inputTokens: 250_000, at: NOW } }))).toBe("compact");
  });

  it("is not so while it is at work, has something queued, or waits on a person", () => {
    // `resting` is the thread's own word for all of them (`#atRest`).
    expect(decide(facts({ resting: false }))).toBe("busy");
  });

  it("waits while someone has it open, which is asked before the thread is read", () => {
    expect(decide(facts({ watched: true }))).toBe("later");
    expect(restDecision({ resting: true, watched: true, settled: false })).toBe("later");
    expect(restDecision({ resting: false, watched: true, settled: false })).toBe("busy");
    expect(restDecision({ resting: true, watched: false, settled: false })).toBeUndefined();
  });

  it("leaves a settled thread alone, whoever has it open", () => {
    expect(decide(facts({ settled: true }))).toBe("settled");
    expect(decide(facts({ settled: true, watched: true }))).toBe("settled");
    expect(decide(facts({ settled: true, resting: false }))).toBe("busy");
  });

  it("is not so under the size, with nothing since the last compaction, or without a long cache", () => {
    expect(decide(facts({ last: { inputTokens: 249_999, at: NOW } }))).toBe("small");
    expect(decide(facts({ last: undefined }))).toBe("nothing");
    expect(decide(facts({ cacheLifetimeMs: undefined }))).toBe("uncached");
    expect(decide(facts({ sameModel: false }))).toBe("uncached");
  });

  it("is not so once the cache is about to run out", () => {
    const edge = NOW - (HOUR - CACHE_MARGIN_MS);
    expect(decide(facts({ last: { inputTokens: 300_000, at: edge + 1 } }))).toBe("compact");
    expect(decide(facts({ last: { inputTokens: 300_000, at: edge } }))).toBe("cold");
  });
});

describe("what a request carries", () => {
  const system = {
    role: "system",
    content: "",
    toolsAdded: [{ name: "bash" }, { name: "web_search" }],
    timestamp: 1,
  } as unknown as SentMessage;
  const user = { role: "user", content: "hi", timestamp: 2 } as SentMessage;

  it("leaves out the tools switched off for the thread, and is the same array when none are", () => {
    const messages = [system, user];
    expect(withholdTools(messages, [])).toBe(messages);
    expect(withholdTools(messages, ["git"])).toBe(messages);
    const shaped = withholdTools(messages, ["web_search"]);
    expect((shaped[0] as { toolsAdded: { name: string }[] }).toolsAdded).toEqual([
      { name: "bash" },
    ]);
    expect(shaped[1]).toBe(user);
    expect(shapeRequest(messages, [])).toBe(messages);
  });
});

// ---------------------------------------------------------------------------------------------
// A thread on the echo model, given Claude's caches, compacted at a size a test can reach.

/** A summary in the form it is asked for. */
const SUMMARY = "## Goal\nCarry on with the report.\n\n## Critical Context\n- (none)";

/** How long after its last answer a thread is looked at, in these tests. */
const AFTER_MS = 1_000;
/** Each long message, in tokens as the scripted model counts them (four characters each). */
const LONG = 25_000;
/** The size the tests compact at: past three long messages and the prompt, under four. */
const TOKENS = 90_000;

const words = (tokens: number, word: string) =>
  `${word} `.repeat(Math.round((tokens * 4) / (word.length + 1)));

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(
  look: () => Promise<T>,
  done: (value: T) => boolean,
  ms = 15_000,
): Promise<T> {
  const end = Date.now() + ms;
  let value = await look();
  while (!done(value)) {
    if (Date.now() > end)
      throw new Error(`Waited too long: ${JSON.stringify(value).slice(0, 1000)}`);
    await sleep(50);
    value = await look();
  }
  return value;
}

type Asked = { context: ModelContext; options: SimpleStreamOptions | undefined };

/**
 * What the scripted model is asked, by kind: the thread's own requests (answered "Answered."),
 * the summary asked from the cache (answered by `summary`), pi-durable's own summarizer, which
 * asks with no cache, and a title, which has a system prompt of its own.
 */
type Seen = {
  chat: Asked[];
  cached: Asked[];
  uncached: number;
  summary: () => AssistantMessage;
};

let bb: TestDeployment | undefined;
afterEach(async () => {
  await bb?.close();
  bb = undefined;
});

function script(deployment: TestDeployment, seen: Seen): void {
  const faux = deployment.platform.models.faux!;
  // Claude's caches, as Anthropic's own models say, and a window pi-durable does not compact in.
  faux.models[0].promptCache = { short: 300, long: 3600 };
  faux.models[0].contextWindow = 1_000_000;
  const step = (context: ModelContext, options: SimpleStreamOptions | undefined) => {
    if (JSON.stringify(context.messages.at(-1)).includes("Write a checkpoint")) {
      seen.cached.push({ context, options });
      return seen.summary();
    }
    if (options?.cacheRetention === "none") {
      seen.uncached++;
      return fauxAssistantMessage(SUMMARY);
    }
    if (context.systemPrompt !== undefined) return fauxAssistantMessage("A title");
    seen.chat.push({ context, options });
    return fauxAssistantMessage("Answered.");
  };
  faux.setResponses(Array.from({ length: 200 }, () => step));
}

function seen(summary: () => AssistantMessage = () => fauxAssistantMessage(SUMMARY)): Seen {
  return { chat: [], cached: [], uncached: 0, summary };
}

async function deployment(
  seenBy: Seen,
  env: Record<string, string> = {},
  dataDir = mkdtempSync(join(tmpdir(), "docode-idle-")),
): Promise<TestDeployment> {
  bb = await createTestDeployment({
    dataDir,
    env: {
      DOCODE_IDLE_COMPACT_TOKENS: String(TOKENS),
      DOCODE_IDLE_COMPACT_MS: String(AFTER_MS),
      ...env,
    },
  });
  script(bb, seenBy);
  await bb.person("sawyer");
  return bb;
}

const state = (threadId: string) =>
  bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
const flight = (threadId: string) =>
  bb!.api<ThreadFlight>("sawyer", "GET", `/api/v1/threads/${threadId}/flight`);
const records = async (threadId: string) => (await flight(threadId)).compactions;

const answers = (found: ThreadState) =>
  found.messages.filter((message) => message.role === "assistant" && message.status === "done")
    .length;

const compacted = (found: ThreadState) =>
  found.messages.some((message) =>
    message.parts.some((part) => part.type === "notice" && part.kind === "compaction"),
  );

/** Send a message and wait for the thread to have come to rest with one more answer. */
async function say(threadId: string, text: string): Promise<ThreadState> {
  const before = answers(await state(threadId));
  await bb!.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: crypto.randomUUID(),
  });
  return until(
    () => state(threadId),
    (found) => !found.busy && found.status !== "working" && answers(found) > before,
  );
}

/**
 * Send one more message, and wait for its answer and the compaction pi-durable makes around it:
 * the answers it summarized are no longer shown, so they cannot be counted.
 */
async function answerAfterCompaction(threadId: string): Promise<ThreadState> {
  await bb!.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text: "and one more thing",
    requestId: crypto.randomUUID(),
  });
  return until(
    () => state(threadId),
    (found) => {
      const asked = found.messages.findIndex((message) =>
        JSON.stringify(message.parts).includes("and one more thing"),
      );
      const answer = found.messages.at(-1);
      return (
        !found.busy &&
        compacted(found) &&
        asked >= 0 &&
        answer?.role === "assistant" &&
        answer.status === "done" &&
        found.messages.length - 1 > asked
      );
    },
  );
}

/** A thread whose last request is past `TOKENS`: four long messages, the last two words named. */
async function fill(last = "fourth"): Promise<ThreadSummary> {
  const thread = await bb!.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
    text: words(LONG, "first"),
  });
  await until(
    () => state(thread.id),
    (found) => !found.busy && answers(found) > 0,
  );
  await say(thread.id, words(LONG, "second"));
  await say(thread.id, words(LONG, "third"));
  await say(thread.id, words(LONG, last));
  return thread;
}

describe("compacting a thread at rest while its cache is warm", () => {
  it("compacts it once, reading what it repeats from the cache, and shows the notice", async () => {
    const asked = seen();
    await deployment(asked);
    const thread = await fill();
    const last = asked.chat.at(-1)!;
    const row = async () =>
      (
        await bb!.api<{ threads: ThreadSummary[] }>("sawyer", "GET", "/api/v1/threads")
      ).threads.find((one) => one.id === thread.id)!;
    const rested = await row();

    const done = await until(() => state(thread.id), compacted);
    // The notice begins what is left; the first long message is gone from it, the last is not.
    expect(done.messages[0]!.parts[0]).toMatchObject({ type: "notice", kind: "compaction" });
    const text = JSON.stringify(done.messages);
    expect(text).not.toContain("first first");
    expect(text).toContain("fourth fourth");
    // Not shown as working, and still as finished as it was.
    expect(done.status).toBe("idle");

    const [record, ...more] = await until(
      () => records(thread.id),
      (found) => found.length > 0,
    );
    expect(more).toEqual([]);
    expect(record).toMatchObject({ reason: "idle", model: "echo/echo-1", summarized: true });
    expect(record!.before).toBeGreaterThanOrEqual(TOKENS);
    expect(record!.after).toBeLessThan(record!.before / 2);
    // Asked as the thread's own requests are: the same session and cache, the same messages, and
    // the request for a summary after them.
    expect(asked.cached).toHaveLength(1);
    const summary = asked.cached[0]!;
    expect(record!.cacheReadShare).toBeGreaterThan(0.95);
    expect(summary.options?.cacheRetention).toBe("long");
    expect(summary.options?.sessionId).toBeTruthy();
    expect(summary.options?.sessionId).toBe(last.options?.sessionId);
    const sent = summary.context.messages;
    expect(sent.slice(0, -2)).toEqual(last.context.messages);
    expect(sent.at(-2)).toMatchObject({ role: "assistant", content: [{ text: "Answered." }] });
    expect(JSON.stringify(sent.at(-1)!.content)).toContain(
      'stay as they are, from the one that begins \\"fourth fourth',
    );
    // pi-durable's own summarizer was not asked.
    expect(asked.uncached).toBe(0);

    // Looked at again, it has nothing new to compact.
    await sleep(AFTER_MS * 3);
    expect(await records(thread.id)).toHaveLength(1);
    expect(asked.cached).toHaveLength(1);

    // What a list shows of it is what it was: its last run, and nothing new to read.
    const after = await row();
    expect(after.facts?.latestRun).toEqual(rested.facts?.latestRun);
    expect(after.updatedAt).toBe(rested.updatedAt);

    // The next message is noted on the record: how long after it came, and what it cost the cache.
    await say(thread.id, "I am back");
    const [noted] = await until(
      () => records(thread.id),
      (found) => found[0]?.next !== undefined,
    );
    expect(noted!.next!.afterMs).toBeGreaterThan(AFTER_MS);
    expect(noted!.next!.cacheWrite).toBeGreaterThan(0);
  }, 60_000);

  it("leaves the thread as it is when the provider fails, never asks uncached, and backs off", async () => {
    const asked = seen(() =>
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" }),
    );
    await deployment(asked);
    const thread = await fill();
    const [record] = await until(
      () => records(thread.id),
      (found) => found.length > 0,
    );
    expect(record).toMatchObject({ summarized: false, after: null });
    expect(record!.failure).toContain("529 overloaded");
    await sleep(AFTER_MS);
    expect(compacted(await state(thread.id))).toBe(false);
    expect(asked.uncached).toBe(0);

    // For an hour after, it is not asked again, though its next answer is large enough.
    await say(thread.id, "I am back");
    await sleep(AFTER_MS * 2.5);
    expect(asked.cached).toHaveLength(1);
    expect(await records(thread.id)).toHaveLength(1);
  }, 60_000);

  it("leaves the thread as it is when what comes back is not a summary", async () => {
    const asked = seen(() => fauxAssistantMessage("Sure, the report is done. Anything else?"));
    await deployment(asked);
    const thread = await fill();
    const [record] = await until(
      () => records(thread.id),
      (found) => found.length > 0,
    );
    expect(record).toMatchObject({
      summarized: false,
      failure: "it was not in the form of a summary",
    });
    await sleep(AFTER_MS);
    expect(compacted(await state(thread.id))).toBe(false);
    expect(asked.uncached).toBe(0);
  }, 60_000);

  it("leaves the thread as it is when what comes back is a tool call", async () => {
    const asked = seen(() => fauxAssistantMessage([fauxToolCall("bash", { command: "ls" })]));
    await deployment(asked);
    const thread = await fill();
    const [record] = await until(
      () => records(thread.id),
      (found) => found.length > 0,
    );
    expect(record).toMatchObject({ summarized: false, failure: "it called a tool instead" });
    expect(compacted(await state(thread.id))).toBe(false);
  }, 60_000);

  it("leaves a thread under the size", async () => {
    const asked = seen();
    await deployment(asked, { DOCODE_IDLE_COMPACT_TOKENS: String(TOKENS * 2) });
    const thread = await fill();
    await sleep(AFTER_MS * 2.5);
    expect(compacted(await state(thread.id))).toBe(false);
    expect(asked.cached).toHaveLength(0);
    expect(await records(thread.id)).toEqual([]);
  }, 60_000);

  it("leaves every thread where the deployment says never", async () => {
    const asked = seen();
    await deployment(asked, { DOCODE_IDLE_COMPACT_TOKENS: "0" });
    const thread = await fill();
    await sleep(AFTER_MS * 2.5);
    expect(compacted(await state(thread.id))).toBe(false);
    expect(asked.cached).toHaveLength(0);
  }, 60_000);

  it("leaves a thread whose model keeps its cache only for minutes", async () => {
    const asked = seen();
    await deployment(asked);
    bb!.platform.models.faux!.models[0].promptCache = { short: 300, long: 300 };
    const thread = await fill();
    await sleep(AFTER_MS * 2.5);
    expect(compacted(await state(thread.id))).toBe(false);
    expect(asked.cached).toHaveLength(0);
  }, 60_000);

  it("waits while someone has the thread open, and compacts it once they have gone", async () => {
    const asked = seen();
    await deployment(asked);
    const thread = await fill();
    // A stream of the thread's events, as the app holds for the thread it shows.
    const looking = new AbortController();
    const response = await bb!.fetch(
      new Request(`http://docode.test/api/v1/threads/${thread.id}/events`, {
        headers: { "x-test-user": "sawyer" },
        signal: looking.signal,
      }),
    );
    expect(response.ok).toBe(true);
    await sleep(AFTER_MS * 3);
    expect(asked.cached).toHaveLength(0);
    expect(compacted(await state(thread.id))).toBe(false);
    looking.abort();
    await response.body?.cancel().catch(() => undefined);
    // Looked at again a while later (at most the time after an answer, in a test).
    expect(compacted(await until(() => state(thread.id), compacted))).toBe(true);
    expect(asked.cached).toHaveLength(1);
  }, 60_000);

  it("summarizes pi-durable's own compaction from the cache where it has room", async () => {
    const asked = seen();
    await deployment(asked, { DOCODE_IDLE_COMPACT_TOKENS: "0" });
    const thread = await fill();
    const held = (await state(thread.id)).usage.contextTokens!;
    // The next request comes into pi-durable's background band, with room past it to write in.
    bb!.platform.models.faux!.models[0].contextWindow = held + 30_000;
    expect(compacted(await answerAfterCompaction(thread.id))).toBe(true);
    expect(asked.cached).toHaveLength(1);
    expect(asked.uncached).toBe(0);
    const [record] = await records(thread.id);
    expect(record).toMatchObject({ reason: "threshold", summarized: true });
    expect(record!.cacheReadShare).toBeGreaterThan(0.95);
  }, 60_000);

  it("leaves pi-durable's own compaction to it where the summary would have no room", async () => {
    const asked = seen();
    await deployment(asked, { DOCODE_IDLE_COMPACT_TOKENS: "0" });
    const thread = await fill();
    const held = (await state(thread.id)).usage.contextTokens!;
    // The next request comes within pi-durable's reserve of the window: it compacts first.
    bb!.platform.models.faux!.models[0].contextWindow = held + 10_000;
    expect(compacted(await answerAfterCompaction(thread.id))).toBe(true);
    expect(asked.cached).toHaveLength(0);
    expect(asked.uncached).toBe(1);
    expect(await records(thread.id)).toEqual([]);
  }, 60_000);

  it("compacts a thread after a restart, from the time it was to be looked at, and only once", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "docode-idle-"));
    const first = seen();
    await deployment(first, { DOCODE_IDLE_COMPACT_MS: "3000" }, dataDir);
    const thread = await fill();
    // Gone before the thread is looked at.
    await bb!.close();

    // Nothing addresses the thread: its recorded wake-up starts it.
    const second = seen();
    await deployment(second, { DOCODE_IDLE_COMPACT_MS: "3000" }, dataDir);
    await until(
      async () => second.cached.length,
      (count) => count > 0,
    );
    expect(compacted(await until(() => state(thread.id), compacted))).toBe(true);
    expect(await records(thread.id)).toHaveLength(1);
    await bb!.close();

    // And not again after another restart.
    const third = seen();
    await deployment(third, { DOCODE_IDLE_COMPACT_MS: "3000" }, dataDir);
    await sleep(4_000);
    expect(third.cached).toHaveLength(0);
    expect(await records(thread.id)).toHaveLength(1);
  }, 90_000);
});
