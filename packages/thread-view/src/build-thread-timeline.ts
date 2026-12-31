import { TURN_REQUEST_RETURNED_TO_QUEUE_REASON } from "@bb/domain";
import type {
  ProviderCommand,
  ThreadContextWindowUsage,
  ThreadTimelineSessionOption,
  TimelineActivityIntent,
  TimelineConversationAttachments,
  TimelineFileChange,
  TimelineParentChange,
  TimelineRow,
  TimelineRowBase,
  TimelineRowStatus,
  TimelineSourceRow,
  TimelineSystemOperationKind,
  TimelineSystemRow,
  TimelineUserConversationRow,
  TimelineWorkflowWorkRow,
} from "@bb/server-contract";
import {
  isBackgroundAgentTaskType,
  isBackgroundScriptTaskType,
  type ActiveThinking,
  type CompletedTurnDisplay,
  type JsonValue,
  type Thread,
  type ThreadEventItemPresentation,
  type ThreadTimelineActivePromptMode,
  type ThreadTimelineModelFallback,
  type ThreadTimelinePendingTodos,
} from "@bb/domain";
import {
  getFileChangeDiffStats,
  readTerminalOutputLines,
} from "@bb/text-utils";
import type {
  BuildEventProjectionMessagesOptions,
  EventProjectionFileEditChange,
  EventProjectionMessage,
  EventProjection,
  EventProjectionProvisioningTranscriptEntry,
  EventProjectionToolParsedIntent,
  EventProjectionUserMessage,
} from "./event-projection-types.js";
import { assertNever } from "./assert-never.js";
import {
  durationToCompactString,
  getMessageStartedAt,
} from "./format-helpers.js";
import { getEventProjectionMessageScopeTurnId } from "./message-scope.js";
import {
  buildEventProjection,
  finishEventProjectionFold,
  startEventProjectionFold,
  type EventProjectionFold,
  buildEventProjectionEntries,
  type ThreadEventWithMeta,
} from "./build-event-projection.js";
import {
  buildAcceptedClientRequestById,
  buildRejectedClientRequestById,
  type AcceptedClientRequestContext,
} from "./accepted-client-request-context.js";
import {
  isSteerRequest,
  parsePendingSteersFromClientRequest,
  parseRejectedUsersFromClientRequest,
} from "./user-message-parsing.js";
import { getOrderedThreadEvents } from "./group-event-projection-turns.js";
import { planTimelineRows, type TimelineRowPlan } from "./timeline-row-plan.js";
import { extractThreadContextWindowUsage } from "./thread-context-window-usage.js";
import {
  extractThreadTimelineActivePromptMode,
  type PlanCommand,
} from "./active-prompt-mode-extraction.js";
import {
  extractThreadExtensionStates,
  extractThreadProviderCommands,
  extractThreadSessionOptions,
} from "./provider-state-extraction.js";
import { extractThreadTimelineModelFallback } from "./model-fallback-extraction.js";
import { extractThreadTimelinePendingTodos } from "./todo-snapshot-extraction.js";
import { buildTimelineErrorDisplay } from "./error-display.js";

interface ThreadTimelineFromEventsBaseOptions {
  completedTurnDisplay: CompletedTurnDisplay;
  includeDiagnosticOperations: boolean;
  isLatestPage: boolean;
  providerId?: string;
  providerDisplayName?: string;
  planCommand?: PlanCommand | null;
  extensionStateKinds?: readonly string[];
  summarizeShellCommands: boolean;
  threadStatus: Thread["status"];
  threadName: string;
  workspaceRoot: string | null;
}

export interface ThreadTimelineFromEventsOptions extends ThreadTimelineFromEventsBaseOptions {
  includeNestedRows: boolean;
  omitSettledDelegationChildRows: boolean;
}

interface BuildThreadTimelineFromEventsArgs {
  acceptedClientRequestContext: AcceptedClientRequestContext;
  contextWindowEvents: ThreadEventWithMeta[];
  events: ThreadEventWithMeta[];
  fold?: EventProjectionFold;
  options: ThreadTimelineFromEventsOptions;
}

type ThreadTimelineProjectionOptions = Parameters<
  typeof buildEventProjection
>[1];

function threadTimelineProjectionOptions(
  acceptedClientRequestContext: AcceptedClientRequestContext,
  options: ThreadTimelineFromEventsOptions,
): ThreadTimelineProjectionOptions {
  return {
    acceptedClientRequestContext,
    includeDiagnosticOperations: options.includeDiagnosticOperations,
    providerDisplayName: options.providerDisplayName,
    threadStatus: options.threadStatus,
    threadName: options.threadName,
    turnMessageDetail: "full",
  };
}

export function startThreadTimelineProjectionFold(
  args: Pick<
    BuildThreadTimelineFromEventsArgs,
    "acceptedClientRequestContext" | "events" | "options"
  >,
): EventProjectionFold {
  return startEventProjectionFold(
    args.events,
    threadTimelineProjectionOptions(
      args.acceptedClientRequestContext,
      args.options,
    ),
  );
}

export interface ThreadTimelineLiveStatus {
  activeThinking: ActiveThinking | null;
  activeWorkflows: TimelineWorkflowWorkRow[];
  activeBackgroundCommands: TimelineWorkflowWorkRow[];
  pendingSteers: TimelineUserConversationRow[];
}

export interface ThreadTimelineFromEventsResult extends ThreadTimelineLiveStatus {
  activePromptMode: ThreadTimelineActivePromptMode | null;
  contextWindowUsage: ThreadContextWindowUsage | null;
  extensionStates: Record<string, JsonValue>;
  modelFallback: ThreadTimelineModelFallback | null;
  pendingTodos: ThreadTimelinePendingTodos | null;
  providerCommands: ProviderCommand[] | null;
  sessionOptions: ThreadTimelineSessionOption[] | null;
  rows: TimelineRow[];
}

