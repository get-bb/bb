import {
  getLatestThreadSequence,
  getThread,
  insertEvents,
  MAX_INLINE_OUTPUT_CHARS,
  setExperiments,
} from "@bb/db";
import {
  THREAD_CONTEXT_CLEAR_OPERATION,
  threadScope,
  turnScope,
  type Thread,
} from "@bb/domain";
import { prependOlderTimelineRows } from "@bb/client-core";
import type { TimelineRow } from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../src/errors.js";
import { readOlderTimelinePage } from "../../../src/services/threads/stored-timeline-pages.js";
import type { ThreadTimelinePageRequest } from "../../../src/services/threads/timeline-pagination.js";
import {
  bindTimelineCursor,
  readTimelineContentCursor,
  resolveTimelineSnapshot,
} from "../../../src/services/threads/timeline-snapshot.js";
import {
  buildThreadTimelineWithProfile,
  resolveThreadTimelineSurface,
  type BuildThreadTimelineOptions,
  type ThreadTimelineWindow,
} from "../../../src/services/threads/timeline.js";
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
  INTERLEAVED_EVENT_LOG,
  MIXED_EVENT_LOG,
} from "./timeline-guard-harness.js";

const LATEST: ThreadTimelinePageRequest = { kind: "latest", segmentLimit: 4 };

function threadOf(harness: TestAppHarness, threadId: string): Thread {
  const thread = getThread(harness.db, threadId);
  if (thread === null) throw new Error("the thread went missing");
  return thread;
}

function optionsOf(
  harness: TestAppHarness,
  threadId: string,
  page: ThreadTimelinePageRequest,
  budgets: { eventBudget: number; responseByteBudget?: number },
): BuildThreadTimelineOptions {
  return {
    ...budgets,
    compactionOfferEnabled: false,
    completedTurnDisplay: "collapse",
    deferContent: true,
    includeClearedContextHistory: false,
    includeDiagnosticOperations: false,
    includeNestedRows: false,
    maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
    maxSeq: getLatestThreadSequence(harness.db, { threadId }),
    page,
    providerDisplayName: "Codex",
    summarizeShellCommands: true,
  };
}

function olderThan(window: ThreadTimelineWindow): ThreadTimelinePageRequest {
  const { olderCursor } = window.timelinePage;
  if (olderCursor === null) throw new Error("there is no older page");
  return { beforeCursor: olderCursor, kind: "older", segmentLimit: 4 };
}

function readBoth(
  harness: TestAppHarness,
  threadId: string,
  options: BuildThreadTimelineOptions,
) {
  const thread = threadOf(harness, threadId);
  const answer = <T>(read: () => T): T | "gone" => {
    try {
      return read();
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) return "gone";
      throw error;
    }
  };
  return {
    kept: answer(() => {
      const source = harness.deps.storedTimelines.read(thread);
      if (source === null) throw new Error("no kept timeline");
      return readOlderTimelinePage(harness.db, thread, options, source);
    }),
    rebuilt: answer(() =>
      buildThreadTimelineWithProfile(harness.db, thread, options),
    ),
  };
}

function insertFileChange(
  harness: TestAppHarness,
  threadId: string,
  id: string,
  files: number,
): void {
  insertEvents(harness.db, harness.hub, [
    {
      data: JSON.stringify({
        item: {
          approvalStatus: null,
          changes: Array.from({ length: files }, (_, file) => ({
            diff: `+line ${file}\n`,
            kind: "update",
            path: `/repo/${id}-${file}.ts`,
          })),
          id,
          status: "completed",
          type: "fileChange",
        },
      }),
      itemId: id,
      itemKind: "fileChange",
      parentToolCallId: null,
      providerThreadId: "provider-1",
      scope: turnScope("turn-1"),
      sequence: getLatestThreadSequence(harness.db, { threadId }) + 1,
      threadId,
      type: "item/completed",
    },
  ]);
}

