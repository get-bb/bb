import {
  createEventId,
  findStoredEventRow,
  getAppSettings,
  getEnvironment,
  getLatestCompletedThreadSessionBoundary,
  getThread,
  getThreadExecutionOverride,
  hasLiveQueuedRetry,
  listCompletedThreadProviderSwitches,
  setThreadExecutionOverride,
  type DbConnection,
} from "@bb/db";
import {
  THREAD_PROVIDER_SWITCH_OPERATION,
  permissionModeValues,
  providerSwitchOperationMetadataSchema,
  systemOperationEventDataSchema,
  threadScope,
  type CompletedTurnDisplay,
  type PermissionMode,
  type PromptInput,
  type ProviderSwitchOperationMetadata,
  type ReasoningLevel,
  type Thread,
} from "@bb/domain";
import type { TimelineConversationRow } from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { isServerPlacedProvider } from "./server-placed-thread.js";
import { listThreadConversationRowsForHandover } from "./timeline.js";
import { withThreadContextClearGuard } from "./thread-context-mutation-guard.js";
import {
  appendThreadEventInTransaction,
  getLastExecutionOptions,
} from "./thread-events.js";
import {
  loadThreadProviderModels,
  resolveThreadExecutionOverrideUpdate,
} from "./thread-execution-override.js";
import { normalizeRecordedPermissionMode } from "./thread-default-policy.js";
import { stopThreadForCurrentState } from "./thread-lifecycle.js";
import { buildThreadStatusChangeMetadata } from "./thread-runtime-display.js";
import { resolveThreadCompletedTurnDisplay } from "./thread-timeline-windows.js";

export interface ProviderSwitchRequest {
  providerId: string;
  model: string | undefined;
  reasoningLevel: ReasoningLevel | undefined;
}

export interface ProviderSwitchResult {
  thread: Thread;
  /**
   * Set when the thread's last permission mode is one the new provider does
   * not offer: the next turn must run in this (more restrictive) mode instead.
   */
  permissionMode: PermissionMode | null;
}

/**
 * Moves an idle thread to another provider in place. The current provider
 * session stops, the thread's provider and sticky model change, and a
 * `provider_switch` boundary is recorded. The next turn starts a fresh
 * session on the new provider, seeded with the conversation so far (see
 * `resolveProviderSwitchSeed`).
 */
export async function switchThreadProvider(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: { thread: Thread; request: ProviderSwitchRequest },
): Promise<ProviderSwitchResult> {
  return withThreadContextClearGuard(args.thread.id, async () => {
    const thread = requireSwitchableThread(deps, args.thread.id);
    const target = args.request.providerId;
    if (thread.providerId === target) {
      return { thread, permissionMode: null };
    }
    const targetProvider = deps.providerRegistry.get(target);
    if (targetProvider === null) {
      throw new ApiError(
        400,
        "invalid_request",
        `Provider "${target}" is not running on this bb server.`,
      );
    }
    if (
      isServerPlacedProvider(deps, thread.providerId) ||
      isServerPlacedProvider(deps, target)
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "Providers that run in the bb server cannot switch threads in place yet.",
      );
    }
    if (thread.environmentId === null) {
      throw new ApiError(
        409,
        "invalid_request",
        "This thread has no workspace yet; switch once it has started.",
      );
    }
    if (hasLiveQueuedRetry(deps.db, thread.id)) {
      throw new ApiError(
        409,
        "invalid_request",
        "A retry of the failed turn is queued on the current provider. Send or delete it, then switch.",
      );
    }

    const models = await loadThreadProviderModels(
      deps,
      thread,
      target,
      args.request.model ?? null,
    );
    if (
      args.request.model !== undefined &&
      !models.some((candidate) => candidate.model === args.request.model)
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        `${targetProvider.info.displayName} has no model "${args.request.model}" on this thread's machine. List its models with \`bb provider models ${target}\`.`,
      );
    }
    const model =
      args.request.model ??
      models.find((candidate) => candidate.isDefault)?.model ??
      models[0]?.model;
    if (model === undefined) {
      throw new ApiError(
        409,
        "invalid_request",
        `${targetProvider.info.displayName} offers no models on this thread's machine.`,
      );
    }
    const lastExecution = getLastExecutionOptions(deps, thread.id);
    const override = resolveThreadExecutionOverrideUpdate(
      deps.providerRegistry,
      {
        // The current effort carries over, reconciled to what the new model
        // supports, unless the caller picked one.
        existing: {
          modelOverride: null,
          reasoningLevelOverride:
            getThreadExecutionOverride(deps.db, thread.id)
              ?.reasoningLevelOverride ??
            lastExecution?.reasoningLevel ??
            null,
        },
        patch: {
          model,
          ...(args.request.reasoningLevel !== undefined
            ? { reasoningLevel: args.request.reasoningLevel }
            : {}),
        },
        models,
        providerId: target,
        fallbackModel: model,
      },
    );
    const permissionMode = resolveSwitchPermissionMode(
      deps.providerRegistry.getSupportedPermissionModes(target),
      lastExecution === null
        ? null
        : normalizeRecordedPermissionMode(lastExecution.permissionMode),
    );

    const environment = getEnvironment(deps.db, thread.environmentId);
    // The stop must really land: a host that never answered still holds the
    // old provider's registration, and the next start would reuse it. Stopping
    // an idle thread releases its session, which also settles the session's
    // background tasks and scripts.
    await stopThreadForCurrentState(deps, thread, environment ?? null, {
      requireStopped: true,
    });
    const released = requireSwitchableThread(deps, thread.id);
    if (released.providerId !== thread.providerId) {
      throw new ApiError(
        409,
        "invalid_request",
        "The thread switched provider while this switch was stopping it.",
      );
    }

    const metadata: ProviderSwitchOperationMetadata = {
      fromProviderId: thread.providerId,
      fromProviderName: providerName(deps, thread.providerId),
      toProviderId: target,
      toProviderName: targetProvider.info.displayName,
      model,
    };
    deps.db.transaction(
      (tx) => {
        setThreadExecutionOverride(tx, {
          threadId: thread.id,
          providerId: target,
          modelOverride: override.modelOverride,
          reasoningLevelOverride: override.reasoningLevelOverride,
        });
        appendThreadEventInTransaction(tx, {
          threadId: thread.id,
          environmentId: thread.environmentId,
          type: "system/operation",
          scope: threadScope(),
          data: {
            operation: THREAD_PROVIDER_SWITCH_OPERATION,
            operationId: createEventId(),
            status: "completed",
            message: `${metadata.toProviderName} continues this thread with the conversation so far.`,
            metadata,
          },
        });
      },
      { behavior: "immediate" },
    );
    const switched = getThread(deps.db, thread.id);
    if (switched === null) {
      throw new ApiError(404, "thread_not_found", "Thread not found");
    }
    deps.hub.notifyThread(
      switched.id,
      ["events-appended", "status-changed"],
      buildThreadStatusChangeMetadata(deps, switched),
    );
    deps.logger.info(
      {
        threadId: switched.id,
        from: metadata.fromProviderId,
        to: metadata.toProviderId,
        model,
      },
      "Thread switched provider",
    );
    return { thread: switched, permissionMode };
  });
}

function requireSwitchableThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  threadId: string,
): Thread {
  const thread = getThread(deps.db, threadId);
  if (!thread) {
    throw new ApiError(404, "thread_not_found", "Thread not found");
  }
  if (thread.archivedAt !== null || thread.deletedAt !== null) {
    throw new ApiError(409, "invalid_request", "Thread is not writable");
  }
  if (thread.status !== "idle" && thread.status !== "error") {
    throw new ApiError(
      409,
      "invalid_request",
      "Switch providers once the current turn finishes.",
    );
  }
  if (deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(threadId)) {
    throw new ApiError(
      409,
      "awaiting_user_interaction",
      "Answer the agent's pending question, then switch providers.",
    );
  }
  return thread;
}

function providerName(
  deps: Pick<LoggedPendingInteractionWorkSessionDeps, "providerRegistry">,
  providerId: string,
): string {
  return deps.providerRegistry.get(providerId)?.info.displayName ?? providerId;
}

/**
 * The thread keeps its permission mode when the new provider offers it;
 * otherwise it drops to the most restrictive mode the new provider has, never
 * a looser one.
 */
function resolveSwitchPermissionMode(
  supported: readonly PermissionMode[] | null,
  current: PermissionMode | null,
): PermissionMode | null {
  if (supported === null || current === null || supported.includes(current)) {
    return null;
  }
  return permissionModeValues.find((mode) => supported.includes(mode)) ?? null;
}

// ---------------------------------------------------------------------------
// The first turn after a switch: the conversation so far, as agent-only input.

/** Whole-transcript budget, in characters (~15k tokens). */
const SEED_TOTAL_CHARS = 60_000;
/** Any one message is cut to this, keeping its start and end. */
const SEED_MESSAGE_CHARS = 6_000;

/**
 * The agent-only context the first turn after a provider switch carries, or
 * null when the latest session boundary is not a switch or a turn already
 * started after it (the new provider has the history in its own session).
 */
export function resolveProviderSwitchSeed(
  deps: Pick<
    LoggedPendingInteractionWorkSessionDeps,
    "db" | "providerRegistry"
  >,
  thread: Thread,
): PromptInput[] | null {
  return buildProviderSwitchSeed(
    deps.db,
    thread,
    resolveThreadCompletedTurnDisplay(
      deps,
      getAppSettings(deps.db),
      thread.providerId,
    ),
  );
}