interface BuildThreadTimelineTurnDetailsFromEventsOptions {
  completedTurnDisplay: CompletedTurnDisplay;
  includeDiagnosticOperations: boolean;
  sourceSeqStart: number;
  summarizeShellCommands: boolean;
  turnId: string;
  providerDisplayName?: string;
  threadStatus: Thread["status"];
  threadName: string;
  workspaceRoot: string | null;
}

interface BuildThreadTimelineTurnDetailsFromEventsArgs {
  events: ThreadEventWithMeta[];
  options: BuildThreadTimelineTurnDetailsFromEventsOptions;
}

type ThreadTimelineTurnDetailsFromEventsResult =
  | {
      kind: "matched";
      rows: TimelineRow[];
    }
  | {
      kind: "missing-match";
    }
  | {
      kind: "ungrouped";
      rows: TimelineRow[];
    };

export interface BuildTimelineRowsOptions {
  completedTurnDisplay: CompletedTurnDisplay;
  includeNestedRows: boolean;
  omitSettledDelegationChildRows: boolean;
  rowIdPrefix: string;
  summarizeShellCommands: boolean;
  workspaceRoot: string | null;
  convertedRows?: WeakMap<EventProjectionMessage, ConvertedMessageRows>;
}

export interface ConvertedMessageRows {
  rowIdPrefix: string;
  rows: TimelineSourceRow[];
}

interface BuildGenericOperationSystemRowArgs {
  base: TimelineRowBase;
  message: TimelineOperationMessage;
  operationKind: TimelineGenericSystemOperationKind;
}

interface BuildParentChangeSystemRowArgs {
  base: TimelineRowBase;
  parentChange: TimelineParentChange;
  message: TimelineOperationMessage;
}

const ROOT_TIMELINE_ROW_ID_PREFIX = "";

type TimelineOperationMessage = Extract<
  EventProjectionMessage,
  { kind: "operation" }
>;
type TimelineWorkflowMessage = Extract<
  EventProjectionMessage,
  { kind: "workflow" }
>;
type TimelineGenericSystemOperationKind = Exclude<
  TimelineSystemOperationKind,
  "parent-change"
>;

function operationKindForMessage(
  message: TimelineOperationMessage,
  parentChange: TimelineParentChange | null,
): TimelineSystemOperationKind {
  switch (message.opType) {
    case "reasoning":
    case "compaction":
    case "context-clear":
    case "thread-provisioning":
    case "thread-interrupted":
    case "provider-unhandled":
    case "warning":
    case "deprecation":
      return message.opType;
    case "provider-environment":
      return "generic";
    case "operation":
      return parentChange !== null ? "parent-change" : "generic";
    default:
      return assertNever(message.opType);
  }
}

function parentChangeForMessage(
  message: TimelineOperationMessage,
): TimelineParentChange | null {
  if (
    message.opType !== "operation" ||
    message.threadOperation?.operation !== "ownership_change"
  ) {
    return null;
  }

  const metadata = message.threadOperation.metadata;
  if (metadata === null) {
    return null;
  }
  const action = metadata.action;
  switch (action) {
    case "assign":
    case "release":
    case "transfer":
      return {
        action,
        previousParentThreadId: metadata.previousParentThreadId,
        previousParentThreadTitle: metadata.previousParentThreadTitle,
        nextParentThreadId: metadata.nextParentThreadId,
        nextParentThreadTitle: metadata.nextParentThreadTitle,
      };
    default:
      return assertNever(action);
  }
}

function buildGenericOperationSystemRow({
  base,
  message,
  operationKind,
}: BuildGenericOperationSystemRowArgs): TimelineSystemRow {
  return {
    ...base,
    kind: "system",
    systemKind: "operation",
    operationKind,
    ...(operationKind === "reasoning" ? { reasoningId: message.id } : {}),
    ...(message.mcpSignIn === undefined
      ? {}
      : { mcpSignIn: message.mcpSignIn }),
    title: message.title,
    detail: buildTimelineOperationDetail(message),
    status: message.status ?? null,
    completedAt: message.completedAt,
  };
}

function buildParentChangeSystemRow({
  base,
  parentChange,
  message,
}: BuildParentChangeSystemRowArgs): TimelineSystemRow {
  if (message.status === undefined) {
    throw new Error("Parent change operation message requires a status");
  }
  const status: TimelineRowStatus = message.status;
  return {
    ...base,
    kind: "system",
    systemKind: "operation",
    operationKind: "parent-change",
    parentChange,
    title: message.title,
    detail: buildTimelineOperationDetail(message),
    status,
    completedAt: message.completedAt,
  };
}

function buildTimelineRowBase(
  message: EventProjectionMessage,
  rowIdPrefix: string,
): TimelineRowBase {
  return {
    id: `${rowIdPrefix}${message.id}`,
    threadId: message.threadId,
    turnId: getEventProjectionMessageScopeTurnId(message),
    sourceSeqStart: message.sourceSeqStart,
    sourceSeqEnd: message.sourceSeqEnd,
    startedAt: getMessageStartedAt(message),
    createdAt: message.createdAt,
  };
}

