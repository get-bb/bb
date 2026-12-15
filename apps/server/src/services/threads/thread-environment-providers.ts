import {
  environmentHasLiveThreadLink,
  getThread,
  listEnvironmentsHeldByThread,
  listEnvironmentsLinkedToThread,
  listHostsOwnedByThread,
  type EnvironmentRow,
} from "@bb/db";
import { threadEnvironmentHolder } from "@bb/domain";
import {
  cancelProviderEnvironmentCreation,
  refreshProviderRetirement,
  requestEnvironmentRemoval,
  sweepProviderEnvironment,
} from "../environments/environment-engine.js";
import { listEnvironmentProviders } from "../plugins/plugin-environment-provider-registry.js";
import {
  clearThreadProvisionSchedule,
  getThreadProvisionContext,
  listThreadProvisionSchedules,
  setThreadProvisionSchedule,
} from "./thread-startup-store.js";
import { advanceThreadProvisioning } from "./thread-provisioning.js";
import type { ThreadProvisioningDeps } from "./thread-provisioning-environment.js";
import {
  removeCreatingMachine,
  removeMachineStillCreating,
  sweepProviderMachine,
} from "../machines/provider-orchestration.js";

export function scheduleEnvironmentProvisioning(
  deps: ThreadProvisioningDeps,
  threadId: string,
  at: number,
): void {
  const context = getThreadProvisionContext(deps.db, threadId);
  if (context === null || context.request.environmentIntent.type !== "provider")
    return;
  const timer = setTimeout(
    () => {
      clearThreadProvisionSchedule(threadId);
      if (Date.now() < at)
        return scheduleEnvironmentProvisioning(deps, threadId, at);
      void advanceThreadProvisioning(deps, { threadId }).catch((error) =>
        deps.logger.warn({ threadId, error }, "Environment advancement failed"),
      );
    },
    Math.min(Math.max(0, at - Date.now()), 2_147_483_647),
  );
  timer.unref?.();
  setThreadProvisionSchedule(threadId, {
    provisioningId: context.state.provisioningId,
    environmentProviderId:
      context.request.environmentIntent.environmentProviderId,
    timer,
  });
}

export function recheckEnvironmentProviderCreations(
  deps: ThreadProvisioningDeps,
  pluginId: string,
): void {
  const owned = new Set(
    listEnvironmentProviders()
      .filter((record) => record.pluginId === pluginId)
      .map((record) => record.provider.id),
  );
  for (const entry of listThreadProvisionSchedules())
    if (owned.has(entry.environmentProviderId))
      scheduleEnvironmentProvisioning(deps, entry.threadId, Date.now());
}

export function recheckEnvironmentProvisioning(
  deps: ThreadProvisioningDeps,
  threadId: string,
): void {
  scheduleEnvironmentProvisioning(deps, threadId, Date.now());
}

export function scheduledEnvironmentProviderAskCount(): number {
  return listThreadProvisionSchedules().length;
}

export function cancelAbandonedProviderCreations(
  deps: ThreadProvisioningDeps,
  threadId: string,
): void {
  clearThreadProvisionSchedule(threadId);
  void cancelProviderEnvironmentCreation(deps, threadId).catch((error) =>
    deps.logger.warn({ threadId, error }, "Environment cancellation failed"),
  );
  void removeCreatingMachine(deps, threadId).catch((error) =>
    deps.logger.warn({ threadId, error }, "Machine cancellation failed"),
  );
  releaseEndedThreadOwnedResources(deps, threadId);
}

function listThreadWorkEnvironments(
  db: ThreadProvisioningDeps["db"],
  threadId: string,
): EnvironmentRow[] {
  const byId = new Map<string, EnvironmentRow>();
  for (const environment of [
    ...listEnvironmentsHeldByThread(db, threadId),
    ...listEnvironmentsLinkedToThread(db, threadId),
  ])
    byId.set(environment.id, environment);
  return [...byId.values()];
}

export function releaseEndedThreadOwnedResources(
  deps: ThreadProvisioningDeps,
  threadId: string,
): void {
  const thread = getThread(deps.db, threadId);
  if (
    thread !== null &&
    thread.archivedAt === null &&
    thread.deletedAt === null
  )
    return;
  const holder = threadEnvironmentHolder(threadId);
  for (const environment of listThreadWorkEnvironments(deps.db, threadId)) {
    if (
      environment.status === "creating" &&
      environment.heldBy === holder &&
      !environmentHasLiveThreadLink(deps.db, {
        environmentId: environment.id,
        exceptThreadId: threadId,
      })
    )
      requestEnvironmentRemoval(deps, environment.id);
    void sweepProviderEnvironment(deps, environment.id).catch((error) =>
      deps.logger.warn(
        { environmentId: environment.id, error },
        "Environment retirement failed",
      ),
    );
  }
  for (const machine of listHostsOwnedByThread(deps.db, threadId)) {
    void (
      machine.phase === "creating"
        ? removeMachineStillCreating(deps, machine.id)
        : sweepProviderMachine(deps, machine.id)
    ).catch((error) =>
      deps.logger.warn(
        { hostId: machine.id, error },
        "Machine retirement failed",
      ),
    );
  }
}

export function refreshThreadOwnedRetirement(
  deps: Pick<ThreadProvisioningDeps, "db" | "hub">,
  threadId: string,
): void {
  for (const environment of listThreadWorkEnvironments(deps.db, threadId))
    refreshProviderRetirement(deps, environment.id, "keepers-changed");
}
