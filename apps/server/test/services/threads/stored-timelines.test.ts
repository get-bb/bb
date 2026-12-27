import {
  deriveStoredEventItemFields,
  getLatestThreadSequence,
  getStoredThreadTimeline,
  getThread,
  insertEvents,
  listStoredTimelineRowKeys,
  listUnfinishedThreadTimelineIds,
  setExperiments,
  type StoredEventRow,
} from "@bb/db";
import {
  parseStoredThreadEvent,
  threadScope,
  turnScope,
  type Thread,
} from "@bb/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../src/errors.js";
import { FollowedTimeline } from "../../../src/services/threads/followed-timeline.js";
import {
  followedTimelineRowSource,
  showTimelineRows,
} from "../../../src/services/threads/timeline-row-source.js";
import { createStoredTimelines } from "../../../src/services/threads/stored-timelines.js";
import { nextEventLoopTurn } from "../../../src/services/system/event-loop-turn.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import {
  buildUncachedFullTimeline,
  APP_SURFACE,
  createRng,
  createThreadLog,
  describeRowDifference,
  MIXED_EVENT_LOG,
  type ThreadLog,
} from "./timeline-guard-harness.js";

const EVERY_ROOT_ROW = {
  beforeSequence: Number.MAX_SAFE_INTEGER,
  limit: Number.MAX_SAFE_INTEGER,
  sequenceStart: 0,
};

function startLog(harness: TestAppHarness, seed: number): ThreadLog {
  return createThreadLog({
    harness,
    providerId: "codex",
    rng: createRng(seed),
    shape: MIXED_EVENT_LOG,
  });
}

function readThread(harness: TestAppHarness, threadId: string): Thread {
  const thread = getThread(harness.db, threadId);
  if (thread === null) throw new Error("the thread went missing");
  return thread;
}

function expectShowsFullTimeline(
  harness: TestAppHarness,
  threadId: string,
  timelines = harness.deps.storedTimelines,
): void {
  const source = timelines.read(readThread(harness, threadId));
  if (source === null) throw new Error("no kept timeline");
  const { rows } = showTimelineRows(
    source,
    source.lastRootRows(EVERY_ROOT_ROW),
    Date.now(),
  );
  expect(
    describeRowDifference(
      rows,
      buildUncachedFullTimeline(harness, threadId, APP_SURFACE).rows,
    ),
  ).toBeNull();
}

