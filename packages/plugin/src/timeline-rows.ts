import type { Json } from "./schema.js";
import type { RowAnchor, ConversationRow } from "./thread-events.js";
import type {
  InteractionPresentation,
  Question,
  Resolution,
} from "./interactions.js";
import type { BackgroundTask } from "./thread-work.js";

type Status = "pending" | "completed" | "error" | "interrupted";
type Deferred = { contentDeferred?: true };
type Times = { completedAt: number | null };
type Call = { callId: string; presentation?: InteractionPresentation };
type Decision = { approvalStatus: "waiting_for_approval" | "denied" | null };
type Preview = {
  output: string;
  outputPreview?: {
    experimental_fullOutputAvailability:
      | "available"
      | "detail-limit"
      | "retention-expired";
    totalChars: number;
  };
};
type Intent = { command: string } & (
  | { type: "read"; name: string; path: string | null }
  | { type: "list_files"; path: string | null }
  | { type: "search"; query: string | null; path: string | null }
  | { type: "unknown" }
);
type Step = {
  step: string;
  status?: "pending" | "active" | "completed" | "failed";
};
type TaskAgent = {
  index: number;
  label: string;
  state: "queued" | "running" | "done" | "failed" | "skipped";
  model: string;
  attempt: number;
  cached: boolean;
  lastProgressAt: number;
  phaseIndex?: number;
  phaseTitle?: string;
  agentType?: string;
  isolation?: string;
  queuedAt?: number;
  startedAt?: number;
  lastToolName?: string;
  lastToolSummary?: string;
  promptPreview?: string;
  resultPreview?: string;
  error?: string;
  tokens?: number;
  toolCalls?: number;
  durationMs?: number;
};
type Work = RowAnchor & { kind: "work"; status: Status };
export type WorkflowRow = Work &
  BackgroundTask &
  Times & {
    workKind: "workflow";
    workflowName: string | null;
    model: string | null;
    workflow: {
      agents: TaskAgent[];
      phases: { index: number; title: string; kind?: string }[];
    } | null;
    usage: { totalTokens: number; toolUses: number; durationMs: number } | null;
    summary: string | null;
    error: string | null;
    script: {
      jobId: string;
      startedAt: number | null;
      currentCall: string | null;
      lastNotice: string | null;
      outputTail: string | null;
      outputBytes: number;
      result: string | null;
    } | null;
    presentation?: InteractionPresentation;
  };
type CallRow = Work &
  Call &
  Times &
  (
    | (Decision &
        Deferred &
        Preview & {
          workKind: "command";
          command: string;
          description: string | null;
          cwd: string | null;
          source: string | null;
          exitCode: number | null;
          activityIntents: Intent[];
        })
    | (Decision &
        Deferred &
        Preview & {
          workKind: "tool";
          toolName: string;
          toolArgs: Record<string, Json> | null;
        })
    | { workKind: "web-search"; queries: string[] }
    | {
        workKind: "web-fetch";
        url: string;
        prompt: string | null;
        pattern: string | null;
      }
    | { workKind: "image-view"; path: string }
    | {
        workKind: "image-generation";
        prompt: string | null;
        path: string | null;
        error: string | null;
        transparentBackground: boolean;
      }
    | { workKind: "file-read"; path: string; cmd: string | null }
    | {
        workKind: "search";
        mode: "content" | "path" | "list";
        query: string;
        path: string | null;
        cmd: string | null;
      }
    | { workKind: "plan-steps"; steps: Step[]; explanation: string | null }
    | {
        workKind: "extension";
        extensionKind: string;
        payload: Json;
        presentation: InteractionPresentation;
      }
  );
type ChangeRow = Work &
  Call &
  Decision &
  Deferred & {
    workKind: "file-change";
    stdout: string | null;
    stderr: string | null;
    change: {
      path: string;
      kind: string | null;
      movePath: string | null;
      diff: string | null;
      diffStats: { added: number; removed: number };
    };
  };
type InteractiveRow = Work & { interactionId: string } & (
    | ({
        workKind: "approval";
        target: { itemId: string; toolName: string | null };
      } & (
        | { approvalKind: "file-edit"; lifecycle: "waiting" | "denied" }
        | {
            approvalKind: "permission-grant";
            lifecycle:
              | "pending"
              | "resolving"
              | "granted"
              | "denied"
              | "interrupted";
            grantScope: "turn" | "session" | null;
            statusReason: string | null;
          }
      ))
    | {
        workKind: "form";
        pluginId: string;
        rendererId: string;
        title: string;
        lifecycle: "pending" | "submitted" | "cancelled";
        statusReason: string | null;
        presentation: InteractionPresentation;
        payload: Json;
      }
    | {
        workKind: "question";
        lifecycle: "pending" | "resolving" | "answered" | "interrupted";
        questions: Question[];
        answers: Extract<Resolution, { kind: "user_answer" }>["answers"] | null;
        statusReason: string | null;
      }
  );
type Operation =
  | "generic"
  | "reasoning"
  | "compaction"
  | "context-clear"
  | "thread-provisioning"
  | "thread-interrupted"
  | "provider-unhandled"
  | "warning"
  | "deprecation";
type SystemRow = RowAnchor & {
  kind: "system";
  title: string;
  detail: string | null;
  status: Status | null;
} & (
    | { systemKind: "debug" | "error" | "reconnect" }
    | (Times & { systemKind: "operation" } & (
          | (Deferred & { operationKind: Operation; reasoningId?: string })
          | {
              operationKind: "parent-change";
              status: Status;
              parentChange: {
                action: "assign" | "release" | "transfer";
                previousParentThreadId: string | null;
                previousParentThreadTitle: string | null;
                nextParentThreadId: string | null;
                nextParentThreadTitle: string | null;
              };
            }
        ))
  );
interface DelegationRow extends Work, Call, Times {
  workKind: "delegation";
  toolName: string;
  childRef: string | null;
  background: boolean;
  subagentType: string | null;
  description: string | null;
  toolArgs?: Record<string, Json>;
  output: string;
  backgroundScript: {
    itemId: string;
    jobId: string;
    status: Status;
    completedAt: number | null;
  } | null;
  childRows: TimelineRow[] | null;
}
export interface TurnRow extends RowAnchor, Times {
  kind: "turn";
  turnId: string;
  status: Status;
  summaryCount: number;
  children: TimelineRow[] | null;
}
export type TimelineRow =
  | ConversationRow
  | SystemRow
  | TurnRow
  | CallRow
  | ChangeRow
  | InteractiveRow
  | DelegationRow
  | WorkflowRow;
