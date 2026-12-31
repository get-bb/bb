import {
  getAppSettings,
  getEnvironment,
  getLatestCompletedThreadContextClearSequence,
  type DbConnection,
} from "@bb/db";
import type { Thread } from "@bb/domain";
import {
  TIMELINE_PROJECTION_VERSION,
  type ThreadTimelineProjectorOptions,
} from "@bb/thread-view";
import type { AppDeps } from "../../types.js";
import {
  resolveThreadCompletedTurnDisplay,
  resolveThreadProviderDisplayName,
} from "./thread-timeline-windows.js";

export interface StoredTimelineProjection {
  key: string;
  options: Omit<
    ThreadTimelineProjectorOptions,
    "includeNestedRows" | "omitSettledDelegationChildRows"
  >;
  sequenceStart: number;
}

function resolveWorkspaceRoot(db: DbConnection, thread: Thread): string | null {
  return thread.environmentId === null
    ? null
    : (getEnvironment(db, thread.environmentId)?.path ?? null);
}

export function describeStoredTimelineProjection(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  thread: Thread,
): StoredTimelineProjection {
  const settings = getAppSettings(deps.db);
  const sequenceStart = settings.keepHistoryAfterContextClear
    ? 0
    : (getLatestCompletedThreadContextClearSequence(deps.db, {
        threadId: thread.id,
      }) ?? 0);
  const options = {
    completedTurnDisplay: resolveThreadCompletedTurnDisplay(
      deps,
      settings,
      thread.providerId,
    ),
    includeDiagnosticOperations: settings.showDiagnosticEvents,
    providerDisplayName: resolveThreadProviderDisplayName(
      deps,
      thread.providerId,
    ),
    summarizeShellCommands: settings.summarizeShellCommands,
    threadName: thread.title ?? thread.titleFallback ?? "",
    workspaceRoot: resolveWorkspaceRoot(deps.db, thread),
  };
  return {
    key: JSON.stringify([
      TIMELINE_PROJECTION_VERSION,
      sequenceStart,
      options.completedTurnDisplay,
      options.includeDiagnosticOperations,
      options.providerDisplayName ?? null,
      options.summarizeShellCommands,
      options.threadName,
      options.workspaceRoot,
    ]),
    options: { ...options, threadStatus: thread.status },
    sequenceStart,
  };
}
