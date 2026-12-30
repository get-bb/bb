import { requestThreadStorageDeletion } from "./thread-lifecycle.js";
import { seedThreadSessionOptionSelections } from "./thread-session-options.js";
import {
  admitAfterPathClaimsSettle,
  assertEnvironmentPathAvailable,
} from "../environments/path-admission.js";
import {
  FORK_HISTORY_COPY_MARK,
  getEnvironment,
  getThread,
  hasExternalSession,
  listThreadIdsCopyingForkHistory,
  markThreadDeleted,
} from "@bb/db";
import {
  describeSessionOptionConflict,
  modelSessionOptionConflict,
  type Project,
  type SessionOptionSelections,
  type Thread,
  type ThreadOriginKind,
  type ThreadVisibility,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { assertProviderAcceptsPromptActions } from "../providers/provider-plan-command.js";
import { ApiError } from "../../errors.js";
import { callerOf, requireRole } from "../access/access-check.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { buildExecutionOptions } from "./thread-commands.js";
import {
  copyForkSourceHistory,
  resolveThreadForkPoint,
  type ThreadForkPoint,
} from "./thread-fork-history.js";
import {
  rememberProjectExecutionDefaultsForCreate,
  resolveCatalogDefaultModel,
  resolveProjectExecutionDefaultsForCreate,
  resolveServerPlacedDefaultModel,
  serverPlacedModelRequiredError,
} from "./project-execution-defaults.js";
import { resolvePromptAttachmentReferences } from "../projects/attachments.js";
import { projectCheckoutPathOnHost } from "../projects/project-workspace.js";
import {
  appendPluginMentionContext,
  messageSender,
  countMessageSent,
} from "./thread-send.js";
import {
  attemptDispatch,
  hostIdForEnvironmentIntent,
  type PendingThreadStartContext,
} from "./dispatch-attempt.js";
import { emitPluginThreadDeleted } from "../plugins/plugin-thread-events.js";
import {
  createThreadRecord,
  getThreadSafe,
  requirePublicProjectForThreadCreate,
} from "./thread-create-helpers.js";
import {
  resolveStableThreadRequestEnvironment,
  type ResolvedStableThreadRequestEnvironment,
} from "./thread-request-eligibility.js";
import {
  requireEnvironmentPlacementHost,
  resolveThreadEnvironmentPlacement,
} from "./thread-environment-placement.js";
import { resolveCreateThreadEnvironment } from "./thread-default-policy.js";
import { assertValidParentThread } from "./thread-parent.js";
import {
  type ThreadCreateServiceRequestInput,
  type ThreadCreateServiceRequest,
} from "./thread-create-request.js";
import { resolveDispatchAuthor } from "./dispatch-author.js";
import {
  forkServerPlacedSession,
  isServerPlacedProvider,
  recordIdleServerPlacedFork,
} from "./server-placed-thread.js";
import { requirePersonalSession } from "../providers/external-sessions.js";
import { buildWhereHintInput } from "./where-hint.js";
import { startThreadTitleGeneration } from "./thread-metadata-inference.js";
import { getActiveTurnId } from "./thread-events.js";
import {
  resolveTelemetryInitiator,
  initiatorTelemetryProperty,
} from "./telemetry-initiator.js";
import {
  deriveForkTitle,
  deriveTitleFallback,
  readTitleInput,
} from "./title-generation.js";
import type { ThreadProvisionEnvironmentIntent } from "./thread-startup-store.js";
import { resolveSystemProviderModels } from "../system/execution-options.js";
import { createGitCheckoutInspector } from "../environments/provider-availability.js";
import {
  getEnvironmentProvider,
  listEnvironmentCompositions,
} from "../plugins/plugin-environment-provider-registry.js";

type ThreadCreateDeps = LoggedPendingInteractionWorkSessionDeps;

interface CreateProvisioningThreadArgs {
  environmentId: string | null;
  defaultModel: string | null;
  fork: ThreadForkPoint | null;
  request: ThreadCreateServiceRequest;
  providerInput?: ThreadCreateServiceRequestInput["input"];
}

interface ResolveForkPointArgs {
  originKind: ThreadOriginKind | null;
  providerId: string;
  sourceSeqEnd: number | undefined;
  sourceThread: Thread | null;
}

interface ResolveSessionOptionDefaultModelArgs {
  cwd?: string;
  defaultModel: string | null;
  hostId: string | null;
  providerId: string;
  requestedModel: string | null;
  selections: SessionOptionSelections;
}

async function resolveSessionOptionDefaultModel(
  deps: ThreadCreateDeps,
  args: ResolveSessionOptionDefaultModelArgs,
): Promise<string | null> {
  const model = args.requestedModel ?? args.defaultModel;
  if (
    model === null ||
    args.hostId === null ||
    Object.keys(args.selections).length === 0
  ) {
    return args.defaultModel;
  }
  const catalog = await resolveSystemProviderModels(deps, {
    ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
    hostId: args.hostId,
    providerId: args.providerId,
  });
  if (catalog.modelLoadError !== null) {
    return args.defaultModel;
  }
  const chosen = [...catalog.models, ...catalog.selectedOnlyModels].find(
    (candidate) => candidate.model === model,
  );
  const conflict =
    chosen === undefined
      ? null
      : modelSessionOptionConflict(chosen, args.selections);
  const compatible = catalog.models.filter(
    (candidate) =>
      modelSessionOptionConflict(candidate, args.selections) === null,
  );
  const replacement =
    compatible.find((candidate) => candidate.isDefault) ?? compatible[0];
  if (chosen === undefined || conflict === null || replacement === undefined) {
    return args.defaultModel;
  }
  if (args.requestedModel !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      `${chosen.displayName || chosen.model} cannot run with the chosen options: ${describeSessionOptionConflict(conflict)}. ${replacement.displayName || replacement.model} can.`,
    );
  }
  return replacement.model;
}

