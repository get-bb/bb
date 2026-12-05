import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CompactionSettings,
  ConversationId,
} from "@earendil-works/pi-durable";
import type { ThreadDelta } from "@get-bb/plugin-sdk/provider-bridge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAttachments } from "./attachments.js";
import { CACHE_RETENTION } from "./cache-lifetimes.js";
import { createPiBridge, reportProblem, type PiBridge } from "./bridge.js";
import { createEchoModels } from "./echo-model.js";
import {
  createServerHarness,
  PI_CONTEXT,
  type EchoAsked,
  type EchoReply,
  type EchoSeam,
  type ServerHarness,
} from "./harness.js";
import {
  BACKOFF_MS,
  CACHE_MARGIN_MS,
  coldAfterMs,
  createIdleCompaction,
  decide,
  failedLately,
  IDLE_TOKENS,
  idleCompactionSettings,
  idleThreshold,
  idleTokensOf,
  isSummary,
  restsWithinCache,
  SUMMARY_ASK,
  summaryRequest,
  type CacheFacts,
  type IdleCompaction,
  type Rest,
} from "./idle-compaction.js";
import { createStopLedger } from "./machine-tools.js";
import { COMPACTION_ENTRY_KIND } from "./translate.js";

vi.setConfig({ testTimeout: 60_000 });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OWN_ASK = "Create a structured context checkpoint summary";

describe("the size at which a thread at rest is compacted", () => {
  it("is the setting's number of tokens on a 1M window, and 70% of a smaller one", () => {
    expect(idleThreshold(IDLE_TOKENS, 1_000_000)).toBe(250_000);
    expect(idleThreshold(IDLE_TOKENS, 200_000)).toBe(140_000);
    expect(idleThreshold(50_000, 200_000)).toBe(50_000);
  });

  it("is read from the plugin's setting, where 0 is never and anything else unreadable is the default", () => {
    expect(idleCompactionSettings.idleCompactTokens.default).toBe(250_000);
    expect(idleTokensOf(0)).toBe(0);
    expect(idleTokensOf(120_000.7)).toBe(120_000);
    expect(idleTokensOf(undefined)).toBe(IDLE_TOKENS);
    expect(idleTokensOf(-1)).toBe(IDLE_TOKENS);
    expect(idleTokensOf("many")).toBe(IDLE_TOKENS);
    const check = idleCompactionSettings.idleCompactTokens.experimental_schema;
    expect(check.safeParse(0).success).toBe(true);
    expect(check.safeParse(-5).success).toBe(false);
    expect(check.safeParse(1.5).success).toBe(false);
  });
});

describe("what is asked for, and what is taken as a summary", () => {
  it("asks for pi-durable's form with where the work is and what still runs", () => {
    const whole = summaryRequest(undefined);
    expect(whole).toContain(SUMMARY_ASK);
    expect(whole).toContain("## Where the work is");
    expect(whole).toContain("## Still running");
    expect(whole).toContain("do not call any tool");
    const part = summaryRequest({ count: 3, opening: "and then the tests" });
    expect(part).toContain(
      'Its last 3 messages stay as they are, from the one that begins "and then the tests"',
    );
  });

  it("takes only text in that form as a summary", () => {
    expect(isSummary("## Goal\nship it\n\n## Critical Context\n- (none)")).toBe(
      true,
    );
    expect(isSummary("Sure, I will carry on with the work.")).toBe(false);
    expect(isSummary("## Goal\nship it")).toBe(false);
  });

  it("is not asked for again for an hour after it failed", () => {
    const failed = [{ summarized: false, at: 1_000 }];
    expect(failedLately(failed, 1_000 + BACKOFF_MS - 1)).toBe(true);
    expect(failedLately(failed, 1_000 + BACKOFF_MS)).toBe(false);
    expect(failedLately([{ summarized: true, at: 1_000 }], 2_000)).toBe(false);
  });
});

