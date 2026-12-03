import {
  getEnvironment,
  getThread,
  hasLiveChildThread,
  getLatestStoredInputAcceptedProviderThreadId,
  hasStoredSpawnAgentToolCall,
  listLatestThreadStateEventRowsByThreadIds,
} from "@bb/db";
import {
  PromptInput,
  PromptMode,
  PermissionEscalation,
  ResolvedThreadExecutionOptions,
  RuntimeThreadExecutionOptions,
  Thread,
  ClientTurnRequestId,
  EnvironmentStatus,
  promptInputHasCommandMention,
  type JsonValue,
} from "@bb/domain";
import {
  type HostDaemonCommand,
  type ThreadStopAim,
  type ThreadStopIntent,
  type TurnSubmitTarget,
} from "@bb/host-daemon-contract";
import type { AppDeps, LoggedWorkSessionDeps } from "../../types.js";
import type { CommandResultSideEffectsDeps } from "../../internal/command-result-side-effects.js";
import { ApiError } from "../../errors.js";
import {
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  startLiveHostCommand,
} from "../hosts/live-command.js";
import {
  getLastProviderThreadId,
  requireDispatchableProviderThreadId,
} from "./thread-events.js";
import { resolvePendingThreadSessionOptions } from "./thread-session-options.js";
import { decodeStoredEventRowCached } from "./stored-event-decode-cache.js";
import { extractThreadExtensionStates } from "@bb/thread-view";
import type { ThreadForkDescriptor } from "./thread-startup-store.js";
import {
  resolveThreadRuntimeCommandConfig,
  type ResolvedThreadRuntimeCommandConfig,
  type ThreadRuntimeCommandEnvironment,
} from "./thread-runtime-config.js";
import {
  buildExistingThreadExecutionInput,
  resolveExistingThreadExecutionPlan,
  type ExistingThreadExecutionInputRequest,
} from "./thread-execution-plan.js";
import { clampPermissionModeToHost } from "../hosts/permission-ceiling.js";
import type { ProviderRegistryService } from "../providers/provider-registry.js";
import { resolveProviderPlanCommand } from "../providers/provider-plan-command.js";
import { workspaceContextFromPath } from "../environments/workspace-command-target.js";
import { projectCheckoutPathOnHost } from "../projects/project-workspace.js";
import {
  requireBridgeLaunchForProviderId,
  resolveBridgeLaunchForProviderId,
} from "../system/provider-bridge-launch.js";

type ExecutionOptionsRequest = ExistingThreadExecutionInputRequest;

export interface ThreadStopCommandArgs {
  aimedAt: ThreadStopAim | null;
  environmentId: string;
  hostId: string;
  intent: ThreadStopIntent;
  threadId: string;
}

interface ThreadHostCommandEnvironment {
  hostId: string;
  id: string;
}

interface ThreadUnarchiveCommandEnvironment {
  hostId: string;
  id: string;
  status: EnvironmentStatus;
}

export interface ThreadStartCommandArgs {
  environment: ThreadRuntimeCommandEnvironment;
  execution: ResolvedThreadExecutionOptions;
  fork: ThreadForkDescriptor | null;
  permissionEscalation: PermissionEscalation;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  projectId: string;
  providerId: string;
  requestId: ClientTurnRequestId;
  syncGeneratedTitle: boolean;
  thread: Thread;
}

interface PreparedTurnSubmitCommandBuildArgs {
  deps: Pick<
    AppDeps,
    | "config"
    | "db"
    | "providerRegistry"
    | "pluginHostArtifacts"
    | "lifecycleDedupers"
  >;
  environmentId: string;
  hostId: string;
  execution: ResolvedThreadExecutionOptions;
  permissionEscalation: PermissionEscalation;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  providerThreadId: string;
  runtimeContext: ResolvedThreadRuntimeCommandConfig;
  target: TurnSubmitTarget;
  threadId: string;
}

interface PrepareTurnSubmitCommandPayloadArgs {
  environment: ThreadRuntimeCommandEnvironment;
  execution: ResolvedThreadExecutionOptions;
  permissionEscalation: PermissionEscalation;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  providerThreadId?: string;
  target: TurnSubmitTarget;
  thread: Thread;
}

interface FinalizeTurnSubmitCommandPayloadArgs {
  requestId: ClientTurnRequestId;
  preparedCommand: PreparedTurnSubmitCommandPayload;
}