function resolveForkPoint(
  deps: Pick<ThreadCreateDeps, "db" | "providerRegistry">,
  args: ResolveForkPointArgs,
): ThreadForkPoint | null {
  if (args.originKind === null || args.sourceThread === null) {
    return null;
  }
  if (!deps.providerRegistry.supportsFork(args.providerId)) {
    return null;
  }
  if (args.sourceThread.providerId !== args.providerId) {
    return null;
  }
  if (!isServerPlacedProvider(deps, args.providerId)) {
    const sourceEnvironmentId = args.sourceThread.environmentId;
    if (
      sourceEnvironmentId === null ||
      getEnvironment(deps.db, sourceEnvironmentId) === null
    ) {
      return null;
    }
  }
  return resolveThreadForkPoint(deps, {
    sourceSeqEnd: args.sourceSeqEnd,
    sourceThread: args.sourceThread,
  });
}

function assertForkSourceHost(
  deps: Pick<ThreadCreateDeps, "db">,
  args: {
    childHostId: string | null;
    originKind: ThreadOriginKind | null;
    sourceThread: Thread | null;
  },
): void {
  if (args.originKind !== "fork" || args.sourceThread === null) {
    return;
  }
  const sourceEnvironment =
    args.sourceThread.environmentId === null
      ? null
      : getEnvironment(deps.db, args.sourceThread.environmentId);
  if (sourceEnvironment !== null && args.childHostId === null) {
    throw new ApiError(
      400,
      "invalid_request",
      `Fork environment must name the source thread's host (${sourceEnvironment.hostId})`,
    );
  }
  if (
    sourceEnvironment !== null &&
    sourceEnvironment.hostId !== args.childHostId
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      `Fork environment must use the source thread's host (${sourceEnvironment.hostId}), not ${args.childHostId}`,
    );
  }
}

function childHostIdForResolvedEnvironment(
  resolvedEnvironment: ResolvedStableThreadRequestEnvironment,
): string {
  switch (resolvedEnvironment.type) {
    case "reuse":
      return resolvedEnvironment.environment.hostId;
    case "host":
      return resolvedEnvironment.hostId;
    case "personal":
      return resolvedEnvironment.hostId;
  }
}

function modelCatalogCwdForResolvedEnvironment(
  resolvedEnvironment: ResolvedStableThreadRequestEnvironment,
): string | undefined {
  switch (resolvedEnvironment.type) {
    case "reuse":
      return resolvedEnvironment.environment.path ?? undefined;
    case "host":
      return (
        resolvedEnvironment.unmanagedPath ??
        resolvedEnvironment.localSource?.path ??
        undefined
      );
    case "personal":
      return undefined;
  }
}

function requestUsesPersonalWorkspace(
  request: ThreadCreateServiceRequestInput,
): boolean {
  return (
    request.environment.type === "host" &&
    request.environment.workspace.type === "personal"
  );
}

