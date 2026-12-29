const GROUP_PRIORITY = [
  "unread-error",
  "waiting-for-input",
  "runtime",
  "row-status",
  "working-draft",
  "plan-mode",
  "workflow",
  "queued-failed",
  "unread-success",
  "background-agent",
  "background-command",
  "queued-waiting",
  "draft",
  "none",
] as const;

interface ResolvedThreadStatus {
  indicator: Exclude<(typeof GROUP_PRIORITY)[number], "row-status">;
  rowStatus: object | null;
  isWorking: boolean;
}

function groupPriority(status: ResolvedThreadStatus): number {
  return GROUP_PRIORITY.indexOf(
    status.rowStatus === null ? status.indicator : "row-status",
  );
}

export function combineThreadStatuses<Status extends ResolvedThreadStatus>(
  first: Status,
  rest: readonly Status[],
): Status {
  let shown = first;
  let isWorking = first.isWorking;
  for (const status of rest) {
    if (groupPriority(status) < groupPriority(shown)) shown = status;
    isWorking ||= status.isWorking;
  }
  return { ...shown, isWorking };
}
