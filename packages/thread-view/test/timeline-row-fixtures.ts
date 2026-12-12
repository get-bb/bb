import type {
  TimelineActivityIntent,
  TimelineCommandWorkRow,
  TimelineConversationRow,
  TimelineDelegationWorkRow,
  TimelineFileChangeWorkRow,
  TimelineRowBase,
  TimelineRowStatus,
  TimelineToolWorkRow,
} from "@bb/server-contract";
import type { ThreadTimelineViewRow } from "../src/timeline-view.js";

export interface WorkRowOverrides {
  createdAt?: number;
  id?: string;
  sourceSeqEnd?: number;
  sourceSeqStart?: number;
  startedAt?: number;
  status?: TimelineRowStatus;
  turnId?: string | null;
}

export function baseRow(
  id: string,
  overrides: WorkRowOverrides = {},
): TimelineRowBase {
  return {
    id,
    threadId: "thread-1",
    turnId: overrides.turnId ?? "turn-1",
    sourceSeqStart: overrides.sourceSeqStart ?? 1,
    sourceSeqEnd: overrides.sourceSeqEnd ?? 1,
    startedAt: overrides.startedAt ?? 1,
    createdAt: overrides.createdAt ?? 1,
  };
}

export function assistantRow({
  id,
  text = "",
  ...overrides
}: WorkRowOverrides & { id: string; text?: string }): TimelineConversationRow {
  return {
    ...baseRow(id, overrides),
    kind: "conversation",
    messageSeq: overrides.sourceSeqEnd ?? 1,
    role: "assistant",
    text,
    attachments: null,
    turnRequest: null,
  };
}

export function userRow({
  id,
  request,
  ...overrides
}: WorkRowOverrides & {
  id: string;
  request: "pending" | "accepted";
}): TimelineConversationRow {
  return {
    ...baseRow(id, overrides),
    kind: "conversation",
    messageSeq: overrides.sourceSeqEnd ?? 1,
    role: "user",
    text: "also check the tests",
    attachments: null,
    initiator: "user",
    senderThreadId: null,
    systemMessageKind: "unlabeled",
    systemMessageSubject: null,
    turnRequest: { isGrouped: false, kind: "steer", status: request },
    mentions: [],
  };
}

export interface CommandRowOverrides extends WorkRowOverrides {
  activityIntents?: TimelineActivityIntent[];
  callId?: string;
  command?: string;
  durationMs?: number | null;
}

export function commandRow({
  activityIntents = [],
  callId = "call-1",
  command = "pnpm test",
  durationMs = 200,
  id = "command-1",
  sourceSeqEnd = 1,
  sourceSeqStart = 1,
  status = "completed",
  ...baseOverrides
}: CommandRowOverrides = {}): TimelineCommandWorkRow {
  return {
    ...baseRow(id, { ...baseOverrides, sourceSeqEnd, sourceSeqStart }),
    kind: "work",
    workKind: "command",
    status,
    callId,
    command,
    cwd: null,
    description: null,
    source: null,
    output: "",
    exitCode: 0,
    completedAt:
      durationMs === null ? null : (baseOverrides.startedAt ?? 1) + durationMs,
    approvalStatus: null,
    activityIntents,
  };
}

export function readIntent(path: string): TimelineActivityIntent {
  return {
    type: "read",
    command: `cat ${path}`,
    name: path.split("/").pop() ?? path,
    path,
  };
}

export function listIntent(path: string | null): TimelineActivityIntent {
  return {
    type: "list_files",
    command: path ? `ls ${path}` : "ls",
    path,
  };
}

export function searchIntent(
  query: string,
  path: string | null,
): TimelineActivityIntent {
  return {
    type: "search",
    command: `rg ${query}${path ? ` ${path}` : ""}`,
    query,
    path,
  };
}

export function commandRowReadingPaths(paths: readonly string[], seq: number) {
  return commandRow({
    activityIntents: paths.map(readIntent),
    callId: `read-call-${seq}`,
    id: `read-${seq}`,
    sourceSeqEnd: seq,
    sourceSeqStart: seq,
  });
}

export function explorationIntents(
  row: ThreadTimelineViewRow,
): TimelineActivityIntent[] {
  if (row.kind !== "work" || row.workKind !== "command") return [];
  return [...row.activityIntents];
}

export interface FileChangeRowOverrides extends WorkRowOverrides {
  callId?: string;
  path?: string;
}

export function fileChangeRow({
  callId = "file-edit-1",
  id = "file-change-1",
  path = "src/app.ts",
  status = "completed",
  ...baseOverrides
}: FileChangeRowOverrides = {}): TimelineFileChangeWorkRow {
  return {
    ...baseRow(id, baseOverrides),
    kind: "work",
    workKind: "file-change",
    status,
    callId,
    change: {
      path,
      kind: "update",
      movePath: null,
      diff: "@@ -1 +1 @@\n-before\n+after",
      diffStats: {
        added: 1,
        removed: 1,
      },
    },
    stdout: null,
    stderr: null,
    approvalStatus: null,
  };
}

export interface ToolRowOverrides extends WorkRowOverrides {
  callId?: string;
  durationMs?: number | null;
  output?: string;
  presentation?: TimelineToolWorkRow["presentation"];
  toolArgs?: TimelineToolWorkRow["toolArgs"];
  toolName?: string;
}

export function toolRow({
  callId = "tool-call-1",
  durationMs = 200,
  id = "tool-1",
  output = "",
  status = "completed",
  toolArgs = { query: "select:TodoWrite" },
  toolName = "LookupTool",
  presentation,
  ...baseOverrides
}: ToolRowOverrides = {}): TimelineToolWorkRow {
  return {
    ...baseRow(id, baseOverrides),
    ...(presentation === undefined ? {} : { presentation }),
    kind: "work",
    workKind: "tool",
    status,
    callId,
    toolName,
    toolArgs,
    output,
    completedAt:
      durationMs === null ? null : (baseOverrides.startedAt ?? 1) + durationMs,
    approvalStatus: null,
  };
}

export interface DelegationRowOverrides extends WorkRowOverrides {
  callId?: string;
  childRows?: TimelineDelegationWorkRow["childRows"];
}

export function delegationRow({
  callId = "delegation-call-1",
  childRows = [],
  id = "delegation-1",
  status = "completed",
  ...baseOverrides
}: DelegationRowOverrides = {}): TimelineDelegationWorkRow {
  return {
    ...baseRow(id, baseOverrides),
    kind: "work",
    workKind: "delegation",
    status,
    callId,
    toolName: "spawnAgent",
    childRef: null,
    background: false,
    subagentType: "reviewer",
    description: "Review timeline grouping",
    output: "",
    completedAt: (baseOverrides.startedAt ?? 1) + 500,
    backgroundScript: null,
    childRows,
  };
}