function buildWorkflowWorkRow(
  message: TimelineWorkflowMessage,
  rowIdPrefix: string,
): TimelineWorkflowWorkRow | null {
  if (message.skipTranscript) {
    return null;
  }
  return {
    ...buildTimelineRowBase(message, rowIdPrefix),
    kind: "work",
    workKind: "workflow",
    status: message.status,
    itemId: message.itemId,
    taskType: message.taskType,
    workflowName: message.workflowName,
    description: message.description,
    model: message.model,
    taskStatus: message.taskStatus,
    stoppable: message.stoppable,
    workflow: message.workflow,
    usage: message.usage,
    summary: message.summary,
    error: message.error,
    script:
      message.script === null
        ? null
        : {
            jobId: message.script.jobId,
            startedAt: message.script.startedAt ?? null,
            currentCall: message.script.currentCall ?? null,
            lastNotice: message.script.lastNotice ?? null,
            outputTail: message.script.outputTail ?? null,
            outputBytes: message.script.outputBytes ?? 0,
            result: message.script.result ?? null,
          },
    completedAt: message.completedAt,
    ...rowPresentation(message),
  };
}

export function buildActiveTaskRows(
  messages: readonly TimelineWorkflowMessage[],
): TimelineWorkflowWorkRow[] {
  return messages.flatMap((message) => {
    const row = buildWorkflowWorkRow(message, ROOT_TIMELINE_ROW_ID_PREFIX);
    return row ? [row] : [];
  });
}

function isDelegationLifecycleChildRow(row: TimelineRow): boolean {
  return (
    row.kind === "work" &&
    row.workKind === "workflow" &&
    (isBackgroundAgentTaskType(row.taskType) ||
      isBackgroundScriptTaskType(row.taskType))
  );
}

/**
 * The background script a call went on as: the script's task hangs under
 * the call, and the call's row stands for it, so the task has no row of
 * its own there.
 */
function findBackgroundScriptOfCall(
  projection: EventProjection,
): TimelineWorkflowMessage | null {
  let found: TimelineWorkflowMessage | null = null;
  for (const entry of projection.entries) {
    const messages =
      entry.kind === "turn" ? (entry.turn.messages ?? []) : [entry.message];
    for (const message of messages) {
      if (
        message.kind === "workflow" &&
        isBackgroundScriptTaskType(message.taskType) &&
        message.script !== null
      ) {
        found = message;
      }
    }
  }
  return found;
}

function filterDelegationChildRows(childRows: TimelineRow[]): TimelineRow[] {
  return childRows.filter((row) => !isDelegationLifecycleChildRow(row));
}

function toConversationAttachments(
  attachments: Extract<EventProjectionMessage, { kind: "user" }>["attachments"],
): TimelineConversationAttachments | null {
  if (!attachments) {
    return null;
  }
  return {
    webImages: attachments.webImages,
    localImages: attachments.localImages,
    localFiles: attachments.localFiles,
    imageUrls: attachments.imageUrls ?? [],
    localImagePaths: attachments.localImagePaths ?? [],
    localFilePaths: attachments.localFilePaths ?? [],
    localFileDetails: attachments.localFileDetails ?? [],
  };
}

function rowPresentation(message: {
  presentation?: ThreadEventItemPresentation;
}): { presentation?: ThreadEventItemPresentation } {
  return message.presentation ? { presentation: message.presentation } : {};
}

function convertActivityIntent(
  intent: EventProjectionToolParsedIntent,
): TimelineActivityIntent {
  switch (intent.type) {
    case "read":
      return {
        type: "read",
        command: intent.cmd,
        name: intent.name,
        path: intent.path,
      };
    case "list_files":
      return {
        type: "list_files",
        command: intent.cmd,
        path: intent.path,
      };
    case "search":
      return {
        type: "search",
        command: intent.cmd,
        query: intent.query,
        path: intent.path,
      };
    case "unknown":
      return {
        type: "unknown",
        command: intent.cmd,
      };
    default:
      return assertNever(intent);
  }
}

function relativizeWorkspacePath(
  path: string,
  workspaceRoot: string | null,
): string {
  if (!workspaceRoot) return path;
  const normalizedRoot = workspaceRoot.replace(/\/+$/u, "");
  if (normalizedRoot.length === 0) return path;
  if (path.startsWith(`${normalizedRoot}/`)) {
    return path.slice(normalizedRoot.length + 1);
  }
  return path;
}

function toTimelineFileChange(
  change: EventProjectionFileEditChange,
  workspaceRoot: string | null,
): TimelineFileChange {
  return {
    path: relativizeWorkspacePath(change.path, workspaceRoot),
    kind: change.kind ?? null,
    movePath:
      change.movePath == null
        ? null
        : relativizeWorkspacePath(change.movePath, workspaceRoot),
    diff: change.diff ?? null,
    diffStats: change.truncation?.diffStats ?? getFileChangeDiffStats(change),
  };
}

function formatProvisioningTranscriptEntryText(
  entry: EventProjectionProvisioningTranscriptEntry,
): string {
  const durationMs =
    typeof entry.metadata?.durationMs === "number"
      ? entry.metadata.durationMs
      : null;
  if (
    durationMs !== null &&
    (entry.status === "completed" || entry.status === "failed")
  ) {
    return `${entry.text} (${durationToCompactString(durationMs)})`;
  }
  return entry.text;
}

function formatProvisioningTranscriptEntryLines(
  entry: EventProjectionProvisioningTranscriptEntry,
): string[] {
  return readTerminalOutputLines(formatProvisioningTranscriptEntryText(entry));
}

function provisioningTerminalDetailLine(
  message: TimelineOperationMessage,
): string | null {
  if (
    message.opType !== "thread-provisioning" ||
    message.status === "pending" ||
    message.status === undefined ||
    message.startedAt === undefined ||
    message.createdAt < message.startedAt
  ) {
    return null;
  }

  const elapsedMs = message.createdAt - message.startedAt;
  if (elapsedMs <= 1_000) {
    return null;
  }

  const label =
    message.status === "completed"
      ? "Provisioned thread"
      : message.status === "error"
        ? "Provisioning thread failed"
        : "Provisioning thread interrupted";
  return `${label} (${durationToCompactString(elapsedMs)})`;
}

