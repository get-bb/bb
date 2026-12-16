import { defineService, local } from "./contract.js";
import type { Json } from "./schema.js";
import type { ContextUsage, ConversationRow } from "./thread-events.js";
import type { TimelineRow, WorkflowRow } from "./timeline-rows.js";
export type { TimelineRow, TurnRow, WorkflowRow } from "./timeline-rows.js";

type Option = {
  id: string;
  label: string;
  description: string | null;
  category: string | null;
} & (
  | {
      type: "select";
      value: string;
      pendingValue: string | null;
      values: {
        id: string;
        label: string;
        description: string | null;
        group: string | null;
      }[];
    }
  | { type: "boolean"; value: boolean; pendingValue: boolean | null }
);
export interface HeadState {
  activePromptMode: { mode: "plan"; providerId: string; prompt: string } | null;
  contextWindowUsage: ContextUsage | null;
  extensionStates: Record<string, Json>;
  modelFallback: {
    sourceSeq: number;
    detectedAt: number;
    originalModel: string;
    fallbackModel: string;
    reason: "refusal" | "provider";
    message: string;
  } | null;
  pendingTodos: {
    sourceSeq: number;
    updatedAt: number;
    items: {
      id: string;
      text: string;
      status: "pending" | "in_progress" | "completed";
    }[];
  } | null;
  providerCommands:
    | {
        name: string;
        source: "skill" | "command";
        origin: "builtin" | "project" | "user";
        description: string | null;
        argumentHint: string | null;
        submitOnSelect: boolean;
      }[]
    | null;
  sessionOptions: Option[] | null;
}
export interface Cursor {
  anchorSeq: number;
  anchorId: string;
}
interface Metadata {
  returnedSegmentCount: number;
  olderCursor: Cursor | null;
  historySnapshot: string;
  olderRowsSourceSeqEnd: number | null;
}
interface WindowFields extends Omit<HeadState, "contextWindowUsage"> {
  contextBoundarySeq: number | null;
  completedTurnDisplay: "collapse" | "flat";
  activeThinking: {
    id: string;
    text: string;
    startedAt: number;
    updatedAt: number;
  } | null;
  activeWorkflows: WorkflowRow[];
  activeBackgroundCommands: WorkflowRow[];
  pendingSteers: Extract<ConversationRow, { role: "user" }>[];
}
interface Version {
  maxSeq: number;
  tag: string;
}
export interface TimelinePage extends Version, WindowFields {
  rows: TimelineRow[];
  contextWindowUsage?: ContextUsage;
  timelinePage: Metadata & { olderRowUpdates?: TimelineRow[] };
}
type Path = (string | number)[];
type Patch =
  | ["append", Path, string]
  | ["set", Path, unknown]
  | ["delete", Path];
export interface TimelineDelta extends Version {
  delta: {
    afterTag: string;
    upsertRows: TimelineRow[];
    patchRows?: { id: string; ops: Patch[] }[];
    rowOrder?: (string | [number, number])[];
    fields: Partial<WindowFields> & {
      contextWindowUsage?: ContextUsage | null;
      timelinePage?: Partial<Metadata> & {
        olderRowUpdates?: TimelineRow[] | null;
      };
    };
  };
}
export interface TimelineQuery {
  before?: Cursor;
  includeNestedRows?: boolean;
  segmentLimit?: number;
  deferContent?: boolean;
}
export interface DetailQuery {
  turnId: string;
  sourceSeqStart: number;
  sourceSeqEnd: number;
  beforeCursor?: string;
  deferContent?: boolean;
  itemId?: string;
}
export interface TurnDetails {
  rows: TimelineRow[];
  olderCursor?: string | null;
  historySnapshot?: string;
}
export const ThreadHead = defineService("threads/head", {
  current:
    local<(threadId: string, signal?: AbortSignal) => Promise<HeadState>>(),
});
export const ThreadTimeline = defineService("threads/timeline", {
  page: local<
    (
      threadId: string,
      input?: TimelineQuery,
      signal?: AbortSignal,
    ) => Promise<TimelinePage>
  >(),
  changes:
    local<
      (
        threadId: string,
        afterTag: string,
        input?: TimelineQuery,
        signal?: AbortSignal,
      ) => Promise<TimelinePage | TimelineDelta>
    >(),
  details:
    local<
      (
        threadId: string,
        input: DetailQuery,
        signal?: AbortSignal,
      ) => Promise<TurnDetails>
    >(),
});
