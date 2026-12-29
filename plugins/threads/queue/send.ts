import {
  flattenPromptInputGroups,
  isQueuedMessageFailedState,
  type QueuedMessageDeliveryMode,
  type QueuedMessageWaitingOn,
} from "@bb/domain";
import type { ClaimedMessage } from "@get-bb/plugin/bb-only";
import {
  isLive,
  threadOf,
  type QueueContext,
  type QueueThread,
} from "./context.js";
import {
  parseStoredQueuedThreadMessageWaitingOn,
  storedQueuedThreadMessageRequestedBy,
  toThreadQueuedMessage,
} from "./rows.js";
import {
  claimNextQueuedThreadMessageGroup,
  claimQueuedThreadMessageGroup,
  getQueuedThreadMessage,
  isOrdinaryTurnEndQueuedMessage,
  isThreadQueueAutoSendPaused,
  releaseQueuedMessageClaim,
  releaseStaleQueuedMessageClaims,
  setQueuedThreadMessageFailureReason,
  setQueuedThreadMessageWaitingOn,
  type ClaimedQueuedThreadMessageRow,
  type QueuedThreadMessageGroupClaimPolicy,
  type QueuedThreadMessageGroupEligibility,
} from "./store.js";

const STALE_CLAIM_MS = 5 * 60_000;
const RETRY_DELAYS_MS = [15_000, 60_000, 5 * 60_000];

export interface MessageRef {
  readonly id: string;
  readonly threadId: string;
}

type Delivery = Parameters<QueueContext["delivery"]["send"]>[0];

export function eligibility(
  { delivery }: QueueContext,
  args: { now: number; retryingFailure: boolean; threadId: string },
): QueuedThreadMessageGroupEligibility {
  return (group) =>
    group.every((member) => {
      if (isQueuedMessageFailedState(member.state) && !args.retryingFailure)
        return false;
      const wait = parseStoredQueuedThreadMessageWaitingOn(member)?.kind;
      switch (wait) {
        case undefined:
        case "plugin":
          return true;
        case "time":
          return member.sendAt !== null && member.sendAt <= args.now;
        case "thread-busy":
        case "stopping":
        case "turn-starting":
        case "host-offline":
        case "app-update":
          return delivery.isOver(args.threadId, wait);
        case "provisioning":
        case "interaction":
        case "superseded":
          return false;
      }
    });
}

export function releaseStaleClaims(ctx: QueueContext, now: number): void {
  releaseStaleQueuedMessageClaims(ctx.db, ctx.notifier, {
    claimedBefore: now - STALE_CLAIM_MS,
    protectedClaimTokens: [...ctx.sending],
  });
}

function releaseClaims(
  ctx: QueueContext,
  claims: readonly ClaimedQueuedThreadMessageRow[],
): void {
  for (const { id, claimToken } of claims)
    releaseQueuedMessageClaim(ctx.db, ctx.notifier, { id, claimToken });
}

async function whileSending<T>(
  { sending }: QueueContext,
  claims: readonly ClaimedQueuedThreadMessageRow[],
  task: () => Promise<T>,
): Promise<T> {
  for (const { claimToken } of claims) sending.add(claimToken);
  try {
    return await task();
  } finally {
    for (const { claimToken } of claims) sending.delete(claimToken);
  }
}

function modeOf(
  group: readonly { deliveryMode: QueuedMessageDeliveryMode }[],
): Delivery["mode"] {
  if (group.some((row) => row.deliveryMode === "queue"))
    return "queue-if-active";
  return group.every((row) => row.deliveryMode === "steer-if-supported")
    ? "steer-if-supported"
    : "auto";
}

export const claimed = (
  row: ClaimedQueuedThreadMessageRow,
): ClaimedMessage => ({
  id: row.id,
  claimToken: row.claimToken,
  message: toThreadQueuedMessage(row),
  executionSources: row.executionInputSources,
});

