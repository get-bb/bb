import type { ServerBridgeRuntime } from "../providers/server-bridge-runtime.js";
import {
  createPendingInteraction,
  getActivePendingInteractionForThread,
  hasTurnBoundActivePendingInteractionForThread,
  getEnvironment,
  getPendingInteraction,
  getPendingInteractionByProviderRequest,
  getThread,
  hasStoredTurnCompleted,
  interruptPendingInteractionsForThreadIds,
  interruptPendingInteractionsForThreads,
  interruptPendingInteractionsForPlugin,
  listActivePluginPendingInteractions,
  listPendingInteractionsByThread,
  setPendingInteractionInterrupted,
  setPendingInteractionResolved,
  setPendingInteractionResolving,
  type CreatePendingInteractionInput,
  type PendingInteractionRow,
  type DbNotifier,
  type DbTransaction,
} from "@bb/db";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import {
  isApprovalPendingInteractionPayload,
  isApprovalPendingInteractionResolution,
  isPluginPendingInteractionPayload,
  isPluginExtensionInteractionRequestPayload,
  isPluginExtensionPendingInteraction,
  isPluginPendingInteraction,
  parseExtensionKind,
  pluginInteractionDescriptionSchema,
  type JsonValue,
  type PendingInteraction,
  type PluginInteractionDescription,
  type ThreadEventItemPresentation,
  type PendingInteractionCreate,
  type PendingInteractionResolution,
  type Thread,
  type ThreadChangeMetadata,
} from "@bb/domain";
import type { HostDaemonCommand } from "@bb/host-daemon-contract";
import type { CommandResultReportForType } from "../../internal/command-result-side-effects.js";
import { ApiError } from "../../errors.js";
import type {
  AppDeps,
  LoggedWorkSessionDeps,
  ServerLogger,
} from "../../types.js";
import type { PluginInteractionRequest } from "@get-bb/plugin-sdk";
import { productionErrorLogFields } from "../lib/error-log-fields.js";
import {
  threadEnvironmentUnavailableDetails,
  throwThreadEnvironmentUnavailable,
} from "../lib/lifecycle-api-errors.js";
import {
  appendPendingInteractionTimelineEvent,
  appendPendingInteractionTimelineEventInTransaction,
} from "./pending-interaction-timeline.js";
import {
  PendingInteractionSerializationError,
  toPendingInteraction,
} from "./pending-interaction-serialization.js";
import {
  isHostUnavailableReportCode,
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  startLiveHostCommand,
} from "../hosts/live-command.js";
import {
  pendingInteractionResolutionEquals,
  validatePendingInteractionResolution,
} from "./pending-interaction-validation.js";
import { emitPluginInteractionPending } from "../plugins/plugin-thread-events.js";
import {
  requestPendingInteractionParentNotice,
  resolveTurnInteractionSenderThreadId,
} from "./pending-interaction-parent-notice.js";
import { resolveExistingThreadPermissionMode } from "../threads/thread-execution-plan.js";
import { requireConnectedHostSession } from "../lib/entity-lookup.js";
import {
  SERVER_MOVE_FROZEN_RETRY_MS,
  isServerMoveFrozen,
} from "../server-move/freeze-state.js";

type RegisterPendingInteractionResult =
  | {
      outcome: "created" | "existing";
      interaction: PendingInteraction;
    }
  | {
      outcome: "rejected";
      reason: string;
    };

interface CreateInteractionArgs<TExisting> {
  thread: Thread;
  input: CreatePendingInteractionInput;
  findExisting?: (tx: DbTransaction) => TExisting | null;
  onAnnounceFailed?: (interaction: PendingInteraction) => void;
}

interface CreatedInteraction {
  outcome: "created";
  interaction: PendingInteraction;
}

interface FoundInteraction<TExisting> {
  outcome: "existing";
  existing: TExisting;
}

interface RegisterPendingInteractionArgs {
  interaction: PendingInteractionCreate;
}

interface ResolvePendingInteractionArgs {
  callerThreadId?: string | null;
  interactionId: string;
  resolution: PendingInteractionResolution;
  threadId: string;
}

interface QueueInteractionResolutionCommandArgs {
  interaction: PendingInteraction;
  resolution: PendingInteractionResolution;
}

interface CompleteResolvingInteractionArgs {
  interactionId: string;
  resolution: PendingInteractionResolution;
}

interface BuildInteractiveResolveCommandArgs {
  environmentId: string;
  interaction: PendingInteraction;
  resolution: PendingInteractionResolution;
}

export type PluginInteractionCancelReason =
  | "user"
  | "request-aborted"
  | "thread-stopped"
  | "thread-deleted"
  | "plugin-disposed"
  | "server-restarted"
  | "timeout";

export type PluginInteractionResult =
  | { outcome: "submitted"; value: JsonValue }
  | { outcome: "cancelled"; reason: PluginInteractionCancelReason };

type DescribePluginSubmission = NonNullable<
  PluginInteractionRequest["describeSubmission"]
>;

interface RequestPluginInteractionArgs {
  pluginId: string;
  threadId: string;
  rendererId: string;
  title: string;
  payload: JsonValue;
  presentation: ThreadEventItemPresentation;
  describeSubmission: DescribePluginSubmission | null;
  timeoutMs: number;
  signal?: AbortSignal;
  owner: PluginInteractionOwner;
}

export interface PluginInteractionOwner {
  readonly pluginId: string;
}