describe("whether a quiet thread is compacted", () => {
  const holds: CacheFacts & { rest: Rest } = {
    rest: "resting",
    last: { inputTokens: 300_000, at: 0 },
    sameModel: true,
    threshold: 250_000,
    cacheLifetimeMs: HOUR,
    afterMs: 10 * MINUTE,
    now: 10 * MINUTE,
  };

  it("is so when everything holds", () => {
    expect(decide(holds)).toBe("compact");
  });

  it("is not so while it is not at rest, or once it is archived", () => {
    expect(decide({ ...holds, rest: "busy" })).toBe("busy");
    expect(decide({ ...holds, rest: "archived" })).toBe("archived");
  });

  it("is not so under the size, with nothing since the last compaction, or without a long cache", () => {
    expect(decide({ ...holds, last: { inputTokens: 249_999, at: 0 } })).toBe(
      "small",
    );
    expect(decide({ ...holds, last: undefined })).toBe("nothing");
    expect(decide({ ...holds, cacheLifetimeMs: undefined })).toBe("uncached");
    expect(decide({ ...holds, sameModel: false })).toBe("uncached");
  });

  it("is not so once the cache is about to run out, which is ten minutes before the model's own lifetime ends", () => {
    expect(decide({ ...holds, now: HOUR - CACHE_MARGIN_MS - 1 })).toBe(
      "compact",
    );
    expect(decide({ ...holds, now: HOUR - CACHE_MARGIN_MS })).toBe("cold");

    const halfHour = { ...holds, cacheLifetimeMs: 30 * MINUTE };
    expect(decide(halfHour)).toBe("compact");
    expect(decide({ ...halfHour, now: 20 * MINUTE - 1 })).toBe("compact");
    expect(decide({ ...halfHour, now: 20 * MINUTE })).toBe("cold");

    const halfDay = { ...holds, cacheLifetimeMs: 12 * HOUR };
    expect(decide({ ...halfDay, now: 11 * HOUR })).toBe("compact");
    expect(decide({ ...halfDay, now: 12 * HOUR - CACHE_MARGIN_MS })).toBe(
      "cold",
    );
  });

  it("is never so where the cache would not last until the thread has rested, however soon it is looked at", () => {
    for (const lifetime of [5 * MINUTE, 10 * MINUTE, 20 * MINUTE]) {
      expect(decide({ ...holds, cacheLifetimeMs: lifetime, now: MINUTE })).toBe(
        "short",
      );
    }
    expect(
      decide({ ...holds, cacheLifetimeMs: 20 * MINUTE + 1, now: MINUTE }),
    ).toBe("compact");
    expect(restsWithinCache(5 * MINUTE, 10 * MINUTE)).toBe(false);
    expect(restsWithinCache(30 * MINUTE, 10 * MINUTE)).toBe(true);
    expect(restsWithinCache(undefined, 10 * MINUTE)).toBe(false);
    expect(coldAfterMs(30 * MINUTE)).toBe(20 * MINUTE);
  });
});

interface Seam {
  crashOnClose?: boolean;
  echo?: EchoSeam;
}

function setSeam(seam: Seam): void {
  (globalThis as Record<string, unknown>).__bbHarnessTestSeam = seam;
}

interface Call {
  messages: { role: string; text: string }[];
  options: EchoAsked["options"];
  kind: "summary" | "own-summary" | "answer";
}

interface World {
  tokens: number;
  rest: Rest;
  afterMs: number;
  calls: Call[];
  summary: (call: Call) => EchoReply | undefined;
}

interface Server {
  bridge: PiBridge;
  harness: ServerHarness;
  idle: IdleCompaction;
  deltas: ThreadDelta[];
  logs: string[];
}

const THREAD = "thr_resting";
const OPTIONS = { model: null, permissionMode: "full" };
const COMPACT_INPUT = [
  {
    type: "text",
    text: "/compact",
    mentions: [
      {
        start: 0,
        end: "/compact".length,
        resource: {
          kind: "command",
          trigger: "/",
          name: "compact",
          source: "command",
          origin: "builtin",
          label: "compact",
          argumentHint: null,
        },
      },
    ],
  },
];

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

function echoSeam(world: World, echo: Omit<EchoSeam, "answer">): EchoSeam {
  return {
    ...echo,
    answer: (asked) => {
      const messages = asked.messages.map((message) => ({
        role: message.role,
        text: textOf(message.content),
      }));
      const last = messages.findLast((message) => message.role === "user");
      const call: Call = {
        messages,
        options: asked.options,
        kind:
          last?.text.includes(SUMMARY_ASK) === true
            ? "summary"
            : last?.text.includes(OWN_ASK) === true
              ? "own-summary"
              : "answer",
      };
      world.calls.push(call);
      if (call.kind === "answer") {
        return { text: "ok" };
      }
      return call.kind === "summary" ? world.summary(call) : undefined;
    },
  };
}