async function deliver(
  { delivery }: QueueContext,
  args: {
    mode: "auto" | "steer";
    now: boolean;
    rows: ClaimedQueuedThreadMessageRow[];
    threadId: string;
  },
) {
  const { rows } = args;
  const lead = rows[0]!;
  const claims = rows.map(claimed);
  const groups = claims
    .map(({ message }) => message.content)
    .filter((group) => group.length > 0);
  const sendAts = claims.flatMap(({ message }) =>
    message.sendAt === null || message.waitingOn?.kind === "time"
      ? []
      : [message.sendAt],
  );
  const outcome = await delivery.send({
    threadId: args.threadId,
    claims,
    content: flattenPromptInputGroups(groups),
    groups,
    mode: args.mode === "auto" && !args.now ? modeOf(rows) : args.mode,
    senderUserId: lead.senderUserId,
    senderThreadId: lead.senderThreadId,
    requestedBy: storedQueuedThreadMessageRequestedBy(lead),
    sendAt: sendAts.length === 0 ? null : Math.max(...sendAts),
    compactFirst: rows.some((row) => row.compactFirst),
    unlessStopped:
      args.mode === "auto" &&
      !args.now &&
      rows.some(isOrdinaryTurnEndQueuedMessage),
    now: args.now,
  });
  return args.now &&
    args.mode !== "steer" &&
    outcome.kind === "queued" &&
    outcome.waitingOn?.kind !== "stopping"
    ? { kind: "waiting" as const, reason: describeWait(outcome.waitingOn) }
    : { kind: "done" as const };
}

function describeWait(waitingOn: QueuedMessageWaitingOn | null): string {
  switch (waitingOn?.kind) {
    case "provisioning":
      return "the thread's environment is still being prepared";
    case "host-offline":
      return `the "${waitingOn.hostName}" host is not ready`;
    case "interaction":
      return "the thread is waiting for you to answer a pending interaction";
    case "turn-starting":
      return "the current turn is still starting";
    case "stopping":
      return "the thread is still stopping";
    case "app-update":
      return "bb is restarting to update";
    case "plugin":
      return `it is waiting on the "${waitingOn.pluginId}" plugin`;
    case "superseded":
      return "a newer message was sent after it";
    case "time":
    case "thread-busy":
    case undefined:
      return "the thread is already running a turn";
  }
}

export async function sendMessage(
  ctx: QueueContext,
  args: MessageRef & {
    mode: "auto" | "steer";
    policy: QueuedThreadMessageGroupClaimPolicy;
  },
): Promise<
  | { kind: "done" | "not_found" | "claimed" }
  | { kind: "waiting"; reason: string }
> {
  const exists = () =>
    getQueuedThreadMessage(ctx.db, args.id)?.threadId === args.threadId;
  if (!exists()) return { kind: "not_found" };
  const rows = claimQueuedThreadMessageGroup(
    ctx.db,
    ctx.notifier,
    args.id,
    args.policy,
  );
  if (rows === null) return { kind: exists() ? "claimed" : "not_found" };
  try {
    return await sendGroup(ctx, args, rows);
  } finally {
    if (threadOf(ctx, args.threadId)?.status === "idle")
      ctx.delivery.wake({ kind: "thread-ready", threadId: args.threadId });
  }
}

async function sendGroup(
  ctx: QueueContext,
  args: {
    mode: "auto" | "steer";
    policy: QueuedThreadMessageGroupClaimPolicy;
    threadId: string;
  },
  rows: ClaimedQueuedThreadMessageRow[],
) {
  const { threadId, mode } = args;
  const now = args.policy.kind === "explicit-send";
  if (
    ctx.delivery.isCompacting(threadId) ||
    (mode === "auto" &&
      !now &&
      rows.some(isOrdinaryTurnEndQueuedMessage) &&
      isThreadQueueAutoSendPaused(ctx.db, threadId))
  ) {
    releaseClaims(ctx, rows);
    return { kind: "done" as const };
  }
  try {
    return await whileSending(ctx, rows, () =>
      deliver(ctx, { mode, now, rows, threadId }),
    );
  } catch (error) {
    releaseClaims(ctx, rows);
    const { kind } = ctx.delivery.explain(error);
    if (kind === "stopped" || kind === "clearing-context")
      return { kind: "done" as const };
    throw error;
  }
}