function assertProjectWorkspaceCompatibility(
  project: Project,
  request: ThreadCreateServiceRequestInput,
): void {
  const personalWorkspace = requestUsesPersonalWorkspace(request);
  if (project.kind === "personal") {
    if (
      request.environment.type !== "reuse" &&
      request.environment.type !== "provider" &&
      request.environment.type !== "project-default" &&
      !(
        request.environment.type === "host" &&
        request.environment.workspace.type === "unmanaged" &&
        request.environment.workspace.path === null
      ) &&
      !personalWorkspace
    ) {
      throw new ApiError(
        400,
        "invalid_request",
        "Personal project threads must use a personal folder",
      );
    }
    return;
  }

  if (personalWorkspace) {
    throw new ApiError(
      400,
      "invalid_request",
      "Personal folders are only supported for the personal project",
    );
  }
}

function requireLiveSourceThread(
  deps: Pick<ThreadCreateDeps, "db">,
  args: {
    projectId: string;
    sourceThreadId: string;
  },
): Thread {
  const sourceThread = getThread(deps.db, args.sourceThreadId);
  if (sourceThread === null) {
    throw new ApiError(400, "invalid_request", "sourceThreadId not found");
  }
  if (sourceThread.projectId !== args.projectId) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must belong to the same project",
    );
  }
  if (sourceThread.archivedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must reference an unarchived thread",
    );
  }
  if (sourceThread.deletedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId must reference a non-deleted thread",
    );
  }
  return sourceThread;
}

/**
 * Creates the thread row and hands its first message to the dispatch
 * checkpoint.
 *
 * This is the whole of thread creation's dispatch story now, and it replaced a
 * pair of near-identical functions — one that provisioned immediately and one
 * that queued the first turn — whose only real difference was
 * whether anything was allowed to run yet. That is a question the checkpoint
 * answers, so asking it here as well meant two code paths that had to be kept
 * in agreement about forks, execution defaults, telemetry and cleanup.
 *
 * The row inserts `pending`: created, with its provider resolved, and nothing
 * provisioned. Creation itself is unhooked — it is a cheap row — and admission
 * happens at the first message's attempt. A cleared attempt moves the thread
 * to `starting` and provisions with the message riding along; a queued one
 * leaves the thread exactly where it is, with the start context recorded so a
 * later drain (or a later server) can start it.
 */
function discardUnstartedThread(deps: ThreadCreateDeps, thread: Thread): void {
  emitPluginThreadDeleted({
    ...thread,
    deletedAt: Date.now(),
    updatedAt: Date.now(),
  });
  const deleted = markThreadDeleted(deps.db, deps.hub, {
    threadId: thread.id,
  });
  if (deleted)
    requestThreadStorageDeletion(
      deps,
      deleted,
      deleted.environmentId
        ? getEnvironment(deps.db, deleted.environmentId)
        : null,
    );
}

export function discardInterruptedForkHistoryCopies(
  deps: ThreadCreateDeps,
): number {
  let discarded = 0;
  for (const threadId of listThreadIdsCopyingForkHistory(deps.db)) {
    const thread = getThread(deps.db, threadId);
    if (thread === null) continue;
    discardUnstartedThread(deps, thread);
    discarded += 1;
  }
  return discarded;
}

function nameIdleFork(
  request: ThreadCreateServiceRequest,
  sourceThread: Thread | null,
): void {
  if (
    request.title === undefined &&
    request.originKind === "fork" &&
    request.visibility === "visible" &&
    request.input.every((item) => item.visibility === "agent-only") &&
    sourceThread !== null
  ) {
    request.title = deriveForkTitle(sourceThread) ?? undefined;
  }
}

interface CreateServerPlacedThreadArgs {
  defaultModel: string | null;
  hierarchyParentThreadId: string | undefined;
  parentThread: Thread | null;
  pluginMetadata: ThreadCreateServiceRequest["pluginMetadata"];
  project: Pick<Project, "id" | "kind" | "name" | "gitRemoteUrl">;
  providerId: string;
  requestInput: ThreadCreateServiceRequestInput;
  requestRest: Omit<
    ThreadCreateServiceRequestInput,
    "originKind" | "parentThreadId" | "pluginMetadata" | "sourceThreadId"
  >;
  sourceThread: Thread | null;
}

function requireForkPoint(fork: ThreadForkPoint | null): ThreadForkPoint {
  if (fork === null) {
    throw new ApiError(
      400,
      "fork_source_session_unavailable",
      "Cannot fork: source has no active session to clone",
    );
  }
  return fork;
}