describe("stored timelines", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does nothing while the experiment is off", async () => {
    await withTestHarness({}, async (harness) => {
      const log = startLog(harness, 1);
      for (let step = 0; step < 20; step += 1) log.step();
      log.finishOpenWork();
      const { storedTimelines } = harness.deps;

      harness.hub.notifyThread(log.threadId, ["status-changed"]);
      expect(
        storedTimelines.read(readThread(harness, log.threadId)),
      ).toBeNull();
      await storedTimelines.whenIdle();

      expect(getStoredThreadTimeline(harness.db, log.threadId)).toBeNull();
    });
  });

  it("saves a thread nobody is watching when it settles", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = startLog(harness, 2);
      for (let step = 0; step < 20; step += 1) log.step({ keepTurnOpen: true });
      harness.hub.notifyThread(log.threadId, ["status-changed"]);
      await harness.deps.storedTimelines.whenIdle();
      expect(getStoredThreadTimeline(harness.db, log.threadId)).toBeNull();

      log.finishOpenWork();
      harness.hub.notifyThread(log.threadId, ["status-changed"]);
      await harness.deps.storedTimelines.whenIdle();

      expect(
        getStoredThreadTimeline(harness.db, log.threadId)?.maxSequence,
      ).toBeGreaterThan(20);
      expectShowsFullTimeline(harness, log.threadId);
    });
  });

  it("reads saved rows after a restart until an event that can change them arrives", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = startLog(harness, 7);
      for (let step = 0; step < 20; step += 1) log.step();
      log.finishOpenWork();
      const thread = readThread(harness, log.threadId);
      harness.deps.storedTimelines.read(thread);
      await harness.deps.storedTimelines.whenIdle();
      harness.db.$client
        .prepare(
          "UPDATE thread_timeline_rows SET data = json_set(data, '$.text', 'from the saved row') WHERE starts_segment = 1",
        )
        .run();
      const readAfterRestart = () => {
        const source = createStoredTimelines(harness.deps).read(thread);
        if (source === null) throw new Error("no kept timeline");
        return {
          maxSequence: source.maxSequence,
          usesSavedRows: JSON.stringify(
            source.lastRootRows(EVERY_ROOT_ROW),
          ).includes("from the saved row"),
        };
      };
      const sequence = getLatestThreadSequence(harness.db, {
        threadId: log.threadId,
      });
      expect(readAfterRestart()).toEqual({
        maxSequence: sequence,
        usesSavedRows: true,
      });

      const append = (type: "provider/warning" | "thread/identity") =>
        insertEvents(harness.db, harness.hub, [
          {
            createdAt: Date.now(),
            data: JSON.stringify(
              type === "thread/identity"
                ? {}
                : { category: "general", summary: "Careful" },
            ),
            environmentId: thread.environmentId,
            itemId: null,
            itemKind: null,
            parentToolCallId: null,
            providerThreadId: "provider-1",
            scope: threadScope(),
            sequence:
              getLatestThreadSequence(harness.db, { threadId: log.threadId }) +
              1,
            threadId: log.threadId,
            type,
          },
        ]);
      append("thread/identity");
      expect(readAfterRestart()).toEqual({
        maxSequence: sequence + 1,
        usesSavedRows: true,
      });

      append("provider/warning");
      expect(readAfterRestart()).toEqual({
        maxSequence: sequence + 2,
        usesSavedRows: false,
      });
    });
  });

  it("lets go of a thread nobody read for ten minutes, and reads its saved rows", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const { storedTimelines } = harness.deps;
      const log = startLog(harness, 8);
      for (let step = 0; step < 20; step += 1) log.step();
      log.finishOpenWork();
      const thread = readThread(harness, log.threadId);
      storedTimelines.read(thread);
      await storedTimelines.whenIdle();
      harness.db.$client
        .prepare(
          "UPDATE thread_timeline_rows SET data = json_set(data, '$.text', 'from the saved row') WHERE starts_segment = 1",
        )
        .run();
      const usesSavedRowsAfter = (minutes: number) => {
        vi.advanceTimersByTime(minutes * 60_000);
        storedTimelines.cleanupSweep(Date.now());
        return JSON.stringify(
          storedTimelines.read(thread)?.lastRootRows(EVERY_ROOT_ROW),
        ).includes("from the saved row");
      };

      expect(usesSavedRowsAfter(9)).toBe(false);
      expect(usesSavedRowsAfter(9)).toBe(false);
      expect(usesSavedRowsAfter(10)).toBe(true);
    });
  });

  it("fills a long thread in the background, also while events and an edit arrive", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = startLog(harness, 3);
      log.bulk(2_500);
      log.finishOpenWork();
      const { storedTimelines } = harness.deps;
      const read = () =>
        storedTimelines.read(readThread(harness, log.threadId));

      expect(read()).toBeNull();
      await nextEventLoopTurn();
      await nextEventLoopTurn();
      for (let step = 0; step < 5; step += 1) log.step({ keepTurnOpen: true });
      await storedTimelines.whenIdle();
      expect(getStoredThreadTimeline(harness.db, log.threadId)).toBeNull();
      expectShowsFullTimeline(harness, log.threadId);

      log.finishOpenWork();
      expect(read()).not.toBeNull();
      const stored = () => getStoredThreadTimeline(harness.db, log.threadId);
      while (stored() === null) await nextEventLoopTurn();
      expect(stored()?.maxSequence).toBeNull();
      expect(log.editLatestMessage()).toBe(true);
      await storedTimelines.whenIdle();
      expect(
        getStoredThreadTimeline(harness.db, log.threadId)?.maxSequence,
      ).toBeNull();

      log.finishOpenWork();
      read();
      await storedTimelines.whenIdle();
      expect(
        getStoredThreadTimeline(harness.db, log.threadId)?.maxSequence,
      ).not.toBeNull();
      expectShowsFullTimeline(harness, log.threadId);
      expect(
        createStoredTimelines(harness.deps).read(
          readThread(harness, log.threadId),
        ),
      ).not.toBeNull();
    });
  }, 60_000);

  it("stops using rows that differ from a rebuilt timeline, and logs where without the text", async () => {
    const lines: string[] = [];
    await withTestHarness(
      { logSink: (line) => lines.push(line) },
      async (harness) => {
        setExperiments(harness.db, { storedTimeline: true });
        harness.db.$client.exec(`
          CREATE TRIGGER spoil_timeline_rows AFTER INSERT ON thread_timeline_rows
          WHEN new.starts_segment = 1
          BEGIN
            UPDATE thread_timeline_rows
            SET data = json_set(new.data, '$.text', 'spoiled text')
            WHERE rowid = new.rowid;
          END
        `);
        const log = startLog(harness, 4);
        for (let step = 0; step < 10; step += 1) log.step();
        log.finishOpenWork();
        const { storedTimelines } = harness.deps;
        const read = () =>
          storedTimelines.read(readThread(harness, log.threadId));

        expect(read()).not.toBeNull();
        await storedTimelines.whenIdle();

        const warning = lines.find((line) =>
          line.includes("timeline is wrong"),
        );
        expect(warning).toMatch(/"rows\.\d+\.text"/);
        expect(warning).not.toContain("spoiled text");
        expect(read()).toBeNull();
        expect(
          getStoredThreadTimeline(harness.db, log.threadId)?.maxSequence,
        ).toBeNull();
      },
    );
  });

  it("falls back for good when an answer cannot be made from the kept rows", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = startLog(harness, 8);
      for (let step = 0; step < 10; step += 1) log.step();
      const { storedTimelines } = harness.deps;
      const thread = readThread(harness, log.threadId);

      expect(
        storedTimelines.answer(thread, ({ maxSequence }) => maxSequence),
      ).toBeGreaterThan(0);
      expect(() =>
        storedTimelines.answer(thread, () => {
          throw new ApiError(404, "message_not_found", "No such message");
        }),
      ).toThrow("No such message");
      expect(storedTimelines.read(thread)).not.toBeNull();

      expect(
        storedTimelines.answer(thread, () => {
          throw new Error("A timeline row lost its output");
        }),
      ).toBeNull();
      expect(storedTimelines.read(thread)).toBeNull();
    });
  });

  it("removes unusable rows, and every row once the experiment is off", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const { storedTimelines } = harness.deps;
      const logs = [startLog(harness, 5), startLog(harness, 6)] as const;
      for (const log of logs) {
        for (let step = 0; step < 30; step += 1) log.step();
        log.finishOpenWork();
        storedTimelines.read(readThread(harness, log.threadId));
      }
      await storedTimelines.whenIdle();
      const [edited, kept] = logs;
      expect(edited.editLatestMessage()).toBe(true);
      const sweep = () =>
        storedTimelines.cleanupSweep(Date.now()).run(harness.deps, Date.now());

      await sweep();
      expect(getStoredThreadTimeline(harness.db, edited.threadId)).toBeNull();
      expect(listStoredTimelineRowKeys(harness.db, edited.threadId)).toEqual(
        [],
      );
      expect(
        listStoredTimelineRowKeys(harness.db, kept.threadId).length,
      ).toBeGreaterThan(0);

      setExperiments(harness.db, { storedTimeline: false });
      await sweep();
      expect(listUnfinishedThreadTimelineIds(harness.db)).toEqual([]);
      expect(listStoredTimelineRowKeys(harness.db, kept.threadId)).toEqual([]);
    });
  });
});

