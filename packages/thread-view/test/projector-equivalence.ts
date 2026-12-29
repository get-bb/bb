import type { TimelineRow } from "@bb/server-contract";
import { expect } from "vitest";
import {
  buildThreadTimelineFromEvents,
  ThreadTimelineProjector,
  type ThreadEventWithMeta,
  type ThreadTimelineLiveStatus,
  type ThreadTimelineProjectorOptions,
} from "../src/index.js";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";

export const projectorOptions: ThreadTimelineProjectorOptions = {
  completedTurnDisplay: "collapse",
  includeDiagnosticOperations: false,
  includeNestedRows: true,
  omitSettledDelegationChildRows: false,
  summarizeShellCommands: true,
  threadName: "",
  threadStatus: "active",
  workspaceRoot: null,
};

export function fullBuild(
  events: readonly ThreadEventWithMeta[],
  options: ThreadTimelineProjectorOptions,
): { rows: readonly TimelineRow[]; status: ThreadTimelineLiveStatus } {
  const {
    rows,
    activeThinking,
    activeWorkflows,
    activeBackgroundCommands,
    pendingSteers,
  } = buildThreadTimelineFromEvents({
    acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events: [...events],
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

const LOG_LENGTH_COMPARED_AT_EVERY_EVENT = 40;

export function expectProjectorMatchesFullBuild(
  events: readonly ThreadEventWithMeta[],
  options: ThreadTimelineProjectorOptions,
): number {
  const ordered = [...events].sort((a, b) => a.meta.seq - b.meta.seq);
  let projector = new ThreadTimelineProjector(options);
  let restarts = 0;
  const startOver = (seen: readonly ThreadEventWithMeta[]) => {
    restarts += 1;
    projector = new ThreadTimelineProjector(options);
    expect(projector.append(seen)).toBe(true);
  };
  for (const [index, event] of ordered.entries()) {
    const seen = ordered.slice(0, index + 1);
    if (!projector.append([event])) startOver(seen);
    try {
      projector.rows();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      expect(() => fullBuild(seen, options)).toThrow(error.message);
      startOver(seen);
      continue;
    }
    if (
      ordered.length <= LOG_LENGTH_COMPARED_AT_EVERY_EVENT ||
      seen.length === ordered.length
    ) {
      expect({
        rows: projector.rows(),
        status: projector.liveStatus(),
      }).toEqual(fullBuild(seen, options));
    }
  }
  return restarts;
}
