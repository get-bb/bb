import { isDeepStrictEqual } from "node:util";
import { providerRawEventSchema, threadUsageCostSchema } from "@bb/domain";
import type { ProviderRawEvent, ThreadUsageCost } from "@bb/domain";
import {
  COMPACTION_PRESENTATION,
  errorEnvelopeSchema,
  jsonRpcEnvelopeSchema,
  planStepsPresentation,
  presentationTitle,
} from "@bb/provider-bridge-protocol/bridge-kit";
import type {
  JsonRpcMessage,
  ProviderRuntimeEvent,
} from "@bb/provider-bridge-protocol/bridge-kit";
import type {
  ThreadEventItemStatus,
  ThreadEventPlanStep,
  ThreadEventTurnStatus,
} from "@bb/domain";
import type {
  DeltaItemKey,
  DeltaItemShape,
  DeltaNoTurnFallback,
  ThreadDelta,
} from "@bb/provider-bridge-protocol";
import {
  ACP_COMPACTION_COMPLETED_METHOD,
  ACP_COMPACTION_STARTED_METHOD,
  ACP_FS_WRITE_METHOD,
  ACP_TURN_COMPLETED_METHOD,
  ACP_PROMPT_INTERRUPTED_METHOD,
  ACP_TURN_STARTED_METHOD,
  ACP_UPDATE_METHOD,
  ACP_WARNING_METHOD,
  acpCompactionCompletedNotificationParamsSchema,
  acpFsWriteNotificationParamsSchema,
  acpTurnCompletedNotificationParamsSchema,
  acpTurnStartedNotificationParamsSchema,
  acpUpdateNotificationParamsSchema,
  acpWarningNotificationParamsSchema,
} from "./bridge-protocol.js";
import {
  GENERIC_ACP_DIALECT,
  type AcpDelegationReport,
  type AcpDialect,
} from "./dialect.js";
import {
  delegationPresentation,
  fileChangePresentation,
} from "./presentation.js";
import {
  classifyAcpToolCall,
  extractAcpCommandResult,
  extractAcpStreamedCommandOutput,
  extractAcpToolCallOutputText,
  isInjectedToolCandidate,
  proxiedBridgeToolCall,
  type AcpClassifiedToolCall,
  type AcpInjectedTool,
} from "./tool-classification.js";
import { resolveAcpToolCallPath } from "./tool-call-operation.js";
import { isJsonObject } from "./session/decode.js";
import { acpVisibilityMetadata } from "./visibility.js";
import {
  acpAgentMessageChunkUpdateSchema,
  acpAgentThoughtChunkUpdateSchema,
  acpCompactionUpdateSchema,
  acpPlanUpdateSchema,
  acpToolCallUpdateEventSchema,
  acpUsageUpdateSchema,
  extractAcpContentText,
  isProjectedChildSessionUpdate,
  type AcpSessionUpdate,
  type AcpStopReason,
  type AcpToolCallContent,
  type AcpToolCallUpdateEvent,
  type OpenCodeChildSessionUpdate,
} from "./wire.js";

interface AcpDeltaTranslationContext {
  threadId?: string;
}

export interface AcpDeltaTranslatorOptions {
  cwd?: string | undefined;
  dialect?: AcpDialect | undefined;
  fileCreatedThisTurn?: ((path: string) => boolean | undefined) | undefined;
}

export interface AcpPermissionToolCallInput {
  toolCallId: string;
  title?: string | undefined;
  kind?: AcpToolCallUpdateEvent["kind"];
  rawKind?: string | undefined;
  content?: AcpToolCallUpdateEvent["content"];
  locations?: AcpToolCallUpdateEvent["locations"];
  rawInput?: unknown;
  rawOutput?: unknown;
}

export interface AcpBoundPermissionToolCall {
  toolCallId: string;
  event: AcpToolCallUpdateEvent | undefined;
}

export const SYSTEM_INSTRUCTIONS_OPEN_TAG = "<system_instructions>";
const ASSISTANT_STREAM_KEY = "assistant";
const THOUGHT_STREAM_KEY = "thought";
const ACP_PLAN_STEP_STATUS_BY_ENTRY_STATUS = {
  pending: "pending",
  in_progress: "active",
  completed: "completed",
} as const;

const PLAN_STEPS_CHANNEL = "planSteps";

function toolItemRefreshNeeded(
  previous: AcpClassifiedToolCall,
  next: AcpClassifiedToolCall,
): boolean {
  if (previous.item.type !== next.item.type) {
    return true;
  }
  if (next.item.type === "tool") {
    return false;
  }
  if (!isDeepStrictEqual(previous.presentation, next.presentation)) {
    return true;
  }
  if (previous.item.type === "command" && next.item.type === "command") {
    return previous.item.command !== next.item.command;
  }
  return false;
}

function isTerminalAcpStatus(
  status: AcpToolCallUpdateEvent["status"],
): boolean {
  return (
    status === "completed" || status === "failed" || status === "cancelled"
  );
}

function mapAcpToolCallStatus(
  status: AcpToolCallUpdateEvent["status"],
): ThreadEventItemStatus {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "interrupted";
    default:
      return "pending";
  }
}

function mergeAcpToolCallEvents(
  started: AcpToolCallUpdateEvent | undefined,
  update: AcpToolCallUpdateEvent,
): AcpToolCallUpdateEvent {
  if (!started) {
    return update;
  }
  const { rawKind: startedRawKind, ...startedRest } = started;
  const kindFields =
    update.kind !== undefined
      ? {
          kind: update.kind,
          ...(update.rawKind !== undefined ? { rawKind: update.rawKind } : {}),
        }
      : startedRawKind !== undefined
        ? { rawKind: startedRawKind }
        : {};
  return {
    ...startedRest,
    ...kindFields,
    ...(update.title !== undefined ? { title: update.title } : {}),
    ...(update.name !== undefined ? { name: update.name } : {}),
    ...(update.status !== undefined ? { status: update.status } : {}),
    ...(update.content !== undefined ? { content: update.content } : {}),
    ...(update.locations !== undefined ? { locations: update.locations } : {}),
    ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {}),
    ...(update.rawOutput !== undefined ? { rawOutput: update.rawOutput } : {}),
  };
}

interface AcpBridgeToolCall {
  tool: AcpInjectedTool;
  arguments: Record<string, unknown>;
}

interface AcpInjectedToolBinding {
  tool: AcpInjectedTool;
  arguments?: Record<string, unknown>;
}

function announcementCarries(
  event: AcpToolCallUpdateEvent,
  call: AcpBridgeToolCall,
): boolean {
  const input = event.rawInput;
  const fields = isJsonObject(input) ? Object.values(input) : [];
  const namesTool =
    event.title?.includes(call.tool.name) === true ||
    event.name === call.tool.name ||
    fields.some(
      (field) => typeof field === "string" && field.includes(call.tool.name),
    );
  return (
    namesTool &&
    (isDeepStrictEqual(input, call.arguments) ||
      fields.some((field) => isDeepStrictEqual(field, call.arguments)))
  );
}

