import { expect } from "vitest";
import {
  buildThreadTimelineFromEvents,
  ThreadTimelineProjector,
  type ThreadEventWithMeta,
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

export function fullBuildRows(
  events: readonly ThreadEventWithMeta[],
  options: ThreadTimelineProjectorOptions,
) {
  return buildThreadTimelineFromEvents({
    acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events: [...events],
    options: { ...options, isLatestPage: true },
  }).rows;
}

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
      expect(() => fullBuildRows(seen, options)).toThrow(error.message);
      startOver(seen);
    }
  }
  expect(projector.rows()).toEqual(fullBuildRows(ordered, options));
  return restarts;
}