function startServer(
  directory: string,
  world: World,
  compaction: CompactionSettings,
): Server {
  const deltas: ThreadDelta[] = [];
  const logs: string[] = [];
  const log = (message: string, detail?: unknown): void => {
    logs.push(detail === undefined ? message : `${message}: ${String(detail)}`);
  };
  const echo = createEchoModels();
  const attachments = createAttachments({
    threadOf: (conversationId) => harness.threadOf(conversationId),
    models: () => echo.models,
  });
  const idle = createIdleCompaction({
    harness: () => harness.current(),
    models: () => echo.models,
    threadOf: (conversationId) => harness.threadOf(conversationId),
    tokens: async () => world.tokens,
    rest: async () => world.rest,
    working: (threadId) => bridge.working(threadId),
    shape: attachments.shape,
    compacted: (threadId, entryId) => bridge.compactedAtRest(threadId, entryId),
    log,
    afterMs: () => world.afterMs,
  });
  const harness: ServerHarness = createServerHarness({
    directory,
    extensions: [
      { name: "bb.tools", tools: [], hooks: [attachments.hook, ...idle.hooks] },
    ],
    resolveModels: () => echo.models,
    compaction,
    stream: { cacheRetention: CACHE_RETENTION },
    onReport: reportProblem(log),
    onReopenedLate: () => {},
    log,
  });
  const bridge: PiBridge = createPiBridge({
    harness,
    host: {
      emit: (_threadId, batch) => {
        deltas.push(...batch);
      },
      requestInteraction: () => Promise.reject(new Error("not asked here")),
      callTool: () => Promise.reject(new Error("not called here")),
      modelsChanged: () => {},
      readAttachment: () => Promise.reject(new Error("no attachments")),
    },
    log,
    presenters: new Map(),
    stops: createStopLedger(),
    idle,
  });
  return { bridge, harness, idle, deltas, logs };
}