describe("older pages from kept rows", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { seed: 801, shape: MIXED_EVENT_LOG },
    { seed: 802, shape: INTERLEAVED_EVENT_LOG },
    { seed: 803, shape: MIXED_EVENT_LOG },
    { seed: 804, shape: INTERLEAVED_EVENT_LOG },
  ])(
    "seed $seed: shows the rows above the cursor, also after the thread went on",
    async ({ seed, shape }) => {
      await withTestHarness({}, async (harness) => {
        setExperiments(harness.db, { storedTimeline: true });
        const rng = createRng(seed);
        const log = createThreadLog({
          harness,
          providerId: "codex",
          rng,
          shape: { ...shape, agentCallWeight: 1 },
        });
        const outcomes = { fallback: 0, kept: 0, partial: 0 };
        for (let round = 0; round < 24; round += 1) {
          for (let step = 0; step < 12; step += 1) log.step();
          const budgets = {
            eventBudget: 24,
            responseByteBudget: rng() < 0.4 ? 2_000 : 1_000_000,
          };
          let window: ThreadTimelineWindow = buildThreadTimelineWithProfile(
            harness.db,
            threadOf(harness, log.threadId),
            optionsOf(harness, log.threadId, LATEST, budgets),
          ).response;
          let rows: TimelineRow[] = window.rows;
          const { maxSeq } = window;
          const { status } = threadOf(harness, log.threadId);
          if (rng() < 0.2) log.editLatestMessage();
          else if (rng() < 0.6) {
            for (let step = 0; step < 6; step += 1) log.step();
          }
          const { maxSeq: maxSeqNow, rows: all } = buildUncachedFullTimeline(
            harness,
            log.threadId,
            APP_SURFACE,
          );
          const isUnchanged =
            maxSeqNow === maxSeq &&
            threadOf(harness, log.threadId).status === status;
          while (window.timelinePage.olderCursor !== null) {
            const label = `round ${round}, before ${window.timelinePage.olderCursor.anchorSeq}`;
            const { anchorSeq } = window.timelinePage.olderCursor;
            const { kept, rebuilt } = readBoth(
              harness,
              log.threadId,
              optionsOf(harness, log.threadId, olderThan(window), budgets),
            );
            if (rebuilt === "gone" || kept === "gone") {
              expect([kept, rebuilt], label).toEqual(["gone", "gone"]);
              break;
            }
            window = (kept ?? rebuilt).response;
            rows = prependOlderTimelineRows({
              loadedRows: rows,
              olderRows: window.rows,
            });
            if (kept === null) {
              expect(isUnchanged, label).toBe(false);
              outcomes.fallback += 1;
              continue;
            }
            outcomes.kept += 1;
            if (
              window.timelinePage.olderCursor !== null &&
              readTimelineContentCursor(olderThan(window)) !== undefined
            ) {
              expect(isUnchanged, label).toBe(true);
              outcomes.partial += 1;
            }
            if (isUnchanged) continue;
            const start = window.timelinePage.olderCursor?.anchorSeq ?? 0;
            const above = all.filter(
              (row) =>
                row.sourceSeqStart >= start && row.sourceSeqStart < anchorSeq,
            );
            expect(describeRowDifference(window.rows, above), label).toBeNull();
            expect(
              above.every((row) => row.sourceSeqEnd <= maxSeq),
              label,
            ).toBe(true);
          }
          if (isUnchanged) {
            expect(
              describeRowDifference(rows, all),
              `round ${round}`,
            ).toBeNull();
          }
        }
        expect(outcomes.kept).toBeGreaterThan(20);
        expect(outcomes.fallback).toBeGreaterThan(0);
        expect(outcomes.partial).toBeGreaterThan(0);
      });
    },
    60_000,
  );

  it("keeps the rows of one event on one page", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = createThreadLog({
        harness,
        providerId: "codex",
        rng: createRng(805),
        shape: { ...MIXED_EVENT_LOG, turnCompleteWeight: 0 },
      });
      log.step();
      for (let index = 0; index < 9; index += 1) {
        insertFileChange(harness, log.threadId, `files-${index}`, 5);
      }
      const { maxSeq, rows: all } = buildUncachedFullTimeline(
        harness,
        log.threadId,
        APP_SURFACE,
      );
      const expected = all.filter((row) => row.sourceSeqStart < maxSeq);
      const options = optionsOf(harness, log.threadId, LATEST, {
        eventBudget: 24,
      });
      const thread = threadOf(harness, log.threadId);
      const surface = resolveThreadTimelineSurface(harness.db, thread, options);
      let cursor = bindTimelineCursor(
        { anchorId: `timeline-window:${maxSeq}`, anchorSeq: maxSeq },
        resolveTimelineSnapshot(harness.db, thread, LATEST, surface.cursorKey),
      );
      let rows: TimelineRow[] = [];
      let pages = 0;
      while (cursor !== null) {
        const { kept } = readBoth(harness, log.threadId, {
          ...options,
          page: { beforeCursor: cursor, kind: "older", segmentLimit: 4 },
        });
        if (kept === null || kept === "gone") throw new Error("no kept page");
        const { response } = kept;
        expect(response.rows.length).toBeLessThanOrEqual(12);
        rows = prependOlderTimelineRows({
          loadedRows: rows,
          olderRows: response.rows,
        });
        cursor = response.timelinePage.olderCursor;
        pages += 1;
      }
      expect(pages).toBeGreaterThan(3);
      expect(describeRowDifference(rows, expected)).toBeNull();
    });
  });

  it("asks for a reload when an edit removed the event at the cursor", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = createThreadLog({
        harness,
        providerId: "codex",
        rng: createRng(807),
        shape: MIXED_EVENT_LOG,
      });
      for (let step = 0; step < 60; step += 1) log.step();
      log.finishOpenWork();
      const budgets = { eventBudget: 1 };
      const window = buildThreadTimelineWithProfile(
        harness.db,
        threadOf(harness, log.threadId),
        optionsOf(harness, log.threadId, LATEST, budgets),
      ).response;
      expect(log.editLatestMessage()).toBe(true);
      expect(
        readBoth(
          harness,
          log.threadId,
          optionsOf(harness, log.threadId, olderThan(window), budgets),
        ),
      ).toEqual({ kept: "gone", rebuilt: "gone" });
    });
  });

  it("leaves a page from before a context clear to a rebuild", async () => {
    await withTestHarness({}, async (harness) => {
      setExperiments(harness.db, { storedTimeline: true });
      const log = createThreadLog({
        harness,
        providerId: "codex",
        rng: createRng(806),
        shape: MIXED_EVENT_LOG,
      });
      for (let step = 0; step < 80; step += 1) log.step();
      log.finishOpenWork();
      const window = buildThreadTimelineWithProfile(
        harness.db,
        threadOf(harness, log.threadId),
        optionsOf(harness, log.threadId, LATEST, { eventBudget: 24 }),
      ).response;
      insertEvents(harness.db, harness.hub, [
        {
          data: JSON.stringify({
            message: "Context cleared",
            operation: THREAD_CONTEXT_CLEAR_OPERATION,
            operationId: "clear-1",
            status: "completed",
          }),
          itemId: null,
          itemKind: null,
          parentToolCallId: null,
          scope: threadScope(),
          sequence:
            getLatestThreadSequence(harness.db, { threadId: log.threadId }) + 1,
          threadId: log.threadId,
          type: "system/operation",
        },
      ]);
      const { kept, rebuilt } = readBoth(
        harness,
        log.threadId,
        optionsOf(harness, log.threadId, olderThan(window), {
          eventBudget: 24,
        }),
      );
      expect(kept).toBeNull();
      expect(rebuilt).toMatchObject({
        response: { rows: expect.arrayContaining([expect.anything()]) },
      });
    });
  });
});