interface PluginInteractionWaiter {
  owner: PluginInteractionOwner;
  resolve: (result: PluginInteractionResult) => void;
  timer: ReturnType<typeof setTimeout>;
  removeAbortListener: () => void;
  describeSubmission: DescribePluginSubmission | null;
  submitting: boolean;
}

const DESCRIBE_SUBMISSION_TIMEOUT_MS = 2_000;

async function runDescribeSubmission(args: {
  describeSubmission: DescribePluginSubmission | null;
  value: JsonValue;
  interactionId: string;
  logger: ServerLogger;
}): Promise<PluginInteractionDescription | undefined> {
  if (args.describeSubmission === null) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const described = await Promise.race([
      Promise.resolve(args.describeSubmission(args.value)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("describeSubmission timed out")),
          DESCRIBE_SUBMISSION_TIMEOUT_MS,
        );
      }),
    ]);
    const parsed = pluginInteractionDescriptionSchema.safeParse(described);
    if (!parsed.success) {
      throw new Error(
        parsed.error.issues.map((issue) => issue.message).join("; "),
      );
    }
    return parsed.data;
  } catch (error) {
    args.logger.warn(
      { err: error, interactionId: args.interactionId },
      "Plugin interaction describeSubmission failed; row keeps its completed label",
    );
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

interface GetThreadInteractionArgs {
  interactionId: string;
  threadId: string;
}

interface InterruptPendingInteractionArgs {
  interactionId: string;
  reason: string;
}

type InteractiveResolveCommand = Extract<
  HostDaemonCommand,
  { type: "interactive.resolve" }
>;

type InteractiveResolveCommandResultReport = Extract<
  CommandResultReportForType<"interactive.resolve">,
  { type: "interactive.resolve" }
>;

interface SettleInteractiveResolveCommandResultArgs {
  command: InteractiveResolveCommand;
  deps: PendingInteractionTransactionDeps;
  report: InteractiveResolveCommandResultReport;
}

interface PendingInteractionTransactionDeps {
  db: DbTransaction;
  hub: DbNotifier;
}

interface BuildInteractionChangeMetadataArgs {
  db: AppDeps["db"] | DbTransaction;
  threadId: string;
}

interface InteractionChangeNotificationDeps {
  db: AppDeps["db"] | DbTransaction;
  hub: DbNotifier;
}

interface NotifyInteractionChangedArgs {
  deps: InteractionChangeNotificationDeps;
  threadId: string;
}

interface InterruptPendingInteractionsForThreadsLifecycleArgs {
  providerId: string;
  reason: string;
  threadIds: readonly string[];
}

interface InterruptWithdrawnProviderRequestArgs {
  providerId: string;
  providerRequestId: string;
  providerThreadId: string;
  reason: string;
  threadId: string;
}

interface InterruptPendingInteractionsForThreadIdsLifecycleArgs {
  reason: string;
  threadIds: readonly string[];
}

type CreateLifecycleDeps = LoggedWorkSessionDeps &
  Pick<AppDeps, "terminalSessions">;

function buildResolveConflictError(interaction: PendingInteraction): ApiError {
  return new ApiError(
    409,
    "invalid_request",
    `Pending interaction ${interaction.id} is already ${interaction.status}`,
  );
}

export interface PendingInteractionPluginDirectory {
  isLoaded(pluginId: string): boolean;
}

function getUnsupportedPendingInteractionReason(
  interaction: PendingInteractionCreate,
  plugins: PendingInteractionPluginDirectory | null,
): string | null {
  if (isPluginExtensionInteractionRequestPayload(interaction.payload)) {
    const { pluginId } = parseExtensionKind(interaction.payload.kind);
    if (plugins === null || !plugins.isLoaded(pluginId)) {
      return `Plugin "${pluginId}" is not loaded on this server, so the "${interaction.payload.kind}" request has no form to render`;
    }
    return null;
  }
  if (!isApprovalPendingInteractionPayload(interaction.payload)) {
    return null;
  }
  if (interaction.payload.availableDecisions.length === 0) {
    return "Approvals must include at least one available decision";
  }

  return null;
}

function buildInteractiveResolveCommand(
  args: BuildInteractiveResolveCommandArgs,
): Extract<HostDaemonCommand, { type: "interactive.resolve" }> {
  if (isPluginPendingInteraction(args.interaction)) {
    throw new Error("Plugin interactions do not produce host resolve commands");
  }
  return {
    type: "interactive.resolve",
    environmentId: args.environmentId,
    threadId: args.interaction.threadId,
    interactionId: args.interaction.id,
    providerId: args.interaction.providerId,
    providerThreadId: args.interaction.providerThreadId,
    providerRequestId: args.interaction.providerRequestId,
    resolution: args.resolution,
  };
}

type PendingInteractionLifecycleArgs = CreateLifecycleDeps;

export type ThreadInteractionSettledListener = (threadId: string) => void;

function buildInteractionChangeMetadata({
  db,
  threadId,
}: BuildInteractionChangeMetadataArgs): ThreadChangeMetadata | undefined {
  const thread = getThread(db, threadId);
  if (!thread) {
    return undefined;
  }
  return {
    hasPendingInteraction:
      getActivePendingInteractionForThread(db, threadId) !== null,
    projectId: thread.projectId,
  };
}

function notifyInteractionChanged({
  deps,
  threadId,
}: NotifyInteractionChangedArgs): void {
  deps.hub.notifyThread(
    threadId,
    ["interactions-changed"],
    buildInteractionChangeMetadata({
      db: deps.db,
      threadId,
    }),
  );
}

export class PendingInteractionLifecycle {
  private readonly deps: CreateLifecycleDeps;
  private readonly pluginWaiters = new Map<string, PluginInteractionWaiter>();
  private readonly answersAwaitingDaemon = new Set<string>();
  private readonly redeliveredAnswers = new Set<string>();
  private pluginDirectory: PendingInteractionPluginDirectory | null = null;
  private started = false;
  private interactionSettledListener: ThreadInteractionSettledListener | null =
    null;

  constructor(args: PendingInteractionLifecycleArgs) {
    this.deps = {
      config: args.config,
      db: args.db,
      hub: args.hub,
      lifecycleDedupers: args.lifecycleDedupers,
      logger: args.logger,
      machineAuth: args.machineAuth,
      providerRegistry: args.providerRegistry,
      pluginHostArtifacts: args.pluginHostArtifacts,
      aiServices: args.aiServices,
      skillTreeRegistry: args.skillTreeRegistry,
      telemetry: args.telemetry,
      terminalSessions: args.terminalSessions,
    };
  }

  setPluginDirectory(directory: PendingInteractionPluginDirectory): void {
    this.pluginDirectory = directory;
  }

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    this.settleInterruptedRows(
      listActivePluginPendingInteractions(this.deps.db).flatMap((row) => {
        const updated = setPendingInteractionInterrupted(this.deps.db, {
          id: row.id,
          statusReason: "server-restarted",
        });
        return updated ? [updated] : [];
      }),
    );
  }

  setThreadInteractionSettledListener(
    listener: ThreadInteractionSettledListener,
  ): void {
    this.interactionSettledListener = listener;
  }

  listPendingThreadInteractions(threadId: string): PendingInteraction[] {
    return this.parseListRows(
      listPendingInteractionsByThread(this.deps.db, {
        threadId,
        statuses: ["pending", "resolving"],
      }),
    );
  }

  getThreadInteraction(args: GetThreadInteractionArgs): PendingInteraction {
    const interaction = this.requireInteraction(args.interactionId);
    if (interaction.threadId !== args.threadId) {
      throw new ApiError(
        404,
        "invalid_request",
        "Pending interaction not found",
      );
    }
    return interaction;
  }

  /**
   * Whether a pending interaction holds this thread's turn. A provider's
   * question or approval does: the provider is blocked on it, so nothing
   * else can be sent until it settles. A plugin's card has no turn and never
   * blocks a send; whatever answers it later steers or starts a turn.
   */
  hasTurnBoundPendingThreadInteraction(threadId: string): boolean {
    return hasTurnBoundActivePendingInteractionForThread(
      this.deps.db,
      threadId,
    );
  }

  registerPendingInteraction(
    args: RegisterPendingInteractionArgs,
  ): RegisterPendingInteractionResult {
    const { interaction } = args;
    const thread = getThread(this.deps.db, interaction.threadId);
    if (!thread || thread.deletedAt !== null) {
      return {
        outcome: "rejected",
        reason: "Thread does not exist",
      };
    }
    if (thread.providerId !== interaction.providerId) {
      return {
        outcome: "rejected",
        reason: `Thread ${interaction.threadId} belongs to provider ${thread.providerId}, not ${interaction.providerId}`,
      };
    }
    if (
      hasStoredTurnCompleted(this.deps.db, {
        threadId: interaction.threadId,
        turnId: interaction.turnId,
      })
    ) {
      return {
        outcome: "rejected",
        reason: `Turn ${interaction.turnId} already ended`,
      };
    }
    const unsupportedReason = getUnsupportedPendingInteractionReason(
      interaction,
      this.pluginDirectory,
    );
    if (unsupportedReason) {
      return {
        outcome: "rejected",
        reason: unsupportedReason,
      };
    }

    const payload = JSON.stringify(interaction.payload);
    const registered = this.createInteraction({
      thread,
      input: {
        threadId: interaction.threadId,
        turnId: interaction.turnId,
        originKind: "provider",
        providerId: interaction.providerId,
        providerThreadId: interaction.providerThreadId,
        providerRequestId: interaction.providerRequestId,
        payload,
        expiresAt: null,
      },
      findExisting: (tx): RegisterPendingInteractionResult | null => {
        const existing = getPendingInteractionByProviderRequest(tx, {
          providerId: interaction.providerId,
          providerThreadId: interaction.providerThreadId,
          providerRequestId: interaction.providerRequestId,
        });
        if (!existing) {
          return null;
        }
        if (existing.status !== "pending" && existing.status !== "resolving") {
          return {
            outcome: "rejected",
            reason: `Provider request ${interaction.providerRequestId} was already handled and cannot be reused`,
          };
        }
        if (existing.payload !== payload) {
          return {
            outcome: "rejected",
            reason: `Provider request ${interaction.providerRequestId} is already awaiting a different interaction payload`,
          };
        }
        return {
          outcome: "existing",
          interaction: toPendingInteraction(existing),
        };
      },
    });

    return registered.outcome === "existing"
      ? registered.existing
      : { outcome: "created", interaction: registered.interaction };
  }

  requestPluginInteraction(
    args: RequestPluginInteractionArgs,
  ): Promise<PluginInteractionResult> {
    const thread = getThread(this.deps.db, args.threadId);
    if (!thread || thread.deletedAt !== null) {
      throw new ApiError(404, "invalid_request", "Thread does not exist");
    }
    if (args.signal?.aborted) {
      return Promise.resolve({
        outcome: "cancelled",
        reason: "request-aborted",
      });
    }

    const { interaction } = this.createInteraction({
      thread,
      input: {
        originKind: "plugin",
        pluginId: args.pluginId,
        rendererId: args.rendererId,
        threadId: args.threadId,
        turnId: null,
        expiresAt: Date.now() + args.timeoutMs,
        payload: JSON.stringify({
          kind: "plugin",
          title: args.title,
          data: args.payload,
          presentation: args.presentation,
        }),
      },
      onAnnounceFailed: (created) => {
        setPendingInteractionInterrupted(this.deps.db, {
          id: created.id,
          statusReason: "Plugin interaction setup failed",
        });
      },
    });
    return this.waitForPluginInteraction(interaction, args);
  }

  private waitForPluginInteraction(
    interaction: PendingInteraction,
    args: RequestPluginInteractionArgs,
  ): Promise<PluginInteractionResult> {
    return new Promise<PluginInteractionResult>((resolve) => {
      const abort = () => {
        this.cancelPluginInteractionFromCallback({
          interactionId: interaction.id,
          threadId: interaction.threadId,
          reason: "request-aborted",
        });
      };
      args.signal?.addEventListener("abort", abort, { once: true });
      const expire = () => {
        const waiter = this.pluginWaiters.get(interaction.id);
        if (waiter !== undefined && isServerMoveFrozen(this.deps.db)) {
          waiter.timer = setTimeout(expire, SERVER_MOVE_FROZEN_RETRY_MS);
          return;
        }
        this.cancelPluginInteractionFromCallback({
          interactionId: interaction.id,
          threadId: interaction.threadId,
          reason: "timeout",
        });
      };
      const timer = setTimeout(expire, args.timeoutMs);
      this.pluginWaiters.set(interaction.id, {
        owner: args.owner,
        resolve,
        timer,
        removeAbortListener: () =>
          args.signal?.removeEventListener("abort", abort),
        describeSubmission: args.describeSubmission,
        submitting: false,
      });
    });
  }

  private createInteraction(
    args: CreateInteractionArgs<never>,
  ): CreatedInteraction;
  private createInteraction<TExisting>(
    args: CreateInteractionArgs<TExisting> & {
      findExisting: (tx: DbTransaction) => TExisting | null;
    },
  ): CreatedInteraction | FoundInteraction<TExisting>;
  private createInteraction<TExisting>(
    args: CreateInteractionArgs<TExisting>,
  ): CreatedInteraction | FoundInteraction<TExisting> {
    const stored = this.deps.db.transaction((tx) => {
      const existing = args.findExisting?.(tx) ?? null;
      return existing === null
        ? { row: createPendingInteraction(tx, args.input), existing }
        : { row: null, existing };
    });
    if (stored.row === null) {
      return { outcome: "existing", existing: stored.existing };
    }
    const interaction = toPendingInteraction(stored.row);
    try {
      this.announceCreatedInteraction(args.thread, interaction);
    } catch (error) {
      try {
        args.onAnnounceFailed?.(interaction);
      } catch (cleanupError) {
        this.deps.logger.warn(
          { err: cleanupError, interactionId: interaction.id },
          "Failed to clean up an interaction whose announcement failed",
        );
      }
      throw error;
    }
    return { outcome: "created", interaction };
  }

  private announceCreatedInteraction(
    thread: Thread,
    interaction: PendingInteraction,
  ): void {
    appendPendingInteractionTimelineEvent(this.deps, interaction, "server");
    notifyInteractionChanged({
      deps: this.deps,
      threadId: interaction.threadId,
    });
    emitPluginInteractionPending(thread, interaction);
    requestPendingInteractionParentNotice(
      { ...this.deps, pendingInteractions: this },
      thread,
      interaction,
    );
  }

  private authorizeInteractionCaller(args: {
    callerThreadId: string | null;
    interaction: PendingInteraction;
    resolution: PendingInteractionResolution | null;
  }): void {
    const { callerThreadId, interaction, resolution } = args;
    if (callerThreadId === null) {
      return;
    }

    const callerThread = getThread(this.deps.db, callerThreadId);
    if (
      callerThread === null ||
      callerThread.deletedAt !== null ||
      callerThread.archivedAt !== null
    ) {
      throw new ApiError(
        403,
        "interaction_caller_forbidden",
        "Caller thread is not active",
      );
    }

    const targetThread = getThread(this.deps.db, interaction.threadId);
    if (targetThread === null) {
      throw new ApiError(404, "invalid_request", "Thread not found");
    }
    const senderThreadId = resolveTurnInteractionSenderThreadId(this.deps.db, {
      threadId: interaction.threadId,
      turnId: interaction.turnId,
    });
    const authorizedThreadId = senderThreadId ?? targetThread.parentThreadId;
    if (
      authorizedThreadId === null ||
      authorizedThreadId === interaction.threadId ||
      callerThreadId !== authorizedThreadId
    ) {
      throw new ApiError(
        403,
        "interaction_caller_forbidden",
        "Caller thread is not authorized to answer this interaction",
      );
    }

    if (
      resolution === null ||
      !isApprovalPendingInteractionResolution(resolution) ||
      resolution.decision === "deny"
    ) {
      return;
    }

    const callerPermissionMode = resolveExistingThreadPermissionMode(
      this.deps,
      callerThreadId,
    );
    if (callerPermissionMode === "accept-edits") {
      throw new ApiError(
        403,
        "permission_escalation_forbidden",
        "Caller thread in accept-edits mode cannot approve permission requests",
      );
    }

    const grantsExtraPermissions =
      (isApprovalPendingInteractionPayload(interaction.payload) &&
        interaction.payload.subject.kind === "permission_grant") ||
      resolution.grantedPermissions !== null;
    if (callerPermissionMode === "auto" && grantsExtraPermissions) {
      throw new ApiError(
        403,
        "permission_escalation_forbidden",
        "Caller thread in auto mode cannot grant permissions beyond workspace scope",
      );
    }
  }

  async respondToInteraction(args: {
    callerThreadId?: string | null;
    interactionId: string;
    threadId: string;
    value: JsonValue;
  }): Promise<PendingInteraction> {
    const current = this.getThreadInteraction(args);
    if (isPluginExtensionPendingInteraction(current)) {
      return this.resolvePendingInteraction({
        callerThreadId: args.callerThreadId ?? null,
        interactionId: args.interactionId,
        threadId: args.threadId,
        resolution: { kind: "request_answer", value: args.value },
      });
    }
    return this.respondToPluginInteraction(args);
  }

  async respondToPluginInteraction(args: {
    callerThreadId?: string | null;
    interactionId: string;
    threadId: string;
    value: JsonValue;
  }): Promise<PendingInteraction> {
    const current = this.getThreadInteraction(args);
    this.authorizeInteractionCaller({
      callerThreadId: args.callerThreadId ?? null,
      interaction: current,
      resolution: null,
    });
    if (!isPluginPendingInteraction(current)) {
      throw new ApiError(400, "invalid_request", "Plugin interaction expected");
    }
    if (current.status !== "pending") throw buildResolveConflictError(current);
    const waiter = this.pluginWaiters.get(current.id);
    if (waiter === undefined) {
      const interrupted = this.cancelPluginInteraction({
        interactionId: current.id,
        threadId: current.threadId,
        reason: "request-aborted",
      });
      throw buildResolveConflictError(interrupted);
    }
    if (waiter.submitting) {
      throw new ApiError(
        409,
        "invalid_request",
        "Pending interaction is already being submitted",
      );
    }
    waiter.submitting = true;
    const description = await runDescribeSubmission({
      describeSubmission: waiter.describeSubmission,
      value: args.value,
      interactionId: current.id,
      logger: this.deps.logger,
    });
    if (this.pluginWaiters.get(current.id) !== waiter) {
      throw buildResolveConflictError(this.requireInteraction(current.id));
    }
    const updated = setPendingInteractionResolved(this.deps.db, {
      id: current.id,
      resolution: JSON.stringify({
        kind: "plugin_submitted",
        ...(description === undefined ? {} : { description }),
      }),
    });
    if (!updated)
      throw buildResolveConflictError(this.requireInteraction(current.id));
    const interaction = toPendingInteraction(updated);
    this.settlePluginWaiter(interaction.id, {
      outcome: "submitted",
      value: args.value,
    });
    this.settlePluginInteractionTerminalSideEffects(interaction);
    return interaction;
  }

  cancelPluginInteraction(args: {
    callerThreadId?: string | null;
    interactionId: string;
    threadId: string;
    reason: PluginInteractionCancelReason;
  }): PendingInteraction {
    const current = this.getThreadInteraction(args);
    this.authorizeInteractionCaller({
      callerThreadId: args.callerThreadId ?? null,
      interaction: current,
      resolution: null,
    });
    if (!isPluginPendingInteraction(current)) {
      throw new ApiError(
        400,
        "invalid_request",
        isPluginExtensionPendingInteraction(current)
          ? "A provider's request cannot be cancelled; stop the turn instead"
          : "Plugin interaction expected",
      );
    }
    if (current.status !== "pending" && current.status !== "resolving") {
      throw buildResolveConflictError(current);
    }
    const updated = setPendingInteractionInterrupted(this.deps.db, {
      id: current.id,
      statusReason: args.reason,
    });
    if (!updated)
      throw buildResolveConflictError(this.requireInteraction(current.id));
    const interaction = toPendingInteraction(updated);
    this.settlePluginWaiter(interaction.id, {
      outcome: "cancelled",
      reason: args.reason,
    });
    this.settlePluginInteractionTerminalSideEffects(interaction);
    return interaction;
  }

  interruptPluginInteractions(pluginId: string): PendingInteraction[] {
    return this.settleInterruptedRows(
      interruptPendingInteractionsForPlugin(this.deps.db, {
        pluginId,
        statusReason: "plugin-disposed",
      }),
    );
  }

  interruptOwnedPluginInteractions(
    owner: PluginInteractionOwner,
  ): PendingInteraction[] {
    const ids = [...this.pluginWaiters]
      .filter(([, waiter]) => waiter.owner === owner)
      .map(([id]) => id);
    return this.settleInterruptedRows(
      ids.flatMap((id) => {
        const updated = setPendingInteractionInterrupted(this.deps.db, {
          id,
          statusReason: "plugin-disposed",
        });
        if (updated) return [updated];
        this.settlePluginWaiter(id, {
          outcome: "cancelled",
          reason: "plugin-disposed",
        });
        return [];
      }),
    );
  }

  resolvePendingInteraction(
    args: ResolvePendingInteractionArgs,
  ): PendingInteraction {
    const currentRow = this.requireInteractionRow(args.interactionId);
    const current = toPendingInteraction(currentRow);
    if (current.threadId !== args.threadId) {
      throw new ApiError(
        404,
        "invalid_request",
        "Pending interaction not found",
      );
    }
    this.authorizeInteractionCaller({
      callerThreadId: args.callerThreadId ?? null,
      interaction: current,
      resolution: args.resolution,
    });
    if (current.status !== "pending") {
      if (
        (current.status === "resolving" || current.status === "resolved") &&
        pendingInteractionResolutionEquals(current.resolution, args.resolution)
      ) {
        return current;
      }

      throw buildResolveConflictError(current);
    }
    validatePendingInteractionResolution(current, args.resolution);

    const updated = this.queueInteractionResolutionCommand({
      interaction: current,
      resolution: args.resolution,
    });
    if (!updated) {
      const latest = this.getThreadInteraction({
        threadId: args.threadId,
        interactionId: args.interactionId,
      });
      if (
        (latest.status === "resolving" || latest.status === "resolved") &&
        pendingInteractionResolutionEquals(latest.resolution, args.resolution)
      ) {
        return latest;
      }

      throw buildResolveConflictError(latest);
    }

    const interaction = toPendingInteraction(updated);
    this.settleInteractionTerminalState(interaction);
    return interaction;
  }

  completeResolvingInteractionInTransaction(
    deps: PendingInteractionTransactionDeps,
    args: CompleteResolvingInteractionArgs,
  ): PendingInteraction | null {
    const updated = setPendingInteractionResolved(deps.db, {
      id: args.interactionId,
      resolution: JSON.stringify(args.resolution),
    });
    if (!updated) {
      return null;
    }

    const interaction = toPendingInteraction(updated);
    this.settleInteractionTerminalStateInTransaction(deps, interaction);
    return interaction;
  }

  interruptPendingInteractionInTransaction(
    deps: PendingInteractionTransactionDeps,
    args: InterruptPendingInteractionArgs,
  ): PendingInteraction | null {
    const updated = setPendingInteractionInterrupted(deps.db, {
      id: args.interactionId,
      statusReason: args.reason,
    });
    if (!updated) {
      return null;
    }

    const interaction = toPendingInteraction(updated);
    this.settleInteractionTerminalStateInTransaction(deps, interaction);
    return interaction;
  }

  settleInteractiveResolveCommandResultInTransaction(
    args: SettleInteractiveResolveCommandResultArgs,
  ): void {
    if (!args.report.ok) {
      if (isHostUnavailableReportCode(args.report.errorCode)) {
        this.answersAwaitingDaemon.add(args.command.interactionId);
        return;
      }
      if (
        args.report.errorCode === "stale_interactive_request" &&
        this.redeliveredAnswers.delete(args.command.interactionId)
      ) {
        this.completeResolvingInteractionInTransaction(args.deps, {
          interactionId: args.command.interactionId,
          resolution: args.command.resolution,
        });
        return;
      }
      this.interruptPendingInteractionInTransaction(args.deps, {
        interactionId: args.command.interactionId,
        reason: args.report.errorMessage,
      });
      return;
    }

    this.redeliveredAnswers.delete(args.command.interactionId);
    const completed = this.completeResolvingInteractionInTransaction(
      args.deps,
      {
        interactionId: args.command.interactionId,
        resolution: args.command.resolution,
      },
    );
    if (!completed) {
      this.deps.logger.info(
        {
          executionId: args.report.executionId,
          interactionId: args.command.interactionId,
        },
        "Interactive resolve command result did not advance pending interaction",
      );
    }
  }

  interruptPendingInteractionsForThreads(
    args: InterruptPendingInteractionsForThreadsLifecycleArgs,
  ): PendingInteraction[] {
    return this.settleInterruptedRows(
      interruptPendingInteractionsForThreads(this.deps.db, {
        providerId: args.providerId,
        threadIds: args.threadIds,
        statusReason: args.reason,
      }),
    );
  }

  interruptWithdrawnProviderRequest(
    args: InterruptWithdrawnProviderRequestArgs,
  ): PendingInteraction | null {
    const row = getPendingInteractionByProviderRequest(this.deps.db, args);
    if (!row || row.threadId !== args.threadId) {
      return null;
    }
    const updated = setPendingInteractionInterrupted(this.deps.db, {
      id: row.id,
      statusReason: args.reason,
    });
    if (!updated) {
      return null;
    }
    const interaction = toPendingInteraction(updated);
    appendPendingInteractionTimelineEvent(this.deps, interaction, "provider");
    notifyInteractionChanged({
      deps: this.deps,
      threadId: interaction.threadId,
    });
    this.notifyInteractionSettled(interaction.threadId);
    return interaction;
  }

  interruptPendingInteractionsForThreadIds(
    args: InterruptPendingInteractionsForThreadIdsLifecycleArgs,
  ): PendingInteraction[] {
    return this.settleInterruptedRows(
      interruptPendingInteractionsForThreadIds(this.deps.db, {
        threadIds: args.threadIds,
        statusReason: args.reason,
      }),
    );
  }

  interruptPendingInteractionsForThreadIdsInTransaction(
    deps: PendingInteractionTransactionDeps,
    args: InterruptPendingInteractionsForThreadIdsLifecycleArgs,
  ): PendingInteraction[] {
    return this.settleInterruptedRowsInTransaction(
      deps,
      interruptPendingInteractionsForThreadIds(deps.db, {
        threadIds: args.threadIds,
        statusReason: args.reason,
      }),
    );
  }

  private settleInterruptedRows(
    rows: PendingInteractionRow[],
  ): PendingInteraction[] {
    const interactions = rows.map(toPendingInteraction);
    for (const interaction of interactions) {
      this.settleInterruptedPluginWaiter(interaction);
    }
    for (const interaction of interactions) {
      this.settleInteractionTerminalState(interaction);
    }
    return interactions;
  }

  private settleInterruptedRowsInTransaction(
    deps: PendingInteractionTransactionDeps,
    rows: PendingInteractionRow[],
  ): PendingInteraction[] {
    const interactions = rows.map(toPendingInteraction);
    for (const interaction of interactions) {
      this.settleInteractionTerminalStateInTransaction(deps, interaction);
    }
    for (const interaction of interactions) {
      this.settleInterruptedPluginWaiterAfterTransaction(interaction);
    }
    return interactions;
  }

  private queueInteractionResolutionCommand(
    args: QueueInteractionResolutionCommandArgs,
  ): PendingInteractionRow | null {
    const thread = getThread(this.deps.db, args.interaction.threadId);
    const serverBridge =
      thread !== null && thread.environmentId === null
        ? (this.deps.providerRegistry.get(thread.providerId)?.serverBridge ??
          null)
        : null;
    if (serverBridge !== null) {
      return this.resolveServerPlacedInteraction(serverBridge, args);
    }
    if (!thread?.environmentId) {
      throwThreadEnvironmentUnavailable(
        threadEnvironmentUnavailableDetails("never_attached", null),
      );
    }

    const environment = getEnvironment(this.deps.db, thread.environmentId);
    if (!environment) {
      throwThreadEnvironmentUnavailable(
        threadEnvironmentUnavailableDetails("destroyed", null),
      );
    }
    requireConnectedHostSession(this.deps, environment.hostId);

    const command = buildInteractiveResolveCommand({
      environmentId: environment.id,
      interaction: args.interaction,
      resolution: args.resolution,
    });
    const resolutionJson = JSON.stringify(args.resolution);
    const updated = this.deps.db.transaction((tx) =>
      setPendingInteractionResolving(tx, {
        id: args.interaction.id,
        resolution: resolutionJson,
      }),
    );

    if (updated) {
      this.startInteractiveResolveCommand(command, environment.hostId);
    }

    return updated;
  }

  private resolveServerPlacedInteraction(
    serverBridge: ServerBridgeRuntime,
    args: QueueInteractionResolutionCommandArgs,
  ): PendingInteractionRow | null {
    const { origin } = args.interaction;
    if (origin?.kind !== "provider") {
      return null;
    }
    const { providerRequestId } = origin;
    const updated = this.deps.db.transaction((tx) =>
      setPendingInteractionResolving(tx, {
        id: args.interaction.id,
        resolution: JSON.stringify(args.resolution),
      }),
    );
    if (!updated) {
      return null;
    }
    const delivered = serverBridge.resolveInteraction({
      providerRequestId,
      resolution: args.resolution,
    });
    if (!delivered) {
      this.deps.logger.warn(
        { interactionId: args.interaction.id },
        "Server-placed provider no longer waits for this interaction",
      );
    }
    queueMicrotask(() =>
      this.completeResolvingInteractionWithoutAck(args.interaction.id),
    );
    return updated;
  }

  private startInteractiveResolveCommand(
    command: ReturnType<typeof buildInteractiveResolveCommand>,
    hostId: string,
  ): void {
    startLiveHostCommand(
      { ...this.deps, pendingInteractions: this },
      {
        command,
        hostId,
        timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
        onError: ({ error }) => {
          this.deps.logger.warn(
            { err: error, interactionId: command.interactionId },
            "Live interactive resolve command failed",
          );
        },
      },
    );
  }

  completeResolvingInteractionWithoutAck(interactionId: string): void {
    const row = getPendingInteraction(this.deps.db, interactionId);
    if (row === null || row.status !== "resolving") return;
    const interaction = toPendingInteraction(row);
    if (interaction.resolution === null) return;
    const resolution = interaction.resolution;
    const notifications = new NotificationBuffer();
    this.deps.db.transaction(
      (tx) =>
        this.completeResolvingInteractionInTransaction(
          { db: tx, hub: notifications },
          { interactionId, resolution },
        ),
      { behavior: "immediate" },
    );
    notifications.flushInto(this.deps.hub);
  }

  redeliverAnswersAwaitingDaemon(hostId: string): void {
    for (const interactionId of this.answersAwaitingDaemon) {
      const row = getPendingInteraction(this.deps.db, interactionId);
      if (row === null || row.status !== "resolving") {
        this.answersAwaitingDaemon.delete(interactionId);
        continue;
      }
      if (this.interactionEnvironment(row)?.hostId !== hostId) continue;
      this.answersAwaitingDaemon.delete(interactionId);
      this.redeliverResolvingInteraction(interactionId);
    }
  }

  redeliverResolvingInteraction(interactionId: string): void {
    const row = getPendingInteraction(this.deps.db, interactionId);
    if (row === null || row.status !== "resolving") return;
    const interaction = toPendingInteraction(row);
    const environment = this.interactionEnvironment(row);
    if (environment === null || interaction.resolution === null) return;
    this.redeliveredAnswers.add(interactionId);
    this.startInteractiveResolveCommand(
      buildInteractiveResolveCommand({
        environmentId: environment.id,
        interaction,
        resolution: interaction.resolution,
      }),
      environment.hostId,
    );
  }

  private interactionEnvironment(row: PendingInteractionRow) {
    const environmentId =
      getThread(this.deps.db, row.threadId)?.environmentId ?? null;
    return environmentId === null
      ? null
      : getEnvironment(this.deps.db, environmentId);
  }

  private requireInteraction(interactionId: string): PendingInteraction {
    return toPendingInteraction(this.requireInteractionRow(interactionId));
  }

  private parseListRows(rows: PendingInteractionRow[]): PendingInteraction[] {
    const interactions: PendingInteraction[] = [];
    for (const row of rows) {
      try {
        interactions.push(toPendingInteraction(row));
      } catch (error) {
        if (error instanceof PendingInteractionSerializationError) {
          this.deps.logger.warn(
            {
              field: error.field,
              interactionId: error.interactionId,
              ...productionErrorLogFields(error),
            },
            "Skipping corrupt pending interaction row",
          );
          continue;
        }
        throw error;
      }
    }
    return interactions;
  }

  private requireInteractionRow(interactionId: string): PendingInteractionRow {
    const interaction = getPendingInteraction(this.deps.db, interactionId);
    if (!interaction) {
      throw new ApiError(
        404,
        "invalid_request",
        "Pending interaction not found",
      );
    }

    return interaction;
  }

  private endProviderWaitForInterruptedInteraction(
    interaction: PendingInteraction,
  ): void {
    if (interaction.status !== "interrupted") return;
    const row = getPendingInteraction(this.deps.db, interaction.id);
    if (
      row === null ||
      row.status !== "interrupted" ||
      row.originKind !== "provider" ||
      row.providerId === null ||
      row.providerThreadId === null ||
      row.providerRequestId === null
    ) {
      return;
    }
    const environment = this.interactionEnvironment(row);
    if (environment === null) return;
    this.deps.hub.sendDaemonMessage(environment.hostId, {
      type: "interactive-requests.end",
      requests: [
        {
          threadId: row.threadId,
          providerId: row.providerId,
          providerThreadId: row.providerThreadId,
          providerRequestId: row.providerRequestId,
        },
      ],
      reason: row.statusReason ?? "The question was closed",
    });
  }

  private settleInteractionTerminalState(
    interaction: PendingInteraction,
  ): void {
    this.endProviderWaitForInterruptedInteraction(interaction);
    appendPendingInteractionTimelineEvent(this.deps, interaction, "server");
    notifyInteractionChanged({
      deps: this.deps,
      threadId: interaction.threadId,
    });
    this.notifyInteractionSettled(interaction.threadId);
  }

  private settleInteractionTerminalStateInTransaction(
    deps: PendingInteractionTransactionDeps,
    interaction: PendingInteraction,
  ): void {
    if (interaction.status === "interrupted") {
      queueMicrotask(() =>
        this.endProviderWaitForInterruptedInteraction(interaction),
      );
    }
    appendPendingInteractionTimelineEventInTransaction(deps, interaction);
    notifyInteractionChanged({
      deps,
      threadId: interaction.threadId,
    });
    this.notifyInteractionSettled(interaction.threadId);
  }

  private notifyInteractionSettled(threadId: string): void {
    if (!this.interactionSettledListener) {
      return;
    }
    try {
      this.interactionSettledListener(threadId);
    } catch (error) {
      this.deps.logger.warn(
        { err: error, threadId },
        "Pending interaction settled listener failed",
      );
    }
  }

  private cancelPluginInteractionFromCallback(args: {
    interactionId: string;
    threadId: string;
    reason: PluginInteractionCancelReason;
  }): void {
    try {
      this.cancelPluginInteraction(args);
    } catch (error) {
      this.settlePluginWaiter(args.interactionId, {
        outcome: "cancelled",
        reason: args.reason,
      });
      this.deps.logger.warn(
        {
          err: error,
          interactionId: args.interactionId,
          reason: args.reason,
        },
        "Failed to cancel plugin interaction from callback",
      );
    }
  }

  private settlePluginInteractionTerminalSideEffects(
    interaction: PendingInteraction,
  ): void {
    try {
      this.settleInteractionTerminalState(interaction);
    } catch (error) {
      this.deps.logger.warn(
        { err: error, interactionId: interaction.id },
        "Failed to publish plugin interaction terminal state",
      );
    }
  }

  private settleInterruptedPluginWaiterAfterTransaction(
    interaction: PendingInteraction,
  ): void {
    queueMicrotask(() => {
      try {
        const row = getPendingInteraction(this.deps.db, interaction.id);
        if (!row) {
          this.settleInterruptedPluginWaiter(interaction);
          return;
        }
        const current = toPendingInteraction(row);
        if (current.status === "interrupted") {
          this.settleInterruptedPluginWaiter(current);
        }
      } catch (error) {
        this.deps.logger.warn(
          { err: error, interactionId: interaction.id },
          "Failed to settle plugin interaction after transaction",
        );
      }
    });
  }

  private settleInterruptedPluginWaiter(interaction: PendingInteraction): void {
    if (
      isPluginPendingInteractionPayload(interaction.payload) &&
      interaction.status === "interrupted"
    ) {
      this.settlePluginWaiter(interaction.id, {
        outcome: "cancelled",
        reason: this.normalizePluginCancelReason(interaction.statusReason),
      });
    }
  }

  private settlePluginWaiter(
    interactionId: string,
    result: PluginInteractionResult,
  ): void {
    const waiter = this.pluginWaiters.get(interactionId);
    if (!waiter) return;
    this.pluginWaiters.delete(interactionId);
    clearTimeout(waiter.timer);
    waiter.removeAbortListener();
    waiter.resolve(result);
  }

  private normalizePluginCancelReason(
    reason: string | null,
  ): PluginInteractionCancelReason {
    switch (reason) {
      case "user":
      case "request-aborted":
      case "thread-stopped":
      case "thread-deleted":
      case "plugin-disposed":
      case "server-restarted":
      case "timeout":
        return reason;
      default:
        return "thread-stopped";
    }
  }
}
