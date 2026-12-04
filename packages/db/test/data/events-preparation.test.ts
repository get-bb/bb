import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { expect, it, vi } from "vitest";
import { threadScope, turnScope, type ThreadEventType } from "@bb/domain";
import { truncateWithMarker } from "@bb/text-utils";
import type { DbConnection, DbQueryConnection } from "../../src/connection.js";
import {
  findStoredTimelineWindowByteBudgetFloor,
  findTimelineWindowBudgetFloorSequence,
  getActiveStoredTurnId,
  getHighWaterMarks,
  getLastStoredTurnRequestEvent,
  getLatestThreadSequence,
  getStoredProviderSession,
  insertEvents,
  isTimelineCursorSequencePresent,
  isTurnAimedAtByEarlierStop,
  listOpenTurnInputAcceptedRowsByThreadIds,
  listStoredThreadNoticeAndInteractionRows,
  listStoredTimelineThreadWindowEventRows,
  listStoredTimelineTurnEventRows,
  listTimelineInterruptionRows,
  listTimelineRootWindowTurnIds,
  listTimelineWindowHintsDescending,
  type InsertEventInput,
  type ListStoredTimelineWindowEventRowsArgs,
} from "../../src/data/events.js";
import { ensurePersonalProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
const cases: {
  name: string;
  read: (db: DbQueryConnection, threadId: string) => unknown;
  empty: unknown;
  populated: unknown;
}[] = [
  {
    name: "latest sequence",
    read: (db, threadId) => getLatestThreadSequence(db, { threadId }),
    empty: 0,
    populated: 5,
  },
  {
    name: "high-water mark",
    read: (db, threadId) => getHighWaterMarks(db, [threadId])[threadId] ?? 0,
    empty: 0,
    populated: 5,
  },
  {
    name: "active turn",
    read: getActiveStoredTurnId,
    empty: null,
    populated: "turn-preparation",
  },
  {
    name: "earlier stop",
    read: (db, threadId) =>
      isTurnAimedAtByEarlierStop(db, { threadId, turnId: "turn-preparation" }),
    empty: false,
    populated: true,
  },
  {
    name: "latest request",
    read: (db, threadId) =>
      getLastStoredTurnRequestEvent(db, threadId)?.sequence ?? null,
    empty: null,
    populated: 1,
  },
  {
    name: "provider identity",
    read: (db, threadId) => getStoredProviderSession(db, threadId).kind,
    empty: "none",
    populated: "invalid",
  },
  {
    name: "open accepted inputs",
    read: (db, threadId) =>
      listOpenTurnInputAcceptedRowsByThreadIds(db, {
        threadIds: [threadId],
      }).map((row) => row.turnId),
    empty: [],
    populated: ["turn-preparation"],
  },
  {
    name: "timeline cursor",
    read: (db, threadId) =>
      isTimelineCursorSequencePresent(db, {
        threadId,
        sequence: 2,
      }),
    empty: false,
    populated: true,
  },
  {
    name: "timeline interruptions",
    read: (db, threadId) =>
      listTimelineInterruptionRows(db, {
        threadId,
        sequenceStart: 1,
        maxSeq: 5,
      }).map((row) => row.sequence),
    empty: [],
    populated: [2],
  },
  {
    name: "timeline window hints",
    read: (db, threadId) =>
      listTimelineWindowHintsDescending(db, {
        threadId,
        sequenceStart: 1,
        beforeSequence: 6,
        limit: 5,
      }),
    empty: [],
    populated: [{ sequence: 1 }],
  },
];

it.each(cases)(
  "reuses compiled $name reads with fresh bindings and transaction data",
  ({ read, empty, populated }) => {
    const db = createMigratedConnection();
    try {
      const project = ensurePersonalProject(db);
      const makeThread = () =>
        createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          projectId: project.id,
          providerId: "codex",
          status: "idle",
        });
      const thread = makeThread();
      const other = makeThread();
      expect(read(db, thread.id)).toEqual(empty);
      insertEvents(
        db,
        noopNotifier,
        (
          [
            {
              type: "client/turn/requested",
              data: JSON.stringify({ requestId: "creq_23456789ab" }),
              scope: threadScope(),
            },
            {
              type: "system/thread/interrupted",
              data: "{}",
              scope: threadScope(),
            },
            {
              type: "turn/started",
              data: "{}",
              scope: turnScope("turn-preparation"),
            },
            {
              type: "turn/input/accepted",
              data: "{}",
              scope: turnScope("turn-preparation"),
            },
            { type: "thread/identity", data: "{}", scope: threadScope() },
          ] satisfies Pick<InsertEventInput, "type" | "data" | "scope">[]
        ).map((event, index) => ({
          ...event,
          threadId: thread.id,
          sequence: index + 1,
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
        })),
      );
      expect(read(db, thread.id)).toEqual(populated);
      const prepare = vi.spyOn(db.$client, "prepare");
      try {
        for (let iteration = 0; iteration < 10; iteration += 1) {
          expect(read(db, thread.id)).toEqual(populated);
          expect(read(db, other.id)).toEqual(empty);
        }
        db.transaction((transaction) => {
          expect(read(transaction, thread.id)).toEqual(populated);
          expect(read(transaction, other.id)).toEqual(empty);
        });
        expect(prepare).not.toHaveBeenCalled();
      } finally {
        prepare.mockRestore();
      }
    } finally {
      db.$client.close();
    }
  },
);

