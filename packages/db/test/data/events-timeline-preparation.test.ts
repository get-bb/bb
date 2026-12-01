import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { expect, it, vi } from "vitest";
import { threadScope, turnScope } from "@bb/domain";
import type { DbConnection } from "../../src/connection.js";
import {
  findTimelineWindowBudgetFloorSequence,
  insertEvents,
  listStoredThreadNoticeAndInteractionRows,
  listStoredTimelineThreadWindowEventRows,
  listTimelineRootWindowTurnIds,
  type InsertEventInput,
  type ListStoredTimelineWindowEventRowsArgs,
} from "../../src/data/events.js";
import { ensurePersonalProject } from "../../src/data/projects.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

const fixture = [
  { type: "provider/warning", scope: threadScope() },
  { type: "turn/started", scope: turnScope("root-a") },
  { type: "provider.env-resolved", scope: threadScope() },
  { type: "provider/warning", scope: threadScope() },
  { type: "turn/started", scope: turnScope("root-b") },
  { type: "system/error", scope: threadScope() },
] satisfies Pick<InsertEventInput, "type" | "scope">[];

type ReadArgs = ListStoredTimelineWindowEventRowsArgs & { eventBudget: number };
type ReadResult = string[] | number[] | number | undefined;

const cases: {
  name: string;
  read: (db: DbConnection, args: ReadArgs) => ReadResult;
  expected: (sequences: number[], budget: number) => ReadResult;
}[] = [
  {
    name: "budget floor",
    read: (db, args) =>
      findTimelineWindowBudgetFloorSequence(db, {
        ...args,
        excludedTypes: args.excludedTypes ?? [],
      }),
    expected: (sequences, budget) => sequences.at(-budget - 1),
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
      listStoredTimelineThreadWindowEventRows(db, args).map(
        (row) => row.sequence,
      ),
    expected: (sequences) =>
      sequences.filter((sequence) => sequence !== 2 && sequence !== 5),
  },
  {
    name: "notices",
    read: (db, args) =>
      listStoredThreadNoticeAndInteractionRows(db, args).map(
        (row) => row.sequence,
      ),
    expected: (sequences) =>
      sequences.filter((sequence) => sequence === 1 || sequence === 4),
  },
];

it.each(cases)(
  "reuses compiled timeline $name queries across bindings and shapes",
  ({ name, read, expected }) => {
    const db = createMigratedConnection();
    try {
      const project = ensurePersonalProject(db);
      const makeThread = () =>
        createThread(db, noopNotifier, {
          projectId: project.id,
          providerId: "codex",
          status: "idle",
        });
      const thread = makeThread();
      const other = makeThread();
      insertEvents(
        db,
        noopNotifier,
        fixture.map((event, index) => ({
          ...event,
          threadId: thread.id,
          sequence: index + 1,
          data: "{}",
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
        })),
      );
      const variants: ReadArgs[] = [];
      for (const maxInlineOutputChars of [null, 8, 16]) {
        for (const beforeSequence of [undefined, 6]) {
          for (const excludeDiagnosticEvents of [false, true]) {
            for (const excludedTypes of [
              [],
              ["provider/warning"],
              ["system/error"],
            ] satisfies ReadArgs["excludedTypes"][]) {
              variants.push({
                threadId: thread.id,
                sequenceStart: 1,
                eventBudget: 0,
                maxInlineOutputChars,
                beforeSequence,
                excludeDiagnosticEvents,
                excludedTypes,
              });
            }
          }
        }
      }
      const check = (args: ReadArgs) => {
        const sequences =
          args.threadId === other.id
            ? []
            : fixture.flatMap((event, index) => {
                const sequence = index + 1;
                return sequence >= args.sequenceStart &&
                  (args.beforeSequence === undefined ||
                    sequence < args.beforeSequence) &&
                  (!args.excludeDiagnosticEvents ||
                    event.type !== "provider.env-resolved") &&
                  !args.excludedTypes?.includes(event.type)
                  ? [sequence]
                  : [];
              });
        expect(read(db, args)).toEqual(expected(sequences, args.eventBudget));
      };
      for (const args of variants) check(args);
      const compile = vi.spyOn(SQLiteSyncDialect.prototype, "sqlToQuery");
      const prepare = vi.spyOn(db.$client, "prepare");
      try {
        for (const args of variants) {
          check(args);
          check({ ...args, threadId: other.id });
          check({
            ...args,
            sequenceStart: 3,
            eventBudget: 1,
            beforeSequence: args.beforeSequence === undefined ? undefined : 5,
          });
        }
        console.info(
          `${name}: warm compilations=${compile.mock.calls.length}, preparations=${prepare.mock.calls.length}`,
        );
        expect({
          compilations: compile.mock.calls.length,
          preparations: prepare.mock.calls.length,
        }).toEqual({ compilations: 0, preparations: 0 });
      } finally {
        compile.mockRestore();
        prepare.mockRestore();
      }
    } finally {
      db.$client.close();
    }
  },
);

it.each([
  listStoredTimelineThreadWindowEventRows,
  listStoredThreadNoticeAndInteractionRows,
])("preserves output limits in cached %s variants", (read) => {
  const db = createMigratedConnection();
  try {
    const project = ensurePersonalProject(db);
    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      providerId: "codex",
      status: "idle",
    });
    const output = "abcdefghijklmnopqrstuvwxyz";
    insertEvents(db, noopNotifier, [
      {
        threadId: thread.id,
        sequence: 1,
        type: "provider/warning",
        scope: threadScope(),
        data: JSON.stringify({ item: { aggregatedOutput: output } }),
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
      },
    ]);
    for (const variant of [
      { maxInlineOutputChars: null, expected: output },
      {
        maxInlineOutputChars: 8,
        expected: "abcdefgh\n…[18 more characters truncated]",
      },
      {
        maxInlineOutputChars: 16,
        expected: "abcdefghijklmnop\n…[10 more characters truncated]",
      },
      { maxInlineOutputChars: null, expected: output },
      {
        maxInlineOutputChars: 8,
        expected: "abcdefgh\n…[18 more characters truncated]",
      },
    ]) {
      const rows = read(db, {
        threadId: thread.id,
        sequenceStart: 1,
        maxInlineOutputChars: variant.maxInlineOutputChars,
      });
      expect(rows.map((row) => row.data)).toEqual([
        JSON.stringify({ item: { aggregatedOutput: variant.expected } }),
      ]);
    }
  } finally {
    db.$client.close();
  }
});
