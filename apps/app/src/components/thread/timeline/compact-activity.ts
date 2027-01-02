import type { ActiveThinking } from "@bb/domain";
import {
  timelineRowChildren,
  withTimelineRowChildren,
  type TimelineRow,
  type TimelineTurnRow,
} from "@bb/server-contract";
import {
  buildTimelineRowTitle,
  durationToCompactString,
  parseSentThreadMessage,
  type ThreadTimelineViewRow,
  type TimelineTitle,
  type TimelineViewTurnRow,
} from "@bb/thread-view";

function canFoldActivity(row: TimelineRow, reveal: Set<string>): boolean {
  if (row.kind === "conversation") return false;
  for (const child of timelineRowChildren(row) ?? []) {
    if (child.kind !== "conversation" && !canFoldActivity(child, reveal)) {
      reveal.add(row.id);
    }
  }
  return !reveal.has(row.id) && isRoutineActivity(row);
}

function isRoutineActivity(
  row: Exclude<TimelineRow, { kind: "conversation" }>,
) {
  if (row.status === "error" || row.status === "interrupted") return false;
  if (row.kind === "system") {
    return row.systemKind === "operation" && row.operationKind === "reasoning";
  }
  if (row.kind === "turn") return true;
  if ("approvalStatus" in row && row.approvalStatus !== null) return false;
  if ("presentation" in row && row.presentation?.badge?.tone === "destructive")
    return false;
  switch (row.workKind) {
    case "approval":
    case "form":
    case "question":
      return false;
    case "command":
      return (
        (row.exitCode === null || row.exitCode === 0) &&
        parseSentThreadMessage(row) === null
      );
    case "image-generation":
      return row.error === null;
    case "workflow":
      return (
        !row.stoppable && row.taskStatus === "completed" && row.error === null
      );
    case "delegation":
      return (
        !(row.background && row.status === "pending") &&
        (row.backgroundScript === null ||
          row.backgroundScript.status === "completed")
      );
    default:
      return true;
  }
}

function staysInConversation(
  row: Exclude<TimelineRow, { kind: "conversation" }>,
) {
  if (row.kind !== "work") return !isRoutineActivity(row);
  if ("approvalStatus" in row && row.approvalStatus === "waiting_for_approval")
    return true;
  return (
    row.workKind === "approval" ||
    row.workKind === "form" ||
    row.workKind === "question"
  );
}

function isForAgent(row: TimelineRow) {
  return (
    row.kind === "conversation" &&
    row.role === "user" &&
    (row.initiator === "agent" ||
      (row.initiator === "system" && row.systemMessageKind !== "unlabeled"))
  );
}

export function hiddenTimeline(rows: TimelineRow[]) {
  const reveal = new Set<string>();
  function visible(items: TimelineRow[], nested: boolean) {
    const result: TimelineRow[] = [];
    for (const row of items) {
      if (row.kind === "conversation") {
        if (!nested && !isForAgent(row)) result.push(row);
        continue;
      }
      const children = timelineRowChildren(row);
      if (row.kind === "turn" && isRoutineActivity(row) && children) {
        result.push(...visible(children, nested));
        continue;
      }
      const kept = children && visible(children, nested || row.kind === "work");
      if (kept?.length) reveal.add(row.id);
      else if (row.kind !== "turn" && !staysInConversation(row)) continue;
      result.push(kept ? withTimelineRowChildren(row, kept) : row);
    }
    return result;
  }
  return { rows: visible(rows, false), reveal };
}

function endTime(row: TimelineRow) {
  if (
    row.kind === "work" &&
    row.workKind === "delegation" &&
    row.backgroundScript?.completedAt != null
  ) {
    return row.backgroundScript.completedAt;
  }
  return ("completedAt" in row ? row.completedAt : null) ?? row.createdAt;
}

interface CompactTimelineInput {
  rows: TimelineRow[];
  threadId: string;
  activeThinking: ActiveThinking | null;
  working: boolean;
}