function buildTimelineOperationDetail(
  message: TimelineOperationMessage,
): string | null {
  if (message.opType !== "thread-provisioning") {
    return message.detail ?? null;
  }

  const transcriptLines =
    message.provisioning?.transcript?.flatMap(
      formatProvisioningTranscriptEntryLines,
    ) ?? [];
  const terminalLine = provisioningTerminalDetailLine(message);
  const detailLines = (message.detail ?? "")
    .split(/\n|•/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const lines = [...transcriptLines];
  if (terminalLine) {
    lines.push(terminalLine);
  }
  for (const line of detailLines) {
    if (!lines.includes(line)) {
      lines.push(line);
    }
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

export function convertMessage(
  message: EventProjectionMessage,
  options: BuildTimelineRowsOptions,
): TimelineSourceRow[] {
  const converted = options.convertedRows?.get(message);
  if (converted?.rowIdPrefix === options.rowIdPrefix) return converted.rows;
  const rows = buildMessageRows(message, options);
  options.convertedRows?.set(message, {
    rowIdPrefix: options.rowIdPrefix,
    rows,
  });
  return rows;
}

function buildMessageRows(
  message: EventProjectionMessage,
  options: BuildTimelineRowsOptions,
): TimelineSourceRow[] {
  switch (message.kind) {
    case "user":
      if (isSuppressedSystemMessage(message)) return [];
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "conversation",
          role: "user",
          messageSeq: message.messageSeq,
          text: message.text,
          mentions: message.mentions,
          attachments: toConversationAttachments(message.attachments),
          initiator: message.initiator,
          senderThreadId: message.senderThreadId,
          ...(message.senderUserId === undefined
            ? {}
            : { senderUserId: message.senderUserId }),
          systemMessageKind: message.systemMessageKind,
          systemMessageSubject: message.systemMessageSubject,
          turnRequest: message.turnRequest,
        },
      ];
    case "assistant-text":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "conversation",
          role: "assistant",
          messageSeq: message.sourceSeqEnd,
          text: message.text,
          attachments: null,
          turnRequest: null,
        },
      ];
    case "command":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "command",
          status: message.status,
          callId: message.callId,
          command: message.command,
          description: message.description,
          cwd: message.cwd,
          source: message.source,
          output: message.output,
          exitCode: message.exitCode,
          completedAt: message.completedAt,
          approvalStatus: message.approvalStatus,
          activityIntents: options.summarizeShellCommands
            ? message.parsedIntents.map(convertActivityIntent)
            : [],
          ...rowPresentation(message),
        },
      ];
    case "tool-call":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "tool",
          status: message.status,
          callId: message.callId,
          toolName: message.toolName,
          toolArgs: message.toolArgs,
          output: message.output,
          completedAt: message.completedAt,
          approvalStatus: message.approvalStatus,
          ...rowPresentation(message),
        },
      ];
    case "file-edit":
      if (message.changes.length === 0 && message.approvalStatus !== null) {
        return [
          {
            ...buildTimelineRowBase(message, options.rowIdPrefix),
            kind: "work",
            workKind: "approval",
            status: message.status,
            interactionId: message.callId,
            approvalKind: "file-edit",
            lifecycle:
              message.approvalStatus === "denied" ? "denied" : "waiting",
            target: {
              itemId: message.callId,
              toolName: null,
            },
          },
        ];
      }
      return message.changes.map((change, index) => {
        const base = buildTimelineRowBase(message, options.rowIdPrefix);
        return {
          ...base,
          id: `${base.id}:file-change:${index}`,
          kind: "work",
          workKind: "file-change",
          status: message.status,
          callId: message.callId,
          change: toTimelineFileChange(change, options.workspaceRoot),
          stdout: message.stdout ?? null,
          stderr: message.stderr ?? null,
          approvalStatus: message.approvalStatus,
          ...rowPresentation(message),
        };
      });
    case "web-search":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "web-search",
          status: message.status,
          callId: message.callId,
          queries: message.queries,
          completedAt: message.completedAt,
          ...rowPresentation(message),
        },
      ];
    case "web-fetch":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "web-fetch",
          status: message.status,
          callId: message.callId,
          url: message.url,
          prompt: message.prompt,
          pattern: message.pattern,
          completedAt: message.completedAt,
          ...rowPresentation(message),
        },
      ];
    case "image-view":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "image-view",
          status: message.status,
          callId: message.callId,
          path: message.path,
          completedAt: message.completedAt,
          ...rowPresentation(message),
        },
      ];
    case "image-generation":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "image-generation",
          status: message.status,
          callId: message.callId,
          prompt: message.prompt,
          path: message.path,
          error: message.error,
          transparentBackground: message.transparentBackground,
          completedAt: message.completedAt,
          ...rowPresentation(message),
        },
      ];
    case "file-read":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "file-read",
          status: message.status,
          callId: message.callId,
          path: message.path,
          cmd: message.cmd,
          completedAt: message.completedAt,
          ...rowPresentation(message),
        },
      ];
    case "search":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "search",
          status: message.status,
          callId: message.callId,
          mode: message.mode,
          query: message.query,
          path: message.path,
          cmd: message.cmd,
          completedAt: message.completedAt,
          ...rowPresentation(message),
        },
      ];
    case "plan-steps":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "plan-steps",
          status: message.status,
          callId: message.callId,
          steps: message.steps,
          explanation: message.explanation,
          completedAt: message.completedAt,
          ...rowPresentation(message),
        },
      ];
    case "extension":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "extension",
          status: message.status,
          callId: message.callId,
          extensionKind: message.extensionKind,
          payload: message.payload,
          completedAt: message.completedAt,
          presentation: message.presentation,
        },
      ];
    case "delegation": {
      const base = buildTimelineRowBase(message, options.rowIdPrefix);
      const childOptions: BuildTimelineRowsOptions = {
        completedTurnDisplay: options.completedTurnDisplay,
        includeNestedRows: true,
        omitSettledDelegationChildRows: options.omitSettledDelegationChildRows,
        rowIdPrefix: `${base.id}:child:`,
        summarizeShellCommands: options.summarizeShellCommands,
        workspaceRoot: options.workspaceRoot,
        convertedRows: options.convertedRows,
      };
      const omitChildRows =
        options.omitSettledDelegationChildRows &&
        base.turnId !== null &&
        message.status !== "pending";
      const script = findBackgroundScriptOfCall(message.childProjection);
      return [
        {
          ...base,
          kind: "work",
          workKind: "delegation",
          status: message.status,
          callId: message.callId,
          toolName: message.toolName,
          childRef: message.childRef,
          background: message.background,
          subagentType: message.subagentType ?? null,
          description: message.description ?? null,
          ...(message.toolArgs === undefined
            ? {}
            : { toolArgs: message.toolArgs }),
          output: script?.script?.result ?? message.output,
          completedAt: message.completedAt,
          backgroundScript:
            script === null || script.script === null
              ? null
              : {
                  itemId: script.itemId,
                  jobId: script.script.jobId,
                  status: script.status,
                  completedAt: script.completedAt,
                },
          childRows: omitChildRows
            ? hasDelegationChildRows(message.childProjection, childOptions)
              ? null
              : []
            : filterDelegationChildRows(
                buildTimelineRows(message.childProjection, childOptions, []),
              ),
          ...rowPresentation(message),
        },
      ];
    }
    case "workflow": {
      const row = buildWorkflowWorkRow(message, options.rowIdPrefix);
      return row ? [row] : [];
    }
    case "permission-grant-lifecycle":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "approval",
          status: message.status,
          interactionId: message.interactionId,
          approvalKind: "permission-grant",
          lifecycle: message.lifecycle,
          grantScope: message.grantScope,
          statusReason: message.statusReason,
          target: message.approvalTarget,
        },
      ];
    case "user-question-lifecycle":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "question",
          status: message.status,
          interactionId: message.interactionId,
          lifecycle: message.lifecycle,
          questions: message.questions,
          answers: message.answers,
          ...(message.answeredByUserId === undefined
            ? {}
            : { answeredByUserId: message.answeredByUserId }),
          statusReason: message.statusReason,
        },
      ];
    case "plugin-form-lifecycle":
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "work",
          workKind: "form",
          status: message.status,
          interactionId: message.interactionId,
          lifecycle: message.lifecycle,
          pluginId: message.pluginId,
          rendererId: message.rendererId,
          title: message.title,
          statusReason: message.statusReason,
          presentation: message.presentation,
          payload: message.payload,
        },
      ];
    case "operation": {
      const parentChange = parentChangeForMessage(message);
      const operationKind = operationKindForMessage(message, parentChange);
      const base = buildTimelineRowBase(message, options.rowIdPrefix);
      if (operationKind === "parent-change") {
        return parentChange !== null
          ? [
              buildParentChangeSystemRow({
                base,
                parentChange,
                message,
              }),
            ]
          : [
              buildGenericOperationSystemRow({
                base,
                message,
                operationKind: "generic",
              }),
            ];
      }
      return [
        buildGenericOperationSystemRow({
          base,
          message,
          operationKind,
        }),
      ];
    }
    case "error": {
      const errorDisplay = buildTimelineErrorDisplay(message);
      const isReconnect = message.willRetry === true;
      return [
        {
          ...buildTimelineRowBase(message, options.rowIdPrefix),
          kind: "system",
          systemKind: isReconnect ? "reconnect" : "error",
          title: errorDisplay.title,
          detail: errorDisplay.detail,
          status: isReconnect ? null : "error",
        },
      ];
    }
    default:
      return assertNever(message);
  }
}

