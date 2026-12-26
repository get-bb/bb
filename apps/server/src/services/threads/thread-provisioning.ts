import { emitThreadWrite } from "../plugins/plugin-thread-writes.js";
import { hostIdForEnvironmentIntent } from "./dispatch-attempt.js";
import {
  getLatestThreadSequence,
  getNonDestroyedHostByLaunchKey,
} from "@bb/db";
import { sweepProviderMachine } from "../machines/provider-orchestration.js";
import { cancelProviderEnvironmentCreation } from "../environments/environment-engine.js";
import {
  PATH_CLAIM_SETTLE_TIMEOUT_MS,
  settlingPathClaim,
  watchPathClaimChanges,
} from "../environments/path-admission.js";
import { getPreparingEnvironment } from "@bb/db";
import {
  getThread,
  hasThreadStartTurnRequest,
  type DbTransaction,
  type EnvironmentRow,
} from "@bb/db";
import {
  type EnvironmentProviderSelection,
  type PromptInput,
  type ResolvedThreadExecutionOptions,
  type SystemMessageKind,
  type SystemMessageSubject,
  type Thread,
  type ThreadTurnInitiator,
  type TurnRequestTarget,
} from "@bb/domain";
import type { StartedOnBehalfOf } from "@bb/domain";
import type { AppDeps } from "../../types.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import {
  appendClientTurnEvent,
  appendPreparedClientTurnRequestedEventWithNotificationInTransaction,
  appendThreadProvisioningEventInTransaction,
  buildCwdBranchEntries,
  createClientTurnRequestId,
  type TurnRequestRetryMarker,
} from "./thread-events.js";
import { requestThreadStart } from "./thread-lifecycle.js";
import type { DispatchAuthor } from "./dispatch-author.js";
import { resolvePermissionEscalation } from "./thread-runtime-config.js";
import {
  createThreadStartup,
  type ThreadForkDescriptor,
  type ThreadProvisionEnvironmentIntent,
  type ThreadProvisionContext,
} from "./thread-startup-store.js";
import {
  ensureThreadProvisionEnvironmentReady,
  ensureWorkspaceReadyEvent,
  failThreadProvisioning,
  type ThreadProvisioningDeps,
} from "./thread-provisioning-environment.js";
import {
  clearThreadProvisionSchedule,
  getThreadProvisionContext,
  saveThreadProvisionContext,
  readThreadProvisionContext,
} from "./thread-startup-store.js";
import { runThreadLifecycleInTransaction } from "./lifecycle/run.js";
import { finishThreadLifecycleInBackground } from "./lifecycle/finish.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";
import { recordAcceptedPromptHistoryEntry } from "../prompt-history.js";

interface RequestThreadProvisionArgs {
  author: DispatchAuthor;
  environmentIntent: ThreadProvisionEnvironmentIntent;
  execution: ResolvedThreadExecutionOptions;
  fork: ThreadForkDescriptor | null;
  input: PromptInput[];
  originPluginId: string | null;
  providerInput?: PromptInput[];
  retryOf?: TurnRequestRetryMarker;
  senderUserId: string | null;
  startedOnBehalfOf: StartedOnBehalfOf | null;
  thread: Thread;
  titleProvided: boolean;
}

interface RequestThreadTargetReprovisionArgs {
  beforeRequestAppendInTransaction?: (args: { tx: DbTransaction }) => void;
  environment: EnvironmentRow;
  execution: ResolvedThreadExecutionOptions;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  initiator: ThreadTurnInitiator;
  originPluginId: string | null;
  retryOf?: TurnRequestRetryMarker;
  senderThreadId: string | null;
  senderUserId: string | null;
  systemMessageKind?: SystemMessageKind;
  systemMessageSubject?: SystemMessageSubject | null;
  provider: {
    environmentProviderId: string;
    selection: EnvironmentProviderSelection;
  };
  thread: Thread;
}

interface RequestThreadEnvironmentRestoreArgs {
  environment: EnvironmentRow;
  provider: {
    environmentProviderId: string;
    selection: EnvironmentProviderSelection;
  };
  thread: Thread;
}

