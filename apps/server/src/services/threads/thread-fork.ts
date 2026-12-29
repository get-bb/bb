import { getEnvironment, getThread } from "@bb/db";
import type { EnvironmentRow } from "@bb/db";
import type { PromptInput, Thread } from "@bb/domain";
import type { ForkThreadRequest } from "@bb/server-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  resolveExistingThreadPermissionMode,
  tryResolveExistingThreadExecutionPlan,
} from "./thread-execution-plan.js";
import { isServerPlacedProvider } from "./server-placed-thread.js";
import { createThreadFromRequest } from "./thread-create.js";

type ThreadForkDeps = LoggedPendingInteractionWorkSessionDeps;

function requireForkSourceThread(
  deps: Pick<ThreadForkDeps, "db">,
  sourceThreadId: string,
): Thread {
  const sourceThread = getThread(deps.db, sourceThreadId);
  if (!sourceThread || sourceThread.deletedAt !== null) {
    throw new ApiError(404, "thread_not_found", "Source thread not found");
  }
  if (sourceThread.archivedAt !== null) {
    throw new ApiError(
      400,
      "invalid_request",
      "Cannot fork an archived source thread",
    );
  }
  return sourceThread;
}

function requireForkCapableProvider(
  deps: Pick<ThreadForkDeps, "providerRegistry">,
  sourceThread: Thread,
): void {
  if (!deps.providerRegistry.supportsFork(sourceThread.providerId)) {
    throw new ApiError(
      400,
      "invalid_request",
      `Provider ${sourceThread.providerId} does not support thread forks`,
    );
  }
}

function requireSourceEnvironment(
  deps: Pick<ThreadForkDeps, "db">,
  sourceThread: Thread,
): EnvironmentRow {
  const environment =
    sourceThread.environmentId === null
      ? null
      : getEnvironment(deps.db, sourceThread.environmentId);
  if (!environment || environment.status !== "ready" || !environment.path) {
    throw new ApiError(
      400,
      "invalid_request",
      "Source thread must have a ready environment to fork",
    );
  }
  return environment;
}

export async function createThreadForkFromRequest(
  deps: ThreadForkDeps,
  request: ForkThreadRequest,
  attribution: { createdByUserId: string },
) {
  const sourceThread = requireForkSourceThread(deps, request.sourceThreadId);
  requireForkCapableProvider(deps, sourceThread);
  const sourceEnvironment = isServerPlacedProvider(
    deps,
    sourceThread.providerId,
  )
    ? null
    : requireSourceEnvironment(deps, sourceThread);
  const sourceExecution =
    (
      await tryResolveExistingThreadExecutionPlan(deps, {
        executionSource: "client/thread/start",
        input: {},
        threadId: sourceThread.id,
      })
    )?.resolvedExecution ?? null;
  const visibleInput = request.input ?? [];
  const agentContextSeed = request.agentContextSeed ?? [];
  const input: PromptInput[] = [...agentContextSeed, ...visibleInput];
  const isSeedOnlyIdleFork =
    visibleInput.length === 0 && agentContextSeed.length > 0;

  return createThreadFromRequest(
    deps,
    {
      createdByUserId: attribution.createdByUserId,
      environment:
        request.environment ??
        (sourceEnvironment === null
          ? { type: "project-default" }
          : { type: "reuse", environmentId: sourceEnvironment.id }),
      input,
      origin: request.origin,
      ...(request.originPluginId === undefined
        ? {}
        : { originPluginId: request.originPluginId }),
      ...(request.pluginMetadata === undefined
        ? {}
        : { pluginMetadata: request.pluginMetadata }),
      originKind: "fork",
      permissionMode:
        request.permissionMode ??
        sourceExecution?.permissionMode ??
        resolveExistingThreadPermissionMode(deps, sourceThread.id),
      ...(sourceExecution?.model ? { model: sourceExecution.model } : {}),
      ...(sourceExecution?.reasoningLevel
        ? { reasoningLevel: sourceExecution.reasoningLevel }
        : {}),
      ...(sourceExecution?.serviceTier
        ? { serviceTier: sourceExecution.serviceTier }
        : {}),
      projectId: sourceThread.projectId,
      providerId: sourceThread.providerId,
      ...(request.visibility === "visible"
        ? {
            sectionId: sourceThread.sectionId,
            pinned: sourceThread.pinnedAt !== null,
          }
        : {}),
      ...(request.sourceSeqEnd === undefined
        ? {}
        : { sourceSeqEnd: request.sourceSeqEnd }),
      lifecycleOwnerThreadId: request.lifecycleOwnerThreadId,
      sourceThreadId: sourceThread.id,
      startedOnBehalfOf: isSeedOnlyIdleFork
        ? { initiator: "agent", senderThreadId: sourceThread.id }
        : null,
      ...(request.title === undefined ? {} : { title: request.title }),
      visibility: request.visibility,
    },
    {
      ...(sourceEnvironment === null
        ? {}
        : { forkSourceEnvironmentId: sourceEnvironment.id }),
      ...(isSeedOnlyIdleFork ? { providerInput: [] } : {}),
    },
  );
}