export function buildProviderSwitchSeed(
  db: DbConnection,
  thread: Thread,
  completedTurnDisplay: CompletedTurnDisplay,
): PromptInput[] | null {
  const boundary = getLatestCompletedThreadSessionBoundary(db, {
    threadId: thread.id,
  });
  if (boundary?.operation !== THREAD_PROVIDER_SWITCH_OPERATION) {
    return null;
  }
  if (
    findStoredEventRow(db, {
      threadId: thread.id,
      type: "turn/started",
      afterSequence: boundary.sequence,
    }) !== null
  ) {
    return null;
  }
  const switches = listCompletedThreadProviderSwitches(db, {
    threadId: thread.id,
  }).flatMap((row) => {
    const metadata = parseSwitchMetadata(row.data);
    return metadata === null ? [] : [{ sequence: row.sequence, metadata }];
  });
  const latest = switches.at(-1);
  if (latest === undefined) return null;
  const rows = listThreadConversationRowsForHandover(db, thread, {
    completedTurnDisplay,
    maxSeq: boundary.sequence,
  });
  const entries = buildTranscriptEntries(rows, switches);
  if (entries.length === 0) return null;
  const { kept, omitted } = fitTranscript(entries);
  const from = latest.metadata.fromProviderName;
  const to = latest.metadata.toProviderName;
  return [
    {
      type: "text",
      visibility: "agent-only",
      mentions: [],
      text: [
        `[bb] This thread started with another agent and the user has now switched it to you (${to}, taking over from ${from}). You are continuing the same conversation, not starting a new one.`,
        `Below is the conversation so far: user messages and agent replies${omitted > 0 ? `, with ${omitted} older messages left out` : ""}. Tool calls listed in it ran under the previous agent; check the workspace for the current state rather than assuming it, and don't redo finished work. For any message's full detail, including its tool calls, run \`bb thread log ${thread.id} --message <seq>\`.`,
        "<conversation_so_far>",
        kept.join("\n\n"),
        "</conversation_so_far>",
        "The user's new message follows.",
      ].join("\n\n"),
    },
  ];
}

function parseSwitchMetadata(
  data: string,
): ProviderSwitchOperationMetadata | null {
  const event = systemOperationEventDataSchema.safeParse(JSON.parse(data));
  if (!event.success) return null;
  const metadata = providerSwitchOperationMetadataSchema.safeParse(
    event.data.metadata,
  );
  return metadata.success ? metadata.data : null;
}

function buildTranscriptEntries(
  rows: readonly TimelineConversationRow[],
  switches: readonly {
    sequence: number;
    metadata: ProviderSwitchOperationMetadata;
  }[],
): string[] {
  const entries: string[] = [];
  let switchIndex = 0;
  let agent = switches[0]?.metadata.fromProviderName ?? "Agent";
  for (const row of rows) {
    while (
      switchIndex < switches.length &&
      switches[switchIndex]!.sequence < row.messageSeq
    ) {
      const { metadata } = switches[switchIndex]!;
      entries.push(
        `--- switched from ${metadata.fromProviderName} to ${metadata.toProviderName} ---`,
      );
      agent = metadata.toProviderName;
      switchIndex += 1;
    }
    if (row.role === "user" && row.turnRequest.status === "rejected") {
      continue;
    }
    const text = clipMessage(row.text.trim());
    if (text.length === 0) continue;
    const speaker =
      row.role === "assistant"
        ? agent
        : row.initiator === "system"
          ? "bb system"
          : row.initiator === "agent"
            ? `Message from thread ${row.senderThreadId ?? "another agent"}`
            : "User";
    entries.push(`[${speaker}, seq ${row.messageSeq}]\n${text}`);
  }
  return entries;
}

function clipMessage(text: string): string {
  if (text.length <= SEED_MESSAGE_CHARS) return text;
  const half = Math.floor(SEED_MESSAGE_CHARS / 2);
  return `${text.slice(0, half)}\n[… ${text.length - SEED_MESSAGE_CHARS} characters left out …]\n${text.slice(-half)}`;
}

/**
 * Keeps the first entry (usually the original task) and the newest entries
 * that fit the budget.
 */
function fitTranscript(entries: readonly string[]): {
  kept: string[];
  omitted: number;
} {
  const [first, ...rest] = entries;
  if (first === undefined) return { kept: [], omitted: 0 };
  let size = first.length;
  const newest: string[] = [];
  for (let index = rest.length - 1; index >= 0; index -= 1) {
    const entry = rest[index]!;
    if (size + entry.length > SEED_TOTAL_CHARS) break;
    size += entry.length;
    newest.unshift(entry);
  }
  const omitted = rest.length - newest.length;
  return {
    kept:
      omitted > 0
        ? [first, `[… ${omitted} messages left out …]`, ...newest]
        : [first, ...newest],
    omitted,
  };
}