export type PreparedTurnSubmitCommandPayload = Omit<
  Extract<HostDaemonCommand, { type: "turn.submit" }>,
  "requestId"
>;

interface RuntimeExecutionOptionsArgs {
  deps: Pick<AppDeps, "db" | "providerRegistry" | "lifecycleDedupers">;
  execution: ResolvedThreadExecutionOptions;
  host: { id: string; workspacePath: string } | null;
  input: PromptInput[];
  permissionEscalation: PermissionEscalation;
  projectId: string;
  providerId: string;
  threadId: string;
}

interface BuildExecutionOptionsArgs {
  defaultModel?: string;
  hostId?: string | null;
  threadId: string;
}

interface DispatchThreadRenameCommandArgs {
  environment: ThreadHostCommandEnvironment;
  providerId: string;
  threadId: string;
  title: string;
}

interface DispatchThreadUnarchiveCommandArgs {
  environment: ThreadUnarchiveCommandEnvironment;
  providerThreadId: string;
  thread: Thread;
}

interface DispatchArchivedThreadProviderArchiveCommandArgs {
  threadId: string;
}

function providerSupportsThreadRename(
  registry: ProviderRegistryService,
  providerId: string,
): boolean {
  const registration = registry.get(providerId);
  if (!registration) {
    return true;
  }
  return registration.info.capabilities.supportsThreadRename;
}

function providerSupportsThreadArchiveForwarding(
  registry: ProviderRegistryService,
  providerId: string,
): boolean {
  const registration = registry.get(providerId);
  if (!registration) {
    return false;
  }
  return registration.info.capabilities.supportsThreadArchive;
}

function resolvePromptMode(
  registry: ProviderRegistryService,
  args: { input: PromptInput[]; providerId: string },
): PromptMode | undefined {
  const planCommand = resolveProviderPlanCommand(registry, args.providerId);
  if (planCommand === null) return undefined;
  return promptInputHasCommandMention(args.input, {
    trigger: planCommand.trigger,
    name: planCommand.name,
  })
    ? "plan"
    : undefined;
}

function readProviderThreadExtensionStates(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: { providerId: string; threadId: string },
): Record<string, JsonValue> {
  const kinds = Object.entries(
    deps.providerRegistry.get(args.providerId)?.info.extensionKinds ?? {},
  ).flatMap(([kind, declared]) => (declared.state ? [kind] : []));
  if (kinds.length === 0) {
    return {};
  }
  const events = kinds
    .flatMap((kind) =>
      listLatestThreadStateEventRowsByThreadIds(deps.db, {
        threadIds: [args.threadId],
        kind,
      }),
    )
    .sort((left, right) => left.sequence - right.sequence)
    .map((row) => ({
      event: decodeStoredEventRowCached(deps.db, row),
      meta: { id: row.id, seq: row.sequence, createdAt: row.createdAt },
    }));
  return extractThreadExtensionStates(events, kinds);
}