export function isSuppressedSystemMessage(
  message: EventProjectionUserMessage,
): boolean {
  return (
    message.initiator === "system" &&
    message.systemMessageSubject?.kind === "tool-call" &&
    message.systemMessageSubject.suppress
  );
}

export function convertSteerMessage(
  message: EventProjectionMessage,
  rowIdPrefix: string,
): TimelineUserConversationRow {
  if (message.kind !== "user" || message.turnRequest.kind !== "steer") {
    throw new Error(`Expected steer message, received ${message.kind}`);
  }
  return {
    ...buildTimelineRowBase(message, rowIdPrefix),
    kind: "conversation",
    role: "user",
    messageSeq: message.messageSeq,
    text: message.text,
    mentions: message.mentions,
    attachments: toConversationAttachments(message.attachments),
    initiator: message.initiator,
    senderThreadId: message.senderThreadId,
    ...(message.senderUserId === undefined
      ? {}
      : { senderUserId: message.senderUserId }),
    systemMessageKind: message.systemMessageKind,
    systemMessageSubject: message.systemMessageSubject,
    turnRequest: message.turnRequest,
  };
}

export interface SteerRequestSettlement {
  awaitsAnswer: boolean;
  claimsNextCommandFailure: boolean;
  settledSeq: number | null;
}