interface AdvanceThreadProvisioningArgs {
  threadId: string;
}

interface CurrentProvisioningFailureThreadArgs {
  context: ThreadProvisionContext;
  threadId: string;
}

interface EnvironmentPayloadThreadArgs {
  context: ThreadProvisionContext;
  environment: EnvironmentRow;
  thread: Thread;
}

function getCurrentProvisioningFailureThread(
  deps: Pick<AppDeps, "db">,
  args: CurrentProvisioningFailureThreadArgs,
): Thread | null {
  const currentThread = getThread(deps.db, args.threadId);
  if (!currentThread || currentThread.deletedAt !== null) {
    clearThreadProvisionSchedule(args.threadId);
    return null;
  }
  if (
    currentThread.status !== "starting" ||
    currentThread.archivedAt !== null
  ) {
    clearThreadProvisionSchedule(args.threadId);
    return null;
  }

  const activeContext = getThreadProvisionContext(deps.db, args.threadId);
  if (
    activeContext === null ||
    activeContext.state.provisioningId !== args.context.state.provisioningId
  ) {
    return null;
  }

  return currentThread;
}

interface SettleSeededThreadProvisioningArgs {
  context: ThreadProvisionContext;
  environmentId: string;
  threadId: string;
}

function settleSeededThreadProvisioning(
  deps: ThreadProvisioningDeps,
  args: SettleSeededThreadProvisioningArgs,
): void {
  const settled = deps.db.transaction(
    (tx) => {
      const current = getThreadProvisionContext(tx, args.threadId);
      const outcome = runThreadLifecycleInTransaction(
        { db: tx, hub: deps.hub, logger: deps.logger },
        args.threadId,
        { type: "provisioning.seeded" },
      );
      const completedProvisioning =
        outcome.statusChanged &&
        current !== null &&
        current.state.provisioningId === args.context.state.provisioningId &&
        current.state.provisionEventSequence !== null;
      if (completedProvisioning) {
        appendThreadProvisioningEventInTransaction(tx, {
          threadId: args.threadId,
          environmentId: args.environmentId,
          provisioningId: current.state.provisioningId,
          status: "completed",
          entries: [],
        });
      }
      return { completedProvisioning, outcome };
    },
    { behavior: "immediate" },
  );
  if (!settled.outcome.statusChanged) {
    deps.logger.warn(
      { threadId: args.threadId },
      "Seed-without-run thread was no longer starting; idle settle skipped",
    );
    return;
  }
  finishThreadLifecycleInBackground(deps, settled.outcome);
  if (settled.completedProvisioning) {
    deps.hub.notifyThread(args.threadId, ["events-appended"], {
      timelineSequence: getLatestThreadSequence(deps.db, {
        threadId: args.threadId,
      }),
      eventTypes: ["system/thread-provisioning"],
    });
  }
}