interface AcpOpenToolCall {
  event: AcpToolCallUpdateEvent;
  clientFileWrites?: Extract<AcpToolCallContent, { type: "diff" }>[];
  openedType: DeltaItemShape["type"];
  permissionTitle?: string;
  delegation?: AcpDelegationReport;
}

export function createAcpDeltaTranslator(
  options: AcpDeltaTranslatorOptions = {},
) {
  const dialect = options.dialect ?? GENERIC_ACP_DIALECT;
  const pathOptions = { cwd: options.cwd };
  const mergedToolCalls = new Map<string, AcpOpenToolCall>();
  const fileExistence = new Map<string, Map<string, boolean | undefined>>();
  const filesAddedThisTurn = new Set<string>();

  function noteEditedPaths(key: string, event: AcpToolCallUpdateEvent): void {
    const fileCreatedThisTurn = options.fileCreatedThisTurn;
    if (fileCreatedThisTurn === undefined || event.kind !== "edit") {
      return;
    }
    const seen =
      fileExistence.get(key) ?? new Map<string, boolean | undefined>();
    for (const location of event.locations ?? []) {
      const resolved = resolveAcpToolCallPath(location.path, pathOptions);
      if (seen.has(resolved)) {
        continue;
      }
      const created = fileCreatedThisTurn(resolved);
      if (created === undefined) {
        seen.set(resolved, undefined);
        continue;
      }
      const added = created && !filesAddedThisTurn.has(resolved);
      if (added) {
        filesAddedThisTurn.add(resolved);
      }
      seen.set(resolved, !added);
    }
    if (seen.size > 0) {
      fileExistence.set(key, seen);
    }
  }

  let lastUsageCost: ThreadUsageCost | undefined;
  let lastAgentTitle: string | undefined;

  const openAgentCompactions = new Set<string>();
  const finishedAgentCompactions = new Set<string>();

  let assistantStream:
    | { key: DeltaItemKey; messageId: string | undefined }
    | undefined;
  let thoughtStream:
    | { key: DeltaItemKey; messageId: string | undefined }
    | undefined;

  interface HeldOpenCodeSubagentCall {
    callKey: string;
    toolCallId: string;
    label: string;
    childSessionId?: string;
    sawChild: boolean;
    lastProgress?: string;
  }

  interface OpenCodeChildState {
    id: string;
    title?: string;
    status?: NonNullable<OpenCodeChildSessionUpdate["status"]>;
    errorMessage?: string;
    callKey?: string;
    toolCount: number;
    currentMessageId?: string;
    reportText: string;
    lastReport: string;
    activity?: string;
  }

  const openCodeChildren = new Map<string, OpenCodeChildState>();
  const heldSubagentCalls = new Map<string, HeldOpenCodeSubagentCall>();

  let injectedToolsByName = new Map<string, AcpInjectedTool>();
  const injectedToolBindings = new Map<string, AcpInjectedToolBinding>();
  const unannouncedBridgeCalls = new Map<string, AcpBridgeToolCall[]>();

  function callKey(
    context: AcpDeltaTranslationContext | undefined,
    toolCallId: string,
  ): string {
    return `${context?.threadId ?? ""} ${toolCallId}`;
  }

  function threadCallEntries(
    context: AcpDeltaTranslationContext | undefined,
  ): [string, AcpOpenToolCall][] {
    const prefix = `${context?.threadId ?? ""} `;
    return [...mergedToolCalls.entries()].filter(([key]) =>
      key.startsWith(prefix),
    );
  }

  function withDialectIdentity(
    event: AcpToolCallUpdateEvent,
  ): AcpToolCallUpdateEvent {
    if (dialect.toolIdentity === undefined) {
      return event;
    }
    const identity = dialect.toolIdentity(event);
    if (identity === undefined) {
      return event;
    }
    return {
      ...event,
      ...(event.kind === undefined && identity.kind !== undefined
        ? { kind: identity.kind }
        : {}),
      ...(event.name === undefined && identity.name !== undefined
        ? { name: identity.name }
        : {}),
    };
  }

  function clearThreadCalls(
    context: AcpDeltaTranslationContext | undefined,
  ): void {
    for (const [key] of threadCallEntries(context)) {
      mergedToolCalls.delete(key);
      injectedToolBindings.delete(key);
    }
    unannouncedBridgeCalls.delete(context?.threadId ?? "");
  }

  function hasOpenToolCalls(
    context: AcpDeltaTranslationContext | undefined,
  ): boolean {
    return threadCallEntries(context).length > 0;
  }

  function configureInjectedTools(tools: readonly AcpInjectedTool[]): void {
    injectedToolsByName = new Map(tools.map((tool) => [tool.name, tool]));
  }

  function injectedToolNamedBy(
    event: AcpToolCallUpdateEvent,
  ): AcpInjectedTool | undefined {
    const title = event.title;
    if (title === undefined || injectedToolsByName.size === 0) {
      return undefined;
    }
    for (const tool of injectedToolsByName.values()) {
      if (title.includes(tool.name)) {
        return tool;
      }
    }
    return undefined;
  }

  function identifyAnnouncedCall(
    event: AcpToolCallUpdateEvent,
  ): AcpInjectedTool | undefined {
    if (!isInjectedToolCandidate(event)) {
      return undefined;
    }
    const proxied = proxiedBridgeToolCall(event);
    const proxiedTool =
      proxied === undefined ? undefined : injectedToolsByName.get(proxied.name);
    return proxiedTool ?? injectedToolNamedBy(event);
  }

  function takeUnannouncedBridgeCall(
    context: AcpDeltaTranslationContext | undefined,
    matches: (call: AcpBridgeToolCall) => boolean,
  ): AcpBridgeToolCall | undefined {
    const queue = unannouncedBridgeCalls.get(context?.threadId ?? "") ?? [];
    const index = queue.findIndex(matches);
    return index < 0 ? undefined : queue.splice(index, 1)[0];
  }

  function bindAnnouncedCall(
    context: AcpDeltaTranslationContext | undefined,
    event: AcpToolCallUpdateEvent,
  ): AcpInjectedToolBinding | undefined {
    const identified = identifyAnnouncedCall(event);
    const ran = takeUnannouncedBridgeCall(context, (call) =>
      identified === undefined
        ? announcementCarries(event, call)
        : call.tool.name === identified.name,
    );
    return ran ?? (identified === undefined ? undefined : { tool: identified });
  }

  function noteInjectedToolCall(
    threadId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): void {
    const call: AcpBridgeToolCall = {
      tool: injectedToolsByName.get(toolName) ?? { name: toolName },
      arguments: args,
    };
    const calls = threadCallEntries({ threadId });
    const awaitingRun = calls.filter(([key]) => {
      const binding = injectedToolBindings.get(key);
      return binding?.tool.name === toolName && binding.arguments === undefined;
    });
    const announced =
      awaitingRun.find(([, open]) => announcementCarries(open.event, call)) ??
      awaitingRun[0] ??
      calls.find(
        ([key, open]) =>
          !injectedToolBindings.has(key) &&
          announcementCarries(open.event, call),
      );
    if (announced !== undefined) {
      injectedToolBindings.set(announced[0], call);
      return;
    }
    const queue = unannouncedBridgeCalls.get(threadId) ?? [];
    queue.push(call);
    unannouncedBridgeCalls.set(threadId, queue);
  }

  function classifyCall(
    context: AcpDeltaTranslationContext | undefined,
    event: AcpToolCallUpdateEvent,
  ): AcpClassifiedToolCall {
    const binding = injectedToolBindings.get(
      callKey(context, event.toolCallId),
    );
    if (binding === undefined) {
      const dialectShape = dialect.classifyToolCall?.(event);
      if (dialectShape !== undefined) {
        return dialectShape;
      }
    }
    const ran =
      binding?.arguments === undefined
        ? event
        : { ...event, rawInput: binding.arguments };
    return classifyAcpToolCall(ran, binding?.tool, {
      ...pathOptions,
      existedBefore: fileExistence.get(callKey(context, event.toolCallId)),
    });
  }

  interface AcpFsWriteSnapshot {
    path: string;
    oldText?: string;
    content: string;
  }

  function withClientFileWrites(
    event: AcpToolCallUpdateEvent,
    writes: readonly Extract<AcpToolCallContent, { type: "diff" }>[],
  ): AcpToolCallUpdateEvent {
    if (writes.length === 0) {
      return event;
    }
    const paths = new Set(
      writes.map((write) => resolveAcpToolCallPath(write.path, pathOptions)),
    );
    return {
      ...event,
      content: [
        ...(event.content ?? []).filter(
          (entry) =>
            entry.type !== "diff" ||
            !paths.has(resolveAcpToolCallPath(entry.path, pathOptions)),
        ),
        ...writes,
      ],
    };
  }

  function mergeFsWriteIntoOpenToolCall(
    context: AcpDeltaTranslationContext | undefined,
    write: AcpFsWriteSnapshot,
  ): boolean {
    const writePath = resolveAcpToolCallPath(write.path, pathOptions);
    const fileChangeCalls = threadCallEntries(context).flatMap(
      ([key, open]) => {
        if (open.openedType !== "fileChange") {
          return [];
        }
        const classified = classifyCall(context, open.event);
        return classified.item.type === "fileChange"
          ? [
              {
                key,
                open,
                paths: classified.item.changes.map((change) => change.path),
              },
            ]
          : [];
      },
    );
    const exactMatches = fileChangeCalls.filter(({ paths }) =>
      paths.includes(writePath),
    );
    const pathPendingMatches = fileChangeCalls.filter(
      ({ paths }) => paths.length === 0,
    );
    const matching =
      exactMatches.length === 1
        ? exactMatches[0]
        : exactMatches.length === 0 && pathPendingMatches.length === 1
          ? pathPendingMatches[0]
          : undefined;
    if (matching === undefined) {
      return false;
    }

    const previous = matching.open.clientFileWrites?.find(
      (entry) => resolveAcpToolCallPath(entry.path, pathOptions) === writePath,
    );
    const oldText = previous === undefined ? write.oldText : previous.oldText;
    const diff: Extract<AcpToolCallContent, { type: "diff" }> = {
      type: "diff",
      path: write.path,
      ...(oldText === undefined ? {} : { oldText }),
      newText: write.content,
    };
    const clientFileWrites = [
      ...(matching.open.clientFileWrites ?? []).filter(
        (entry) =>
          resolveAcpToolCallPath(entry.path, pathOptions) !== writePath,
      ),
      diff,
    ];
    mergedToolCalls.set(matching.key, {
      ...matching.open,
      clientFileWrites,
      event: withClientFileWrites(matching.open.event, clientFileWrites),
    });
    return true;
  }

  function toRawEvent(rawEvent: JsonRpcMessage): ProviderRawEvent {
    const parsed = providerRawEventSchema.safeParse(rawEvent);
    if (parsed.success) {
      return parsed.data;
    }
    return {
      jsonrpc: "2.0",
      ...(rawEvent.id !== undefined ? { id: rawEvent.id } : {}),
      method: rawEvent.method,
      params: {
        serializationError:
          "Provider raw event params were not JSON-serializable.",
      },
    };
  }

  function noTurnFallbackFor(rawEvent: JsonRpcMessage): DeltaNoTurnFallback {
    return {
      raw: toRawEvent(rawEvent),
      rawType: acpVisibilityMetadata.describeRawEvent(rawEvent).kind,
    };
  }

  function updateEnvelope(
    context: AcpDeltaTranslationContext | undefined,
    update: AcpSessionUpdate,
  ): JsonRpcMessage {
    return {
      jsonrpc: "2.0",
      method: ACP_UPDATE_METHOD,
      params: {
        ...(context?.threadId ? { threadId: context.threadId } : {}),
        update,
      },
    };
  }

  function suppressedUnhandled(rawEvent: JsonRpcMessage): ThreadDelta[] {
    const fallback = noTurnFallbackFor(rawEvent);
    return [
      {
        kind: "unhandled",
        raw: fallback.raw,
        rawType: fallback.rawType,
        vouchedTurn: false,
        onlyIfNoTurn: true,
      },
    ];
  }

  function unhandledDeltas(rawEvent: JsonRpcMessage): ThreadDelta[] {
    const description = acpVisibilityMetadata.describeRawEvent(rawEvent);
    if (description.coverage !== "unknown") {
      return [];
    }
    return [
      {
        kind: "unhandled",
        raw: toRawEvent(rawEvent),
        rawType: description.kind,
        vouchedTurn: true,
      },
    ];
  }

  function closeThoughtStream(): ThreadDelta {
    const key = thoughtStream?.key ?? { channel: THOUGHT_STREAM_KEY };
    thoughtStream = undefined;
    return {
      kind: "item.textClose",
      key,
      channel: "reasoningText",
    };
  }

  function closeAssistantStream(): ThreadDelta {
    const key = assistantStream?.key ?? { channel: ASSISTANT_STREAM_KEY };
    assistantStream = undefined;
    return {
      kind: "item.textClose",
      key,
      channel: "agentMessage",
    };
  }

  function streamKeyForMessage(
    messageId: string | undefined,
    fallbackChannel: string,
  ): DeltaItemKey {
    return messageId === undefined
      ? { channel: fallbackChannel }
      : { providerItemId: `acp-message:${messageId}` };
  }

  const OPENCODE_CHILD_SESSION_PATTERN = /\(sessionID:\s*([^\s)]+)\)/;
  const OPENCODE_CHILD_REPORT_MAX_CHARS = 8_000;

  function normalizedLabel(label: string): string {
    return label.trim().toLocaleLowerCase();
  }

  function isOpenCodeSubagentDelegation(
    classified: AcpClassifiedToolCall,
  ): classified is AcpClassifiedToolCall & {
    item: Extract<DeltaItemShape, { type: "delegation" }>;
  } {
    return (
      dialect.id === "opencode" &&
      classified.item.type === "delegation" &&
      classified.item.background
    );
  }

  function extractOpenCodeChildSessionId(
    event: AcpToolCallUpdateEvent,
  ): string | undefined {
    const output = extractAcpToolCallOutputText(
      dialect.normalizeToolCallEvent?.(event, event) ?? event,
    );
    if (output === undefined) {
      return undefined;
    }
    return OPENCODE_CHILD_SESSION_PATTERN.exec(output)?.[1];
  }

  function findOpenCodeChildForHeldCall(
    held: HeldOpenCodeSubagentCall,
  ): OpenCodeChildState | undefined {
    if (held.childSessionId !== undefined) {
      const byId = openCodeChildren.get(held.childSessionId);
      if (byId !== undefined) {
        return byId;
      }
    }
    const wanted = normalizedLabel(held.label);
    const matching = [...openCodeChildren.values()].filter(
      (child) =>
        child.callKey === undefined &&
        child.title !== undefined &&
        normalizedLabel(child.title) === wanted,
    );
    return matching.length === 1 ? matching[0] : undefined;
  }

  function findHeldCallForOpenCodeChild(
    child: OpenCodeChildState,
  ): HeldOpenCodeSubagentCall | undefined {
    if (child.callKey !== undefined) {
      const held = heldSubagentCalls.get(child.callKey);
      if (held !== undefined) {
        return held;
      }
    }
    for (const held of heldSubagentCalls.values()) {
      if (held.childSessionId === child.id) {
        return held;
      }
    }
    if (child.title === undefined) {
      return undefined;
    }
    const wanted = normalizedLabel(child.title);
    const matching = [...heldSubagentCalls.values()].filter(
      (held) =>
        held.childSessionId === undefined &&
        normalizedLabel(held.label) === wanted,
    );
    return matching.length === 1 ? matching[0] : undefined;
  }

  function attachOpenCodeChild(
    held: HeldOpenCodeSubagentCall,
    child: OpenCodeChildState,
  ): void {
    held.childSessionId = child.id;
    held.sawChild = true;
    child.callKey = held.callKey;
  }

  function emitOpenCodeChildProgress(
    held: HeldOpenCodeSubagentCall,
    child: OpenCodeChildState,
    summary: string,
  ): ThreadDelta[] {
    const label = child.title ?? held.label;
    held.label = label;
    const key = `${label}\u0000${summary}`;
    if (held.lastProgress === key) {
      return [];
    }
    held.lastProgress = key;
    return [
      {
        kind: "item.progress",
        key: { providerItemId: held.toolCallId },
        snapshot: {
          type: "delegation",
          childRef: child.id,
          label,
          background: true,
          summary,
        },
      },
    ];
  }

  function openCodeChildFinalSummary(
    child: OpenCodeChildState,
  ): string | undefined {
    const raw =
      child.status === "failed" && child.errorMessage !== undefined
        ? child.errorMessage
        : child.reportText.trim() ||
          child.lastReport.trim() ||
          child.activity ||
          "";
    if (raw.length === 0) {
      return undefined;
    }
    return raw.length > OPENCODE_CHILD_REPORT_MAX_CHARS
      ? `${raw.slice(0, OPENCODE_CHILD_REPORT_MAX_CHARS)}\n… [truncated]`
      : raw;
  }

  function mapOpenCodeChildStatus(
    status: NonNullable<OpenCodeChildSessionUpdate["status"]>,
  ): ThreadEventItemStatus {
    switch (status) {
      case "completed":
        return "completed";
      case "failed":
        return "failed";
      case "interrupted":
        return "interrupted";
      default:
        return "pending";
    }
  }

  function closeOpenCodeChildDelegation(
    held: HeldOpenCodeSubagentCall,
    child: OpenCodeChildState,
  ): ThreadDelta[] {
    heldSubagentCalls.delete(held.callKey);
    const summary = openCodeChildFinalSummary(child);
    return [
      {
        kind: "item.close",
        key: { providerItemId: held.toolCallId },
        status: mapOpenCodeChildStatus(child.status ?? "completed"),
        item: {
          type: "delegation",
          childRef: child.id,
          label: child.title ?? held.label,
          background: true,
          ...(summary === undefined ? {} : { summary }),
        },
      },
    ];
  }

  function stripOpenCodeChildTitlePrefix(
    title: string,
    childTitle: string | undefined,
  ): string {
    if (childTitle === undefined || childTitle.length === 0) {
      return title;
    }
    const prefix = `${childTitle}: `;
    return title.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())
      ? title.slice(prefix.length)
      : title;
  }

  function ingestOpenCodeChildText(
    child: OpenCodeChildState,
    messageId: string | undefined,
    text: string,
  ): void {
    if (child.currentMessageId !== messageId) {
      const previous = child.reportText.trim();
      if (previous.length > 0) {
        child.lastReport = previous;
      }
      child.currentMessageId = messageId;
      child.reportText = "";
    }
    child.reportText += text;
    if (child.reportText.length > OPENCODE_CHILD_REPORT_MAX_CHARS) {
      child.reportText = child.reportText.slice(
        0,
        OPENCODE_CHILD_REPORT_MAX_CHARS,
      );
    }
  }

  function drainUnclaimedHeldSubagentCalls(
    context: AcpDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const prefix = `${context?.threadId ?? ""} `;
    const deltas: ThreadDelta[] = [];
    for (const [key, held] of [...heldSubagentCalls]) {
      if (!key.startsWith(prefix) || held.sawChild) {
        continue;
      }
      heldSubagentCalls.delete(key);
      deltas.push({
        kind: "item.close",
        key: { providerItemId: held.toolCallId },
        status: "completed",
        item: {
          type: "delegation",
          childRef: held.childSessionId ?? held.toolCallId,
          label: held.label,
          background: true,
        },
      });
    }
    return deltas;
  }

  interface AcpCloseArgs {
    context: AcpDeltaTranslationContext | undefined;
    event: AcpToolCallUpdateEvent;
    status: ThreadEventItemStatus;
    permissionTitle?: string | undefined;
    delegation?: AcpDelegationReport | undefined;
    openedType?: DeltaItemShape["type"] | undefined;
    noTurnFallback?: DeltaNoTurnFallback;
  }

  function withDelegationReport(
    classified: AcpClassifiedToolCall,
    report: AcpDelegationReport | undefined,
  ): AcpClassifiedToolCall {
    if (report === undefined || classified.item.type !== "delegation") {
      return classified;
    }
    return {
      item: {
        ...classified.item,
        childRef: report.childRef,
        label: report.label,
      },
      presentation: delegationPresentation({
        label: report.label,
        ...(report.detail === undefined ? {} : { detail: report.detail }),
      }),
    };
  }

  function withPermissionTitle(
    classified: AcpClassifiedToolCall,
    permissionTitle: string | undefined,
  ): AcpClassifiedToolCall {
    const title =
      permissionTitle === undefined
        ? undefined
        : presentationTitle(permissionTitle);
    return title === undefined || classified.presentation === undefined
      ? classified
      : {
          item: classified.item,
          presentation: { ...classified.presentation, title },
        };
  }

  function toolCallClose(args: AcpCloseArgs): ThreadDelta[] {
    const classified = withPermissionTitle(
      withDelegationReport(
        classifyCall(args.context, args.event),
        args.delegation,
      ),
      args.permissionTitle,
    );
    const callId = callKey(args.context, args.event.toolCallId);
    const drawnBeforeBound =
      injectedToolBindings.has(callId) &&
      args.openedType !== undefined &&
      args.openedType !== classified.item.type;
    injectedToolBindings.delete(callId);
    fileExistence.delete(callId);
    const closeFields =
      classified.item.type === "command"
        ? commandCloseFields(args.event, args.status)
        : genericCloseFields(args.event);
    const key = { providerItemId: args.event.toolCallId };
    const noTurnFallback = args.noTurnFallback
      ? { noTurnFallback: args.noTurnFallback }
      : {};
    const close: ThreadDelta = {
      kind: "item.close",
      key,
      status: args.status,
      ...closeFields,
      item: classified.item,
      presentation: classified.presentation,
      ...noTurnFallback,
    };
    if (!drawnBeforeBound) {
      return [close];
    }
    return [
      {
        kind: "item.open",
        key,
        item: classified.item,
        presentation: classified.presentation,
        ...noTurnFallback,
      },
      close,
    ];
  }

  function commandCloseFields(
    event: AcpToolCallUpdateEvent,
    status: ThreadEventItemStatus,
  ): Pick<
    Extract<ThreadDelta, { kind: "item.close" }>,
    "aggregatedOutput" | "exitCode" | "resultText"
  > {
    const normalizedEvent =
      dialect.normalizeCommandEvent?.(event, event) ?? event;
    const result =
      dialect.commandResult?.(normalizedEvent) ??
      extractAcpCommandResult(normalizedEvent);
    const exitCode = result.exitCode ?? (status === "failed" ? 1 : undefined);
    return {
      ...(result.output === undefined
        ? {}
        : { aggregatedOutput: result.output, resultText: result.output }),
      ...(exitCode === undefined ? {} : { exitCode }),
    };
  }

  function genericCloseFields(
    event: AcpToolCallUpdateEvent,
  ): Pick<Extract<ThreadDelta, { kind: "item.close" }>, "resultText"> {
    const normalizedEvent =
      dialect.normalizeToolCallEvent?.(event, event) ?? event;
    const outputText = extractAcpToolCallOutputText(normalizedEvent);
    return outputText === undefined ? {} : { resultText: outputText };
  }

  function drainOpenToolCalls(
    context: AcpDeltaTranslationContext | undefined,
    status: ThreadEventItemStatus,
  ): ThreadDelta[] {
    const deltas: ThreadDelta[] = [];
    for (const [key, open] of threadCallEntries(context)) {
      mergedToolCalls.delete(key);
      deltas.push(
        ...toolCallClose({
          context,
          event: open.event,
          status,
          permissionTitle: open.permissionTitle,
          delegation: open.delegation,
          openedType: open.openedType,
        }),
      );
    }
    return deltas;
  }

  function flushOpenTurnWork(
    context: AcpDeltaTranslationContext | undefined,
    status: ThreadEventItemStatus,
  ): ThreadDelta[] {
    return [
      closeThoughtStream(),
      closeAssistantStream(),
      ...drainOpenToolCalls(context, status),
      ...drainUnclaimedHeldSubagentCalls(context),
    ];
  }

  function agentCompactionKey(compactionId: string): DeltaItemKey {
    return {
      channel: "compaction",
      providerItemId: `compaction:${compactionId}`,
    };
  }

  function agentCompactionFailure(
    status: string,
    error: string | undefined,
  ): ThreadDelta | undefined {
    switch (status) {
      case "failed":
        return {
          kind: "provider.error",
          message: "Context compaction failed",
          detail: error ?? "The agent reported that context compaction failed",
        };
      case "cancelled":
        return {
          kind: "provider.error",
          message: "Context compaction interrupted",
          detail: error ?? "The agent cancelled context compaction",
        };
      default:
        return undefined;
    }
  }

  function translateCompactionUpdate(
    update: AcpSessionUpdate,
    context: AcpDeltaTranslationContext | undefined,
    rawEvent: JsonRpcMessage,
  ): ThreadDelta[] {
    const parsed = acpCompactionUpdateSchema.safeParse(update);
    if (!parsed.success) {
      return suppressedUnhandled(rawEvent);
    }
    const { compactionId, status, error } = parsed.data;
    const compactionKey = callKey(context, compactionId);
    if (finishedAgentCompactions.has(compactionKey)) {
      return [];
    }
    const deltas: ThreadDelta[] = [];
    if (!openAgentCompactions.has(compactionKey)) {
      openAgentCompactions.add(compactionKey);
      deltas.push(closeThoughtStream(), closeAssistantStream(), {
        kind: "item.open",
        key: agentCompactionKey(compactionId),
        item: { type: "compaction" },
        presentation: COMPACTION_PRESENTATION,
        noTurnFallback: noTurnFallbackFor(rawEvent),
      });
    }
    const failure = agentCompactionFailure(status, error || undefined);
    if (status !== "completed" && failure === undefined) {
      return deltas;
    }
    openAgentCompactions.delete(compactionKey);
    finishedAgentCompactions.add(compactionKey);
    if (failure !== undefined) {
      return [...deltas, failure];
    }
    return [
      ...deltas,
      {
        kind: "item.close",
        key: agentCompactionKey(compactionId),
        status: "completed",
        item: { type: "compaction" },
        presentation: COMPACTION_PRESENTATION,
      },
      {
        kind: "context.compacted",
        noTurnFallback: noTurnFallbackFor(rawEvent),
      },
    ];
  }

  function translateUpdate(
    update: AcpSessionUpdate,
    context: AcpDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    if (isProjectedChildSessionUpdate(update)) {
      return [];
    }
    const rawEvent = updateEnvelope(context, update);

    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const parsed = acpAgentMessageChunkUpdateSchema.safeParse(update);
        const text = parsed.success
          ? extractAcpContentText(parsed.data.content)
          : undefined;
        if (text === undefined) {
          return suppressedUnhandled(rawEvent);
        }
        const messageId = parsed.success ? parsed.data.messageId : undefined;
        const deltas: ThreadDelta[] = [];
        if (
          assistantStream !== undefined &&
          assistantStream.messageId !== messageId
        ) {
          deltas.push(closeAssistantStream());
        }
        deltas.push(closeThoughtStream());
        const key = streamKeyForMessage(messageId, ASSISTANT_STREAM_KEY);
        assistantStream = { key, messageId };
        deltas.push({
          kind: "item.textDelta",
          key,
          channel: "agentMessage",
          text,
          noTurnFallback: noTurnFallbackFor(rawEvent),
        });
        return deltas;
      }

      case "agent_thought_chunk": {
        const parsed = acpAgentThoughtChunkUpdateSchema.safeParse(update);
        const text = parsed.success
          ? extractAcpContentText(parsed.data.content)
          : undefined;
        if (text === undefined) {
          return suppressedUnhandled(rawEvent);
        }
        const messageId = parsed.success ? parsed.data.messageId : undefined;
        const deltas: ThreadDelta[] = [];
        if (
          thoughtStream !== undefined &&
          thoughtStream.messageId !== messageId
        ) {
          deltas.push(closeThoughtStream());
        }
        const key = streamKeyForMessage(messageId, THOUGHT_STREAM_KEY);
        thoughtStream = { key, messageId };
        deltas.push({
          kind: "item.textDelta",
          key,
          channel: "reasoningText",
          text,
          noTurnFallback: noTurnFallbackFor(rawEvent),
        });
        return deltas;
      }

      case "tool_call": {
        const parsed = acpToolCallUpdateEventSchema.safeParse(update);
        if (!parsed.success) {
          return suppressedUnhandled(rawEvent);
        }
        const event = withDialectIdentity(parsed.data);
        const flush = [closeThoughtStream(), closeAssistantStream()];
        const announcedKey = callKey(context, event.toolCallId);
        const bound = bindAnnouncedCall(context, event);
        if (bound !== undefined) {
          injectedToolBindings.set(announcedKey, bound);
        }
        noteEditedPaths(announcedKey, event);
        if (isTerminalAcpStatus(event.status)) {
          return [
            ...flush,
            ...toolCallClose({
              context,
              event,
              status: mapAcpToolCallStatus(event.status),
              noTurnFallback: noTurnFallbackFor(rawEvent),
            }),
          ];
        }
        const classified = classifyCall(context, event);
        mergedToolCalls.set(announcedKey, {
          event,
          openedType: classified.item.type,
        });
        return [
          ...flush,
          {
            kind: "item.open",
            key: {
              providerItemId: event.toolCallId,
            },
            item: classified.item,
            presentation: classified.presentation,
            noTurnFallback: noTurnFallbackFor(rawEvent),
          },
        ];
      }

      case "tool_call_update": {
        const parsed = acpToolCallUpdateEventSchema.safeParse(update);
        if (!parsed.success) {
          return suppressedUnhandled(rawEvent);
        }
        const event = withDialectIdentity(parsed.data);
        const key = callKey(context, event.toolCallId);
        const open = mergedToolCalls.get(key);
        const merged = withClientFileWrites(
          mergeAcpToolCallEvents(open?.event, event),
          open?.clientFileWrites ?? [],
        );
        noteEditedPaths(key, merged);
        if (open !== undefined && !injectedToolBindings.has(key)) {
          const ran = takeUnannouncedBridgeCall(context, (call) =>
            announcementCarries(merged, call),
          );
          if (ran !== undefined) {
            injectedToolBindings.set(key, ran);
          }
        }
        if (isTerminalAcpStatus(merged.status)) {
          const classified = classifyCall(context, merged);
          if (
            merged.status === "completed" &&
            isOpenCodeSubagentDelegation(classified)
          ) {
            mergedToolCalls.delete(key);
            injectedToolBindings.delete(key);
            fileExistence.delete(key);
            const childSessionId = extractOpenCodeChildSessionId(merged);
            const held: HeldOpenCodeSubagentCall = {
              callKey: key,
              toolCallId: merged.toolCallId,
              label: classified.item.label,
              ...(childSessionId === undefined ? {} : { childSessionId }),
              sawChild: false,
            };
            heldSubagentCalls.set(key, held);
            const openedDelta: ThreadDelta[] =
              open === undefined
                ? [
                    {
                      kind: "item.open",
                      key: { providerItemId: merged.toolCallId },
                      item: classified.item,
                    },
                  ]
                : [];
            const child = findOpenCodeChildForHeldCall(held);
            if (child !== undefined) {
              attachOpenCodeChild(held, child);
              if (
                child.status === "completed" ||
                child.status === "failed" ||
                child.status === "interrupted"
              ) {
                return [
                  ...openedDelta,
                  ...closeOpenCodeChildDelegation(held, child),
                ];
              }
              return [
                ...openedDelta,
                ...emitOpenCodeChildProgress(
                  held,
                  child,
                  child.activity ?? "Working",
                ),
              ];
            }
            return openedDelta;
          }
          mergedToolCalls.delete(key);
          return toolCallClose({
            context,
            event: merged,
            status: mapAcpToolCallStatus(merged.status),
            permissionTitle: open?.permissionTitle,
            delegation: open?.delegation,
            openedType: open?.openedType,
            noTurnFallback: noTurnFallbackFor(rawEvent),
          });
        }
        const classified = classifyCall(context, merged);
        const mergedType = classified.item.type;
        const previous =
          open === undefined ? undefined : classifyCall(context, open.event);
        const refreshed: ThreadDelta[] = [];
        if (
          previous !== undefined &&
          toolItemRefreshNeeded(previous, classified)
        ) {
          refreshed.push({
            kind: "item.open",
            key: { providerItemId: event.toolCallId },
            item: classified.item,
            presentation: classified.presentation,
            noTurnFallback: noTurnFallbackFor(rawEvent),
          });
        }
        const openedType =
          refreshed.length > 0 ? mergedType : (open?.openedType ?? mergedType);
        mergedToolCalls.set(key, {
          event: merged,
          openedType,
          ...(open?.permissionTitle === undefined
            ? {}
            : { permissionTitle: open.permissionTitle }),
          ...(open?.delegation === undefined
            ? {}
            : { delegation: open.delegation }),
          ...(open?.clientFileWrites === undefined
            ? {}
            : { clientFileWrites: open.clientFileWrites }),
        });
        if (
          event.status === "in_progress" &&
          mergedType === "command" &&
          openedType === "command"
        ) {
          const normalizedEvent =
            dialect.normalizeCommandEvent?.(event, merged) ?? event;
          const streamed = extractAcpStreamedCommandOutput(normalizedEvent);
          if (streamed === undefined) {
            return refreshed.length === 0
              ? suppressedUnhandled(rawEvent)
              : refreshed;
          }
          return [
            ...refreshed,
            {
              kind: "command.outputSnapshot",
              key: { providerItemId: event.toolCallId },
              text: streamed,
            },
          ];
        }
        const progressEvent =
          dialect.normalizeToolCallEvent?.(event, merged) ?? event;
        const progressText = extractAcpToolCallOutputText(progressEvent);
        if (progressText === undefined) {
          return refreshed.length === 0
            ? suppressedUnhandled(rawEvent)
            : refreshed;
        }
        if (mergedType !== "command" && mergedType !== "fileChange") {
          return [
            ...refreshed,
            {
              kind: "item.progress",
              key: {
                providerItemId: event.toolCallId,
              },
              message: progressText,
              noTurnFallback: noTurnFallbackFor(rawEvent),
            },
          ];
        }
        return refreshed.length === 0
          ? suppressedUnhandled(rawEvent)
          : refreshed;
      }

      case "plan": {
        const parsed = acpPlanUpdateSchema.safeParse(update);
        if (!parsed.success) {
          return suppressedUnhandled(rawEvent);
        }
        const steps: ThreadEventPlanStep[] = parsed.data.entries.map(
          (entry) => ({
            step: entry.content,
            ...(entry.status
              ? { status: ACP_PLAN_STEP_STATUS_BY_ENTRY_STATUS[entry.status] }
              : {}),
          }),
        );
        return [
          {
            kind: "item.close",
            key: { channel: PLAN_STEPS_CHANNEL },
            status: "completed",
            item: { type: "planSteps", steps },
            presentation: planStepsPresentation(steps),
            noTurnFallback: noTurnFallbackFor(rawEvent),
          },
        ];
      }

      case "usage_update": {
        const parsed = acpUsageUpdateSchema.safeParse(update);
        if (!parsed.success) {
          return [];
        }
        const cost = threadUsageCostSchema.safeParse(parsed.data["cost"]);
        if (cost.success) {
          lastUsageCost = cost.data;
        }
        return [
          {
            kind: "contextWindow",
            used: parsed.data.used,
            size: parsed.data.size,
            estimated: false,
            attach: "open",
            ...(lastUsageCost === undefined ? {} : { cost: lastUsageCost }),
          },
        ];
      }

      case "compaction_update":
        return translateCompactionUpdate(update, context, rawEvent);

      case "session_info_update": {
        const title = isJsonObject(update) ? update["title"] : undefined;
        if (
          typeof title !== "string" ||
          title.trim() === "" ||
          title.trimStart().startsWith(SYSTEM_INSTRUCTIONS_OPEN_TAG) ||
          title === lastAgentTitle
        ) {
          return [];
        }
        lastAgentTitle = title;
        return [{ kind: "thread.name", name: title, source: "agent" }];
      }

      default:
        return unhandledDeltas(rawEvent);
    }
  }

  function turnStatusForStopReason(
    stopReason: AcpStopReason,
  ): ThreadEventTurnStatus {
    return stopReason === "cancelled" ? "interrupted" : "completed";
  }

  function stopReasonNotice(
    stopReason: AcpStopReason,
  ): { summary: string; details?: string } | undefined {
    switch (stopReason) {
      case "end_turn":
      case "cancelled":
        return undefined;
      case "max_tokens":
        return {
          summary: "The agent stopped at its output limit",
          details:
            "The model reached its maximum output length before finishing this turn.",
        };
      case "max_turn_requests":
        return {
          summary: "The agent stopped at its request limit",
          details:
            "The agent reached its limit of model requests for a single turn.",
        };
      case "refusal":
        return { summary: "The agent declined to continue" };
      default:
        return {
          summary: "The agent stopped the turn",
          details: `Stop reason: ${stopReason}`,
        };
    }
  }

  function itemStatusForTurnStatus(
    status: ThreadEventTurnStatus,
  ): ThreadEventItemStatus {
    return status === "completed"
      ? "completed"
      : status === "interrupted"
        ? "interrupted"
        : "failed";
  }

  function translateTurnCompleted(
    stopReason: AcpStopReason,
    context: AcpDeltaTranslationContext | undefined,
  ): ThreadDelta[] {
    const status = turnStatusForStopReason(stopReason);
    const notice = stopReasonNotice(stopReason);
    return [
      ...flushOpenTurnWork(context, itemStatusForTurnStatus(status)),
      ...(notice === undefined
        ? []
        : ([
            {
              kind: "provider.warning",
              summary: notice.summary,
              ...(notice.details === undefined
                ? {}
                : { details: notice.details }),
              vouchedTurn: true,
            },
          ] satisfies ThreadDelta[])),
      { kind: "turn.boundary", status, claimIfIdle: true },
    ];
  }

  function translateAcpEvent(
    event: ProviderRuntimeEvent,
    context?: AcpDeltaTranslationContext,
  ): ThreadDelta[] {
    const errorEnvelope = errorEnvelopeSchema.safeParse(event);
    if (errorEnvelope.success) {
      const closed = flushOpenTurnWork(context, "failed");
      clearThreadCalls(context);
      return [
        ...closed,
        {
          kind: "provider.error",
          message: "Provider error",
          detail: errorEnvelope.data.params?.message ?? "unknown error",
          settlesTurn: true,
        },
      ];
    }

    const envelope = jsonRpcEnvelopeSchema.safeParse(event);
    if (!envelope.success) {
      return [];
    }

    switch (envelope.data.method) {
      case ACP_TURN_STARTED_METHOD: {
        const params = acpTurnStartedNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        const closed = flushOpenTurnWork(context, "interrupted");
        clearThreadCalls(context);
        filesAddedThisTurn.clear();
        return [...closed, { kind: "turn.open" }];
      }

      case ACP_PROMPT_INTERRUPTED_METHOD: {
        const params = acpTurnStartedNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        return flushOpenTurnWork(context, "interrupted");
      }

      case ACP_TURN_COMPLETED_METHOD: {
        const params = acpTurnCompletedNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        return translateTurnCompleted(params.data.stopReason, context);
      }

      case ACP_COMPACTION_STARTED_METHOD: {
        const params = acpTurnStartedNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        const closed = flushOpenTurnWork(context, "interrupted");
        clearThreadCalls(context);
        return [
          ...closed,
          { kind: "turn.open" },
          {
            kind: "item.open",
            key: { channel: "compaction" },
            item: { type: "compaction" },
            presentation: COMPACTION_PRESENTATION,
          },
        ];
      }

      case ACP_COMPACTION_COMPLETED_METHOD: {
        const params = acpCompactionCompletedNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        const status = params.data.status;
        const turnStatus: ThreadEventTurnStatus =
          status === "skipped" ? "completed" : status;
        return [
          ...flushOpenTurnWork(context, itemStatusForTurnStatus(turnStatus)),
          ...(status === "completed"
            ? ([{ kind: "context.compacted" }] as ThreadDelta[])
            : []),
          ...(status === "skipped"
            ? ([
                {
                  kind: "provider.warning",
                  category: "compaction-skipped",
                  summary: "Context compaction skipped",
                  details: params.data.detail,
                  vouchedTurn: true,
                },
              ] as ThreadDelta[])
            : []),
          {
            kind: "turn.boundary",
            status: turnStatus,
            ...(status === "failed"
              ? { error: { message: params.data.error } }
              : {}),
          },
        ];
      }

      case ACP_UPDATE_METHOD: {
        const params = acpUpdateNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        return translateUpdate(params.data.update, context);
      }

      case ACP_FS_WRITE_METHOD: {
        const params = acpFsWriteNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        if (mergeFsWriteIntoOpenToolCall(context, params.data)) {
          return [];
        }
        const rawEvent: JsonRpcMessage = {
          jsonrpc: "2.0",
          method: ACP_FS_WRITE_METHOD,
          params: params.data,
        };
        return [
          {
            kind: "item.close",
            key: { channel: "fs-write" },
            status: "completed",
            item: {
              type: "fileChange",
              changes: [
                {
                  path: params.data.path,
                  kind: params.data.kind,
                  ...(params.data.oldText === undefined
                    ? {}
                    : { oldText: params.data.oldText }),
                  newText: params.data.content,
                },
              ],
            },
            presentation: fileChangePresentation({
              verb: params.data.kind,
              paths: [params.data.path],
            }),
            noTurnFallback: noTurnFallbackFor(rawEvent),
          },
        ];
      }

      case ACP_WARNING_METHOD: {
        const params = acpWarningNotificationParamsSchema.safeParse(
          envelope.data.params,
        );
        if (!params.success) {
          return [];
        }
        return [
          {
            kind: "provider.warning",
            summary: params.data.summary,
            ...(params.data.details ? { details: params.data.details } : {}),
            vouchedTurn: true,
          },
        ];
      }

      default:
        return unhandledDeltas({
          jsonrpc: "2.0",
          method: envelope.data.method,
          ...(envelope.data.params ? { params: envelope.data.params } : {}),
        });
    }
  }

  function notePermissionToolCall(
    threadId: string,
    toolCall: AcpPermissionToolCallInput,
  ): AcpBoundPermissionToolCall {
    const context = { threadId };
    const ownKey = callKey(context, toolCall.toolCallId);
    let boundKey: string | undefined = mergedToolCalls.has(ownKey)
      ? ownKey
      : undefined;
    if (boundKey === undefined) {
      const sameKind = threadCallEntries(context).filter(
        ([, open]) =>
          toolCall.kind !== undefined && open.event.kind === toolCall.kind,
      );
      boundKey = sameKind.length === 1 ? sameKind[0]?.[0] : undefined;
    }
    const open =
      boundKey === undefined ? undefined : mergedToolCalls.get(boundKey);
    if (boundKey === undefined || open === undefined) {
      return { toolCallId: toolCall.toolCallId, event: undefined };
    }
    if (classifyCall(context, open.event).item.type !== "tool") {
      return { toolCallId: open.event.toolCallId, event: open.event };
    }
    const kind =
      toolCall.kind !== undefined &&
      (toolCall.kind !== "other" || open.event.kind === undefined)
        ? toolCall.kind
        : undefined;
    const merged = mergeAcpToolCallEvents(open.event, {
      sessionUpdate: "tool_call_update",
      toolCallId: open.event.toolCallId,
      ...(toolCall.title !== undefined ? { title: toolCall.title } : {}),
      ...(kind !== undefined ? { kind } : {}),
      ...(kind === "other" && toolCall.rawKind !== undefined
        ? { rawKind: toolCall.rawKind }
        : {}),
      ...(toolCall.locations !== undefined
        ? { locations: toolCall.locations }
        : {}),
      ...(toolCall.rawInput !== undefined
        ? { rawInput: toolCall.rawInput }
        : {}),
      ...(toolCall.rawOutput !== undefined
        ? { rawOutput: toolCall.rawOutput }
        : {}),
    });
    if (classifyCall(context, merged).item.type === open.openedType) {
      mergedToolCalls.set(boundKey, { ...open, event: merged });
      return { toolCallId: merged.toolCallId, event: merged };
    }
    mergedToolCalls.set(boundKey, {
      ...open,
      ...(toolCall.title === undefined
        ? {}
        : { permissionTitle: toolCall.title }),
    });
    return { toolCallId: open.event.toolCallId, event: merged };
  }

  function noteDelegationReport(
    threadId: string,
    report: AcpDelegationReport,
  ): ThreadDelta[] {
    const context = { threadId };
    const key = callKey(context, report.toolCallId);
    const open = mergedToolCalls.get(key);
    if (open === undefined) {
      return [];
    }
    const classified = classifyCall(context, open.event);
    if (classified.item.type !== "delegation") {
      return [];
    }
    const item: DeltaItemShape = {
      ...classified.item,
      childRef: report.childRef,
      label: report.label,
    };
    mergedToolCalls.set(key, { ...open, delegation: report });
    return [
      {
        kind: "item.open",
        key: { providerItemId: report.toolCallId },
        item,
        presentation: delegationPresentation({
          label: report.label,
          ...(report.detail === undefined ? {} : { detail: report.detail }),
        }),
      },
    ];
  }

  function noteOpenCodeChildUpdate(
    threadId: string,
    update: OpenCodeChildSessionUpdate,
  ): ThreadDelta[] {
    if (dialect.id !== "opencode") {
      return [];
    }
    let child = openCodeChildren.get(update.childSessionId);
    if (child === undefined) {
      child = {
        id: update.childSessionId,
        toolCount: 0,
        reportText: "",
        lastReport: "",
      };
      openCodeChildren.set(child.id, child);
    }
    if (update.title !== undefined && update.title.trim().length > 0) {
      child.title = update.title;
    }
    const held = findHeldCallForOpenCodeChild(child);
    if (held !== undefined) {
      attachOpenCodeChild(held, child);
    }
    if (update.type === "status") {
      const status = update.status;
      if (status === undefined) {
        return [];
      }
      child.status = status;
      if (
        update.error?.message !== undefined &&
        update.error.message.trim().length > 0
      ) {
        child.errorMessage = update.error.message;
      }
      if (status === "created" || status === "running") {
        if (child.activity === undefined) {
          child.activity = status === "created" ? "Starting" : "Working";
        }
        return held === undefined
          ? []
          : emitOpenCodeChildProgress(held, child, child.activity);
      }
      if (
        status === "completed" ||
        status === "failed" ||
        status === "interrupted"
      ) {
        if (held === undefined) {
          return [];
        }
        openCodeChildren.delete(child.id);
        return closeOpenCodeChildDelegation(held, child);
      }
      return [];
    }
    if (update.type !== "update" || update.update === undefined) {
      return [];
    }
    const childUpdate = update.update;
    switch (childUpdate.sessionUpdate) {
      case "tool_call": {
        const parsed = acpToolCallUpdateEventSchema.safeParse(childUpdate);
        if (!parsed.success) {
          return [];
        }
        child.toolCount += 1;
        const toolName = parsed.data.name ?? parsed.data.kind ?? "tool";
        const rawTitle = parsed.data.title;
        const title =
          rawTitle === undefined
            ? toolName
            : stripOpenCodeChildTitlePrefix(rawTitle, child.title);
        const activity =
          title === toolName ? toolName : `${toolName}: ${title}`;
        child.activity =
          child.toolCount > 1
            ? `${activity} \u00b7 ${child.toolCount} tools`
            : activity;
        return held === undefined
          ? []
          : emitOpenCodeChildProgress(held, child, child.activity);
      }
      case "agent_message_chunk": {
        const parsed = acpAgentMessageChunkUpdateSchema.safeParse(childUpdate);
        const text = parsed.success
          ? extractAcpContentText(parsed.data.content)
          : undefined;
        if (text === undefined || text.length === 0) {
          return [];
        }
        ingestOpenCodeChildText(
          child,
          parsed.success ? parsed.data.messageId : undefined,
          text,
        );
        if (child.activity !== "Writing report") {
          child.activity = "Writing report";
          return held === undefined
            ? []
            : emitOpenCodeChildProgress(held, child, child.activity);
        }
        return [];
      }
      case "agent_thought_chunk": {
        if (child.activity === "Thinking") {
          return [];
        }
        child.activity = "Thinking";
        return held === undefined
          ? []
          : emitOpenCodeChildProgress(held, child, child.activity);
      }
      default:
        return [];
    }
  }

  function getInjectedToolBinding(
    threadId: string,
    toolCallId: string,
  ): AcpInjectedTool | undefined {
    return injectedToolBindings.get(callKey({ threadId }, toolCallId))?.tool;
  }

  return {
    configureInjectedTools,
    getInjectedToolBinding,
    hasOpenToolCalls,
    noteDelegationReport,
    noteInjectedToolCall,
    noteOpenCodeChildUpdate,
    notePermissionToolCall,
    translateAcpEvent,
  };
}

export type AcpDeltaTranslator = ReturnType<typeof createAcpDeltaTranslator>;