async function createServerPlacedThread(
  deps: ThreadCreateDeps,
  args: CreateServerPlacedThreadArgs,
) {
  const { requestInput, sourceThread } = args;
  const external = deps.providerRegistry.get(args.providerId)?.serverBridge
    ?.externalSessions;
  if (external) {
    requirePersonalSession(deps, requestInput.createdByUserId);
    if (requestInput.lifecycleOwnerThreadId)
      throw new ApiError(
        409,
        "invalid_request",
        "An external session has its own lifecycle.",
      );
  }
  if (
    sourceThread !== null &&
    !deps.providerRegistry.supportsFork(args.providerId)
  ) {
    throw new ApiError(
      400,
      "invalid_request",
      `Provider "${args.providerId}" does not support thread forks`,
    );
  }
  if (args.defaultModel === null) {
    throw serverPlacedModelRequiredError(args.providerId);
  }
  assertProviderAcceptsPromptActions(deps.providerRegistry, {
    input: requestInput.input,
    providerId: args.providerId,
  });
  // A thread here has no environment, so the one the request names is not
  // made or reused: the agent is told of it, once, as where to start.
  const whereHintInput =
    external || requestInput.environment.type === "project-default"
      ? null
      : buildWhereHintInput(deps, {
          environment: requestInput.environment,
          project: args.project,
        });
  // The thread is named after what the person wrote, not after the hint.
  const messageInput = await resolvePromptAttachmentReferences({
    db: deps.db,
    dataDir: deps.config.dataDir,
    input: requestInput.input,
    projectId: requestInput.projectId,
    hostId: null,
  });
  const input =
    whereHintInput === null ? messageInput : [...messageInput, whereHintInput];
  const isIdleFork =
    sourceThread !== null &&
    messageInput.every((item) => item.visibility === "agent-only");
  const request: ThreadCreateServiceRequest = {
    ...args.requestRest,
    ...(sourceThread === null ? {} : { sourceThreadId: sourceThread.id }),
    ...(args.hierarchyParentThreadId
      ? { parentThreadId: args.hierarchyParentThreadId }
      : {}),
    environment: null,
    input,
    originKind: requestInput.originKind ?? null,
    parentNotifications: requestInput.parentNotifications ?? "auto",
    pluginMetadata: args.pluginMetadata,
    providerId: args.providerId,
    titleFallback: deriveTitleFallback(
      await readTitleInput(deps, {
        input: messageInput,
        projectId: requestInput.projectId,
      }),
    ),
    visibility: resolveCreateThreadVisibility({
      parentThread: args.parentThread,
      requestedVisibility: requestInput.visibility,
    }),
  };
  nameIdleFork(request, sourceThread);
  const fork =
    sourceThread === null
      ? null
      : requireForkPoint(
          resolveForkPoint(deps, {
            originKind: request.originKind ?? null,
            providerId: args.providerId,
            sourceSeqEnd: request.sourceSeqEnd,
            sourceThread,
          }),
        );
  const historyEndSequence =
    request.visibility === "visible"
      ? (fork?.historyEndSequence ?? null)
      : null;
  const thread = createThreadRecord(deps, {
    request,
    environmentId: null,
    ...(historyEndSequence === null
      ? {}
      : {
          startupContext: JSON.stringify({
            kind: "server-placed",
            historyCopy: FORK_HISTORY_COPY_MARK,
          }),
        }),
  });
  let execution: Awaited<ReturnType<typeof buildExecutionOptions>>;
  try {
    seedThreadSessionOptionSelections(deps, {
      thread,
      selections: request.sessionOptions ?? {},
    });
    const executionDefaults = {
      defaultModel: args.defaultModel,
      threadId: thread.id,
    };
    if (fork !== null) {
      await forkServerPlacedSession(deps, {
        descriptor: fork.descriptor,
        copyHistory:
          historyEndSequence === null
            ? null
            : () =>
                copyForkSourceHistory(deps, {
                  fork: thread,
                  historyEndSequence,
                  sourceThreadId: fork.sourceThreadId,
                }),
        sourceThreadId: fork.sourceThreadId,
        thread,
      });
    }
    execution = await buildExecutionOptions(deps, request, executionDefaults);
    if (external) {
      try {
        await external.prepare({
          threadId: thread.id,
          projectId: args.project.id,
          gitRemoteUrl: args.project.gitRemoteUrl,
          input: messageInput,
        });
      } catch (error) {
        throw new ApiError(
          409,
          "invalid_request",
          error instanceof Error
            ? error.message
            : "External session setup failed",
        );
      }
    }
    if (isIdleFork) {
      recordIdleServerPlacedFork(deps, {
        execution,
        input,
        originPluginId: request.originPluginId ?? null,
        senderUserId: thread.createdByUserId,
        sourceThreadId: sourceThread.id,
        thread,
      });
    } else {
      await attemptDispatch(deps, {
        thread,
        payload: {
          input: request.input,
          mode: "start",
          model: execution.model,
          reasoningLevel: execution.reasoningLevel,
          serviceTier: execution.serviceTier,
          permissionMode: execution.permissionMode,
          ...(request.executionInputSources !== undefined
            ? { executionInputSources: request.executionInputSources }
            : {}),
          ...(request.sendAt !== undefined ? { sendAt: request.sendAt } : {}),
        },
        source: { kind: "inline" },
        queuePayload: { kind: "inline" },
        pluginSubmission: request.pluginSubmission ?? null,
        systemNotice: null,
        executionDefaults,
        origin: request.origin,
        originPluginId: request.originPluginId ?? null,
        senderUserId: thread.createdByUserId,
        startedOnBehalfOf: request.startedOnBehalfOf,
        trigger: "user",
      });
    }
  } catch (error) {
    discardUnstartedThread(deps, thread);
    throw error;
  }
  if (!external?.pickerParentId)
    rememberProjectExecutionDefaultsForCreate(deps, { execution, request });
  if (!request.title && !isIdleFork)
    startThreadTitleGeneration(deps, {
      input: messageInput,
      projectId: request.projectId,
      threadId: thread.id,
    });
  deps.telemetry.count({
    name: "thread_created",
    provider: request.providerId,
    ...initiatorTelemetryProperty(
      deps.config.featureFlags,
      resolveTelemetryInitiator({
        origin: request.origin,
        originPluginId: request.originPluginId ?? null,
        initiator: "user",
      }),
    ),
    isChildThread: args.parentThread !== null,
  });
  return getThreadSafe(deps, thread.id);
}