function resolveSteerRequests(
  acceptedClientRequestContext: AcceptedClientRequestContext,
  events: ThreadEventWithMeta[],
) {
  const orderedEvents = getOrderedThreadEvents(events);
  const acceptedClientRequestById = buildAcceptedClientRequestById({
    context: acceptedClientRequestContext,
    events: orderedEvents,
  });
  const rejectedClientRequestById = buildRejectedClientRequestById(
    acceptedClientRequestContext,
    orderedEvents,
  );
  const inWindowRejectedClientRequestIds = new Set(
    orderedEvents.flatMap(({ event }) =>
      event.type === "client/turn/rejected" ? [event.requestId] : [],
    ),
  );
  const legacyRejectedRequestMetaById = new Map<
    string,
    ThreadEventWithMeta["meta"]
  >();
  const unresolvedSteerRequestIds = new Set<string>();
  const unresolvedSteerRequestOrder: string[] = [];
  let explicitRejectionNeedsCompanionError = false;
  for (const { event, meta } of orderedEvents) {
    if (event.type === "client/turn/requested" && isSteerRequest(event)) {
      unresolvedSteerRequestIds.add(event.requestId);
      unresolvedSteerRequestOrder.push(event.requestId);
      explicitRejectionNeedsCompanionError = false;
      continue;
    }
    if (event.type === "turn/input/accepted") {
      unresolvedSteerRequestIds.delete(event.clientRequestId);
      explicitRejectionNeedsCompanionError = false;
      continue;
    }
    if (event.type === "client/turn/rejected") {
      unresolvedSteerRequestIds.delete(event.requestId);
      explicitRejectionNeedsCompanionError = true;
      continue;
    }
    if (
      event.type === "system/error" &&
      event.code === "thread_command_failed"
    ) {
      if (explicitRejectionNeedsCompanionError) {
        explicitRejectionNeedsCompanionError = false;
        continue;
      }
      let requestId = unresolvedSteerRequestOrder.pop();
      while (requestId && !unresolvedSteerRequestIds.delete(requestId)) {
        requestId = unresolvedSteerRequestOrder.pop();
      }
      if (requestId) legacyRejectedRequestMetaById.set(requestId, meta);
      continue;
    }
    explicitRejectionNeedsCompanionError = false;
  }
  return {
    acceptedClientRequestById,
    inWindowRejectedClientRequestIds,
    legacyRejectedRequestMetaById,
    orderedEvents,
    rejectedClientRequestById,
    unresolvedSteerRequestIds,
  };
}

export function collectSteerRequestSettlements(
  acceptedClientRequestContext: AcceptedClientRequestContext,
  events: ThreadEventWithMeta[],
): Map<string, SteerRequestSettlement> {
  const resolved = resolveSteerRequests(acceptedClientRequestContext, events);
  const settlements = new Map<string, SteerRequestSettlement>();
  for (const { event } of resolved.orderedEvents) {
    if (event.type !== "client/turn/requested" || !isSteerRequest(event))
      continue;
    const answeredSeq =
      resolved.acceptedClientRequestById.get(event.requestId)?.meta.seq ??
      resolved.rejectedClientRequestById.get(event.requestId)?.seq;
    const settledSeqs = [
      answeredSeq,
      resolved.legacyRejectedRequestMetaById.get(event.requestId)?.seq,
    ].filter((seq) => seq !== undefined);
    settlements.set(event.requestId, {
      awaitsAnswer: answeredSeq === undefined,
      claimsNextCommandFailure: resolved.unresolvedSteerRequestIds.has(
        event.requestId,
      ),
      settledSeq: settledSeqs.length === 0 ? null : Math.max(...settledSeqs),
    });
  }
  return settlements;
}

export function buildPendingSteerMessagesFromEvents(
  acceptedClientRequestContext: AcceptedClientRequestContext,
  events: ThreadEventWithMeta[],
  options: BuildEventProjectionMessagesOptions,
): EventProjectionUserMessage[] {
  const {
    acceptedClientRequestById,
    inWindowRejectedClientRequestIds,
    legacyRejectedRequestMetaById,
    orderedEvents,
    rejectedClientRequestById,
  } = resolveSteerRequests(acceptedClientRequestContext, events);
  const pendingSteerMessages: EventProjectionUserMessage[] = [];
  const returnedClientRequestIds = new Set(
    [
      ...orderedEvents,
      ...acceptedClientRequestContext.rejectedClientRequestEvents,
    ].flatMap(({ event }) =>
      event.type === "client/turn/rejected" &&
      event.reason === TURN_REQUEST_RETURNED_TO_QUEUE_REASON
        ? [event.requestId]
        : [],
    ),
  );

  const latestTurnRequestSeq = orderedEvents.reduce(
    (latest, { event, meta }) =>
      event.type === "client/turn/requested" && !isSteerRequest(event)
        ? Math.max(latest, meta.seq)
        : latest,
    0,
  );

  for (const { event, meta } of orderedEvents) {
    if (
      event.type === "client/turn/requested" &&
      returnedClientRequestIds.has(event.requestId)
    ) {
      continue;
    }
    if (
      event.type === "client/turn/requested" &&
      inWindowRejectedClientRequestIds.has(event.requestId)
    ) {
      continue;
    }
    const acceptedClientRequest =
      event.type === "client/turn/requested"
        ? acceptedClientRequestById.get(event.requestId)
        : undefined;
    const legacyRejectedMeta =
      event.type === "client/turn/requested"
        ? legacyRejectedRequestMetaById.get(event.requestId)
        : undefined;
    const rejectedMeta =
      event.type === "client/turn/requested"
        ? rejectedClientRequestById.get(event.requestId)
        : undefined;
    if (
      event.type === "client/turn/requested" &&
      acceptedClientRequest === undefined &&
      rejectedMeta
    ) {
      pendingSteerMessages.push(
        ...parseRejectedUsersFromClientRequest({
          decoded: event,
          requestMeta: meta,
          meta: rejectedMeta,
          options,
        }),
      );
      continue;
    }
    if (
      event.type === "client/turn/requested" &&
      acceptedClientRequest === undefined &&
      legacyRejectedMeta
    ) {
      pendingSteerMessages.push(
        ...parseRejectedUsersFromClientRequest({
          decoded: event,
          requestMeta: meta,
          meta: legacyRejectedMeta,
          options,
        }),
      );
      continue;
    }
    if (meta.seq < latestTurnRequestSeq) {
      continue;
    }
    const pendingSteers = parsePendingSteersFromClientRequest({
      acceptedClientRequest,
      decoded: event,
      meta,
      options,
    });
    if (pendingSteers.length === 0) {
      continue;
    }
    pendingSteerMessages.push(...pendingSteers);
  }

  return pendingSteerMessages;
}