const timelineFixture = [
  { type: "provider/warning", scope: threadScope() },
  { type: "turn/started", scope: turnScope("root-a") },
  { type: "provider.env-resolved", scope: threadScope() },
  { type: "provider/warning", scope: threadScope() },
  { type: "turn/started", scope: turnScope("root-b") },
  { type: "system/error", scope: threadScope() },
] satisfies Pick<InsertEventInput, "type" | "scope">[];

type TimelineReadArgs = ListStoredTimelineWindowEventRowsArgs & {
  eventBudget: number;
  excludedTypes: readonly ThreadEventType[];
};

const sequencesOf = (rows: readonly { sequence: number }[]) =>
  rows.map((row) => row.sequence);

const timelineReads: {
  name: string;
  read: (db: DbConnection, args: TimelineReadArgs) => unknown;
  expected: (sequences: number[], args: TimelineReadArgs) => unknown;
}[] = [
  {
    name: "budget floor",
    read: findTimelineWindowBudgetFloorSequence,
    expected: (sequences, args) => sequences.at(-args.eventBudget - 1),
  },
  {
    name: "byte budget floor",
    read: (db, args) => {
      const floor = findStoredTimelineWindowByteBudgetFloor(db, {
        ...args,
        maxDataBytes: 0,
      });
      return floor.kind === "single-event-too-large"
        ? [floor.sequenceStart, floor.hasOlderRows]
        : floor.kind;
    },
    expected: (sequences) =>
      sequences.length === 0
        ? "fits"
        : [sequences.at(-1), sequences.length > 1],
  },
  {
    name: "root turns",
    read: listTimelineRootWindowTurnIds,
    expected: (sequences) =>
      sequences.flatMap((sequence) =>
        sequence === 2 ? ["root-a"] : sequence === 5 ? ["root-b"] : [],
      ),
  },
  {
    name: "thread window",
    read: (db, args) =>
      sequencesOf(listStoredTimelineThreadWindowEventRows(db, args)),
    expected: (sequences) =>
      sequences.filter((sequence) => sequence !== 2 && sequence !== 5),
  },
  {
    name: "notices",
    read: (db, args) =>
      sequencesOf(listStoredThreadNoticeAndInteractionRows(db, args)),
    expected: (sequences) =>
      sequences.filter((sequence) => sequence === 1 || sequence === 4),
  },
  {
    name: "turn rows",
    read: (db, args) =>
      sequencesOf(
        listStoredTimelineTurnEventRows(db, {
          ...args,
          turnIds: ["root-a", "root-b"],
        }),
      ),
    expected: (sequences) =>
      sequences.filter((sequence) => sequence === 2 || sequence === 5),
  },
];

