import { getThread, setExperiments, type DbConnection } from "@bb/db";
import type { Thread } from "@bb/domain";
import {
  timelineRowChildren,
  timelineTurnSummaryDetailsResponseSchema,
  type TimelineRow,
  type TimelineTurnSummaryDetailsResponse,
} from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../src/errors.js";
import { readKeptTurnDetails } from "../../../src/services/threads/stored-timeline-turn-details.js";
import { createStoredTimelines } from "../../../src/services/threads/stored-timelines.js";
import {
  buildTimelineTurnSummaryDetails,
  type TimelineTurnDetailsSelection,
} from "../../../src/services/threads/timeline.js";
import { withTestHarness } from "../../helpers/test-app.js";
import {
  buildUncachedFullTimeline,
  createRng,
  createThreadLog,
  describeRowDifference,
  INTERLEAVED_EVENT_LOG,
  MIXED_EVENT_LOG,
} from "./timeline-guard-harness.js";

const WHOLE_TREE = {
  deferContent: false,
  includeNestedRows: true,
  segmentLimit: null,
};

function detailsOf(
  rows: readonly TimelineRow[],
): TimelineTurnDetailsSelection[] {
  return rows.flatMap((row) => {
    if (row.kind !== "turn" || row.turnId === null) return [];
    const turn = {
      sourceSeqEnd: row.sourceSeqEnd,
      sourceSeqStart: row.sourceSeqStart,
      turnId: row.turnId,
    };
    return [
      { ...turn, itemId: null },
      ...(timelineRowChildren(row) ?? []).flatMap((child) =>
        child.kind === "work" && child.workKind === "delegation"
          ? [{ ...turn, itemId: child.callId }]
          : [],
      ),
    ];
  });
}

function rebuild(
  db: DbConnection,
  thread: Thread,
  selection: TimelineTurnDetailsSelection,
): TimelineTurnSummaryDetailsResponse | null {
  try {
    return buildTimelineTurnSummaryDetails(db, thread, {
      ...selection,
      completedTurnDisplay: "collapse",
      deferContent: true,
      includeDiagnosticOperations: false,
      providerDisplayName: "Codex",
      summarizeShellCommands: true,
    });
  } catch (error) {
    if (error instanceof ApiError) return null;
    throw error;
  }
}

