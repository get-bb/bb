import { describe, expect, it } from "vitest";
import { threadScope } from "@bb/domain";
import type { DbConnection } from "../../src/connection.js";
import {
  deleteThreadEventSuffixInTransaction,
  insertEvents,
} from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { deleteThreadPurgeBatch } from "../../src/data/thread-purges.js";
import {
  deleteStoredTimelineRows,
  deleteUnfinishedThreadTimelineBatch,
  findStoredTimelineSegmentStart,
  finishThreadTimelineWrite,
  getStoredThreadTimeline,
  getThreadTimelineGeneration,
  listLastStoredTimelineRootRows,
  listStoredTimelineChildRows,
  listStoredTimelineDelegationRows,
  listStoredTimelineMessageKeys,
  listStoredTimelineRootMessageRows,
  listStoredTimelineRootRowsReaching,
  listStoredTimelineRowKeys,
  listUnfinishedThreadTimelineIds,
  resetAllThreadTimelines,
  startThreadTimelineWrite,
  writeStoredTimelineRows,
  type StoredTimelineRow,
} from "../../src/data/thread-timelines.js";
import { createThread } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "host" });
  const { project } = createProject(db, noopNotifier, {
    name: "project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/project" },
  });
  const addThread = () =>
    createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      status: "idle",
      projectId: project.id,
      providerId: "codex",
    }).id;
  return { db, threadId: addThread(), otherThreadId: addThread() };
}

function storedRow(
  position: number,
  sourceSeqStart: number,
  overrides: Partial<StoredTimelineRow> = {},
): StoredTimelineRow {
  return {
    parentPath: "",
    position,
    sourceSeqStart,
    sourceSeqEnd: sourceSeqStart,
    startsSegment: false,
    childCount: 0,
    showsChildren: false,
    messageSeq: null,
    delegationItemId: null,
    outputSequence: null,
    outputRetentionJson: null,
    data: JSON.stringify({ id: `row-${position}` }),
    ...overrides,
  };
}

const ROWS = [
  storedRow(0, 1, { startsSegment: true, messageSeq: 1 }),
  storedRow(1, 2, { sourceSeqEnd: 25, delegationItemId: "call-1" }),
  storedRow(2, 10, { startsSegment: true, messageSeq: 10 }),
  storedRow(3, 11, { childCount: 2, sourceSeqEnd: 18 }),
  storedRow(4, 19, { messageSeq: 19 }),
  storedRow(5, 20, { startsSegment: true, messageSeq: 20 }),
  storedRow(0, 12, { parentPath: "3" }),
  storedRow(1, 13, { parentPath: "3", messageSeq: 13 }),
];

function store(db: DbConnection, threadId: string, rows = ROWS): number {
  startThreadTimelineWrite(db, { projectionKey: "v1", threadId });
  const written = writeStoredTimelineRows(db, { rows, threadId });
  finishThreadTimelineWrite(db, {
    liveStatusJson: "{}",
    maxSequence: 25,
    threadId,
  });
  return written;
}

function addMessages(db: DbConnection, threadId: string, sequences: number[]) {
  insertEvents(
    db,
    noopNotifier,
    sequences.map((sequence) => ({
      data: JSON.stringify({ text: `message ${sequence}` }),
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      scope: threadScope(),
      sequence,
      threadId,
      type: "system/manager/user_message",
    })),
  );
}