function isReconnectSystemRow(row: TimelineRow): boolean {
  return row.kind === "system" && row.systemKind === "reconnect";
}

function isErrorSystemRow(row: TimelineRow): boolean {
  return row.kind === "system" && row.systemKind === "error";
}

function isThreadInterruptedOperationRow(row: TimelineRow): boolean {
  return (
    row.kind === "system" &&
    row.systemKind === "operation" &&
    row.operationKind === "thread-interrupted"
  );
}

function isCompanionThreadInterruptedRow(
  previous: TimelineRow,
  row: TimelineRow,
): boolean {
  return (
    isErrorSystemRow(previous) &&
    isThreadInterruptedOperationRow(row) &&
    previous.threadId === row.threadId &&
    previous.createdAt === row.createdAt &&
    previous.startedAt === row.startedAt &&
    previous.sourceSeqEnd + 1 === row.sourceSeqStart
  );
}

function appendRows(target: TimelineRow[], rows: readonly TimelineRow[]): void {
  for (const row of rows) {
    const previous = target[target.length - 1];
    if (
      previous &&
      isReconnectSystemRow(previous) &&
      isReconnectSystemRow(row)
    ) {
      target[target.length - 1] = row;
      continue;
    }
    if (previous && isCompanionThreadInterruptedRow(previous, row)) {
      continue;
    }
    target.push(row);
  }
}

function isRootOwnedHumanSteerRow(row: TimelineRow): boolean {
  return (
    row.kind === "conversation" &&
    row.role === "user" &&
    row.initiator === "user" &&
    row.turnRequest?.kind === "steer"
  );
}

function materializeTimelineMessages(
  messages: readonly EventProjectionMessage[],
  options: BuildTimelineRowsOptions,
): TimelineRow[] {
  const rows: TimelineRow[] = [];
  for (const message of messages) {
    appendRows(rows, convertMessage(message, options));
  }
  return rows;
}

export function materializeTimelinePlan(
  item: TimelineRowPlan,
  options: BuildTimelineRowsOptions,
): TimelineRow[] {
  if (item.kind === "message") return convertMessage(item.message, options);
  return [
    options.includeNestedRows
      ? {
          ...item.row,
          children: materializeTimelineMessages(item.messages, options),
        }
      : item.row,
  ];
}

function hasDelegationChildRows(
  projection: EventProjection,
  options: BuildTimelineRowsOptions,
): boolean {
  const rows: TimelineRow[] = [];
  for (const entry of projection.entries) {
    for (const item of planTimelineRows(
      { ...projection, entries: [entry] },
      options.completedTurnDisplay,
      options.rowIdPrefix,
    )) {
      const from = Math.max(0, rows.length - 1);
      appendRows(rows, materializeTimelinePlan(item, options));
      for (let index = from; index < rows.length; index += 1) {
        if (!isDelegationLifecycleChildRow(rows[index]!)) return true;
      }
    }
  }
  return false;
}

function buildTimelineRows(
  projection: EventProjection,
  options: BuildTimelineRowsOptions,
  steerRows: readonly TimelineRow[],
): TimelineRow[] {
  return orderTimelineRows([
    ...planTimelineRows(
      projection,
      options.completedTurnDisplay,
      options.rowIdPrefix,
    ).flatMap((item) => materializeTimelinePlan(item, options)),
    ...steerRows,
  ]);
}

export function updateTimelineTail(
  snapshot: readonly TimelineRow[],
  removed: readonly TimelineRow[],
  added: readonly TimelineRow[],
): TimelineRow[] | null {
  const end = snapshot.length - removed.length;
  for (const [index, row] of removed.entries()) {
    if (row.kind === "system" || snapshot[end + index] !== row) return null;
  }

  const last = snapshot[end - 1];
  let sequence = last?.sourceSeqStart ?? Number.NEGATIVE_INFINITY;
  if (last && isErrorSystemRow(last)) {
    sequence = Math.max(sequence, last.sourceSeqEnd + 1);
  }
  for (const row of added) {
    if (row.sourceSeqStart <= sequence) return null;
    sequence = row.sourceSeqStart;
  }

  const rows = snapshot.slice(0, end);
  appendRows(rows, added);
  return rows;
}