describe("turn details from kept rows", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { seed: 701, shape: MIXED_EVENT_LOG },
    { seed: 702, shape: INTERLEAVED_EVENT_LOG },
    { seed: 703, shape: MIXED_EVENT_LOG },
    { seed: 704, shape: INTERLEAVED_EVENT_LOG },
  ])(
    "seed $seed: shows the rows folded into a turn, and a finished subagent",
    async ({ seed, shape }) => {
      await withTestHarness({}, async (harness) => {
        setExperiments(harness.db, { storedTimeline: true });
        const { db, storedTimelines } = harness.deps;
        const rng = createRng(seed);
        const log = createThreadLog({
          harness,
          providerId: "codex",
          rng,
          shape: { ...shape, agentCallWeight: 2, largeOutputChance: 0.3 },
        });
        let turns = 0;
        let subagents = 0;
        let splitTurns = 0;
        for (let round = 0; round < 12; round += 1) {
          for (let step = 0; step < 25; step += 1) log.step();
          if (rng() < 0.5) log.finishOpenWork();
          if (rng() < 0.3) log.prune();
          const thread = getThread(db, log.threadId);
          if (thread === null) throw new Error("the thread went missing");
          const followed = storedTimelines.read(thread);
          await storedTimelines.whenIdle();
          const saved = createStoredTimelines(harness.deps).read(thread);
          const source = rng() < 0.5 ? followed : saved;
          if (source === null) throw new Error("no kept timeline");
          const { rows } = buildUncachedFullTimeline(
            harness,
            thread.id,
            WHOLE_TREE,
          );
          const shownIds = new Set(
            rows
              .flatMap((row) => [row, ...(timelineRowChildren(row) ?? [])])
              .map(({ id }) => id),
          );
          for (const selection of detailsOf(rows)) {
            const kept = readKeptTurnDetails(db, thread, selection, source);
            if (kept === null) continue;
            const label = `round ${round}, ${JSON.stringify(selection)}`;
            const fold = rows.find(
              (row) =>
                row.kind === "turn" &&
                row.turnId === selection.turnId &&
                row.sourceSeqStart === selection.sourceSeqStart,
            );
            if (fold === undefined) throw new Error("the fold went missing");
            const rebuilt = rebuild(db, thread, selection);
            if (rebuilt === null) {
              expect(shape).toBe(INTERLEAVED_EVENT_LOG);
              continue;
            }
            expect(rebuilt.olderCursor).toBeNull();
            const inFold = new Set(
              timelineRowChildren(fold)?.map(({ id }) => id),
            );
            const expected =
              selection.itemId === null
                ? rebuilt.rows.filter(({ id }) => inFold.has(id))
                : rebuilt.rows;
            expect(expected).not.toHaveLength(0);
            expect(
              describeRowDifference(kept.rows, expected),
              label,
            ).toBeNull();
            if (rebuilt.rows.length > expected.length) splitTurns += 1;
            for (const { id } of rebuilt.rows) {
              if (expected.some((row) => row.id === id)) continue;
              expect(shownIds.has(id), `${label}, ${id}`).toBe(true);
            }
            if (selection.itemId === null) turns += 1;
            else subagents += 1;
          }
        }
        expect(turns).toBeGreaterThan(20);
        expect(subagents).toBeGreaterThan(20);
        expect(splitTurns).toBeGreaterThan(0);
      });
    },
    60_000,
  );

  it("pages through a long turn over the route, also after its events are gone", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = createThreadLog({
        harness,
        providerId: "codex",
        rng: createRng(705),
        shape: {
          ...MIXED_EVENT_LOG,
          commandWeight: 200,
          steerWeight: 0,
          turnCompleteWeight: 0,
        },
      });
      for (let step = 0; step < 450; step += 1) log.step();
      log.finishOpenWork();
      const { rows } = buildUncachedFullTimeline(
        harness,
        log.threadId,
        WHOLE_TREE,
      );
      const [fold] = detailsOf(rows);
      if (fold === undefined) throw new Error("no finished turn");
      const getPage = async (
        beforeCursor?: string,
      ): Promise<TimelineTurnSummaryDetailsResponse> => {
        const query = new URLSearchParams({
          deferContent: "true",
          sourceSeqEnd: String(fold.sourceSeqEnd),
          sourceSeqStart: String(fold.sourceSeqStart),
          turnId: fold.turnId,
          ...(beforeCursor === undefined ? {} : { beforeCursor }),
        });
        const response = await harness.app.request(
          `/api/v1/threads/${log.threadId}/timeline/turn-summary-details?${query}`,
        );
        expect(response.status).toBe(200);
        return timelineTurnSummaryDetailsResponseSchema.parse(
          await response.json(),
        );
      };
      const thread = getThread(harness.db, log.threadId);
      if (thread === null) throw new Error("the thread went missing");
      harness.deps.storedTimelines.read(thread);
      await harness.deps.storedTimelines.whenIdle();
      harness.db.$client
        .prepare("DELETE FROM events WHERE thread_id = ? AND sequence < ?")
        .run(log.threadId, fold.sourceSeqEnd);
      const pages = [await getPage()];
      while (pages[0]!.olderCursor !== null) {
        pages.unshift(await getPage(pages[0]!.olderCursor));
      }
      expect(pages.length).toBeGreaterThan(1);
      const children = rows
        .filter(({ kind, turnId }) => kind === "turn" && turnId === fold.turnId)
        .flatMap((row) => timelineRowChildren(row) ?? []);
      expect(pages.flatMap((page) => page.rows).map(({ id }) => id)).toEqual(
        children.map(({ id }) => id),
      );
    });
  });
});
