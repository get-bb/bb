import { createHash } from "node:crypto";
import {
  deriveStoredEventItemFields,
  getStoredThreadTimeline,
  getThread,
  insertEvents,
  setExperiments,
  threads,
} from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  parseStoredThreadEvent,
  threadScope,
  turnScope,
  type ThreadEventItem,
  type ThreadEventItemType,
  type ThreadEventScope,
  type ThreadEventType,
} from "@bb/domain";
import { TIMELINE_PROJECTION_VERSION } from "@bb/thread-view";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { seedThreadFixture } from "../../helpers/seed.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import {
  createRng,
  createThreadLog,
  INTERLEAVED_EVENT_LOG,
  MIXED_EVENT_LOG,
} from "./timeline-guard-harness.js";

const DIGEST_BY_VERSION: Record<number, string> = {
  1: "b622e64c9bb6b9b5",
};

const LONG_TEXT = "long output ".repeat(400);
const presentation = {
  label: { pending: "Checking", completed: "Checked" },
  icon: { glyph: "Search" },
} as const;

const itemsByType: {
  [T in ThreadEventItemType]: Omit<
    Extract<ThreadEventItem, { type: T }>,
    "id" | "type"
  >[];
} = {
  agentMessage: [{ text: "Here is **the answer**." }],
  backgroundTask: [
    {
      description: "Watch the build",
      foreground: false,
      skipTranscript: false,
      status: "completed",
      summary: "Build passed",
      taskStatus: "completed",
      taskType: "local_bash",
    },
  ],
  commandExecution: [
    {
      aggregatedOutput: LONG_TEXT,
      approvalStatus: null,
      command: "bash -lc 'rg -n needle src | head'",
      cwd: "/repo",
      exitCode: 0,
      status: "completed",
    },
    {
      aggregatedOutput: LONG_TEXT,
      approvalStatus: null,
      command: "bb thread tell thr_abcdefghjk 'Look at this'",
      cwd: "/repo",
      exitCode: 0,
      status: "completed",
    },
    {
      aggregatedOutput: "no such file",
      approvalStatus: "denied",
      command: "cat missing.txt",
      cwd: "/repo",
      exitCode: 1,
      status: "failed",
    },
    {
      approvalStatus: null,
      command: `printf '${"x".repeat(1_200)}'`,
      cwd: "/repo",
      status: "interrupted",
    },
  ],
  contextCompaction: [{}],
  delegation: [
    {
      background: false,
      childRef: "child",
      label: "Look into it",
      status: "completed",
      summary: LONG_TEXT,
    },
  ],
  extension: [
    {
      kind: "guard/note",
      payload: { note: "kept" },
      presentation,
      status: "completed",
    },
  ],
  fileChange: [
    {
      approvalStatus: null,
      changes: [
        {
          diff: "@@ -1 +1 @@\n-old\n+new\n",
          kind: "update",
          path: "/repo/a.ts",
        },
        { diff: `+${LONG_TEXT}\n`, kind: "add", path: "/repo/b.ts" },
        { kind: "delete", path: "/repo/c.ts" },
      ],
      status: "completed",
    },
  ],
  fileRead: [{ path: "/repo/a.ts", status: "completed" }],
  imageGeneration: [
    {
      error: null,
      path: "/repo/image.png",
      prompt: "A lighthouse",
      status: "completed",
      transparentBackground: false,
    },
  ],
  imageView: [{ path: "/repo/image.png" }],
  plan: [{ text: "1. Read\n2. Write" }],
  planSteps: [
    {
      status: "completed",
      steps: [
        { status: "completed", step: "Read" },
        { status: "active", step: "Write" },
      ],
    },
  ],
  reasoning: [
    { content: [LONG_TEXT], summary: ["**Weighing options**\n\nThen more."] },
    { content: [], summary: ["Short"] },
  ],
  search: [{ mode: "content", query: "needle", status: "completed" }],
  toolCall: [
    {
      arguments: { id: 1 },
      result: { ok: true },
      status: "completed",
      tool: "lookup",
    },
    { arguments: {}, result: LONG_TEXT, status: "completed", tool: "fetch" },
    { error: "timed out", presentation, status: "failed", tool: "fetch" },
  ],
  userMessage: [{ content: [{ text: "From the provider", type: "text" }] }],
  webFetch: [
    {
      pattern: null,
      prompt: null,
      resultText: "page",
      url: "https://example.com",
    },
  ],
  webSearch: [{ queries: ["needle"], resultText: null }],
};