async function startThreadIfEnvironmentReady(
  deps: ThreadProvisioningDeps,
  args: EnvironmentPayloadThreadArgs,
): Promise<void> {
  if (args.environment.status === "error") {
    failThreadProvisioning(deps, {
      thread: args.thread,
      environmentId: args.environment.id,
      detail: "Environment provisioning failed",
    });
    return;
  }
  if (args.environment.status === "provisioning") {
    return;
  }
  if (args.environment.status !== "ready") {
    failThreadProvisioning(deps, {
      thread: args.thread,
      environmentId: args.environment.id,
      detail: `Environment is ${args.environment.status}`,
    });
    return;
  }
  if (!args.environment.path) {
    failThreadProvisioning(deps, {
      thread: args.thread,
      environmentId: args.environment.id,
      detail: "Environment is ready without a folder path",
    });
    return;
  }

  const workspaceReady = ensureWorkspaceReadyEvent(deps, {
    threadId: args.thread.id,
    environmentId: args.environment.id,
    entries: buildCwdBranchEntries({
      path: args.environment.path,
      branchName: args.environment.branchName,
      headSha: null,
    }),
  });
  if (!workspaceReady) {
    throw new Error("Thread did not reach workspace-ready provisioning state");
  }

  // The workspace exists, so anything that queued waiting for it stops
  // waiting here rather than after the dispatch below: the wait is over at
  // this line, and the `run.succeeded` branch below returns without
  // dispatching anything. A thread with nothing queued no-ops.
  requestQueuedMessageDispatch(deps, {
    kind: "workspace-ready",
    threadId: args.thread.id,
  });

  if (
    args.context.request.seedWithoutRun &&
    args.context.request.fork === null
  ) {
    settleSeededThreadProvisioning(deps, {
      context: args.context,
      environmentId: args.environment.id,
      threadId: args.thread.id,
    });
    return;
  }

  const execution = args.context.request.execution;
  if (execution === null) {
    throw new Error("Thread provisioning that starts a run has no execution");
  }

  await requestThreadStart(deps, {
    thread: args.thread,
    environment: {
      id: args.environment.id,
      hostId: args.environment.hostId,
      path: args.environment.path,
      status: args.environment.status,
    },
    fork: args.context.request.fork,
    input: args.context.request.input,
    ...(args.context.request.inputGroups !== undefined
      ? { inputGroups: args.context.request.inputGroups }
      : {}),
    requestId: args.context.request.clientRequestId,
    execution,
    permissionEscalation: resolvePermissionEscalation({
      initiator: args.context.request.initiator,
    }),
    projectId: args.thread.projectId,
    providerId: args.thread.providerId,
    syncGeneratedTitle: !args.context.request.titleProvided,
  });
}

export interface RequestedThreadProvision {
  context: ThreadProvisionContext;
  messageSequence: number;
}

export function requestThreadProvision(
  deps: Pick<AppDeps, "db" | "hub">,
  args: RequestThreadProvisionArgs,
): RequestedThreadProvision {
  return deps.db.transaction(() => {
    const { initiator, senderThreadId } = args.author;
    const target: TurnRequestTarget = { kind: "thread-start" };
    const request = appendClientTurnEvent(deps, {
      threadId: args.thread.id,
      environmentId: args.thread.environmentId,
      type: "client/turn/requested",
      ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
      input: args.input,
      execution: args.execution,
      initiator,
      originPluginId: args.originPluginId,
      senderThreadId,
      senderUserId: args.senderUserId,
      requestMethod: "thread/start",
      source: "spawn",
      target,
    });
    recordAcceptedPromptHistoryEntry(deps, {
      thread: args.thread,
      input: args.input,
      initiator,
      target,
      requestSequence: request.sequence,
    });
    emitThreadWrite(deps.db, "messageSent", () => ({
      threadId: args.thread.id,
      projectId: args.thread.projectId,
      parentThreadId: args.thread.parentThreadId,
      sequence: request.sequence,
      opening: true,
      initiator,
      input: args.input,
      hostId: hostIdForEnvironmentIntent(deps, args.environmentIntent),
    }));
    appendClientTurnEvent(deps, {
      threadId: args.thread.id,
      environmentId: args.thread.environmentId,
      type: "client/thread/start",
      initiator,
      requestMethod: "thread/start",
      source: "spawn",
    });

    const context = createThreadStartup({
      clientRequestId: request.requestId,
      environmentIntent: args.environmentIntent,
      execution: args.execution,
      fork: args.fork,
      input: args.providerInput ?? args.input,
      initiator,
      seedWithoutRun: args.startedOnBehalfOf !== null,
      titleProvided: args.titleProvided,
    });
    saveThreadProvisionContext({
      replace: true,
      db: deps.db,
      threadId: args.thread.id,
      context,
    });
    return { context, messageSequence: request.sequence };
  });
}

