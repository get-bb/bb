import { getThread, setExperiments } from "@bb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMockHubSocket } from "../../helpers/mock-hub-socket.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import {
  APP_SURFACE,
  buildUncachedFullTimeline,
  createRng,
  createThreadLog,
  describeRowDifference,
  MIXED_EVENT_LOG,
  requestTimeline,
  type ThreadLog,
} from "./timeline-guard-harness.js";
import { installRowCounter, type RowCounter } from "./timeline-row-counter.js";

const MOST_ROWS_IN_ONE_TURN = 1_300;

let counter: RowCounter;

beforeAll(() => {
  counter = installRowCounter();
});

afterAll(() => {
  counter.restore();
});

function buildColdThread(harness: TestAppHarness, events: number): ThreadLog {
  const log = createThreadLog({
    harness,
    providerId: "codex",
    rng: createRng(5),
    shape: MIXED_EVENT_LOG,
  });
  while (log.eventCount() < events) log.bulk(250, { keepTurnOpen: true });
  setExperiments(harness.db, { storedTimeline: true });
  return log;
}

async function get(harness: TestAppHarness, path: string): Promise<void> {
  const response = await harness.app.request(`/api/v1/threads/${path}`);
  expect(response.status).toBe(200);
  await response.json();
}

type ColdRead = "page" | "message" | "outline" | "push";

async function read(
  harness: TestAppHarness,
  { threadId }: ThreadLog,
  kind: ColdRead,
): Promise<void> {
  if (kind === "message") return get(harness, `${threadId}/messages/1`);
  if (kind === "outline")
    return get(harness, `${threadId}/conversation-outline`);
  if (kind === "page") {
    const { status } = await requestTimeline(harness, threadId, APP_SURFACE);
    expect(status).toBe(200);
    return;
  }
  const socket = createMockHubSocket();
  const target = {
    kind: "thread-timeline" as const,
    threadId,
    segmentLimit: null,
    deferContent: true,
  };
  harness.deps.hub.subscribe(socket, target, "a tag from before a restart");
  try {
    await expect
      .poll(
        () =>
          socket.messages.some(
            (message) => JSON.parse(message).type === "thread-timeline",
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
  } finally {
    harness.deps.hub.unsubscribe(socket, target);
  }
}

describe("the first read of a long thread", () => {
  it.each<{ events: number; kind: ColdRead }>([
    { events: 4_000, kind: "page" },
    { events: 12_000, kind: "page" },
    { events: 4_000, kind: "message" },
    { events: 12_000, kind: "message" },
    { events: 4_000, kind: "outline" },
    { events: 12_000, kind: "outline" },
    { events: 4_000, kind: "push" },
    { events: 12_000, kind: "push" },
  ])(
    "$kind of $events events in one open turn lets other work run between slices",
    async ({ events, kind }) => {
      await withTestHarness({}, async (harness) => {
        const log = buildColdThread(harness, events);
        const rows = await counter.measureLongestTurn(() =>
          read(harness, log, kind),
        );
        expect(rows).toBeLessThan(MOST_ROWS_IN_ONE_TURN);
      });
    },
    60_000,
  );

  it("stops waiting when an event cannot be read", async () => {
    await withTestHarness({}, async (harness) => {
      const { threadId } = buildColdThread(harness, 4_000);
      const { storedTimelines } = harness.deps;
      harness.db.$client
        .prepare(
          "UPDATE events SET data = '{' WHERE thread_id = ? AND sequence BETWEEN 1500 AND 1600",
        )
        .run(threadId);

      await expect(storedTimelines.catchUp(threadId)).resolves.toBeUndefined();

      expect(storedTimelines.catchUp(threadId)).toBeNull();
    });
  });

  it("leaves a database error to the read that follows", async () => {
    await withTestHarness({}, async (harness) => {
      const { threadId } = buildColdThread(harness, 4_000);
      const client = harness.db.$client;
      client.exec("ALTER TABLE thread_timelines RENAME TO away");
      try {
        expect(harness.deps.storedTimelines.catchUp(threadId)).toBeNull();
      } finally {
        client.exec("ALTER TABLE away RENAME TO thread_timelines");
      }
    });
  });

  it("answers every waiting reader with the current rows, also after events and an edit arrive", async () => {
    await withTestHarness({}, async (harness) => {
      const log = buildColdThread(harness, 6_000);
      const readers = Array.from({ length: 5 }, () =>
        requestTimeline(harness, log.threadId, APP_SURFACE),
      );
      await new Promise((resolve) => setImmediate(resolve));
      log.finishOpenWork();
      log.editLatestMessage();
      for (let step = 0; step < 5; step += 1) log.step();

      for (const { body, status } of await Promise.all(readers)) {
        expect(status).toBe(200);
        const thread = getThread(harness.db, log.threadId);
        if (thread === null || body === null || !("rows" in body)) {
          throw new Error("expected a full page");
        }
        const full = buildUncachedFullTimeline(harness, thread.id, APP_SURFACE);
        expect(
          describeRowDifference(body.rows, full.rows.slice(-body.rows.length)),
        ).toBeNull();
      }
    });
  }, 60_000);
});