function toRuntimeExecutionOptions(
  args: RuntimeExecutionOptionsArgs,
): RuntimeThreadExecutionOptions {
  const { host } = args;
  const permissionMode =
    host === null
      ? args.execution.permissionMode
      : clampPermissionModeToHost(args.deps, {
          hostId: host.id,
          permissionMode: args.execution.permissionMode,
          providerId: args.providerId,
        });
  const promptMode = resolvePromptMode(args.deps.providerRegistry, {
    input: args.input,
    providerId: args.providerId,
  });
  const extensionStates = readProviderThreadExtensionStates(args.deps, {
    providerId: args.providerId,
    threadId: args.threadId,
  });
  const providerOptions =
    args.deps.providerRegistry.get(args.providerId)?.deriveProviderOptions({
      threadId: args.threadId,
      projectId: args.projectId,
      model: args.execution.model,
      permissionMode,
      ...(promptMode !== undefined ? { promptMode } : {}),
      ...(Object.keys(extensionStates).length > 0 ? { extensionStates } : {}),
    }) ?? {};
  const sessionOptions = resolvePendingThreadSessionOptions(
    args.deps.db,
    args.threadId,
  );
  const checkoutPath =
    host === null
      ? undefined
      : projectCheckoutPathOnHost(args.deps, args.projectId, host.id);
  const model =
    host === null
      ? null
      : args.deps.lifecycleDedupers.providerModelCatalogs.getCachedModel(
          args.deps,
          {
            hostId: host.id,
            providerId: args.providerId,
            workspacePaths:
              checkoutPath === undefined
                ? [host.workspacePath]
                : [host.workspacePath, checkoutPath],
            model: args.execution.model,
          },
        );
  const reasoningLevel =
    model === null ||
    model.supportedReasoningEfforts.some(
      (effort) => effort.reasoningEffort === args.execution.reasoningLevel,
    )
      ? args.execution.reasoningLevel
      : undefined;
  const base = {
    model: args.execution.model,
    serviceTier: args.execution.serviceTier,
    ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
    ...(promptMode !== undefined ? { promptMode } : {}),
    ...(Object.keys(sessionOptions).length > 0 ? { sessionOptions } : {}),
    providerOptions,
  };
  if (permissionMode === "full") {
    return {
      ...base,
      permissionMode,
      permissionScope: "full",
      approvalReviewer: null,
      permissionEscalation: null,
    };
  }
  if (permissionMode === "auto") {
    return {
      ...base,
      permissionMode: "auto",
      permissionScope: "workspace",
      approvalReviewer: "automatic",
      permissionEscalation: args.permissionEscalation,
    };
  }
  return {
    ...base,
    permissionMode: "accept-edits",
    permissionScope: "workspace",
    approvalReviewer: "user",
    permissionEscalation: args.permissionEscalation,
  };
}

export function buildServerPlacedExecutionOptions(
  deps: Pick<AppDeps, "db" | "providerRegistry" | "lifecycleDedupers">,
  args: {
    execution: ResolvedThreadExecutionOptions;
    input: PromptInput[];
    permissionEscalation: PermissionEscalation;
    thread: Pick<Thread, "id" | "projectId" | "providerId">;
  },
): RuntimeThreadExecutionOptions {
  return toRuntimeExecutionOptions({
    deps,
    execution: args.execution,
    host: null,
    input: args.input,
    permissionEscalation: args.permissionEscalation,
    projectId: args.thread.projectId,
    providerId: args.thread.providerId,
    threadId: args.thread.id,
  });
}

export async function buildExecutionOptions(
  deps: Pick<AppDeps, "db" | "hub" | "providerRegistry">,
  request: ExecutionOptionsRequest,
  args: BuildExecutionOptionsArgs,
): Promise<ResolvedThreadExecutionOptions> {
  const plan = await resolveExistingThreadExecutionPlan(deps, {
    ...(args.defaultModel !== undefined
      ? { defaultModel: args.defaultModel }
      : {}),
    ...(args.hostId !== undefined ? { hostId: args.hostId } : {}),
    executionSource: "client/turn/requested",
    input: buildExistingThreadExecutionInput(request),
    threadId: args.threadId,
  });
  return plan.resolvedExecution;
}

export async function buildThreadStartCommand(
  deps: LoggedWorkSessionDeps,
  args: ThreadStartCommandArgs,
): Promise<Extract<HostDaemonCommand, { type: "thread.start" }>> {
  await deps.providerRegistry.whenRegistrationsSettled();
  const runtimeContext = await resolveThreadRuntimeCommandConfig(deps, {
    thread: args.thread,
    environment: args.environment,
    model: args.execution.model,
  });
  const bridgeLaunch = requireBridgeLaunchForProviderId(deps, args.providerId);
  return {
    type: "thread.start",
    environmentId: args.environment.id,
    threadId: args.thread.id,
    workspaceContext: workspaceContextFromPath({
      path: runtimeContext.workspacePath,
    }),
    projectId: args.projectId,
    providerId: args.providerId,
    bridgeLaunch,
    requestId: args.requestId,
    input: args.input,
    ...(args.inputGroups !== undefined
      ? { inputGroups: args.inputGroups }
      : {}),
    options: toRuntimeExecutionOptions({
      deps,
      execution: args.execution,
      host: {
        id: args.environment.hostId,
        workspacePath: runtimeContext.workspacePath,
      },
      input: args.input,
      permissionEscalation: args.permissionEscalation,
      projectId: args.projectId,
      providerId: args.providerId,
      threadId: args.thread.id,
    }),
    instructions: runtimeContext.instructions,
    additionalWorkspaceFolders: runtimeContext.additionalWorkspaceFolders,
    dynamicTools: runtimeContext.dynamicTools,
    mcpServers: runtimeContext.mcpServers,
    contributedEnv: runtimeContext.contributedEnv,
    injectedSkillSources: runtimeContext.injectedSkillSources,
    instructionMode: runtimeContext.instructionMode,
    threadStoragePath: runtimeContext.threadStoragePath,
    ...(args.fork ? { fork: args.fork } : {}),
  };
}