export function requestThreadEnvironmentRestore(
  deps: Pick<AppDeps, "db" | "hub" | "logger">,
  args: RequestThreadEnvironmentRestoreArgs,
): ThreadProvisionContext | null {
  return deps.db.transaction(
    (tx) => {
      const prepared = runThreadLifecycleInTransaction(
        { db: tx, hub: deps.hub, logger: deps.logger },
        args.thread.id,
        { type: "provisioning.started" },
      );
      if (prepared.refusal !== null) {
        return null;
      }
      const context = createThreadStartup({
        clientRequestId: createClientTurnRequestId(),
        environmentIntent: {
          type: "provider",
          environmentProviderId: args.provider.environmentProviderId,
          machine: { type: "existing", hostId: args.environment.hostId },
          inputs: args.provider.selection.inputs,
          selectionResolved: true,
        },
        execution: null,
        fork: null,
        input: [],
        initiator: "user",
        seedWithoutRun: true,
        titleProvided: true,
      });
      saveThreadProvisionContext({
        replace: true,
        db: tx,
        threadId: args.thread.id,
        context,
      });
      return context;
    },
    { behavior: "immediate" },
  );
}

export function requestThreadTargetReprovision(
  deps: Pick<AppDeps, "db" | "hub">,
  args: RequestThreadTargetReprovisionArgs,
): RequestedThreadProvision {
  return deps.db.transaction(() => {
    const request = appendReprovisionTurnRequest(deps, args);
    const context = createThreadStartup({
      clientRequestId: request.requestId,
      environmentIntent:
        args.environment.status === "error" &&
        args.environment.path !== null &&
        args.environment.teardownStatus === null
          ? { type: "reuse", environmentId: args.environment.id }
          : {
              type: "provider",
              environmentProviderId: args.provider.environmentProviderId,
              machine: {
                type: "existing",
                hostId: args.environment.hostId,
              },
              inputs: args.provider.selection.inputs,
              selectionResolved: true,
            },
      execution: args.execution,
      fork: null,
      input: args.input,
      ...(args.inputGroups !== undefined
        ? { inputGroups: args.inputGroups }
        : {}),
      initiator: args.initiator,
      seedWithoutRun: false,
      titleProvided: true,
    });
    saveThreadProvisionContext({
      replace: true,
      db: deps.db,
      threadId: args.thread.id,
      context,
    });
    return { context, messageSequence: request.sequence };
  });
}

function appendReprovisionTurnRequest(
  deps: Pick<AppDeps, "db" | "hub">,
  args: Omit<RequestThreadTargetReprovisionArgs, "provider">,
) {
  const requestId = createClientTurnRequestId();
  const request = deps.db.transaction(
    (tx) => {
      args.beforeRequestAppendInTransaction?.({ tx });
      const request =
        appendPreparedClientTurnRequestedEventWithNotificationInTransaction(
          tx,
          {
            threadId: args.thread.id,
            environmentId: args.environment.id,
            type: "client/turn/requested",
            ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
            input: args.input,
            ...(args.inputGroups !== undefined
              ? { inputGroups: args.inputGroups }
              : {}),
            execution: args.execution,
            initiator: args.initiator,
            originPluginId: args.originPluginId,
            senderThreadId: args.senderThreadId,
            senderUserId: args.senderUserId,
            systemMessageKind: args.systemMessageKind,
            systemMessageSubject: args.systemMessageSubject,
            requestMethod: "turn/start",
            source: "tell",
            target: { kind: "new-turn" },
            requestId,
          },
        );
      recordAcceptedPromptHistoryEntry(
        { db: tx },
        {
          thread: args.thread,
          input: args.input,
          initiator: args.initiator,
          target: { kind: "new-turn" },
          requestSequence: request.sequence,
        },
      );
      emitThreadWrite(tx, "messageSent", () => ({
        threadId: args.thread.id,
        projectId: args.thread.projectId,
        parentThreadId: args.thread.parentThreadId,
        sequence: request.sequence,
        opening: false,
        initiator: args.initiator,
        input: args.input,
        hostId: args.environment.hostId,
      }));
      return request;
    },
    { behavior: "immediate" },
  );
  deps.hub.notifyThread(
    args.thread.id,
    request.notificationChanges,
    request.notificationMetadata,
  );
  return request;
}

const pathClaimDeadlines = new Map<
  string,
  { provisioningId: string; deadline: number }
>();

function pathClaimDeadline(threadId: string, provisioningId: string): number {
  const existing = pathClaimDeadlines.get(threadId);
  if (existing?.provisioningId === provisioningId) return existing.deadline;
  const deadline = Date.now() + PATH_CLAIM_SETTLE_TIMEOUT_MS;
  pathClaimDeadlines.set(threadId, { provisioningId, deadline });
  return deadline;
}