export function compactTimeline({
  rows,
  threadId,
  activeThinking,
  working,
}: CompactTimelineInput) {
  const result: TimelineRow[] = [];
  const reveal = new Set<string>();
  let run: (TimelineTurnRow & { children: TimelineRow[] }) | undefined;
  let pending: TimelineTurnRow | undefined;
  function append(row: TimelineRow) {
    if (!canFoldActivity(row, reveal) || row.kind === "turn") {
      if (row.kind !== "conversation") pending = undefined;
      run = undefined;
      result.push(row);
      return;
    }
    const first = run?.children[0];
    if (
      !run ||
      first?.turnId !== row.turnId ||
      first.threadId !== row.threadId
    ) {
      const id = "activity:" + row.id;
      run = {
        kind: "turn",
        id,
        threadId: row.threadId,
        turnId: row.turnId ?? id,
        startedAt: row.startedAt,
        createdAt: row.createdAt,
        sourceSeqStart: row.sourceSeqStart,
        sourceSeqEnd: row.sourceSeqEnd,
        completedAt: null,
        status: "completed",
        summaryCount: 0,
        children: [],
      };
      result.push(run);
    }
    if (row.kind === "work" && row.status === "pending") pending = run;
    run.children.push(row);
    run.summaryCount++;
    run.startedAt = Math.min(run.startedAt, row.startedAt);
    run.createdAt = Math.max(run.createdAt, row.createdAt);
    run.sourceSeqStart = Math.min(run.sourceSeqStart, row.sourceSeqStart);
    run.sourceSeqEnd = Math.max(run.sourceSeqEnd, row.sourceSeqEnd);
    run.completedAt = Math.max(run.completedAt ?? run.startedAt, endTime(row));
  }

  for (const row of rows) append(row);
  if (working && activeThinking?.text.trim()) {
    const last = rows.at(-1);
    if (last?.id !== activeThinking.id) {
      append({
        kind: "system",
        systemKind: "operation",
        operationKind: "reasoning",
        id: activeThinking.id,
        reasoningId: activeThinking.id,
        threadId,
        turnId: last?.turnId ?? null,
        sourceSeqStart: last?.sourceSeqEnd ?? 0,
        sourceSeqEnd: last?.sourceSeqEnd ?? 0,
        startedAt: activeThinking.startedAt,
        createdAt: activeThinking.updatedAt,
        completedAt: null,
        status: "pending",
        title: "Thinking…",
        detail: activeThinking.text,
      });
    }
  }
  const active = run ?? pending;
  if (working && active) {
    active.status = "pending";
    active.completedAt = null;
  }
  return {
    rows: result,
    reveal,
    showsWorking: working && active !== undefined,
  };
}

function describedScript(row: TimelineRow) {
  if (
    row.kind !== "work" ||
    (row.workKind !== "tool" && row.workKind !== "delegation") ||
    row.toolName !== "codemode" ||
    typeof row.toolArgs?.description !== "string" ||
    !row.toolArgs.description.trim()
  )
    return null;
  return row.presentation?.label.pending ?? null;
}

export function currentAction(rows: readonly TimelineRow[]): string | null {
  let latest: string | null = null;
  const queue = [...rows];
  for (let row = queue.pop(); row; row = queue.pop()) {
    if (row.kind === "conversation") {
      if (row.role === "user") break;
      continue;
    }
    if (row.kind === "turn") {
      queue.push(...(row.children ?? []));
      continue;
    }
    const action = describedScript(row);
    if (action !== null && row.status === "pending") return action;
    latest ??= action;
  }
  return latest;
}

function currentActivity(row: ThreadTimelineViewRow | undefined): string {
  if (!row || row.kind === "conversation" || row.status !== "pending")
    return "Working…";
  if (row.kind === "system") return "Thinking…";
  if (row.kind === "work") {
    switch (row.workKind) {
      case "web-search":
      case "web-fetch":
        return "Researching…";
      case "file-read":
        return "Reading files…";
      case "search":
        return "Searching…";
      case "file-change":
        return "Editing files…";
      case "command":
        return "Running a command…";
      case "delegation":
        return currentActivity(row.childRows?.at(-1));
    }
  }
  return "Working…";
}

function toolCall(child: ThreadTimelineViewRow) {
  return child.kind === "work" &&
    (child.workKind === "tool" ||
      (child.workKind === "delegation" && child.toolArgs !== undefined))
    ? child
    : undefined;
}

function isPresentedScript(child: ThreadTimelineViewRow) {
  const call = toolCall(child);
  return call?.toolName === "codemode" && call.presentation !== undefined;
}

export function compactActivityBody(row: TimelineViewTurnRow) {
  const only = row.children?.length === 1 ? row.children[0] : undefined;
  return only && isPresentedScript(only) ? only : row;
}

function latestWork(row: TimelineViewTurnRow) {
  if (!row.children) return undefined;
  let last;
  for (let i = row.children.length - 1; i >= 0; i--) {
    const child = row.children[i];
    if (child?.kind !== "work") continue;
    if (child.status === row.status) return child;
    last ??= child;
  }
  return last;
}

export function compactActivityTitle(row: TimelineViewTurnRow): TimelineTitle {
  const active = row.status === "pending";
  const work = latestWork(row);
  if (
    work &&
    work.status === row.status &&
    (active || row.status === "completed") &&
    isPresentedScript(work)
  ) {
    return buildTimelineRowTitle(work, {
      summaryStyle: "bundle",
      workStyle: "default",
    });
  }
  const elapsed = (row.completedAt ?? row.startedAt) - row.startedAt;
  let label =
    elapsed >= 1000
      ? "Worked for " + durationToCompactString(elapsed)
      : "Worked";
  if (active) {
    const presented = work && toolCall(work)?.presentation?.label;
    label =
      (work?.status === "pending"
        ? presented?.pending
        : presented?.completed) ?? currentActivity(row.children?.at(-1));
  }
  if (row.status === "interrupted") label = "Interrupted";
  if (row.status === "error") label = "Work failed";
  return {
    plain: label,
    tone: "default",
    segments: [{ text: label, em: false, shimmer: active, truncate: true }],
    decorations: active
      ? [
          {
            kind: "duration",
            startedAt: row.startedAt,
            completedAt: null,
            em: false,
          },
        ]
      : [],
    action: null,
  };
}