function buildPreparedTurnSubmitCommandPayload(
  args: PreparedTurnSubmitCommandBuildArgs,
): PreparedTurnSubmitCommandPayload {
  const bridgeLaunch = requireBridgeLaunchForProviderId(
    args.deps,
    args.runtimeContext.providerId,
  );
  return {
    type: "turn.submit",
    environmentId: args.environmentId,
    threadId: args.threadId,
    bridgeLaunch,
    input: args.input,
    ...(args.inputGroups !== undefined
      ? { inputGroups: args.inputGroups }
      : {}),
    options: toRuntimeExecutionOptions({
      deps: args.deps,
      execution: args.execution,
      host: {
        id: args.hostId,
        workspacePath: args.runtimeContext.workspacePath,
      },
      input: args.input,
      permissionEscalation: args.permissionEscalation,
      projectId: args.runtimeContext.projectId,
      providerId: args.runtimeContext.providerId,
      threadId: args.threadId,
    }),
    target: args.target,
    resumeContext: {
      workspaceContext: workspaceContextFromPath({
        path: args.runtimeContext.workspacePath,
      }),
      projectId: args.runtimeContext.projectId,
      providerId: args.runtimeContext.providerId,
      bridgeLaunch,
      providerThreadId: args.providerThreadId,
      providerThreadPrompted:
        getLatestStoredInputAcceptedProviderThreadId(
          args.deps.db,
          args.threadId,
        ) === args.providerThreadId,
      instructions: args.runtimeContext.instructions,
      additionalWorkspaceFolders:
        args.runtimeContext.additionalWorkspaceFolders,
      dynamicTools: args.runtimeContext.dynamicTools,
      mcpServers: args.runtimeContext.mcpServers,
      contributedEnv: args.runtimeContext.contributedEnv,
      injectedSkillSources: args.runtimeContext.injectedSkillSources,
      instructionMode: args.runtimeContext.instructionMode,
    },
  };
}

export function addRequestIdToTurnSubmitCommandPayload(
  args: FinalizeTurnSubmitCommandPayloadArgs,
): Extract<HostDaemonCommand, { type: "turn.submit" }> {
  return {
    ...args.preparedCommand,
    requestId: args.requestId,
  };
}

export async function prepareTurnSubmitCommandPayload(
  deps: LoggedWorkSessionDeps,
  args: PrepareTurnSubmitCommandPayloadArgs,
): Promise<PreparedTurnSubmitCommandPayload> {
  await deps.providerRegistry.whenRegistrationsSettled();
  const providerThreadId = requireProviderThreadId(
    args.providerThreadId ??
      requireDispatchableProviderThreadId(deps, args.thread.id),
    args.thread.id,
  );
  const runtimeContext = await resolveThreadRuntimeCommandConfig(deps, {
    thread: args.thread,
    environment: args.environment,
    model: args.execution.model,
  });
  return buildPreparedTurnSubmitCommandPayload({
    deps,
    environmentId: args.environment.id,
    hostId: args.environment.hostId,
    execution: args.execution,
    permissionEscalation: args.permissionEscalation,
    input: args.input,
    ...(args.inputGroups !== undefined
      ? { inputGroups: args.inputGroups }
      : {}),
    providerThreadId,
    runtimeContext,
    target: args.target,
    threadId: args.thread.id,
  });
}

function requireProviderThreadId(
  providerThreadId: string | null | undefined,
  threadId: string,
): string {
  if (!providerThreadId) {
    throw new ApiError(
      409,
      "invalid_request",
      `Thread ${threadId} has no provider session`,
    );
  }

  return providerThreadId;
}

export function dispatchThreadRenameCommand(
  deps: CommandResultSideEffectsDeps,
  args: DispatchThreadRenameCommandArgs,
): void {
  if (!providerSupportsThreadRename(deps.providerRegistry, args.providerId)) {
    return;
  }

  startLiveHostCommand(deps, {
    command: {
      type: "thread.rename",
      environmentId: args.environment.id,
      threadId: args.threadId,
      title: args.title,
    },
    hostId: args.environment.hostId,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    onError: ({ error }) => {
      deps.logger.warn(
        { err: error, threadId: args.threadId },
        "Live thread rename command failed",
      );
    },
  });
}