function seedOneOfEveryItem(harness: TestAppHarness): string {
  const { environment, thread } = seedThreadFixture(harness);
  const requestId = encodeClientTurnRequestIdNumber({ value: 1 });
  const inTurn = turnScope("turn-items");
  const inputs: Parameters<typeof insertEvents>[2] = [];
  const add = (
    type: ThreadEventType,
    data: Record<string, unknown>,
    scope: ThreadEventScope = inTurn,
  ): void => {
    const event = {
      threadId: thread.id,
      providerThreadId: scope.kind === "thread" ? null : "provider-1",
      scope,
      type,
    };
    const sequence = inputs.length + 1;
    inputs.push({
      ...event,
      ...deriveStoredEventItemFields(
        parseStoredThreadEvent({ ...event, data }),
      ),
      createdAt: Date.UTC(2026, 10, 1) + sequence * 1_000,
      data: JSON.stringify(data),
      environmentId: environment.id,
      sequence,
    });
  };
  add(
    "client/turn/requested",
    {
      direction: "outbound",
      source: "tell",
      initiator: "user",
      request: { method: "turn/start", params: {} },
      requestId,
      senderThreadId: null,
      input: [{ type: "text", text: "Use every tool", mentions: [] }],
      target: { kind: "thread-start" },
      execution: {
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "full",
        source: "client/turn/requested",
      },
    },
    threadScope(),
  );
  add("turn/started", {});
  add("turn/input/accepted", { clientRequestId: requestId });
  for (const [type, items] of Object.entries(itemsByType)) {
    items.forEach((item, index) => {
      const data = { item: { ...item, id: `${type}-${index}`, type } };
      add("item/started", data);
      add("item/completed", data);
    });
  }
  add("provider/error", { message: "Overloaded", willRetry: true });
  add("turn/completed", { status: "completed" });
  insertEvents(harness.db, harness.hub, inputs);
  harness.db
    .update(threads)
    .set({ status: "idle" })
    .where(eq(threads.id, thread.id))
    .run();
  return thread.id;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 10, 1));
});

afterEach(() => {
  vi.useRealTimers();
});

it("keeps saved rows the same until the projection version is raised", async () => {
  await withTestHarness({}, async (harness) => {
    setExperiments(harness.db, { storedTimeline: true });
    const threadIds = [seedOneOfEveryItem(harness)];
    for (const [index, shape] of [
      MIXED_EVENT_LOG,
      INTERLEAVED_EVENT_LOG,
      MIXED_EVENT_LOG,
      INTERLEAVED_EVENT_LOG,
    ].entries()) {
      const log = createThreadLog({
        harness,
        providerId: "codex",
        rng: createRng(700 + index),
        shape: { ...shape, agentCallWeight: 1, largeOutputChance: 0.2 },
      });
      for (let step = 0; step < 120; step += 1) log.step();
      log.finishOpenWork();
      threadIds.push(log.threadId);
    }
    const digest = createHash("sha256");
    for (const threadId of threadIds) {
      const thread = getThread(harness.db, threadId);
      if (thread === null) throw new Error("the thread went missing");
      expect(harness.deps.storedTimelines.read(thread)).not.toBeNull();
      await harness.deps.storedTimelines.whenIdle();
      expect(harness.deps.storedTimelines.read(thread)).not.toBeNull();
      const rows = harness.db.$client
        .prepare<[string], Record<string, unknown>>(
          "SELECT * FROM thread_timeline_rows WHERE thread_id = ? ORDER BY parent_path, position",
        )
        .all(threadId);
      expect(rows.length).toBeGreaterThan(20);
      const saved = [rows, getStoredThreadTimeline(harness.db, threadId)];
      digest.update(JSON.stringify(saved).replaceAll(threadId, "thread"));
    }
    expect(
      digest.digest("hex").slice(0, 16),
      "The rows bb saves have changed, so rows saved earlier are out of date. Raise TIMELINE_PROJECTION_VERSION in @bb/thread-view and record this digest for the new version.",
    ).toBe(DIGEST_BY_VERSION[TIMELINE_PROJECTION_VERSION]);
  });
}, 60_000);