async function until(
  what: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function count(server: Server, kind: ThreadDelta["kind"]): number {
  return server.deltas.filter((delta) => delta.kind === kind).length;
}

function outline(server: Server): string[] {
  const lines: string[] = [];
  for (const delta of server.deltas) {
    if (delta.kind === "input.accepted") {
      lines.push(`accepted ${delta.clientRequestId}`);
    } else if (delta.kind === "turn.open") {
      lines.push("open");
    } else if (delta.kind === "turn.boundary") {
      lines.push(`boundary ${delta.status}`);
    } else if (delta.kind === "item.open" && delta.item.type === "compaction") {
      lines.push("compacting");
    } else if (
      delta.kind === "item.close" &&
      delta.item.type === "compaction"
    ) {
      lines.push(`compaction ${delta.status}`);
    } else if (delta.kind === "context.compacted") {
      lines.push("compacted");
    } else if (delta.kind === "provider.warning") {
      lines.push(`warning ${delta.category}`);
    }
  }
  return lines;
}

async function conversationId(server: Server): Promise<ConversationId> {
  const conversation = await server.harness.conversationOf(THREAD);
  if (conversation === undefined) {
    throw new Error("the thread has no conversation");
  }
  return conversation.id;
}

async function entryKinds(server: Server): Promise<string[]> {
  const conversation = await server.harness.conversationOf(THREAD);
  if (conversation === undefined) {
    return [];
  }
  const watch = await conversation.watch(PI_CONTEXT, {
    min: 1_000_000,
    max: 1_000_000,
  });
  const kinds = watch.value.entries.map((entry) => entry.kind);
  await watch.stop();
  return kinds;
}

async function compactions(server: Server): Promise<number> {
  return (await entryKinds(server)).filter(
    (kind) => kind === COMPACTION_ENTRY_KIND,
  ).length;
}

const SMALL: CompactionSettings = { keepRecentTokens: 40, backgroundTokens: 0 };
const PADDING = "The quick brown fox jumps over the lazy dog. ".repeat(40);

describe("compacting a thread at rest while its cache is warm", () => {
  let directory: string;
  let servers: Server[];
  let world: World;
  let turns: number;

  function boot(compaction: CompactionSettings = SMALL): Server {
    const server = startServer(directory, world, compaction);
    servers.push(server);
    return server;
  }

  async function started(compaction?: CompactionSettings): Promise<Server> {
    const server = boot(compaction);
    await server.bridge.threadStart({
      threadId: THREAD,
      options: OPTIONS,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
    await server.bridge.recoverThreads?.({ threads: [] });
    return server;
  }

  async function say(server: Server, text: string): Promise<void> {
    turns += 1;
    const boundaries = count(server, "turn.boundary");
    await server.bridge.turnStart({
      threadId: THREAD,
      providerThreadId: "",
      input: [{ type: "text", text, mentions: [] }],
      clientRequestId: `creq_${turns}`,
      options: OPTIONS,
    } as never);
    await until(
      "the turn to end",
      () => count(server, "turn.boundary") === boundaries + 1,
    );
  }

  async function talk(server: Server, messages = 3): Promise<void> {
    for (let index = 0; index < messages; index += 1) {
      await say(server, `message ${index + 1}: ${PADDING}`);
    }
  }

  function asked(kind: Call["kind"]): Call[] {
    return world.calls.filter((call) => call.kind === kind);
  }

  beforeEach(() => {
    world = {
      tokens: 100,
      rest: "resting",
      afterMs: 50,
      calls: [],
      summary: () => undefined,
    };
    turns = 0;
    setSeam({ echo: echoSeam(world, { longCacheSeconds: 3600 }) });
    directory = mkdtempSync(join(tmpdir(), "bb-pi-idle-"));
    servers = [];
  });

  afterEach(async () => {
    vi.useRealTimers();
    setSeam({});
    for (const server of servers) {
      await server.bridge.dispose?.();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  it("compacts it once, reading what it repeats from the cache, and shows the notice without a turn", async () => {
    const server = await started();
    await talk(server);
    await until("the notice", () => count(server, "context.compacted") === 1);

    expect(await compactions(server)).toBe(1);
    expect(asked("own-summary")).toEqual([]);
    const [summary] = asked("summary");
    const before = asked("answer").at(-1);
    expect(summary).toBeDefined();
    expect(before).toBeDefined();
    expect(summary?.options).toEqual(before?.options);
    expect(summary?.options).toMatchObject({ cacheRetention: "long" });
    expect(summary?.options?.sessionId).toEqual(expect.any(String));
    expect(summary?.messages.slice(0, before?.messages.length)).toEqual(
      before?.messages,
    );
    expect(summary?.messages.at(-2)).toEqual({ role: "assistant", text: "ok" });
    expect(summary?.messages.at(-1)?.text).toContain(SUMMARY_ASK);

    const records = await server.idle.records(await conversationId(server));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      reason: "idle",
      summarized: true,
      model: "echo/echo-1",
    });
    expect(records[0]?.cacheRead).toBeGreaterThan(0);
    expect(records[0]?.cacheReadShare).toBeGreaterThan(0.5);
    expect(records[0]?.after).toBeLessThan(records[0]?.before ?? 0);

    expect(outline(server).slice(0, -1)).toEqual(
      Array.from({ length: 3 }, (_, index) => [
        `accepted creq_${index + 1}`,
        "open",
        "boundary completed",
      ]).flat(),
    );
    expect(outline(server).at(-1)).toBe("compacted");
    expect(server.deltas.at(-1)).toMatchObject({
      kind: "contextWindow",
      estimated: true,
      attach: "currentOrLast",
    });
    expect(server.idle.dueAt(await conversationId(server))).toBeUndefined();

    await pause(200);
    await server.idle.tick();
    expect(asked("summary")).toHaveLength(1);
    expect(await compactions(server)).toBe(1);

    world.tokens = 1_000_000;
    await say(server, "and what came of it?");
    const after = asked("answer").at(-1);
    expect(after?.messages.map((message) => message.text).join("\n")).toContain(
      "<summary>",
    );
    const size = (call: Call | undefined): number =>
      (call?.messages ?? []).reduce(
        (sum, message) => sum + message.text.length,
        0,
      );
    expect(size(after)).toBeLessThan(size(before));
    expect(records[0]?.next).toBeUndefined();
    expect(
      (await server.idle.records(await conversationId(server)))[0]?.next,
    ).toMatchObject({ cacheRead: expect.any(Number) });
  });

  it("leaves the thread as it is when the provider fails, never asks uncached, and backs off for an hour", async () => {
    world.summary = () => ({ error: "overloaded" });
    const server = await started();
    await talk(server);
    await until(
      "the summary to be asked for",
      () => asked("summary").length === 1,
    );
    await until(
      "the failure to be recorded",
      async () =>
        (await server.idle.records(await conversationId(server))).length === 1,
    );
    await until(
      "the check to be dropped",
      async () => server.idle.dueAt(await conversationId(server)) === undefined,
    );

    expect(await compactions(server)).toBe(0);
    expect(count(server, "context.compacted")).toBe(0);
    expect(asked("own-summary")).toEqual([]);
    expect(
      (await server.idle.records(await conversationId(server)))[0],
    ).toMatchObject({
      reason: "idle",
      summarized: false,
      failure: "error: overloaded",
      after: null,
    });
    expect(server.logs.join("\n")).toContain("the thread was left as it is");

    await say(server, "one more");
    await until(
      "the thread to be looked at again",
      async () => server.idle.dueAt(await conversationId(server)) === undefined,
    );
    await pause(200);
    expect(asked("summary")).toHaveLength(1);
    expect(await compactions(server)).toBe(0);

    world.summary = () => undefined;
    vi.useFakeTimers({
      toFake: ["Date"],
      shouldAdvanceTime: true,
      now: Date.now() + BACKOFF_MS + 1_000,
    });
    await say(server, "an hour later");
    await until("the notice", () => count(server, "context.compacted") === 1);
    expect(asked("summary")).toHaveLength(2);
    expect(await compactions(server)).toBe(1);
  });

  it("leaves the thread as it is when what comes back is not a summary, or is a tool call", async () => {
    const replies: EchoReply[] = [
      { text: "Sure, I will carry on with the work." },
      { toolCall: { name: "bash", arguments: { command: "ls" } } },
    ];
    for (const [index, reply] of replies.entries()) {
      world.summary = () => reply;
      rmSync(directory, { recursive: true, force: true });
      const server = await started();
      await talk(server);
      await until(
        "the failure to be recorded",
        async () =>
          (await server.idle.records(await conversationId(server))).length ===
          1,
      );
      expect(
        (await server.idle.records(await conversationId(server)))[0]?.failure,
      ).toBe(
        index === 0
          ? "it was not in the form of a summary"
          : "it called a tool instead",
      );
      expect(await compactions(server)).toBe(0);
      expect(count(server, "context.compacted")).toBe(0);
      await server.bridge.dispose?.();
      servers = [];
    }
  });

  it("leaves a thread under the size, every thread where the setting is 0, and a model whose cache would not last, and asks for the long cache all the same", async () => {
    const cases: { tokens: number; longCacheSeconds?: number }[] = [
      { tokens: 1_000_000, longCacheSeconds: 3600 },
      { tokens: 0, longCacheSeconds: 3600 },
      { tokens: 100, longCacheSeconds: 300 },
      { tokens: 100, longCacheSeconds: 600 },
      { tokens: 100 },
    ];
    for (const entry of cases) {
      world.tokens = entry.tokens;
      world.calls = [];
      setSeam({
        echo: echoSeam(
          world,
          entry.longCacheSeconds === undefined
            ? {}
            : { longCacheSeconds: entry.longCacheSeconds },
        ),
      });
      rmSync(directory, { recursive: true, force: true });
      const server = await started();
      await talk(server);
      await pause(300);
      await server.idle.tick();
      expect(asked("summary")).toEqual([]);
      expect(asked("own-summary")).toEqual([]);
      expect(await compactions(server)).toBe(0);
      expect(server.idle.dueAt(await conversationId(server))).toBeUndefined();
      expect(
        asked("answer").map((call) => call.options?.cacheRetention),
      ).toEqual(["long", "long", "long"]);
      await server.bridge.dispose?.();
      servers = [];
    }
  });

  it("waits while the thread is not at rest, and compacts it once it is", async () => {
    world.rest = "busy";
    const server = await started();
    await talk(server);
    await pause(400);
    expect(asked("summary")).toEqual([]);
    expect(await compactions(server)).toBe(0);
    expect(server.idle.dueAt(await conversationId(server))).toEqual(
      expect.any(Number),
    );

    world.rest = "resting";
    await until("the notice", () => count(server, "context.compacted") === 1);
    expect(asked("summary")).toHaveLength(1);
    expect(await compactions(server)).toBe(1);
  });

  it("lets a message that comes while it summarizes be answered, and shows the summary once it has taken its place", async () => {
    world.summary = () => ({
      text: `## Goal\nCarry on.\n\n## Critical Context\n${"- a detail worth keeping\n".repeat(30)}`,
    });
    const server = await started();
    await talk(server);
    await until(
      "the summary to be asked for",
      () => asked("summary").length === 1,
    );
    expect(await compactions(server)).toBe(0);
    await say(server, "this cannot wait");
    expect(outline(server).slice(-3, -1)).toEqual(["accepted creq_4", "open"]);
    await until(
      "the check to be dropped",
      async () => server.idle.dueAt(await conversationId(server)) === undefined,
    );
    await until("the notice", () => count(server, "context.compacted") === 1);
    expect(await compactions(server)).toBe(1);
    expect((await entryKinds(server)).at(-1)).toBe(COMPACTION_ENTRY_KIND);
    expect(outline(server).slice(-4)).toEqual([
      "accepted creq_4",
      "open",
      "boundary completed",
      "compacted",
    ]);
    expect(asked("answer")).toHaveLength(4);
  });

  it("does not wait for a thread whose cache has gone in the meantime", async () => {
    world.rest = "busy";
    const server = await started();
    await talk(server);
    await pause(200);
    vi.useFakeTimers({
      toFake: ["Date"],
      shouldAdvanceTime: true,
      now: Date.now() + HOUR,
    });
    await until(
      "the check to be dropped",
      async () => server.idle.dueAt(await conversationId(server)) === undefined,
    );
    world.rest = "resting";
    await pause(200);
    expect(asked("summary")).toEqual([]);
    expect(await compactions(server)).toBe(0);
  });

  it("takes the time after which it no longer waits from the model's cache: twenty minutes for one kept half an hour", async () => {
    setSeam({ echo: echoSeam(world, { longCacheSeconds: 1800 }) });
    world.rest = "busy";
    const server = await started();
    await talk(server);
    const answeredAt = Date.now();
    const id = await conversationId(server);
    expect(server.idle.dueAt(id)).toBeDefined();
    vi.useFakeTimers({
      toFake: ["Date"],
      shouldAdvanceTime: true,
      now: answeredAt + 15 * MINUTE,
    });
    await pause(300);
    expect(server.idle.dueAt(id)).toBeDefined();
    vi.setSystemTime(answeredAt + 20 * MINUTE);
    await until(
      "the check to be dropped",
      () => server.idle.dueAt(id) === undefined,
    );
    world.rest = "resting";
    await pause(200);
    expect(asked("summary")).toEqual([]);
    expect(await compactions(server)).toBe(0);
  });

  it("compacts a thread whose model keeps its cache half an hour, as long as it comes to rest in time", async () => {
    setSeam({ echo: echoSeam(world, { longCacheSeconds: 1800 }) });
    const server = await started();
    await talk(server);
    await until("the notice", () => count(server, "context.compacted") === 1);
    expect(asked("summary")).toHaveLength(1);
    expect(await compactions(server)).toBe(1);
  });

  it("leaves an archived thread alone", async () => {
    world.rest = "archived";
    const server = await started();
    await talk(server);
    await until(
      "the check to be dropped",
      async () => server.idle.dueAt(await conversationId(server)) === undefined,
    );
    world.rest = "resting";
    await pause(300);
    await server.idle.tick();
    expect(asked("summary")).toEqual([]);
    expect(await compactions(server)).toBe(0);
    expect(count(server, "context.compacted")).toBe(0);
  });

  for (const kind of ["a clean stop", "a crash"] as const) {
    it(`compacts a thread after ${kind} of the server, from the time it was to be looked at, and only once`, async () => {
      world.afterMs = 60_000;
      const first = await started();
      await talk(first);
      const due = first.idle.dueAt(await conversationId(first));
      expect(due).toBeGreaterThan(Date.now() + 30_000);
      setSeam({
        crashOnClose: kind === "a crash",
        echo: echoSeam(world, { longCacheSeconds: 3600 }),
      });
      await first.bridge.dispose?.();
      setSeam({ echo: echoSeam(world, { longCacheSeconds: 3600 }) });
      await pause(300);
      expect(asked("summary")).toEqual([]);

      const second = boot();
      await second.bridge.recoverThreads?.({ threads: [] });
      await until(
        "the check to be read",
        async () => second.idle.dueAt(await conversationId(second)) === due,
      );
      await pause(200);
      expect(asked("summary")).toEqual([]);

      vi.useFakeTimers({
        toFake: ["Date"],
        shouldAdvanceTime: true,
        now: Date.now() + 61_000,
      });
      await second.idle.tick();
      await until("the notice", () => count(second, "context.compacted") === 1);
      expect(asked("summary")).toHaveLength(1);
      expect(await compactions(second)).toBe(1);
      expect(count(second, "turn.open")).toBe(0);
      await second.bridge.dispose?.();

      const third = boot();
      await third.bridge.recoverThreads?.({ threads: [] });
      await pause(300);
      await third.idle.tick();
      expect(asked("summary")).toHaveLength(1);
      expect(await compactions(third)).toBe(1);
      expect(count(third, "context.compacted")).toBe(0);
    });
  }

  it("is not stopped as leftover work by a server that starts while it summarizes", async () => {
    world.summary = () => ({
      text: `## Goal\nCarry on.\n\n## Critical Context\n${"- a detail worth keeping\n".repeat(60)}`,
    });
    const first = await started();
    await talk(first);
    await until(
      "the summary to be asked for",
      () => asked("summary").length === 1,
    );
    setSeam({
      crashOnClose: true,
      echo: echoSeam(world, { longCacheSeconds: 3600 }),
    });
    await first.bridge.dispose?.();
    setSeam({ echo: echoSeam(world, { longCacheSeconds: 3600 }) });
    expect(await compactions(first).catch(() => 0)).toBe(0);

    world.summary = () => undefined;
    const second = boot();
    await second.bridge.recoverThreads?.({ threads: [] });
    await until("the notice", () => count(second, "context.compacted") === 1);
    expect(await compactions(second)).toBe(1);
    expect(asked("summary")).toHaveLength(2);
    expect(second.logs.join("\n")).not.toContain("it is being stopped");
    expect(
      await second.idle.records(await conversationId(second)),
    ).toMatchObject([{ reason: "idle", summarized: true }]);
  });
});

describe("pi-durable's own compaction near the window", () => {
  let directory: string;
  let servers: Server[];
  let world: World;

  beforeEach(() => {
    world = {
      tokens: 250_000,
      rest: "busy",
      afterMs: 60_000,
      calls: [],
      summary: () => undefined,
    };
    directory = mkdtempSync(join(tmpdir(), "bb-pi-idle-"));
    servers = [];
  });

  afterEach(async () => {
    setSeam({});
    for (const server of servers) {
      await server.bridge.dispose?.();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  async function nearTheWindow(
    echo: Omit<EchoSeam, "answer">,
    reserveTokens: number,
  ): Promise<Server> {
    setSeam({ echo: echoSeam(world, echo) });
    const server = startServer(directory, world, {
      reserveTokens,
      keepRecentTokens: 200,
      backgroundTokens: 0,
    });
    servers.push(server);
    await server.bridge.threadStart({
      threadId: THREAD,
      options: OPTIONS,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
    const texts = [
      `a long one: ${"0123456789 ".repeat(11_500)}`,
      `and one that is kept: ${PADDING}`,
      "and a short one",
    ];
    for (const [index, text] of texts.entries()) {
      await server.bridge.turnStart({
        threadId: THREAD,
        providerThreadId: "",
        input: [{ type: "text", text, mentions: [] }],
        clientRequestId: `creq_${index + 1}`,
        options: OPTIONS,
      } as never);
      await until(
        "the turn to end",
        () => count(server, "turn.boundary") === index + 1,
        40_000,
      );
    }
    return server;
  }

  it("is summarized from the cache where it has room, and shown in the turn that waited for it", async () => {
    const server = await nearTheWindow(
      { contextWindow: 60_000, longCacheSeconds: 3600 },
      30_000,
    );
    const summaries = world.calls.filter((call) => call.kind === "summary");
    expect(summaries).toHaveLength(1);
    expect(world.calls.filter((call) => call.kind === "own-summary")).toEqual(
      [],
    );
    expect(summaries[0]?.options).toMatchObject({ cacheRetention: "long" });
    expect(await compactions(server)).toBe(1);
    expect(
      await server.idle.records(await conversationId(server)),
    ).toMatchObject([{ reason: "threshold", summarized: true }]);
    const lines = outline(server);
    expect(lines.filter((line) => line === "compacted")).toHaveLength(1);
    expect(lines.filter((line) => line === "compacting")).toHaveLength(1);
    expect(lines.indexOf("compacting")).toBeGreaterThan(
      lines.indexOf("accepted creq_2"),
    );
    expect(lines.indexOf("compaction completed")).toBeGreaterThan(
      lines.indexOf("compacting"),
    );
    expect(lines.indexOf("compacted")).toBe(
      lines.indexOf("compaction completed") + 1,
    );
    expect(lines.indexOf("compacted")).toBeLessThan(
      lines.lastIndexOf("boundary completed"),
    );
    expect(lines.filter((line) => line.startsWith("boundary"))).toEqual([
      "boundary completed",
      "boundary completed",
      "boundary completed",
    ]);
  }, 60_000);

  it("is left to pi-durable's summarizer where the summary would have no room, or the model keeps no long cache", async () => {
    const cases: { echo: Omit<EchoSeam, "answer">; reserveTokens: number }[] = [
      {
        echo: { contextWindow: 40_000, longCacheSeconds: 3600 },
        reserveTokens: 10_000,
      },
      { echo: { contextWindow: 60_000 }, reserveTokens: 30_000 },
    ];
    for (const entry of cases) {
      world.calls = [];
      rmSync(directory, { recursive: true, force: true });
      const server = await nearTheWindow(entry.echo, entry.reserveTokens);
      expect(world.calls.filter((call) => call.kind === "summary")).toEqual([]);
      expect(
        world.calls.filter((call) => call.kind === "own-summary"),
      ).toHaveLength(1);
      expect(await compactions(server)).toBe(1);
      expect(await server.idle.records(await conversationId(server))).toEqual(
        [],
      );
      expect(
        outline(server).filter((line) => line === "compacted"),
      ).toHaveLength(1);
      await server.bridge.dispose?.();
      servers = [];
    }
  }, 120_000);
});

describe("compacting a thread on request", () => {
  let directory: string;
  let servers: Server[];
  let world: World;

  beforeEach(() => {
    world = {
      tokens: 250_000,
      rest: "busy",
      afterMs: 60_000,
      calls: [],
      summary: () => undefined,
    };
    directory = mkdtempSync(join(tmpdir(), "bb-pi-idle-"));
    servers = [];
  });

  afterEach(async () => {
    setSeam({});
    for (const server of servers) {
      await server.bridge.dispose?.();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  async function talked(
    echo: Omit<EchoSeam, "answer">,
    messages: number,
  ): Promise<Server> {
    setSeam({ echo: echoSeam(world, echo) });
    const server = startServer(directory, world, SMALL);
    servers.push(server);
    await server.bridge.threadStart({
      threadId: THREAD,
      options: OPTIONS,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
    for (let index = 0; index < messages; index += 1) {
      await server.bridge.turnStart({
        threadId: THREAD,
        providerThreadId: "",
        input: [
          {
            type: "text",
            text: `message ${index + 1}: ${PADDING}`,
            mentions: [],
          },
        ],
        clientRequestId: `creq_${index + 1}`,
        options: OPTIONS,
      } as never);
      await until(
        "the turn to end",
        () => count(server, "turn.boundary") === index + 1,
      );
    }
    server.deltas.length = 0;
    return server;
  }

  function compact(server: Server): Promise<void> {
    return server.bridge.turnStart({
      threadId: THREAD,
      providerThreadId: "",
      input: COMPACT_INPUT,
      clientRequestId: "creq_compact",
      options: OPTIONS,
    } as never) as Promise<void>;
  }

  it("is a turn of its own that summarizes from the cache where the model keeps one", async () => {
    const server = await talked({ longCacheSeconds: 3600 }, 3);
    await compact(server);
    expect(server.bridge.working(THREAD)).toBe(true);
    await until("the turn to end", () => count(server, "turn.boundary") === 1);

    expect(outline(server)).toEqual([
      "accepted creq_compact",
      "open",
      "compacting",
      "compaction completed",
      "compacted",
      "boundary completed",
    ]);
    expect(server.deltas.at(-2)).toMatchObject({
      kind: "contextWindow",
      estimated: true,
      attach: "open",
    });
    expect(server.bridge.working(THREAD)).toBe(false);
    expect(await compactions(server)).toBe(1);
    expect(world.calls.filter((call) => call.kind === "summary")).toHaveLength(
      1,
    );
    expect(world.calls.filter((call) => call.kind === "own-summary")).toEqual(
      [],
    );
    expect(
      await server.idle.records(await conversationId(server)),
    ).toMatchObject([{ reason: "requested", summarized: true }]);
  });

  it("is summarized from the cache also where compacting at rest is turned off", async () => {
    world.tokens = 0;
    const server = await talked({ longCacheSeconds: 3600 }, 3);
    expect(
      world.calls
        .filter((call) => call.kind === "answer")
        .map((call) => call.options?.cacheRetention),
    ).toEqual(["long", "long", "long"]);
    await compact(server);
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    expect(await compactions(server)).toBe(1);
    expect(world.calls.filter((call) => call.kind === "summary")).toHaveLength(
      1,
    );
    expect(world.calls.filter((call) => call.kind === "own-summary")).toEqual(
      [],
    );
  });

  it("is summarized by pi-durable's own summarizer where the model keeps no long cache, or the cached summary fails", async () => {
    const cases: { echo: Omit<EchoSeam, "answer">; fails: boolean }[] = [
      { echo: {}, fails: false },
      { echo: { longCacheSeconds: 3600 }, fails: true },
    ];
    for (const entry of cases) {
      world.calls = [];
      world.summary = () => (entry.fails ? { error: "overloaded" } : undefined);
      rmSync(directory, { recursive: true, force: true });
      const server = await talked(entry.echo, 3);
      await compact(server);
      await until(
        "the turn to end",
        () => count(server, "turn.boundary") === 1,
      );
      expect(outline(server)).toEqual([
        "accepted creq_compact",
        "open",
        "compacting",
        "compaction completed",
        "compacted",
        "boundary completed",
      ]);
      expect(
        world.calls.filter((call) => call.kind === "summary"),
      ).toHaveLength(entry.fails ? 1 : 0);
      const own = world.calls.filter((call) => call.kind === "own-summary");
      expect(own).toHaveLength(1);
      expect(own[0]?.messages.at(-1)?.text).toContain("Additional focus:");
      expect(await compactions(server)).toBe(1);
      await server.bridge.dispose?.();
      servers = [];
    }
  });

  it("says so and changes nothing where there is nothing to compact yet", async () => {
    setSeam({ echo: echoSeam(world, {}) });
    const server = startServer(directory, world, {});
    servers.push(server);
    await server.bridge.threadStart({
      threadId: THREAD,
      options: OPTIONS,
      dynamicTools: [],
      instructionMode: "append",
    } as never);
    await compact(server);
    await until("the turn to end", () => count(server, "turn.boundary") === 1);
    expect(outline(server)).toEqual([
      "accepted creq_compact",
      "open",
      "compacting",
      "compaction completed",
      "warning compaction-skipped",
      "boundary completed",
    ]);
    expect(world.calls).toEqual([]);
    expect(await compactions(server)).toBe(0);
  });

  it("is refused while a turn runs, and is what a stop interrupts", async () => {
    world.summary = () => ({
      text: `## Goal\nCarry on.\n\n## Critical Context\n${"- a detail worth keeping\n".repeat(200)}`,
    });
    const server = await talked({ longCacheSeconds: 3600 }, 3);
    await compact(server);
    await expect(compact(server)).rejects.toThrow(
      "can only be compacted while the thread is idle",
    );
    await until("the summary to be asked for", () =>
      world.calls.some((call) => call.kind === "summary"),
    );
    await server.bridge.threadStop?.({ threadId: THREAD } as never);
    expect(outline(server)).toEqual([
      "accepted creq_compact",
      "open",
      "compacting",
      "compaction interrupted",
      "boundary interrupted",
    ]);
    expect(await compactions(server)).toBe(0);
    expect(server.bridge.working(THREAD)).toBe(false);
  });
});
