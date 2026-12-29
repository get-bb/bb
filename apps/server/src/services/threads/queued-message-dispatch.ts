import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { isMachineWaitingForExecution } from "../machines/lifecycle.js";
import { waitForMachineMaintenance } from "../machines/provider-orchestration.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { deferAfterResponse } from "../lib/response-deferral.js";
import { queueOf, type MessageQueueApi } from "./message-queue.js";

type QueueDispatchDeps = LoggedPendingInteractionWorkSessionDeps;
type QueueWake = Parameters<MessageQueueApi["run"]>[0];

export type QueuedMessageDispatchWake =
  | QueueWake
  | { kind: "provisioning-ended"; threadId: string };

const pendingPluginRechecks = new WeakSet<QueueDispatchDeps["db"]>();
const queuedMachineReadiness = new WeakMap<
  QueueDispatchDeps["db"],
  Set<string>
>();

export function requestQueuedMachineReadiness(
  deps: QueueDispatchDeps,
  hostId: string,
): void {
  const pending = queuedMachineReadiness.get(deps.db) ?? new Set<string>();
  queuedMachineReadiness.set(deps.db, pending);
  if (pending.has(hostId)) return;
  pending.add(hostId);
  void waitForMachineMaintenance(deps, hostId)
    .then(() => {
      return ensureHostSessionReadyForWork(deps, { hostId });
    })
    .then(() => {
      requestQueuedMessageDispatch(deps, { kind: "host-connected", hostId });
    })
    .catch((error) => {
      deps.logger.warn(
        { hostId, error },
        "Could not prepare machine for queued messages",
      );
    })
    .finally(() => pending.delete(hostId));
}

export function hasMessagesWaitingForHost(
  deps: Pick<QueueDispatchDeps, "db">,
  hostId: string,
): boolean {
  return (queueOf(deps.db)?.threadsWaitingFor({ hostId }).length ?? 0) > 0;
}

function wakeForQueue(
  deps: Pick<QueueDispatchDeps, "db">,
  wake: QueuedMessageDispatchWake,
): QueueWake | null {
  if (wake.kind === "provisioning-ended") {
    queueOf(deps.db)?.endWait(wake.threadId, "provisioning");
    return null;
  }
  return wake.kind === "host-connected" &&
    isMachineWaitingForExecution(deps, wake.hostId)
    ? null
    : wake;
}

export function requestQueuedMessageDispatch(
  deps: QueueDispatchDeps,
  wake: QueuedMessageDispatchWake,
): void {
  if (isServerMoveFrozen(deps.db)) return;
  if (
    wake.kind === "host-connected" &&
    isMachineWaitingForExecution(deps, wake.hostId)
  ) {
    if (hasMessagesWaitingForHost(deps, wake.hostId))
      requestQueuedMachineReadiness(deps, wake.hostId);
    return;
  }
  const prepared = wakeForQueue(deps, wake);
  if (prepared === null) return;
  if (prepared.kind === "plugin-recheck") {
    if (pendingPluginRechecks.has(deps.db)) return;
    pendingPluginRechecks.add(deps.db);
  }
  const { kind, ...about } = prepared;
  deferAfterResponse({
    config: deps.config,
    context: { ...about, wake: kind },
    logger: deps.logger,
    name: "Queued message dispatch",
    work: async () => {
      if (kind === "plugin-recheck") pendingPluginRechecks.delete(deps.db);
      await queueOf(deps.db)?.run(prepared);
    },
  });
}

export function requestQueuedMessageDispatchAt(
  deps: QueueDispatchDeps,
  wake: QueueWake,
  at: number,
): void {
  setTimeout(
    () => {
      if (Date.now() < at) requestQueuedMessageDispatchAt(deps, wake, at);
      else requestQueuedMessageDispatch(deps, wake);
    },
    Math.max(0, at - Date.now()),
  ).unref();
}

export async function runQueuedMessageDispatch(
  deps: QueueDispatchDeps,
  wake: QueuedMessageDispatchWake,
): Promise<void> {
  if (isServerMoveFrozen(deps.db)) return;
  const prepared = wakeForQueue(deps, wake);
  if (prepared !== null) await queueOf(deps.db)?.run(prepared);
}
