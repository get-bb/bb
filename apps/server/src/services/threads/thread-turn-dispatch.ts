import type { ThreadMessagePresentation } from "@bb/domain";
import type {
  PromptInput,
  ResolvedThreadExecutionOptions,
  SystemMessageKind,
  SystemMessageSubject,
  Thread,
  ThreadTurnInitiator,
} from "@bb/domain";
import { getThread, type DbTransaction, type EnvironmentRow } from "@bb/db";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  goneThreadEnvironmentDetails,
  throwEnvironmentNotReady,
  throwThreadEnvironmentUnavailable,
} from "../lib/lifecycle-api-errors.js";
import {
  requestThreadTargetReprovision,
  scheduleThreadProvisioningAdvance,
} from "./thread-provisioning.js";
import { runThreadLifecycleInTransaction } from "./lifecycle/run.js";
import type { TurnRequestRetryMarker } from "./thread-events.js";
import { buildThreadStatusChangeMetadata } from "./thread-runtime-display.js";

export interface ReadyThreadEnvironment extends EnvironmentRow {
  path: string;
  status: "ready";
}

interface DispatchTurnDuringReprovisionArgs {
  beforeRequestAppendInTransaction?: (args: { tx: DbTransaction }) => void;
  deps: LoggedPendingInteractionWorkSessionDeps;
  environment: EnvironmentRow;
  execution: ResolvedThreadExecutionOptions;
  initiator: ThreadTurnInitiator;
  input: PromptInput[];
  inputGroups?: PromptInput[][];
  originPluginId: string | null;
  presentation: ThreadMessagePresentation;
  retryOf?: TurnRequestRetryMarker;
  senderThreadId: string | null;
  senderUserId: string | null;
  systemMessageKind?: SystemMessageKind;
  systemMessageSubject?: SystemMessageSubject | null;
  thread: Thread;
}

export function requireReadyThreadEnvironment(
  environment: EnvironmentRow,
): ReadyThreadEnvironment {
  if (environment.status !== "ready" || !environment.path) {
    throwEnvironmentNotReady(environment);
  }

  return {
    ...environment,
    path: environment.path,
    status: "ready",
  };
}

export async function dispatchTurnDuringReprovision(
  args: DispatchTurnDuringReprovisionArgs,
): Promise<{ messageSequence: number } | null> {
  if (args.environment.status === "ready" && args.environment.path) {
    return null;
  }

  const environmentProviderId = args.environment.environmentProviderId;
  const environmentProviderSelection =
    args.environment.environmentProviderSelection;
  if (
    environmentProviderId !== null &&
    environmentProviderSelection !== null &&
    args.environment.status !== "provisioning" &&
    args.environment.status !== "destroyed"
  ) {
    const { messageSequence } = requestThreadTargetReprovision(args.deps, {
      beforeRequestAppendInTransaction: ({ tx }) => {
        args.beforeRequestAppendInTransaction?.({ tx });
        const prepared = runThreadLifecycleInTransaction(
          { db: tx, hub: args.deps.hub, logger: args.deps.logger },
          args.thread.id,
          { type: "provisioning.started" },
        );
        if (prepared.refusal !== null) {
          throwEnvironmentNotReady(args.environment);
        }
      },
      environment: args.environment,
      execution: args.execution,
      initiator: args.initiator,
      input: args.input,
      inputGroups: args.inputGroups,
      originPluginId: args.originPluginId,
      presentation: args.presentation,
      ...(args.retryOf !== undefined ? { retryOf: args.retryOf } : {}),
      senderThreadId: args.senderThreadId,
      senderUserId: args.senderUserId,
      systemMessageKind: args.systemMessageKind,
      systemMessageSubject: args.systemMessageSubject,
      provider: {
        environmentProviderId,
        selection: environmentProviderSelection,
      },
      thread: args.thread,
    });
    const startingThread = getThread(args.deps.db, args.thread.id);
    if (startingThread !== null) {
      args.deps.hub.notifyThread(
        args.thread.id,
        ["status-changed"],
        buildThreadStatusChangeMetadata(args.deps, startingThread),
      );
    }
    scheduleThreadProvisioningAdvance(args.deps, args.thread.id);
    return { messageSequence };
  }

  const goneDetails = goneThreadEnvironmentDetails(args.environment);
  if (goneDetails) {
    throwThreadEnvironmentUnavailable(goneDetails);
  }

  throwEnvironmentNotReady(args.environment);
}