describe("a followed timeline", () => {
  const output = "result line\n".repeat(400);

  function eventRow(
    sequence: number,
    type: StoredEventRow["type"],
    turnId: string,
    data: Record<string, unknown>,
  ): StoredEventRow {
    const event = parseStoredThreadEvent({
      type,
      data,
      threadId: "thread",
      providerThreadId: "provider",
      scope: turnScope(turnId),
    });
    return {
      ...deriveStoredEventItemFields(event),
      createdAt: sequence,
      data: JSON.stringify(data),
      id: `event-${sequence}`,
      providerThreadId: "provider",
      scopeKind: "turn",
      sequence,
      threadId: "thread",
      turnId,
      type,
    };
  }

  const call = { type: "toolCall", id: "call", tool: "ask", arguments: {} };
  const callRows = [
    eventRow(1, "turn/started", "turn", {}),
    eventRow(2, "item/started", "turn", {
      item: { ...call, status: "pending" },
    }),
    eventRow(3, "item/completed", "turn", {
      item: { ...call, result: output, status: "completed" },
    }),
  ];
  const childRow = eventRow(4, "item/completed", "turn", {
    item: {
      type: "agentMessage",
      id: "answer",
      text: "Answer",
      parentToolCallId: "call",
    },
  });

  it("holds a finished call without its output, and shows the output when a late child needs it", () => {
    const timeline = new FollowedTimeline({
      completedTurnDisplay: "collapse",
      includeDiagnosticOperations: false,
      summarizeShellCommands: true,
      threadName: "",
      threadStatus: "active",
      workspaceRoot: null,
    });
    const show = () => {
      const asked: number[] = [];
      const source = followedTimelineRowSource({
        maxSequence: 4,
        sequenceStart: 0,
        outputs: (sequences) => {
          asked.push(...sequences);
          return new Map([[3, output]]);
        },
        timeline,
        views: new WeakMap(),
      });
      const roots = source.lastRootRows(EVERY_ROOT_ROW);
      return { asked, rows: showTimelineRows(source, roots, 0).rows };
    };

    expect(timeline.append(callRows)).toBe(true);
    expect(timeline.size).toBeLessThan(output.length);
    expect(JSON.stringify(timeline.rows())).not.toContain("result line");
    expect(show()).toEqual({
      asked: [],
      rows: [
        expect.objectContaining({
          contentDeferred: true,
          output: "",
          workKind: "tool",
        }),
      ],
    });

    expect(timeline.append([childRow])).toBe(true);
    expect(show()).toEqual({
      asked: [3],
      rows: [expect.objectContaining({ output, workKind: "delegation" })],
    });
  });
});
