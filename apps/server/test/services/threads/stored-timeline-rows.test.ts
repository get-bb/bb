import {
  getThread,
  listStoredTimelineWindowEventRows,
  MAX_INLINE_OUTPUT_CHARS,
  setExperiments,
  type StoredEventRow,
} from "@bb/db";
import type { Thread } from "@bb/domain";
import {
  mapTimelineRowTree,
  timelineRowChildren,
  type TimelineRow,
} from "@bb/server-contract";
import {
  buildThreadTimelineFromEvents,
  THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
} from "@bb/thread-view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FollowedTimeline } from "../../../src/services/threads/followed-timeline.js";
import { createStoredTimelines } from "../../../src/services/threads/stored-timelines.js";
import { deferSettledTimelineRow } from "../../../src/services/threads/timeline-deferred-content.js";
import { shortenTimelineRowOutput } from "../../../src/services/threads/timeline-output-shortening.js";
import {
  followedTimelineRowSource,
  showTimelineRows,
  timelineChildRows,
  type TimelineRowSource,
} from "../../../src/services/threads/timeline-row-source.js";
import type { PlacedTimelineRow } from "../../../src/services/threads/timeline-row-view.js";
import {
  readRetainedOutputPreviews,
  toThreadEventWithMeta,
  withRetainedOutputPreview,
} from "../../../src/services/threads/timeline.js";
import {
  withTestHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import {
  createRng,
  createThreadLog,
  describeRowDifference,
  INTERLEAVED_EVENT_LOG,
  MIXED_EVENT_LOG,
} from "./timeline-guard-harness.js";

const PROJECTION_OPTIONS = {
  completedTurnDisplay: "collapse",
  includeDiagnosticOperations: false,
  providerDisplayName: "Codex",
  summarizeShellCommands: true,
  workspaceRoot: null,
} as const;

function readEventRows(
  harness: TestAppHarness,
  threadId: string,
): StoredEventRow[] {
  return listStoredTimelineWindowEventRows(harness.db, {
    threadId,
    sequenceStart: 0,
    maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
    excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
    excludeDiagnosticEvents: true,
  });
}

function buildWholeTree(
  harness: TestAppHarness,
  thread: Thread,
): { liveStatus: unknown; rows: TimelineRow[] } {
  const events = readEventRows(harness, thread.id).map(toThreadEventWithMeta);
  const {
    activeBackgroundCommands,
    activeThinking,
    activeWorkflows,
    pendingSteers,
    rows,
  } = buildThreadTimelineFromEvents({
    acceptedClientRequestContext: {
      acceptedClientRequestEvents: [],
      rejectedClientRequestEvents: [],
    },
    contextWindowEvents: [],
    events,
    options: {
      ...PROJECTION_OPTIONS,
      includeNestedRows: true,
      isLatestPage: true,
      omitSettledDelegationChildRows: false,
      threadName: thread.title ?? thread.titleFallback ?? "",
      threadStatus: thread.status,
    },
  });
  const previews = readRetainedOutputPreviews(events, "available", Date.now());
  return {
    liveStatus: {
      activeBackgroundCommands,
      activeThinking,
      activeWorkflows,
      pendingSteers,
    },
    rows: rows.map((row) => previewTree(row, previews.byCallId)),
  };
}

function previewTree(
  row: TimelineRow,
  previews: Parameters<typeof withRetainedOutputPreview>[1],
): TimelineRow {
  const [previewed] = mapTimelineRowTree([row], (each) =>
    withRetainedOutputPreview(each, previews),
  );
  if (previewed === undefined) throw new Error("a row went missing");
  return previewed;
}

function appView(row: TimelineRow): TimelineRow {
  const [shown] = mapTimelineRowTree(
    [row.kind === "turn" ? { ...row, children: null } : row],
    (each) =>
      shortenTimelineRowOutput(deferSettledTimelineRow(each), {
        maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
        preview: true,
      }),
  );
  if (shown === undefined) throw new Error("a row went missing");
  return shown;
}

function expectSourceShows(
  source: TimelineRowSource,
  tree: readonly TimelineRow[],
  label: string,
): number {
  let compared = 0;
  const visit = (
    placed: readonly PlacedTimelineRow[],
    expected: readonly TimelineRow[],
    path: string,
  ) => {
    const { rows } = showTimelineRows(source, placed, Date.now());
    expect(
      describeRowDifference(rows, expected.map(appView)),
      `${label}, rows at "${path}"`,
    ).toBeNull();
    compared += rows.length;
    placed.forEach((each, index) => {
      const children = timelineRowChildren(expected[index]!) ?? [];
      expect(each.childCount).toBe(children.length);
      if (children.length > 0) {
        visit(
          timelineChildRows(source, each),
          children,
          `${path}/${each.position}`,
        );
      }
    });
  };
  visit(
    source.lastRootRows({
      beforeSequence: Number.MAX_SAFE_INTEGER,
      limit: Number.MAX_SAFE_INTEGER,
      sequenceStart: 0,
    }),
    tree,
    "",
  );
  return compared;
}

function expectSameAnswers(
  left: TimelineRowSource,
  right: TimelineRowSource,
  sequences: readonly number[],
  itemIds: readonly string[],
): void {
  const byPlace = <T extends { parentPath: string; position: number }>(
    rows: T[],
  ): T[] =>
    [...rows].sort(
      (a, b) =>
        a.parentPath.localeCompare(b.parentPath) || a.position - b.position,
    );
  expect(left.maxSequence).toBe(right.maxSequence);
  expect(left.liveStatus).toEqual(right.liveStatus);
  expect(byPlace(left.messageKeys())).toEqual(byPlace(right.messageKeys()));
  for (const itemId of itemIds) {
    expect(byPlace(left.delegationRows(itemId))).toEqual(
      byPlace(right.delegationRows(itemId)),
    );
  }
  for (const sequence of sequences) {
    expect(left.rootRowsReaching(sequence)).toEqual(
      right.rootRowsReaching(sequence),
    );
    for (const segmentLimit of [1, 3, 20]) {
      const page = { beforeSequence: sequence, segmentLimit };
      const start = left.segmentStart(page);
      expect(start).toBe(right.segmentStart(page));
      for (const limit of [2, Number.MAX_SAFE_INTEGER]) {
        const range = {
          beforeSequence: sequence,
          limit,
          sequenceStart: start ?? 0,
        };
        expect(left.lastRootRows(range)).toEqual(right.lastRootRows(range));
      }
    }
  }
}

const seeds = Array.from({ length: 12 }, (_, index) => ({
  seed: 301 + index,
  shape: {
    ...(index % 2 === 0 ? MIXED_EVENT_LOG : INTERLEAVED_EVENT_LOG),
    agentCallWeight: 1,
    largeOutputChance: 0.3,
  },
}));

describe("stored timeline rows", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(seeds)(
    "seed $seed: followed and saved rows show what a full build shows",
    async ({ seed, shape }) => {
      await withTestHarness({}, async (harness) => {
        setExperiments(harness.db, { storedTimeline: true });
        const { storedTimelines } = harness.deps;
        const rng = createRng(seed);
        const log = createThreadLog({
          harness,
          providerId: "codex",
          rng,
          shape,
        });
        const readThread = (): Thread => {
          const thread = getThread(harness.db, log.threadId);
          if (thread === null) throw new Error("the thread went missing");
          return thread;
        };
        let compared = 0;
        let savedReads = 0;
        for (let round = 0; round < 40; round += 1) {
          const roll = rng();
          if (roll < 0.08 && log.editLatestMessage()) {
            expect(log.eventCount()).toBeGreaterThan(0);
          } else if (roll < 0.16) {
            log.prune();
          } else if (roll < 0.2) {
            log.rename();
          } else if (roll < 0.26) {
            log.advanceClockPastRetention();
            log.sweepExpiredOutputs();
          } else if (roll < 0.4) {
            log.finishOpenWork();
          } else {
            const steps = 1 + Math.floor(rng() * 8);
            for (let step = 0; step < steps; step += 1) log.step();
          }
          const thread = readThread();
          const label = `seed ${seed}, round ${round}`;
          const followed = storedTimelines.read(thread);
          if (followed === null) throw new Error(`${label}: no timeline`);
          const expected = buildWholeTree(harness, thread);
          compared += expectSourceShows(followed, expected.rows, label);
          expect(followed.liveStatus, label).toEqual(expected.liveStatus);
          if (thread.status !== "idle" || rng() < 0.5) continue;

          await storedTimelines.whenIdle();
          const timeline = new FollowedTimeline({
            ...PROJECTION_OPTIONS,
            threadName: thread.title ?? thread.titleFallback ?? "",
            threadStatus: thread.status,
          });
          const eventRows = readEventRows(harness, thread.id);
          for (const row of eventRows) timeline.append([row]);
          const saved = createStoredTimelines(harness.deps).read(thread);
          if (saved === null) throw new Error(`${label}: nothing saved`);
          savedReads += 1;
          compared += expectSourceShows(saved, expected.rows, label);
          expect(saved.liveStatus, label).toEqual(expected.liveStatus);
          const lastSequence = saved.maxSequence;
          expectSameAnswers(
            saved,
            followedTimelineRowSource({
              maxSequence: lastSequence,
              sequenceStart: 0,
              outputs: saved.outputs,
              timeline,
              views: new WeakMap(),
            }),
            Array.from({ length: 6 }, () =>
              Math.ceil(rng() * (lastSequence + 1)),
            ).concat(lastSequence + 1),
            eventRows
              .flatMap(({ itemId, itemKind }) =>
                itemKind === "delegation" && itemId !== null ? [itemId] : [],
              )
              .filter(() => rng() < 0.3),
          );
        }
        expect(compared).toBeGreaterThan(500);
        expect(savedReads).toBeGreaterThan(0);
      });
    },
    60_000,
  );
});