export function syncThreadTitleToProvider(
  deps: CommandResultSideEffectsDeps,
  thread: Thread,
): void {
  if (!thread.title || !thread.environmentId) {
    return;
  }
  const environment = getEnvironment(deps.db, thread.environmentId);
  if (environment?.status !== "ready" || !environment.path) {
    return;
  }
  dispatchThreadRenameCommand(deps, {
    environment: { id: environment.id, hostId: environment.hostId },
    providerId: thread.providerId,
    threadId: thread.id,
    title: thread.title,
  });
}

export function dispatchArchivedThreadProviderArchiveCommand(
  deps: CommandResultSideEffectsDeps,
  args: DispatchArchivedThreadProviderArchiveCommandArgs,
): boolean {
  const thread = getThread(deps.db, args.threadId);
  if (!thread || thread.archivedAt === null || thread.deletedAt !== null) {
    return false;
  }

  const providerThreadId = getLastProviderThreadId(deps, thread.id);
  if (!providerThreadId || !thread.environmentId) {
    return false;
  }

  const environment = getEnvironment(deps.db, thread.environmentId);
  if (!environment) {
    return false;
  }
  if (environment.status !== "ready") {
    return false;
  }

  if (
    !providerSupportsThreadArchiveForwarding(
      deps.providerRegistry,
      thread.providerId,
    )
  ) {
    return false;
  }

  if (
    hasLiveChildThread(deps.db, thread.id) ||
    hasStoredSpawnAgentToolCall(deps.db, thread.id)
  ) {
    return false;
  }

  if (!environment.path) {
    return false;
  }
  const workspaceContext = workspaceContextFromPath({
    path: environment.path,
  });

  const bridgeLaunch = resolveBridgeLaunchForProviderId(
    deps,
    thread.providerId,
  );
  if (bridgeLaunch === null) {
    return false;
  }

  startLiveHostCommand(deps, {
    command: {
      type: "thread.archive",
      environmentId: environment.id,
      threadId: thread.id,
      workspaceContext,
      providerId: thread.providerId,
      providerThreadId,
      bridgeLaunch,
    },
    hostId: environment.hostId,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    onError: ({ error }) => {
      deps.logger.warn(
        { err: error, threadId: thread.id },
        "Live thread archive command failed",
      );
    },
  });
  return true;
}

export function dispatchThreadUnarchiveCommand(
  deps: CommandResultSideEffectsDeps,
  args: DispatchThreadUnarchiveCommandArgs,
): boolean {
  if (
    !providerSupportsThreadArchiveForwarding(
      deps.providerRegistry,
      args.thread.providerId,
    )
  ) {
    return false;
  }
  if (args.environment.status !== "ready") {
    return false;
  }

  const bridgeLaunch = resolveBridgeLaunchForProviderId(
    deps,
    args.thread.providerId,
  );
  if (bridgeLaunch === null) {
    return false;
  }

  startLiveHostCommand(deps, {
    command: {
      type: "thread.unarchive",
      environmentId: args.environment.id,
      threadId: args.thread.id,
      providerId: args.thread.providerId,
      providerThreadId: args.providerThreadId,
      bridgeLaunch,
    },
    hostId: args.environment.hostId,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    onError: ({ error }) => {
      deps.logger.warn(
        { err: error, threadId: args.thread.id },
        "Live thread unarchive command failed",
      );
    },
  });
  return true;
}

export function buildThreadStopCommand(
  args: ThreadStopCommandArgs,
): Extract<HostDaemonCommand, { type: "thread.stop" }> {
  return {
    type: "thread.stop",
    aimedAt: args.aimedAt,
    environmentId: args.environmentId,
    intent: args.intent,
    threadId: args.threadId,
  };
}

export function buildThreadStorageDeleteCommand(args: {
  environmentId: string;
  threadId: string;
}): Extract<HostDaemonCommand, { type: "thread.storage.delete" }> {
  return {
    type: "thread.storage.delete",
    environmentId: args.environmentId,
    threadId: args.threadId,
  };
}