describe("stored thread timelines", () => {
  it("finds where a page of segments starts and what lies before it", () => {
    const { db, threadId } = setup();
    store(db, threadId);

    const start = (beforeSequence: number, segmentLimit: number) =>
      findStoredTimelineSegmentStart(db, {
        beforeSequence,
        segmentLimit,
        threadId,
      });
    expect([start(26, 1), start(26, 2), start(26, 3), start(26, 4)]).toEqual([
      20,
      10,
      1,
      null,
    ]);
    expect(start(20, 1)).toBe(10);
    const rootRows = { beforeSequence: 20, sequenceStart: 10, threadId };
    expect(
      listLastStoredTimelineRootRows(db, { ...rootRows, limit: 9 }),
    ).toEqual([ROWS[2], ROWS[3], ROWS[4]]);
    expect(
      listLastStoredTimelineRootRows(db, { ...rootRows, limit: 2 }),
    ).toEqual([ROWS[3], ROWS[4]]);
    expect(
      listStoredTimelineRootRowsReaching(db, { sequence: 20, threadId }),
    ).toEqual([ROWS[1]]);
  });

  it("reads the rows inside a row, a subagent by its call, and every message", () => {
    const { db, otherThreadId, threadId } = setup();
    store(db, threadId);
    store(db, otherThreadId, [storedRow(0, 1, { messageSeq: 1 })]);

    expect(
      listStoredTimelineChildRows(db, {
        end: 2,
        parentPath: "3",
        start: 1,
        threadId,
      }),
    ).toEqual([ROWS[7]]);
    expect(
      listStoredTimelineDelegationRows(db, { itemId: "call-1", threadId }),
    ).toEqual([ROWS[1]]);
    expect(
      listStoredTimelineMessageKeys(db, threadId).map((key) => key.messageSeq),
    ).toEqual([1, 10, 13, 19, 20]);
    expect(listStoredTimelineRootMessageRows(db, threadId)).toEqual(
      ROWS.filter((row) => row.parentPath === "" && row.messageSeq !== null),
    );
  });

  it("writes only rows that changed and removes the ones named", () => {
    const { db, threadId } = setup();
    expect(store(db, threadId)).toBe(ROWS.length);
    expect(store(db, threadId)).toBe(0);
    expect(
      store(db, threadId, [
        ...ROWS.slice(0, 3),
        { ...ROWS[3]!, data: '{"id":"changed"}' },
      ]),
    ).toBe(1);
    expect(
      store(db, threadId, [
        { ...ROWS[4]!, outputRetentionJson: '{"totalChars":1}' },
      ]),
    ).toBe(1);
    expect(store(db, threadId, [{ ...ROWS[2]!, outputSequence: 9 }])).toBe(1);

    deleteStoredTimelineRows(db, {
      keys: [{ parentPath: "3", position: 0 }],
      threadId,
    });
    expect(listStoredTimelineRowKeys(db, threadId)).toHaveLength(
      ROWS.length - 1,
    );
  });

  it("has no sequence while its rows are being written", () => {
    const { db, threadId } = setup();
    store(db, threadId);
    expect(getStoredThreadTimeline(db, threadId)).toEqual({
      liveStatusJson: "{}",
      maxSequence: 25,
      projectionKey: "v1",
    });

    startThreadTimelineWrite(db, { projectionKey: "v2", threadId });
    expect(getStoredThreadTimeline(db, threadId)).toEqual({
      liveStatusJson: null,
      maxSequence: null,
      projectionKey: "v2",
    });
  });

  it("is unusable once an edit removes events, unless the edit fails, and then removed in batches", () => {
    const { db, otherThreadId, threadId } = setup();
    addMessages(db, threadId, [1, 2, 3]);
    store(db, threadId);
    store(db, otherThreadId);
    const generation = getThreadTimelineGeneration(threadId);
    const edit = (fail: boolean) =>
      db.transaction((tx) => {
        deleteThreadEventSuffixInTransaction(tx, {
          cutoffSequence: 2,
          oldMaxSequence: 3,
          threadId,
        });
        if (fail) throw new Error("edit failed");
      });

    expect(() => edit(true)).toThrow("edit failed");
    expect(listStoredTimelineRowKeys(db, threadId)).toHaveLength(ROWS.length);

    expect(getStoredThreadTimeline(db, threadId)?.maxSequence).toBe(25);

    edit(false);
    expect(getStoredThreadTimeline(db, threadId)?.maxSequence).toBeNull();
    expect(getThreadTimelineGeneration(threadId)).toBeGreaterThan(generation);
    expect(getStoredThreadTimeline(db, otherThreadId)?.maxSequence).toBe(25);

    expect(listUnfinishedThreadTimelineIds(db)).toEqual([threadId]);
    const remove = (id: string) =>
      deleteUnfinishedThreadTimelineBatch(db, { maxRows: 5, threadId: id });
    expect(remove(threadId)).toBe(false);
    expect(listStoredTimelineRowKeys(db, threadId)).toHaveLength(3);
    expect(remove(threadId)).toBe(true);
    expect(getStoredThreadTimeline(db, threadId)).toBeNull();
    expect(remove(otherThreadId)).toBe(true);
    expect(listStoredTimelineRowKeys(db, otherThreadId)).toHaveLength(
      ROWS.length,
    );
  });

  it("can be reset for every thread at once", () => {
    const { db, otherThreadId, threadId } = setup();
    store(db, threadId);
    store(db, otherThreadId);

    expect(resetAllThreadTimelines(db)).toBe(2);
    expect(listUnfinishedThreadTimelineIds(db)).toEqual(
      [threadId, otherThreadId].sort(),
    );
    expect(resetAllThreadTimelines(db)).toBe(0);
  });

  it("is purged in batches with the rest of a deleted thread", () => {
    const { db, threadId } = setup();
    store(db, threadId);
    const batch = () =>
      deleteThreadPurgeBatch(db, {
        maxEventBytes: 1_000,
        maxEventRows: 10,
        maxRows: 5,
        threadId,
      });

    expect([batch(), batch(), batch()]).toEqual([5, 3, 0]);
  });
});