const timelineWindows: Omit<TimelineReadArgs, "threadId">[] = (
  [
    { sequenceStart: 1, eventBudget: 0, excludedTypes: [] },
    { sequenceStart: 1, beforeSequence: 6, eventBudget: 1, excludedTypes: [] },
    { sequenceStart: 3, beforeSequence: 5, eventBudget: 0, excludedTypes: [] },
    {
      sequenceStart: 1,
      eventBudget: 1,
      excludeDiagnosticEvents: true,
      excludedTypes: [],
    },
    { sequenceStart: 1, eventBudget: 0, excludedTypes: ["provider/warning"] },
    {
      sequenceStart: 2,
      beforeSequence: 6,
      eventBudget: 1,
      excludedTypes: ["system/error"],
    },
  ] satisfies Omit<TimelineReadArgs, "threadId" | "maxInlineOutputChars">[]
).map((window) => ({ ...window, maxInlineOutputChars: null }));

it.each(timelineReads)(
  "reuses compiled timeline $name reads with fresh bindings and shapes",
  ({ read, expected }) => {
    const db = createMigratedConnection();
    try {
      const project = ensurePersonalProject(db);
      const makeThread = () =>
        createThread(db, noopNotifier, {
          createdByUserId: getOwnerUserId(db),
          projectId: project.id,
          providerId: "codex",
          status: "idle",
        });
      const thread = makeThread();
      const other = makeThread();
      insertEvents(
        db,
        noopNotifier,
        timelineFixture.map((event, index) => ({
          ...event,
          threadId: thread.id,
          sequence: index + 1,
          data: "{}",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
        })),
      );
      const check = (args: TimelineReadArgs) => {
        const sequences =
          args.threadId === other.id
            ? []
            : timelineFixture.flatMap((event, index) => {
                const sequence = index + 1;
                const inWindow =
                  sequence >= args.sequenceStart &&
                  (args.beforeSequence === undefined ||
                    sequence < args.beforeSequence) &&
                  !(
                    args.excludeDiagnosticEvents &&
                    event.type === "provider.env-resolved"
                  ) &&
                  !args.excludedTypes.includes(event.type);
                return inWindow ? [sequence] : [];
              });
        expect(read(db, args)).toEqual(expected(sequences, args));
      };
      const readAll = () => {
        for (const window of timelineWindows) {
          check({ ...window, threadId: thread.id });
          check({ ...window, threadId: other.id });
        }
      };
      readAll();
      const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
      const prepare = vi.spyOn(db.$client, "prepare");
      try {
        readAll();
        expect(compile).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
      } finally {
        compile.mockRestore();
        prepare.mockRestore();
      }
    } finally {
      db.$client.close();
    }
  },
);

it("keeps output limits apart in cached timeline row reads", () => {
  const db = createMigratedConnection();
  try {
    const project = ensurePersonalProject(db);
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });
    const output = "abcdefghijklmnopqrstuvwxyz".repeat(100);
    const data = JSON.stringify({ item: { aggregatedOutput: output } });
    insertEvents(
      db,
      noopNotifier,
      (
        [
          { type: "provider/warning", scope: threadScope() },
          { type: "turn/started", scope: turnScope("turn-output") },
        ] satisfies Pick<InsertEventInput, "type" | "scope">[]
      ).map((event, index) => ({
        ...event,
        threadId: thread.id,
        sequence: index + 1,
        data,
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
      })),
    );
    const reads = [
      listStoredTimelineThreadWindowEventRows,
      listStoredThreadNoticeAndInteractionRows,
      (db: DbConnection, args: ListStoredTimelineWindowEventRowsArgs) =>
        listStoredTimelineTurnEventRows(db, {
          ...args,
          turnIds: ["turn-output"],
        }),
    ];
    for (const [maxInlineOutputChars, expected] of [
      [null, output],
      [8, truncateWithMarker(output, 8)],
      [16, truncateWithMarker(output, 16)],
      [null, output],
      [8, truncateWithMarker(output, 8)],
    ] as const) {
      for (const read of reads) {
        const rows = read(db, {
          threadId: thread.id,
          sequenceStart: 1,
          maxInlineOutputChars,
        });
        expect(rows.map((row) => row.data)).toEqual([
          JSON.stringify({ item: { aggregatedOutput: expected } }),
        ]);
      }
    }
  } finally {
    db.$client.close();
  }
});