async function advanceThreadProvisioningOnce(
  deps: ThreadProvisioningDeps,
  args: AdvanceThreadProvisioningArgs,
): Promise<void> {
  const thread = getThread(deps.db, args.threadId);
  if (!thread || thread.deletedAt !== null) {
    pathClaimDeadlines.delete(args.threadId);
    return;
  }
  if (hasThreadStartTurnRequest(deps.db, thread.id)) return;
  if (thread.status !== "starting") {
    clearThreadProvisionSchedule(thread.id);
    pathClaimDeadlines.delete(thread.id);
    return;
  }
  let context = getThreadProvisionContext(deps.db, thread.id);
  if (!context) {
    failThreadProvisioning(deps, {
      thread,
      environmentId: thread.environmentId,
      detail: "Thread setup did not finish. Retry the thread to continue.",
    });
    return;
  }
  if (thread.archivedAt !== null) {
    return;
  }

  const claimChanges = watchPathClaimChanges(deps.hub);
  let waitingOnClaim = false;
  try {
    const ready = await ensureThreadProvisionEnvironmentReady(deps, {
      context,
      thread,
    });
    if (ready === null) {
      return;
    }
    context = ready.context;
    await startThreadIfEnvironmentReady(deps, {
      context: ready.context,
      environment: ready.environment,
      thread: ready.thread,
    });
    pathClaimDeadlines.delete(thread.id);
  } catch (error) {
    const claim = settlingPathClaim(error);
    const deadline =
      claim === null
        ? 0
        : pathClaimDeadline(thread.id, context.state.provisioningId);
    if (claim !== null && Date.now() < deadline) {
      waitingOnClaim = true;
      void claimChanges.settled(claim, deadline).then(() => {
        claimChanges.stop();
        scheduleThreadProvisioningAdvance(deps, thread.id);
      });
      return;
    }
    pathClaimDeadlines.delete(thread.id);
    const failureThread = getCurrentProvisioningFailureThread(deps, {
      context,
      threadId: thread.id,
    });
    if (!failureThread) {
      return;
    }
    const detail = error instanceof Error ? error.message : String(error);
    failThreadProvisioning(deps, {
      thread: failureThread,
      environmentId: context.state.environmentId ?? failureThread.environmentId,
      detail,
    });
  } finally {
    if (!waitingOnClaim) claimChanges.stop();
  }
}

export async function advanceThreadProvisioning(
  deps: ThreadProvisioningDeps,
  args: AdvanceThreadProvisioningArgs,
): Promise<void> {
  await deps.lifecycleDedupers.threadProvisionAdvance.run(args.threadId, () =>
    advanceThreadProvisioningOnce(deps, args),
  );
}

/**
 * Drives provisioning off the caller's stack. Creation returns the thread row
 * before the workspace exists, and a cold-start row whose wait cleared returns
 * to its sweep or route the same way, so neither waits on the daemon.
 */
export function scheduleThreadProvisioningAdvance(
  deps: ThreadProvisioningDeps & Pick<AppDeps, "config" | "logger">,
  threadId: string,
): void {
  void advanceThreadProvisioning(deps, {
    threadId,
  }).catch((error) => {
    deps.logger.warn(
      {
        threadId,
        ...runtimeErrorLogFields(deps.config, error),
      },
      "Failed to advance thread provisioning",
    );
  });
}

export async function restoreInterruptedThreadStartupRequest(
  deps: ThreadProvisioningDeps,
  threadId: string,
): Promise<ThreadProvisionContext["request"] | null> {
  const context = readThreadProvisionContext(deps.db, threadId);
  if (context === null) return null;
  const provisioning = getPreparingEnvironment(deps.db, threadId);
  if (provisioning !== null) {
    await cancelProviderEnvironmentCreation(deps, threadId);
  }
  const machine = getNonDestroyedHostByLaunchKey(deps.db, threadId);
  if (machine?.phase === "removing") {
    await sweepProviderMachine(deps, machine.id);
  }
  return context.request;
}