export const sendMessageNow = (
  ctx: QueueContext,
  args: MessageRef & { mode: "auto" | "steer" },
) => sendMessage(ctx, { ...args, policy: { kind: "explicit-send" } });

export async function attemptMessage(
  ctx: QueueContext,
  row: MessageRef,
  args: { now: number; paced: boolean; retryingFailure: boolean },
): Promise<void> {
  const { delivery, log } = ctx;
  const { id, threadId } = row;
  if (args.paced && delivery.heldRecently(threadId)) return;
  if (getQueuedThreadMessage(ctx.db, id) === null) return;
  if (!isLive(threadOf(ctx, threadId))) return;
  try {
    await sendMessage(ctx, {
      id,
      threadId,
      mode: "auto",
      policy: {
        kind: "automatic",
        isGroupEligible: eligibility(ctx, {
          now: args.now,
          retryingFailure: args.retryingFailure,
          threadId,
        }),
        retryingFailure: args.retryingFailure,
      },
    });
  } catch (error) {
    const failure = delivery.explain(error);
    if (failure.kind === "timeout") {
      log.debug(
        `The machine of thread ${threadId} has not answered yet for queued message ${id}: ${failure.detail}`,
      );
      return;
    }
    recordFailure(ctx, { message: failure.message, now: args.now, row });
    log.warn(
      `Could not send queued message ${id} of thread ${threadId}: ${failure.detail}`,
    );
  }
}

export async function sendNext(
  ctx: QueueContext,
  threadId: string,
): Promise<boolean> {
  const { db, delivery, notifier } = ctx;
  const canGo = (thread: QueueThread | null) =>
    isLive(thread) && thread.status !== "stopping";
  if (!canGo(threadOf(ctx, threadId))) return false;
  const rows = claimNextQueuedThreadMessageGroup(
    db,
    notifier,
    threadId,
    eligibility(ctx, { now: Date.now(), retryingFailure: false, threadId }),
  );
  if (!rows) return false;
  if (!canGo(threadOf(ctx, threadId)) || delivery.isCompacting(threadId)) {
    releaseClaims(ctx, rows);
    return false;
  }
  const lead = rows[0]!;
  try {
    await whileSending(ctx, rows, () =>
      deliver(ctx, { mode: "auto", now: false, rows, threadId }),
    );
  } catch (error) {
    releaseClaims(ctx, rows);
    const failure = delivery.explain(error);
    if (
      failure.kind === "claim-lost" ||
      failure.kind === "stopped" ||
      failure.kind === "clearing-context"
    )
      return false;
    if (failure.kind !== "timeout")
      recordFailure(ctx, {
        message: failure.message,
        now: Date.now(),
        row: lead,
      });
    throw error;
  }
  const row = getQueuedThreadMessage(db, lead.id);
  if (
    row !== null &&
    parseStoredQueuedThreadMessageWaitingOn(row)?.kind === "plugin" &&
    threadOf(ctx, threadId)?.status === "idle"
  )
    delivery.wake({ kind: "thread-ready", threadId });
  return true;
}

export function recordFailure(
  { db, delivery, notifier }: QueueContext,
  args: { message: string; now: number; row: MessageRef },
): void {
  const { id, threadId } = args.row;
  const hostName = delivery.offlineHost(threadId);
  if (hostName !== null) {
    setQueuedThreadMessageWaitingOn(db, notifier, {
      id,
      threadId,
      waitingOn: { kind: "host-offline", hostName },
    });
    return;
  }
  const updated = setQueuedThreadMessageFailureReason(db, notifier, {
    id,
    threadId,
    failureReason: args.message,
    now: args.now,
    retryDelaysMs: RETRY_DELAYS_MS,
  });
  if (updated?.state === "failed_exhausted") delivery.gaveUp(threadId);
}