export function orderTimelineRows(planned: TimelineRow[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  appendRows(
    rows,
    planned.sort((left, right) => left.sourceSeqStart - right.sourceSeqStart),
  );
  return rows;
}

export function projectThreadTimelineEvents(
  args: Pick<
    BuildThreadTimelineFromEventsArgs,
    "acceptedClientRequestContext" | "events" | "fold" | "options"
  >,
): EventProjection {
  return args.fold === undefined
    ? buildEventProjection(
        args.events,
        threadTimelineProjectionOptions(
          args.acceptedClientRequestContext,
          args.options,
        ),
      )
    : finishEventProjectionFold(args.fold, args.events);
}

export function buildThreadTimelineFromEvents(
  args: BuildThreadTimelineFromEventsArgs,
): ThreadTimelineFromEventsResult {
  return buildThreadTimelineFromProjection({
    ...args,
    projection: projectThreadTimelineEvents(args),
  });
}

export function buildThreadTimelineFromProjection(
  args: Omit<BuildThreadTimelineFromEventsArgs, "fold"> & {
    projection: EventProjection;
  },
): ThreadTimelineFromEventsResult {
  const { projection } = args;
  const steerRows = buildPendingSteerMessagesFromEvents(
    args.acceptedClientRequestContext,
    args.events,
    args.options,
  )
    .filter((message) => !isSuppressedSystemMessage(message))
    .map((message) =>
      convertSteerMessage(message, ROOT_TIMELINE_ROW_ID_PREFIX),
    );
  const rows = buildTimelineRows(
    projection,
    {
      completedTurnDisplay: args.options.completedTurnDisplay,
      includeNestedRows: args.options.includeNestedRows,
      omitSettledDelegationChildRows:
        args.options.omitSettledDelegationChildRows,
      rowIdPrefix: ROOT_TIMELINE_ROW_ID_PREFIX,
      summarizeShellCommands: args.options.summarizeShellCommands,
      workspaceRoot: args.options.workspaceRoot,
    },
    steerRows.filter((row) => row.turnRequest.status !== "pending"),
  );

  return {
    activePromptMode: !args.options.isLatestPage
      ? null
      : extractThreadTimelineActivePromptMode({
          events: args.events,
          planCommand: args.options.planCommand,
          providerId: args.options.providerId,
          threadStatus: args.options.threadStatus,
        }),
    activeThinking: projection.state.activeThinking,
    activeWorkflows: buildActiveTaskRows(projection.state.activeWorkflows),
    activeBackgroundCommands: buildActiveTaskRows(
      projection.state.activeBackgroundCommands,
    ),
    contextWindowUsage: extractThreadContextWindowUsage(
      args.contextWindowEvents,
    ),
    extensionStates: !args.options.isLatestPage
      ? {}
      : extractThreadExtensionStates(
          args.events,
          args.options.extensionStateKinds ?? [],
        ),
    providerCommands: !args.options.isLatestPage
      ? null
      : extractThreadProviderCommands(args.events),
    sessionOptions: !args.options.isLatestPage
      ? null
      : extractThreadSessionOptions(args.events),
    modelFallback: !args.options.isLatestPage
      ? null
      : extractThreadTimelineModelFallback(args.events),
    pendingSteers: steerRows.filter(
      (row) => row.turnRequest.status === "pending",
    ),
    pendingTodos: !args.options.isLatestPage
      ? null
      : extractThreadTimelinePendingTodos(
          args.options.threadStatus,
          args.events,
        ),
    rows,
  };
}

function findTurnSummaryStartingAt(
  plan: readonly TimelineRowPlan[],
  turnId: string,
  sourceSeqStart: number,
): Extract<TimelineRowPlan, { kind: "summary" }> | undefined {
  let match: Extract<TimelineRowPlan, { kind: "summary" }> | undefined;
  let matchSeq = Infinity;
  for (const item of plan) {
    if (item.kind !== "summary" || item.row.turnId !== turnId) continue;
    for (const message of item.messages) {
      if (
        message.sourceSeqStart >= sourceSeqStart &&
        message.sourceSeqStart < matchSeq
      ) {
        match = item;
        matchSeq = message.sourceSeqStart;
      }
    }
  }
  return match;
}

export function buildThreadTimelineTurnDetailsFromEvents(
  args: BuildThreadTimelineTurnDetailsFromEventsArgs,
): ThreadTimelineTurnDetailsFromEventsResult {
  const projection = buildEventProjectionEntries(args.events, {
    includeDiagnosticOperations: args.options.includeDiagnosticOperations,
    providerDisplayName: args.options.providerDisplayName,
    threadStatus: args.options.threadStatus,
    threadName: args.options.threadName,
    turnMessageDetail: "full",
  });
  const includesRequestedTurn = projection.entries.some(
    (entry) =>
      entry.kind === "turn" &&
      entry.turn.turnId === args.options.turnId &&
      entry.turn.sourceSeqEnd >= args.options.sourceSeqStart,
  );
  if (!includesRequestedTurn) {
    return { kind: "missing-match" };
  }
  const options: BuildTimelineRowsOptions = {
    completedTurnDisplay: args.options.completedTurnDisplay,
    includeNestedRows: true,
    omitSettledDelegationChildRows: false,
    rowIdPrefix: ROOT_TIMELINE_ROW_ID_PREFIX,
    summarizeShellCommands: args.options.summarizeShellCommands,
    workspaceRoot: args.options.workspaceRoot,
  };
  const plan = planTimelineRows(
    projection,
    options.completedTurnDisplay,
    options.rowIdPrefix,
  );
  const matchingSummary = findTurnSummaryStartingAt(
    plan,
    args.options.turnId,
    args.options.sourceSeqStart,
  );
  if (matchingSummary) {
    return {
      kind: "matched",
      rows: materializeTimelineMessages(matchingSummary.messages, options),
    };
  }
  if (plan.some((item) => item.kind === "summary")) {
    return { kind: "missing-match" };
  }
  return {
    kind: "ungrouped",
    rows: buildTimelineRows(projection, options, []).filter(
      (row) => !isRootOwnedHumanSteerRow(row),
    ),
  };
}