async function createPendingThreadAndAttemptFirstDispatch(
  deps: ThreadCreateDeps,
  args: CreateProvisioningThreadArgs & {
    environmentIntent: ThreadProvisionEnvironmentIntent;
    sendAt: number | undefined;
  },
) {
  const environment =
    args.environmentId === null
      ? null
      : getEnvironment(deps.db, args.environmentId);
  if (environment !== null)
    await admitAfterPathClaimsSettle(deps, () =>
      assertEnvironmentPathAvailable(deps, { ...environment, threadId: null }),
    );
  if (args.request.sourceThreadId) {
    requireLiveSourceThread(deps, {
      projectId: args.request.projectId,
      sourceThreadId: args.request.sourceThreadId,
    });
  }
  const startContext: PendingThreadStartContext = {
    environmentIntent: args.environmentIntent,
    fork: args.fork?.descriptor ?? null,
    ...(args.providerInput !== undefined
      ? { providerInput: args.providerInput }
      : {}),
    startedOnBehalfOf: args.request.startedOnBehalfOf,
    titleProvided: Boolean(args.request.title),
  };
  const placementHostId = hostIdForEnvironmentIntent(
    deps,
    args.environmentIntent,
  );
  if (placementHostId !== null)
    requireEnvironmentPlacementHost(deps, placementHostId);
  const historyEndSequence =
    args.fork !== null &&
    args.fork.historyEndSequence !== null &&
    args.request.visibility === "visible"
      ? args.fork.historyEndSequence
      : null;
  const thread = createThreadRecord(deps, {
    request: args.request,
    environmentId: args.environmentId,
    startupContext: JSON.stringify({
      kind: "pending",
      ...startContext,
      ...(historyEndSequence === null
        ? {}
        : { historyCopy: FORK_HISTORY_COPY_MARK }),
    }),
  });
  let execution: Awaited<ReturnType<typeof buildExecutionOptions>>;
  try {
    seedThreadSessionOptionSelections(deps, {
      thread,
      selections: args.request.sessionOptions ?? {},
    });
    if (args.fork !== null && historyEndSequence !== null) {
      await copyForkSourceHistory(deps, {
        fork: thread,
        historyEndSequence,
        sourceThreadId: args.fork.sourceThreadId,
      });
    }
    const executionPlanArgs = {
      ...(args.defaultModel !== null
        ? { defaultModel: args.defaultModel }
        : {}),
      hostId: hostIdForEnvironmentIntent(deps, args.environmentIntent),
      threadId: thread.id,
    };
    execution = await buildExecutionOptions(
      deps,
      args.request,
      executionPlanArgs,
    );
    await attemptDispatch(deps, {
      thread,
      payload: {
        input: args.request.input,
        mode: "start",
        model: execution.model,
        reasoningLevel: execution.reasoningLevel,
        serviceTier: execution.serviceTier,
        permissionMode: execution.permissionMode,
        ...(args.request.executionInputSources !== undefined
          ? { executionInputSources: args.request.executionInputSources }
          : {}),
        ...(args.sendAt !== undefined ? { sendAt: args.sendAt } : {}),
      },
      source: { kind: "inline" },
      queuePayload: { kind: "inline" },
      pluginSubmission: args.request.pluginSubmission ?? null,
      systemNotice: null,
      startContext,
      executionDefaults: executionPlanArgs,
      origin: args.request.origin,
      originPluginId: args.request.originPluginId ?? null,
      senderUserId: thread.createdByUserId,
      startedOnBehalfOf: args.request.startedOnBehalfOf,
      trigger: "user",
    });
  } catch (error) {
    discardUnstartedThread(deps, thread);
    throw error;
  }
  rememberProjectExecutionDefaultsForCreate(deps, {
    execution,
    request: args.request,
  });
  return getThreadSafe(deps, thread.id);
}

