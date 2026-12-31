import {
  getAppSettings,
  getLatestThreadSequence,
  MAX_INLINE_OUTPUT_CHARS,
} from "@bb/db";
import type { Thread } from "@bb/domain";
import type { AppDeps } from "../../types.js";
import {
  resolveThreadCompletedTurnDisplay,
  resolveThreadProviderDisplayName,
} from "./thread-timeline-windows.js";
import {
  showTimelineRows,
  type TimelineRowSource,
} from "./timeline-row-source.js";
import { buildLatestTimelineRows } from "./timeline.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function firstDifferentPath(
  left: unknown,
  right: unknown,
  path: string,
): string | null {
  if (Object.is(left, right)) return null;
  if (
    !isRecord(left) ||
    !isRecord(right) ||
    Array.isArray(left) !== Array.isArray(right)
  ) {
    return path;
  }
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const difference = firstDifferentPath(
      left[key],
      right[key],
      `${path}.${key}`,
    );
    if (difference !== null) return difference;
  }
  return null;
}

export function findStoredTimelineDifference(
  deps: Pick<AppDeps, "config" | "db" | "providerRegistry">,
  thread: Thread,
  source: TimelineRowSource,
): string | null {
  const settings = getAppSettings(deps.db);
  const maxSeq = getLatestThreadSequence(deps.db, { threadId: thread.id });
  const built = buildLatestTimelineRows(deps.db, thread, {
    compactionOfferEnabled: false,
    completedTurnDisplay: resolveThreadCompletedTurnDisplay(
      deps,
      settings,
      thread.providerId,
    ),
    deferContent: true,
    eventBudget: deps.config.featureFlags.timelineWindowEventBudget,
    includeClearedContextHistory: settings.keepHistoryAfterContextClear,
    includeDiagnosticOperations: settings.showDiagnosticEvents,
    includeNestedRows: false,
    maxInlineOutputChars: MAX_INLINE_OUTPUT_CHARS,
    maxSeq,
    providerDisplayName: resolveThreadProviderDisplayName(
      deps,
      thread.providerId,
    ),
    summarizeShellCommands: settings.summarizeShellCommands,
  });
  const { rows } = showTimelineRows(
    source,
    source.lastRootRows({
      beforeSequence: maxSeq + 1,
      limit: built.rows.length + 1,
      sequenceStart: built.sequenceStart,
    }),
    Date.now(),
  );
  const {
    activeBackgroundCommands,
    activeThinking,
    activeWorkflows,
    pendingSteers,
  } = built.response;
  return (
    firstDifferentPath(rows, built.rows, "rows") ??
    firstDifferentPath(
      source.liveStatus,
      {
        activeBackgroundCommands,
        activeThinking,
        activeWorkflows,
        pendingSteers,
      },
      "liveStatus",
    )
  );
}
