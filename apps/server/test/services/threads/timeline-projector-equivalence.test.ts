import {
  listStoredTimelineWindowEventRows,
  MAX_INLINE_OUTPUT_CHARS,
} from "@bb/db";
import {
  buildThreadTimelineFromEvents,
  THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
  ThreadTimelineProjector,
  type ThreadEventWithMeta,
  type ThreadTimelineLiveStatus,
  type ThreadTimelineProjectorOptions,
} from "@bb/thread-view";
import type { TimelineRow } from "@bb/server-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toThreadEventWithMeta } from "../../../src/services/threads/timeline.js";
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
  pick,
} from "./timeline-guard-harness.js";

const BASE_OPTIONS: ThreadTimelineProjectorOptions = {
  completedTurnDisplay: "collapse",
  includeDiagnosticOperations: false,
  includeNestedRows: false,
  omitSettledDelegationChildRows: true,
  providerDisplayName: "Codex",
  summarizeShellCommands: true,
  threadName: "Thread",
  threadStatus: "active",
  workspaceRoot: null,
};
const SURFACES: readonly ThreadTimelineProjectorOptions[] = [
  BASE_OPTIONS,
  {
    ...BASE_OPTIONS,
    includeNestedRows: true,
    omitSettledDelegationChildRows: false,
  },
  {
    ...BASE_OPTIONS,
    completedTurnDisplay: "flat",
    includeNestedRows: true,
    omitSettledDelegationChildRows: false,
  },
];
const THREAD_STATUSES = [
  "active",
  "active",
  "idle",
  "error",
  "stopping",
] as const;

function readEvents(
  harness: TestAppHarness,
  threadId: string,
  sequenceStart: number,
): ThreadEventWithMeta[] {
  return listStoredTimelineWindowEventRows(harness.db, {
    threadId,
    sequenceStart,
    maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
    excludedTypes: THREAD_TIMELINE_EXCLUDED_EVENT_TYPES,
    excludeDiagnosticEvents: true,
  }).map(toThreadEventWithMeta);
}

function fullBuild(
  events: ThreadEventWithMeta[],
  options: ThreadTimelineProjectorOptions,
): { rows: readonly TimelineRow[]; status: ThreadTimelineLiveStatus } {
  const {
    rows,
    activeThinking,
    activeWorkflows,
    activeBackgroundCommands,
    pendingSteers,
  } = buildThreadTimelineFromEvents({
    acceptedClientRequestContext: {
      acceptedClientRequestEvents: [],
      rejectedClientRequestEvents: [],
    },
    contextWindowEvents: [],
    events,
    options: { ...options, isLatestPage: true },
  });
  return {
    rows,
    status: {
      activeThinking,
      activeWorkflows,
      activeBackgroundCommands,
      pendingSteers,
    },
  };
}

const seeds = Array.from({ length: 24 }, (_, index) => ({
  seed: 101 + index,
  shape: index % 2 === 0 ? MIXED_EVENT_LOG : INTERLEAVED_EVENT_LOG,
}));

describe("timeline projector", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(seeds)(
    "seed $seed: rows kept up to date equal the rows of a full build",
    async ({ seed, shape }) => {
      await withTestHarness({}, async (harness) => {
        const rng = createRng(seed);
        const log = createThreadLog({
          harness,
          providerId: "codex",
          rng,
          shape,
        });
        const operations: string[] = [];
        let status: ThreadTimelineProjectorOptions["threadStatus"] = "active";
        let held = SURFACES.map((options) => ({
          options,
          projector: new ThreadTimelineProjector(options),
        }));
        let lastSequence = 0;

        for (let round = 0; round < 90; round += 1) {
          const roll = rng();
          if (roll < 0.05 && log.editLatestMessage()) {
            operations.push("edit");
            held = held.map(({ options }) => ({
              options,
              projector: new ThreadTimelineProjector(options),
            }));
            lastSequence = 0;
          } else if (roll < 0.12) {
            operations.push(`prune ${log.prune()}`);
          } else if (roll < 0.22) {
            status = pick(rng, THREAD_STATUSES);
            operations.push(status);
          } else {
            const steps = 1 + Math.floor(rng() * 5);
            for (let step = 0; step < steps; step += 1) log.step();
            operations.push(`append ${steps}`);
          }

          const added = readEvents(harness, log.threadId, lastSequence + 1);
          lastSequence = added.at(-1)?.meta.seq ?? lastSequence;
          const events = readEvents(harness, log.threadId, 0);
          for (const { options, projector } of held) {
            projector.setThreadStatus(status);
            expect(projector.append(added)).toBe(true);
            const expected = fullBuild(events, {
              ...options,
              threadStatus: status,
            });
            const label = `seed ${seed}, ${options.completedTurnDisplay}, after: ${operations.slice(-12).join(" → ")}`;
            expect(
              describeRowDifference(projector.rows(), expected.rows),
              label,
            ).toBeNull();
            expect(projector.liveStatus(), label).toEqual(expected.status);
          }
        }
      });
    },
    60_000,
  );
});