interface ResolveCreateThreadVisibilityArgs {
  parentThread: Pick<Thread, "visibility"> | null;
  requestedVisibility: ThreadVisibility | undefined;
}

function resolveCreateThreadVisibility(
  args: ResolveCreateThreadVisibilityArgs,
): ThreadVisibility {
  if (args.requestedVisibility !== undefined) {
    return args.requestedVisibility;
  }
  return args.parentThread?.visibility ?? "visible";
}

function resolveCreateThreadPluginMetadata(
  request: Pick<
    ThreadCreateServiceRequestInput,
    "originPluginId" | "pluginMetadata"
  >,
): ThreadCreateServiceRequest["pluginMetadata"] {
  if (request.pluginMetadata === undefined) {
    return null;
  }
  if (request.originPluginId === undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      'pluginMetadata requires origin "plugin"',
    );
  }
  return {
    pluginId: request.originPluginId,
    metadata: request.pluginMetadata,
  };
}

export async function createThreadFromRequest(
  deps: ThreadCreateDeps,
  rawRequestInput: ThreadCreateServiceRequestInput,
  options: {
    providerInput?: ThreadCreateServiceRequestInput["input"];
    forkSourceEnvironmentId?: string;
  } = {},
) {
  const project = requirePublicProjectForThreadCreate(
    deps,
    rawRequestInput.projectId,
  );
  if (rawRequestInput.origin === "plugin") {
    if (rawRequestInput.originPluginId === undefined) {
      throw new ApiError(
        400,
        "invalid_request",
        'originPluginId is required when origin is "plugin"',
      );
    }
  } else if (rawRequestInput.originPluginId !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      'originPluginId requires origin "plugin"',
    );
  }
  const pluginMetadata = resolveCreateThreadPluginMetadata(rawRequestInput);
  const requestInput = { ...rawRequestInput };
  if (
    requestInput.lifecycleOwnerThreadId &&
    hasExternalSession(deps.db, requestInput.lifecycleOwnerThreadId)
  )
    throw new ApiError(
      409,
      "invalid_request",
      "An external session cannot own another thread's lifecycle.",
    );
  requestInput.input = (
    await appendPluginMentionContext(
      { input: requestInput.input },
      messageSender(requestInput.senderThreadId, requestInput.createdByUserId),
    )
  ).input;
  assertProjectWorkspaceCompatibility(project, requestInput);
  const originKind = requestInput.originKind ?? null;
  const sourceThreadId =
    requestInput.sourceThreadId ??
    (originKind !== null ? requestInput.parentThreadId : undefined);
  const hierarchyParentThreadId =
    originKind === null ? requestInput.parentThreadId : undefined;
  const parentThread = hierarchyParentThreadId
    ? assertValidParentThread(deps, {
        parentThreadId: hierarchyParentThreadId,
      })
    : null;
  if (originKind === null && sourceThreadId !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceThreadId requires an originKind",
    );
  }
  if (originKind === null && requestInput.sourceSeqEnd !== undefined) {
    throw new ApiError(
      400,
      "invalid_request",
      "sourceSeqEnd requires an originKind",
    );
  }
  const sourceThread = sourceThreadId
    ? requireLiveSourceThread(deps, {
        projectId: requestInput.projectId,
        sourceThreadId,
      })
    : null;
  if (originKind !== null && sourceThread === null) {
    throw new ApiError(
      400,
      "invalid_request",
      "originKind requires a sourceThreadId",
    );
  }
  const forkSourceEnvironmentId =
    options.forkSourceEnvironmentId ??
    (originKind === "fork" &&
    sourceThread !== null &&
    sourceThread.environmentId !== null &&
    requestInput.environment.type === "reuse" &&
    requestInput.environment.environmentId === sourceThread.environmentId
      ? sourceThread.environmentId
      : undefined);
  if (requestInput.startedOnBehalfOf !== null) {
    const senderThread = sourceThread ?? parentThread;
    if (senderThread === null) {
      throw new ApiError(
        400,
        "invalid_request",
        "startedOnBehalfOf requires a sourceThreadId or parentThreadId",
      );
    }
    if (requestInput.startedOnBehalfOf.senderThreadId !== senderThread.id) {
      throw new ApiError(
        400,
        "invalid_request",
        sourceThread === null
          ? "startedOnBehalfOf.senderThreadId must match parentThreadId"
          : "startedOnBehalfOf.senderThreadId must match sourceThreadId",
      );
    }
    if (originKind === null) {
      throw new ApiError(
        400,
        "invalid_request",
        "startedOnBehalfOf requires an originKind",
      );
    }
  }
  await deps.providerRegistry.whenRegistrationsSettled();
  const {
    defaultModel: inheritedDefaultModel,
    providerId,
    providerFallbackCandidates,
    requestedModel,
  } = resolveProjectExecutionDefaultsForCreate(deps, {
    executionInputSources: requestInput.executionInputSources,
    model: requestInput.model,
    parentThread,
    projectId: requestInput.projectId,
    providerId: requestInput.providerId,
  });
  const {
    originKind: _requestedOriginKind,
    parentThreadId: _requestedParentThreadId,
    pluginMetadata: _requestedPluginMetadata,
    sourceThreadId: _requestedSourceThreadId,
    ...requestRest
  } = requestInput;
  if (isServerPlacedProvider(deps, providerId)) {
    return createServerPlacedThread(deps, {
      defaultModel: await resolveServerPlacedDefaultModel(deps, {
        defaultModel: inheritedDefaultModel,
        providerId,
        requestedModel,
      }),
      hierarchyParentThreadId,
      parentThread,
      pluginMetadata,
      project,
      providerId,
      requestInput,
      requestRest,
      sourceThread,
    });
  }
  const inspectGitCheckout = createGitCheckoutInspector(deps);
  const requestedEnvironment = await resolveCreateThreadEnvironment(deps, {
    inspectGitCheckout,
    parentThread:
      forkSourceEnvironmentId !== undefined
        ? null
        : (sourceThread ?? parentThread),
    projectId: requestInput.projectId,
    requestedEnvironment: requestInput.environment,
  });
  if (
    requestedEnvironment.type === "provider" &&
    getEnvironmentProvider(requestedEnvironment.environmentProviderId) ===
      undefined &&
    !listEnvironmentCompositions().some(
      (record) =>
        record.composition.id === requestedEnvironment.environmentProviderId,
    )
  ) {
    throw new ApiError(400, "invalid_request", "unknown environment provider");
  }
  const request: ThreadCreateServiceRequest = {
    ...requestRest,
    ...(hierarchyParentThreadId
      ? { parentThreadId: hierarchyParentThreadId }
      : {}),
    ...(sourceThread ? { sourceThreadId: sourceThread.id } : {}),
    originKind,
    parentNotifications: requestInput.parentNotifications ?? "auto",
    pluginMetadata,
    visibility: resolveCreateThreadVisibility({
      parentThread,
      requestedVisibility: requestInput.visibility,
    }),
    environment: requestedEnvironment,
    providerId,
    titleFallback: null,
  };
  nameIdleFork(request, sourceThread);
  const resolvedEnvironment =
    requestedEnvironment.type === "provider"
      ? null
      : resolveStableThreadRequestEnvironment(deps, {
          environment: requestedEnvironment,
          projectId: request.projectId,
        });
  const childHostId =
    resolvedEnvironment !== null
      ? childHostIdForResolvedEnvironment(resolvedEnvironment)
      : requestedEnvironment.type === "provider"
        ? requestedEnvironment.machine?.type === "existing"
          ? requestedEnvironment.machine.hostId
          : null
        : null;
  assertForkSourceHost(deps, {
    childHostId,
    originKind: request.originKind ?? null,
    sourceThread,
  });
  if (childHostId !== null) {
    // The project's own choice of machine may be one that isn't shared.
    if (resolvedEnvironment?.type !== "reuse")
      requireRole(
        deps.db,
        callerOf(deps.db, { kind: "person", userId: request.createdByUserId }),
        "editor",
        "host",
        childHostId,
      );
    await ensureHostSessionReadyForWork(deps, { hostId: childHostId });
  }
  const modelCatalogCwd =
    resolvedEnvironment !== null
      ? modelCatalogCwdForResolvedEnvironment(resolvedEnvironment)
      : requestedEnvironment.type === "provider" &&
          requestedEnvironment.machine?.type === "existing"
        ? projectCheckoutPathOnHost(
            deps,
            request.projectId,
            requestedEnvironment.machine.hostId,
          )
        : undefined;
  const catalogDefault = await resolveCatalogDefaultModel(deps, {
    ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
    defaultModel: inheritedDefaultModel,
    hostId: childHostId,
    providerId,
    providerFallbackCandidates,
    requestedModel,
  });
  if (catalogDefault !== null) {
    request.providerId = catalogDefault.providerId;
  }
  assertProviderAcceptsPromptActions(deps.providerRegistry, {
    input: request.input,
    providerId: request.providerId,
  });
  const defaultModel = await resolveSessionOptionDefaultModel(deps, {
    ...(modelCatalogCwd !== undefined ? { cwd: modelCatalogCwd } : {}),
    defaultModel: catalogDefault?.model ?? inheritedDefaultModel,
    hostId: childHostId,
    providerId: request.providerId,
    requestedModel,
    selections: request.sessionOptions ?? {},
  });

  const { environmentId, environmentIntent } =
    await resolveThreadEnvironmentPlacement(deps, {
      projectId: request.projectId,
      requestedEnvironment,
      inspectGitCheckout,
    });
  request.input = await resolvePromptAttachmentReferences({
    db: deps.db,
    dataDir: deps.config.dataDir,
    input: request.input,
    projectId: request.projectId,
    hostId: hostIdForEnvironmentIntent(deps, environmentIntent),
  });
  request.titleFallback = deriveTitleFallback(
    await readTitleInput(deps, {
      input: request.input,
      projectId: request.projectId,
    }),
  );

  const fork = resolveForkPoint(deps, {
    originKind: request.originKind ?? null,
    providerId: request.providerId,
    sourceSeqEnd: request.sourceSeqEnd,
    sourceThread,
  });

  if (request.originKind !== null) {
    requireForkPoint(fork);
  }

  const createArgs = {
    environmentId,
    environmentIntent,
    defaultModel,
    fork,
    ...(options.providerInput !== undefined
      ? { providerInput: options.providerInput }
      : {}),
    request,
  };
  const thread = await createPendingThreadAndAttemptFirstDispatch(deps, {
    ...createArgs,
    sendAt: request.sendAt,
  });
  const { initiator } = resolveDispatchAuthor({
    retrying: false,
    systemNotice: false,
    senderThreadId: null,
    startedOnBehalfOf: request.startedOnBehalfOf,
  });
  const spawnedByWorkingAgent =
    request.senderThreadId !== undefined &&
    getActiveTurnId(deps, request.senderThreadId) !== null;
  const telemetryInitiator = resolveTelemetryInitiator({
    origin: request.origin,
    originPluginId: request.originPluginId ?? null,
    initiator:
      spawnedByWorkingAgent && initiator === "user" ? "agent" : initiator,
  });
  deps.telemetry.count({
    name: "thread_created",
    provider: request.providerId,
    ...initiatorTelemetryProperty(deps.config.featureFlags, telemetryInitiator),
    isChildThread: parentThread !== null,
  });
  if (initiator === "user" && request.input.length > 0) {
    countMessageSent(deps, {
      isChildThread: parentThread !== null,
      messageSource: "thread_create",
      providerId: request.providerId,
      initiator: telemetryInitiator,
    });
  }
  return thread;
}
