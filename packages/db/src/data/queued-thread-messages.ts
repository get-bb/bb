import { nextPersistedRetryAt } from "../persisted-retry.js";
import { acquireProjectAttachmentOwnership } from "./project-attachments.js";
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  notExists,
  ne,
  notInArray,
  or,
  placeholder,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  QUEUED_MESSAGE_AUTOMATICALLY_DRAINABLE_STATES,
  QUEUED_MESSAGE_FAILED_STATES,
  QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX,
  evaluateQueuedMessageTransition,
  isQueuedMessageFailedState,
  projectAttachmentPaths,
  queuedMessageStateFor,
  queuedMessageWaitingOnSchema,
} from "@bb/domain";
import type {
  QueuedMessageDeliveryMode,
  QueuedMessageLifecycleEventType,
  QueuedMessageLifecycleFrom,
  QueuedMessageState,
  PermissionMode,
  PromptInput,
  QueuedMessagePayload,
  QueuedMessageSystemNotice,
  StartedOnBehalfOf,
  ThreadCreateOrigin,
  ThreadEventType,
  QueuedMessageWaitHolder,
  QueuedMessageWaitingOn,
  QueuedMessageWaitingOnKind,
} from "@bb/domain";
import type {
  DbConnection,
  DbQueryConnection,
  DbTransaction,
} from "../connection.js";
import { prepareCachedQuery } from "../connection.js";
import type { DbNotifier } from "../notifier.js";
import {
  environments,
  events,
  queuedThreadMessages,
  threads,
} from "../schema.js";
import {
  createQueuedThreadMessageClaimToken,
  createQueuedThreadMessageId,
} from "../ids.js";
import { createOrderKeyAfter, createOrderKeyBetween } from "./order-keys.js";
import { queryInSqliteVariableBatches } from "./sqlite-variable-batches.js";
import { liveThread } from "./threads.js";

export interface CreateQueuedThreadMessageInput {
  threadId: string;
  content: PromptInput[];
  senderThreadId?: string | null;
  senderUserId: string | null;
  /**
   * How the dispatch this row is queued from was requested, and the plugin
   * that requested it, so a drained re-attempt carries the provenance its
   * first attempt had. Both null for everything but a thread's first dispatch.
   */
  origin?: ThreadCreateOrigin | null;
  originPluginId?: string | null;
  /**
   * The thread that asked for this dispatch, when one did. Distinct from
   * `senderThreadId`, which is the sender of a message TO an existing thread:
   * a thread-start has a requester and no message sender.
   */
  requestedBy?: StartedOnBehalfOf | null;
  model: string;
  reasoningLevel: string;
  permissionMode: PermissionMode;
  serviceTier: string;
  /**
   * Why the row is queued, written in the SAME insert rather than by a
   * follow-up update: a row that existed with no wait for even one statement
   * could be claimed by a concurrent drain, which is exactly the dispatch the
   * wait exists to prevent.
   */
  waitingOn: QueuedMessageWaitingOn | null;
  sendAt: number | null;
  recheckAt?: number;
  payload: QueuedMessagePayload;
  /** Non-null only for one of core's own system notices. */
  systemNotice: QueuedMessageSystemNotice | null;
  deliveryMode?: QueuedMessageDeliveryMode;
  coalesce?: { key: string; state: string } | null;
  executionInputSources?: QueuedThreadMessageRow["executionInputSources"];
  compactFirst?: boolean;
}

export interface UpdateCoalescedQueuedThreadMessageInput {
  coalesceState: string;
  content: PromptInput[];
  id: string;
  rescheduleToTimeWindow?: boolean;
  systemNotice: QueuedMessageSystemNotice;
  threadId: string;
  windowEndsAt: number;
}

export interface QueuedThreadMessageExecution {
  model: string;
  reasoningLevel: string;
  permissionMode: PermissionMode;
  serviceTier: string;
}

export interface UpdateQueuedThreadMessageInput {
  content: PromptInput[] | null;
  execution: QueuedThreadMessageExecution | null;
  reschedule: { sendAt: number | null } | null;
  expectedUpdatedAt: number;
  id: string;
  threadId: string;
}

export type QueuedThreadMessageRow = typeof queuedThreadMessages.$inferSelect;

export interface ClaimedQueuedThreadMessageRow extends QueuedThreadMessageRow {
  claimedAt: number;
  claimToken: string;
  state: "claimed";
}

type QueuedMessageStateColumns = Pick<
  QueuedThreadMessageRow,
  | "claimToken"
  | "claimedAt"
  | "failureCount"
  | "failureReason"
  | "nextAttemptAt"
  | "recheckAt"
  | "sendAt"
  | "waitHolder"
  | "waitingOn"
>;

type QueuedMessageTransition =
  | {
      event: "wait.recorded";
      sendAt: number | null;
      recheckAt: number | null;
      waitingOn: QueuedMessageWaitingOn;
    }
  | {
      event: "dispatch.requeued";
      sendAt: number | null;
      recheckAt: number | null;
      waitingOn: QueuedMessageWaitingOn | null;
    }
  | { event: "wait.cleared" }
  | { claimToken: string; event: "dispatch.claimed" }
  | { event: "claim.released" }
  | {
      event: "drain.failed";
      failureReason: string;
      retryDelaysMs: readonly number[];
    };

interface TransitionQueuedMessageArgs {
  now: number;
  row: QueuedThreadMessageRow;
  transition: QueuedMessageTransition;
}

function queuedMessageTransitionPatch(
  row: QueuedThreadMessageRow,
  transition: QueuedMessageTransition,
  now: number,
): Partial<QueuedMessageStateColumns> {
  switch (transition.event) {
    case "wait.recorded":
    case "dispatch.requeued":
      return {
        claimedAt: null,
        claimToken: null,
        waitingOn:
          transition.waitingOn === null
            ? null
            : JSON.stringify(transition.waitingOn),
        waitHolder: waitHolderFor(transition.waitingOn),
        sendAt: transition.sendAt,
        recheckAt: transition.recheckAt,
        failureReason: null,
        failureCount: 0,
        nextAttemptAt: null,
      };
    case "wait.cleared":
      return {
        waitingOn: null,
        waitHolder: null,
        sendAt: null,
        recheckAt: null,
      };
    case "dispatch.claimed":
      return { claimedAt: now, claimToken: transition.claimToken };
    case "claim.released":
      return { claimedAt: null, claimToken: null };
    case "drain.failed": {
      const failureCount = row.failureCount + 1;
      return {
        failureReason: transition.failureReason,
        failureCount,
        nextAttemptAt: nextPersistedRetryAt(
          transition.retryDelaysMs,
          failureCount,
          now,
        ),
      };
    }
  }
}

function queuedMessageStateOf(
  columns: QueuedMessageStateColumns,
): QueuedMessageState {
  return queuedMessageStateFor({
    claimed: columns.claimedAt !== null,
    failed: columns.failureReason !== null,
    retryBooked: columns.nextAttemptAt !== null,
    scheduled: columns.sendAt !== null,
    waiting: columns.waitingOn !== null,
  });
}

function requireQueuedMessageTransition(args: {
  event: QueuedMessageLifecycleEventType;
  from: QueuedMessageLifecycleFrom;
  id: string;
  to: QueuedMessageState;
}): QueuedMessageState {
  const evaluation = evaluateQueuedMessageTransition(args);
  if ("illegal" in evaluation) {
    throw new Error(`Queued message ${args.id}: ${evaluation.illegal}`);
  }
  return evaluation.to;
}

function transitionQueuedMessage(
  tx: DbTransaction,
  args: TransitionQueuedMessageArgs,
): QueuedThreadMessageRow | null {
  const patch = queuedMessageTransitionPatch(
    args.row,
    args.transition,
    args.now,
  );
  const state = requireQueuedMessageTransition({
    event: args.transition.event,
    from: args.row.state,
    id: args.row.id,
    to: queuedMessageStateOf({ ...args.row, ...patch }),
  });
  return (
    tx
      .update(queuedThreadMessages)
      .set({ ...patch, state, updatedAt: args.now })
      .where(
        and(
          eq(queuedThreadMessages.id, args.row.id),
          eq(queuedThreadMessages.state, args.row.state),
          args.row.claimToken === null
            ? isNull(queuedThreadMessages.claimToken)
            : eq(queuedThreadMessages.claimToken, args.row.claimToken),
        ),
      )
      .returning()
      .get() ?? null
  );
}

export interface QueuedMessageThreadRow {
  oldestQueuedMessageCreatedAt: number | null;
  threadId: string;
}

export interface ReorderQueuedThreadMessageArgs {
  db: DbConnection;
  groupBoundaryQueuedMessageId?: string;
  nextQueuedMessageId: string | null;
  notifier: DbNotifier;
  previousQueuedMessageId: string | null;
  queuedMessageId: string;
  threadId: string;
}

export interface SetQueuedThreadMessageGroupBoundaryArgs {
  db: DbConnection;
  expectedGroupedPrefixQueuedMessageIds: readonly string[];
  groupBoundaryQueuedMessageId: string;
  notifier: DbNotifier;
  threadId: string;
}

interface ResolveQueuedThreadMessageNeighborArgs {
  movedQueuedMessageId: string;
  neighborQueuedMessageId: string | null;
  threadId: string;
}

export interface ClaimedQueuedThreadMessageMutationArgs {
  claimToken: string;
  id: string;
}

export interface DeleteClaimedQueuedThreadMessageBatchInTransactionArgs {
  queuedMessages: readonly ClaimedQueuedThreadMessageMutationArgs[];
}

export interface ReleaseStaleQueuedMessageClaimsArgs {
  claimedBefore: number;
  protectedClaimTokens: readonly string[];
}

export interface ReorderQueuedThreadMessageSuccess {
  kind: "reordered";
  queuedMessages: QueuedThreadMessageRow[];
}

export interface ReorderQueuedThreadMessageUnchanged {
  kind: "unchanged";
  queuedMessages: QueuedThreadMessageRow[];
}

export interface ReorderQueuedThreadMessageNotFound {
  kind: "not_found";
}

export interface ReorderQueuedThreadMessageClaimed {
  kind: "claimed";
}

export interface ReorderQueuedThreadMessageStaleNeighbor {
  kind: "stale_neighbor";
}

export interface ReorderQueuedThreadMessageInvalidNeighborOrder {
  kind: "invalid_neighbor_order";
}

export interface QueuedThreadMessageGroupBoundarySuccess {
  kind: "updated";
  queuedMessages: QueuedThreadMessageRow[];
}

export interface QueuedThreadMessageGroupBoundaryUnchanged {
  kind: "unchanged";
  queuedMessages: QueuedThreadMessageRow[];
}

export interface QueuedThreadMessageGroupBoundaryNotFound {
  kind: "not_found";
}

export interface QueuedThreadMessageGroupBoundaryInvalidSender {
  kind: "invalid_sender";
}

export interface QueuedThreadMessageGroupBoundaryInvalidExecutionOptions {
  kind: "invalid_execution_options";
}

export interface QueuedThreadMessageGroupBoundaryStaleOrder {
  kind: "stale_neighbor";
}

export type ReorderQueuedThreadMessageResult =
  | ReorderQueuedThreadMessageSuccess
  | ReorderQueuedThreadMessageUnchanged
  | ReorderQueuedThreadMessageNotFound
  | ReorderQueuedThreadMessageClaimed
  | ReorderQueuedThreadMessageStaleNeighbor
  | ReorderQueuedThreadMessageInvalidNeighborOrder
  | QueuedThreadMessageGroupBoundaryInvalidSender
  | QueuedThreadMessageGroupBoundaryInvalidExecutionOptions;

export type SetQueuedThreadMessageGroupBoundaryResult =
  | QueuedThreadMessageGroupBoundarySuccess
  | QueuedThreadMessageGroupBoundaryUnchanged
  | QueuedThreadMessageGroupBoundaryNotFound
  | QueuedThreadMessageGroupBoundaryInvalidSender
  | QueuedThreadMessageGroupBoundaryInvalidExecutionOptions
  | QueuedThreadMessageGroupBoundaryStaleOrder
  | ReorderQueuedThreadMessageClaimed;

export type UpdateQueuedThreadMessageResult =
  | {
      kind: "updated";
      queuedMessage: QueuedThreadMessageRow;
      releasedEditHold: boolean;
      rescheduled: boolean;
    }
  | { kind: "not_found" }
  | { kind: "claimed" }
  | { kind: "stale" }
  | QueuedThreadMessageGroupBoundaryInvalidExecutionOptions;

export interface QueuedThreadMessageEditHoldArgs {
  id: string;
  threadId: string;
}

export interface HoldQueuedThreadMessageForEditArgs extends QueuedThreadMessageEditHoldArgs {
  heldUntil: number;
}

export type HoldQueuedThreadMessageForEditResult =
  | { kind: "held" }
  | { kind: "not_found" }
  | { kind: "claimed" };

export type ReleaseQueuedMessageClaimArgs =
  ClaimedQueuedThreadMessageMutationArgs;

class ReorderQueuedThreadMessageRollback extends Error {
  constructor(readonly result: ReorderQueuedThreadMessageResult) {
    super("Queued message reorder rolled back");
  }
}

function collectLeadGroupIds(
  queuedMessages: readonly QueuedThreadMessageRow[],
): string[] {
  const ids: string[] = [];
  const firstQueuedMessage = queuedMessages[0] ?? null;
  for (const [index, queuedMessage] of queuedMessages.entries()) {
    ids.push(queuedMessage.id);
    if (!queuedMessage.groupWithNext) break;
    const nextQueuedMessage = queuedMessages[index + 1];
    if (
      !nextQueuedMessage ||
      !queuedMessageGroupingEnvelopeMatches(
        firstQueuedMessage,
        nextQueuedMessage,
      )
    ) {
      break;
    }
  }
  return ids;
}

/**
 * A thread's live queue split into its groups: each maximal `groupWithNext`
 * chain with a matching envelope, in queue order.
 *
 * Grouping is computed over ALL live rows, never over an eligibility-filtered
 * subset. A filtered list has holes, and walking `groupWithNext` across a hole
 * either splits a group (dispatching a tail without the head that a re-queue
 * left waiting) or staples an unrelated later row onto it. Membership is one
 * question, eligibility another; callers apply eligibility to whole groups.
 */
function partitionQueuedMessageGroups(
  queuedMessages: readonly QueuedThreadMessageRow[],
): QueuedThreadMessageRow[][] {
  const groups: QueuedThreadMessageRow[][] = [];
  let index = 0;
  while (index < queuedMessages.length) {
    const size = collectLeadGroupIds(queuedMessages.slice(index)).length;
    groups.push(queuedMessages.slice(index, index + size));
    index += size;
  }
  return groups;
}

/**
 * The waits that mean "this row is only behind the turn that is running". The
 * manual-stop queue pause exists to hold exactly these back, because a user
 * who stopped a thread did not thereby ask for whatever was lined up behind
 * it.
 */
const ORDINARY_TURN_END_WAIT_KINDS = ["thread-busy", "turn-starting"] as const;

/**
 * Every wait an idle thread clears by being idle. `stopping` joins the
 * ordinary two rather than replacing them: it is drainable for the same
 * reason, and deliberately outside {@link ORDINARY_TURN_END_WAIT_KINDS} so the
 * manual-stop pause lets it through — a row acquires it only from an action
 * the user took after requesting the stop.
 */
const IDLE_DRAINABLE_WAIT_KINDS = [
  ...ORDINARY_TURN_END_WAIT_KINDS,
  "stopping",
] as const;

function hasOrdinaryTurnEndWait(row: QueuedThreadMessageRow): boolean {
  if (row.waitingOn === null) return true;
  try {
    const parsed = JSON.parse(row.waitingOn) as { kind?: unknown };
    return ORDINARY_TURN_END_WAIT_KINDS.some(
      (waitKind) => waitKind === parsed.kind,
    );
  } catch {
    return false;
  }
}

export function isOrdinaryTurnEndQueuedMessage(
  row: QueuedThreadMessageRow,
): boolean {
  return row.systemNotice === null && hasOrdinaryTurnEndWait(row);
}

/**
 * The JS mirror of {@link drainableQueuedThreadMessage}'s wait condition, for
 * deciding whole-group eligibility over rows already in hand. Kept next to a
 * pointer at the SQL so the two cannot drift silently.
 */
function isIdleDrainableQueuedMessage(row: QueuedThreadMessageRow): boolean {
  if (isQueuedMessageFailedState(row.state)) return false;
  if (row.waitingOn === null) return true;
  try {
    const parsed = JSON.parse(row.waitingOn) as { kind?: unknown };
    return IDLE_DRAINABLE_WAIT_KINDS.some(
      (waitKind) => waitKind === parsed.kind,
    );
  } catch {
    return false;
  }
}

function stringArraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function queuedMessageGroupingEnvelopeMatches(
  firstQueuedMessage: QueuedThreadMessageRow | null,
  queuedMessage: QueuedThreadMessageRow,
): boolean {
  return (
    firstQueuedMessage !== null &&
    queuedMessage.senderThreadId === firstQueuedMessage.senderThreadId &&
    queuedMessage.senderUserId === firstQueuedMessage.senderUserId &&
    queuedMessage.model === firstQueuedMessage.model &&
    queuedMessage.reasoningLevel === firstQueuedMessage.reasoningLevel &&
    queuedMessage.permissionMode === firstQueuedMessage.permissionMode &&
    queuedMessage.serviceTier === firstQueuedMessage.serviceTier
  );
}

function isQueuedThreadMessageClaimed(row: QueuedThreadMessageRow): boolean {
  return row.state === "claimed";
}

function isQueuedThreadMessageGroupEditHeld(
  rows: readonly QueuedThreadMessageRow[],
  now: number,
): boolean {
  return rows.some(
    (row) => row.editHeldUntil !== null && row.editHeldUntil > now,
  );
}

function requireClaimedQueuedThreadMessage(
  row: QueuedThreadMessageRow | null,
): ClaimedQueuedThreadMessageRow | null {
  if (
    !row ||
    row.state !== "claimed" ||
    row.claimedAt === null ||
    row.claimToken === null
  ) {
    return null;
  }
  return {
    ...row,
    claimedAt: row.claimedAt,
    claimToken: row.claimToken,
    state: row.state,
  };
}

const prepareListQueuedThreadMessages = (db: DbQueryConnection) =>
  db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.threadId, placeholder("threadId")),
        liveQueuedThreadMessage(),
      ),
    )
    .orderBy(asc(queuedThreadMessages.sortKey), asc(queuedThreadMessages.id))
    .prepare();

export function listQueuedThreadMessages(
  db: DbQueryConnection,
  threadId: string,
): QueuedThreadMessageRow[] {
  return prepareCachedQuery(db, prepareListQueuedThreadMessages).all({
    threadId,
  });
}

export function getQueuedThreadStartMessage(
  db: DbQueryConnection,
  threadId: string,
): QueuedThreadMessageRow | null {
  return (
    db
      .select()
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, threadId),
          isNotNull(queuedThreadMessages.origin),
        ),
      )
      .orderBy(asc(queuedThreadMessages.sortKey), asc(queuedThreadMessages.id))
      .limit(1)
      .get() ?? null
  );
}

function getLastQueuedThreadMessage(
  db: DbQueryConnection,
  threadId: string,
): QueuedThreadMessageRow | null {
  return (
    db
      .select()
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.threadId, threadId))
      .orderBy(
        desc(queuedThreadMessages.sortKey),
        desc(queuedThreadMessages.id),
      )
      .limit(1)
      .get() ?? null
  );
}

function getPreviousUnclaimedQueuedThreadMessage(
  db: DbQueryConnection,
  queuedMessage: QueuedThreadMessageRow,
): QueuedThreadMessageRow | null {
  return (
    db
      .select()
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, queuedMessage.threadId),
          liveQueuedThreadMessage(),
          or(
            lt(queuedThreadMessages.sortKey, queuedMessage.sortKey),
            and(
              eq(queuedThreadMessages.sortKey, queuedMessage.sortKey),
              lt(queuedThreadMessages.id, queuedMessage.id),
            ),
          ),
        ),
      )
      .orderBy(
        desc(queuedThreadMessages.sortKey),
        desc(queuedThreadMessages.id),
      )
      .limit(1)
      .get() ?? null
  );
}

function clearPreviousQueuedMessageGroupEdgeInTransaction(
  db: DbTransaction,
  queuedMessage: QueuedThreadMessageRow,
  now = Date.now(),
): void {
  const previousQueuedMessage = getPreviousUnclaimedQueuedThreadMessage(
    db,
    queuedMessage,
  );
  if (!previousQueuedMessage?.groupWithNext) return;
  db.update(queuedThreadMessages)
    .set({ groupWithNext: false, updatedAt: now })
    .where(eq(queuedThreadMessages.id, previousQueuedMessage.id))
    .run();
}

function clearQueuedMessageGroupEdgeInTransaction(
  db: DbTransaction,
  queuedMessage: QueuedThreadMessageRow,
  now = Date.now(),
): void {
  if (!queuedMessage.groupWithNext) return;
  db.update(queuedThreadMessages)
    .set({ groupWithNext: false, updatedAt: now })
    .where(eq(queuedThreadMessages.id, queuedMessage.id))
    .run();
}

function resolveQueuedThreadMessageNeighbor(
  db: DbQueryConnection,
  args: ResolveQueuedThreadMessageNeighborArgs,
): QueuedThreadMessageRow | null | false {
  if (args.neighborQueuedMessageId === null) {
    return null;
  }
  if (args.neighborQueuedMessageId === args.movedQueuedMessageId) {
    return false;
  }

  const neighbor = getQueuedThreadMessage(db, args.neighborQueuedMessageId);
  if (
    !neighbor ||
    neighbor.threadId !== args.threadId ||
    isQueuedThreadMessageClaimed(neighbor)
  ) {
    return false;
  }
  return neighbor;
}

function applyQueuedThreadMessageGroupBoundary(
  db: DbTransaction,
  expectedGroupedPrefixQueuedMessageIds: readonly string[] | null,
  threadId: string,
  groupBoundaryQueuedMessageId: string,
): SetQueuedThreadMessageGroupBoundaryResult {
  const queuedMessages = listQueuedThreadMessages(db, threadId);
  const boundaryIndex = queuedMessages.findIndex(
    (queuedMessage) => queuedMessage.id === groupBoundaryQueuedMessageId,
  );
  if (boundaryIndex === -1) {
    const claimedBoundary = getQueuedThreadMessage(
      db,
      groupBoundaryQueuedMessageId,
    );
    return claimedBoundary?.threadId === threadId &&
      isQueuedThreadMessageClaimed(claimedBoundary)
      ? { kind: "claimed" }
      : { kind: "not_found" };
  }
  if (expectedGroupedPrefixQueuedMessageIds !== null) {
    const currentGroupedPrefixIds = queuedMessages
      .slice(0, boundaryIndex + 1)
      .map((queuedMessage) => queuedMessage.id);
    if (
      !stringArraysEqual(
        currentGroupedPrefixIds,
        expectedGroupedPrefixQueuedMessageIds,
      )
    ) {
      return { kind: "stale_neighbor" };
    }
  }
  if (boundaryIndex > 0) {
    const firstQueuedMessage = queuedMessages[0] ?? null;
    const groupedMessages = queuedMessages.slice(0, boundaryIndex + 1);
    const hasMixedSender = groupedMessages.some(
      (queuedMessage) =>
        queuedMessage.senderThreadId !== firstQueuedMessage?.senderThreadId ||
        queuedMessage.senderUserId !== firstQueuedMessage?.senderUserId,
    );
    if (hasMixedSender) {
      return { kind: "invalid_sender" };
    }
    const hasMixedExecutionOptions = groupedMessages.some(
      (queuedMessage) =>
        !queuedMessageGroupingEnvelopeMatches(
          firstQueuedMessage,
          queuedMessage,
        ),
    );
    if (hasMixedExecutionOptions) {
      return { kind: "invalid_execution_options" };
    }
  }

  let changed = false;
  const now = Date.now();
  for (const [index, queuedMessage] of queuedMessages.entries()) {
    const groupWithNext = index < boundaryIndex;
    if (queuedMessage.groupWithNext === groupWithNext) continue;
    changed = true;
    db.update(queuedThreadMessages)
      .set({ groupWithNext, updatedAt: now })
      .where(eq(queuedThreadMessages.id, queuedMessage.id))
      .run();
  }

  if (!changed) {
    return { kind: "unchanged", queuedMessages };
  }
  return {
    kind: "updated",
    queuedMessages: listQueuedThreadMessages(db, threadId),
  };
}

function applyPreservedLeadGroupAfterReorder(
  db: DbTransaction,
  threadId: string,
  originalLeadGroupIds: readonly string[],
): QueuedThreadMessageRow[] {
  const queuedMessages = listQueuedThreadMessages(db, threadId);
  if (originalLeadGroupIds.length <= 1) {
    return queuedMessages;
  }

  const originalLeadGroupIdSet = new Set(originalLeadGroupIds);
  const preservesLeadGroup = queuedMessages
    .slice(0, originalLeadGroupIds.length)
    .every((queuedMessage) => originalLeadGroupIdSet.has(queuedMessage.id));
  let changed = false;
  const now = Date.now();
  for (const [index, queuedMessage] of queuedMessages.entries()) {
    const groupWithNext =
      preservesLeadGroup && index < originalLeadGroupIds.length - 1;
    if (queuedMessage.groupWithNext === groupWithNext) continue;
    changed = true;
    db.update(queuedThreadMessages)
      .set({ groupWithNext, updatedAt: now })
      .where(eq(queuedThreadMessages.id, queuedMessage.id))
      .run();
  }

  return changed ? listQueuedThreadMessages(db, threadId) : queuedMessages;
}

export type QueuedMessageThreadUnavailableReason = "archived" | "deleted";

export class QueuedMessageThreadUnavailableError extends Error {
  constructor(
    readonly threadId: string,
    readonly reason: QueuedMessageThreadUnavailableReason,
  ) {
    super(`Cannot queue a message on ${reason} thread ${threadId}`);
    this.name = "QueuedMessageThreadUnavailableError";
  }
}

function assertThreadAcceptsQueuedMessage(
  tx: DbTransaction,
  threadId: string,
): void {
  const thread = tx
    .select({ archivedAt: threads.archivedAt, deletedAt: threads.deletedAt })
    .from(threads)
    .where(eq(threads.id, threadId))
    .get();
  if (!thread || thread.deletedAt !== null) {
    throw new QueuedMessageThreadUnavailableError(threadId, "deleted");
  }
  if (thread.archivedAt !== null) {
    throw new QueuedMessageThreadUnavailableError(threadId, "archived");
  }
}

export function createQueuedThreadMessageInTransaction(
  tx: DbTransaction,
  input: CreateQueuedThreadMessageInput,
) {
  assertThreadAcceptsQueuedMessage(tx, input.threadId);
  const now = Date.now();
  acquireProjectAttachmentOwnership(
    tx,
    input.threadId,
    projectAttachmentPaths(input.content),
  );
  const id = createQueuedThreadMessageId();
  const lastQueuedMessage = getLastQueuedThreadMessage(tx, input.threadId);
  const sortKey = lastQueuedMessage
    ? createOrderKeyAfter({ previousKey: lastQueuedMessage.sortKey })
    : createOrderKeyBetween({ previousKey: null, nextKey: null });
  const waitingOn =
    input.waitingOn === null ? null : JSON.stringify(input.waitingOn);
  const state = requireQueuedMessageTransition({
    event: "queue.created",
    from: "new",
    id,
    to: queuedMessageStateOf({
      claimToken: null,
      claimedAt: null,
      failureCount: 0,
      failureReason: null,
      nextAttemptAt: null,
      recheckAt: input.recheckAt ?? null,
      sendAt: input.sendAt,
      waitHolder: null,
      waitingOn,
    }),
  });
  return tx
    .insert(queuedThreadMessages)
    .values({
      id,
      threadId: input.threadId,
      content: JSON.stringify(input.content),
      senderThreadId: input.senderThreadId ?? null,
      senderUserId: input.senderUserId,
      origin: input.origin ?? null,
      originPluginId: input.originPluginId ?? null,
      requestedByInitiator: input.requestedBy?.initiator ?? null,
      requestedByThreadId: input.requestedBy?.senderThreadId ?? null,
      model: input.model,
      reasoningLevel: input.reasoningLevel,
      permissionMode: input.permissionMode,
      serviceTier: input.serviceTier,
      executionInputSources: input.executionInputSources ?? {},
      compactFirst: input.compactFirst ?? false,
      state,
      waitingOn,
      waitHolder:
        input.waitingOn === null ? null : waitHolderFor(input.waitingOn),
      sendAt: input.sendAt,
      recheckAt: input.recheckAt ?? null,
      systemNotice:
        input.systemNotice === null ? null : JSON.stringify(input.systemNotice),
      payloadKind: input.payload.kind,
      retryOfTurnRequestId:
        input.payload.kind === "retry"
          ? input.payload.retryOfTurnRequestId
          : null,
      retryAttempt:
        input.payload.kind === "retry" ? input.payload.attempt : null,
      retryReason: input.payload.kind === "retry" ? input.payload.reason : null,
      deliveryMode: input.deliveryMode ?? "steer",
      coalesceKey: input.coalesce?.key ?? null,
      coalesceState: input.coalesce?.state ?? null,
      groupWithNext: false,
      claimedAt: null,
      claimToken: null,
      editHeldUntil: null,
      sortKey,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export function getPendingCoalescedQueuedThreadMessage(
  db: DbQueryConnection,
  args: { coalesceKey: string; threadId: string },
): QueuedThreadMessageRow | null {
  return (
    db
      .select()
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, args.threadId),
          eq(queuedThreadMessages.coalesceKey, args.coalesceKey),
          automaticallyDrainableQueuedThreadMessage(),
        ),
      )
      .orderBy(asc(queuedThreadMessages.sortKey), asc(queuedThreadMessages.id))
      .limit(1)
      .get() ?? null
  );
}

export function hasOtherClaimedCoalescedQueuedThreadMessage(
  db: DbQueryConnection,
  args: { coalesceKey: string; excludeIds: readonly string[]; threadId: string },
): boolean {
  const conditions = [
    eq(queuedThreadMessages.threadId, args.threadId),
    eq(queuedThreadMessages.coalesceKey, args.coalesceKey),
    eq(queuedThreadMessages.state, "claimed"),
  ];
  if (args.excludeIds.length > 0) {
    conditions.push(notInArray(queuedThreadMessages.id, [...args.excludeIds]));
  }
  return (
    db
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(and(...conditions))
      .limit(1)
      .get() !== undefined
  );
}

export function getThreadBusyCoalescedQueuedThreadMessage(
  db: DbQueryConnection,
  args: { coalesceKey: string; threadId: string },
): QueuedThreadMessageRow | null {
  return (
    db
      .select()
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, args.threadId),
          eq(queuedThreadMessages.coalesceKey, args.coalesceKey),
          eq(queuedThreadMessages.state, "waiting"),
          sql`json_extract(${queuedThreadMessages.waitingOn}, '$.kind') = 'thread-busy'`,
        ),
      )
      .orderBy(asc(queuedThreadMessages.sortKey), asc(queuedThreadMessages.id))
      .limit(1)
      .get() ?? null
  );
}

export function updateCoalescedQueuedThreadMessageInTransaction(
  tx: DbTransaction,
  input: UpdateCoalescedQueuedThreadMessageInput,
): QueuedThreadMessageRow | null {
  const now = Date.now();
  const shouldReschedule =
    input.rescheduleToTimeWindow === true
      ? sql`${queuedThreadMessages.state} = 'waiting' AND json_extract(${queuedThreadMessages.waitingOn}, '$.kind') IN ('turn-starting', 'thread-busy')`
      : sql`0`;
  acquireProjectAttachmentOwnership(
    tx,
    input.threadId,
    projectAttachmentPaths(input.content),
  );
  return (
    tx
      .update(queuedThreadMessages)
      .set({
        content: JSON.stringify(input.content),
        systemNotice: JSON.stringify(input.systemNotice),
        coalesceState: input.coalesceState,
        state: sql<QueuedMessageState>`CASE WHEN ${shouldReschedule} THEN 'scheduled' ELSE ${queuedThreadMessages.state} END`,
        waitingOn: sql<
          string | null
        >`CASE WHEN ${shouldReschedule} THEN '{"kind":"time"}' ELSE ${queuedThreadMessages.waitingOn} END`,
        waitHolder: sql<QueuedMessageWaitHolder | null>`CASE WHEN ${shouldReschedule} THEN NULL ELSE ${queuedThreadMessages.waitHolder} END`,
        recheckAt: sql<
          number | null
        >`CASE WHEN ${shouldReschedule} THEN NULL ELSE ${queuedThreadMessages.recheckAt} END`,
        sendAt: sql<
          number | null
        >`CASE WHEN ${shouldReschedule} THEN ${input.windowEndsAt} WHEN ${queuedThreadMessages.state} = 'scheduled' AND ${queuedThreadMessages.sendAt} > ${now} AND json_extract(${queuedThreadMessages.waitingOn}, '$.kind') = 'time' THEN ${input.windowEndsAt} ELSE ${queuedThreadMessages.sendAt} END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(queuedThreadMessages.id, input.id),
          eq(queuedThreadMessages.threadId, input.threadId),
          automaticallyDrainableQueuedThreadMessage(),
        ),
      )
      .returning()
      .get() ?? null
  );
}

export function deleteCoalescedQueuedThreadMessageInTransaction(
  tx: DbTransaction,
  pending: QueuedThreadMessageRow,
): QueuedThreadMessageRow | null {
  const deleted =
    tx
      .delete(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.id, pending.id),
          eq(queuedThreadMessages.threadId, pending.threadId),
          automaticallyDrainableQueuedThreadMessage(),
        ),
      )
      .returning()
      .get() ?? null;
  if (deleted !== null) {
    clearPreviousQueuedMessageGroupEdgeInTransaction(tx, deleted);
  }
  return deleted;
}

export function createQueuedThreadMessage(
  db: DbConnection,
  notifier: DbNotifier,
  input: CreateQueuedThreadMessageInput,
) {
  const row = db.transaction(
    (tx) => createQueuedThreadMessageInTransaction(tx, input),
    { behavior: "immediate" },
  );
  notifier.notifyThread(input.threadId, ["queue-changed"]);
  return row;
}

function executionFitsQueuedMessageGroup(
  tx: DbTransaction,
  row: QueuedThreadMessageRow,
  execution: QueuedThreadMessageExecution,
): boolean {
  const group = partitionQueuedMessageGroups(
    listQueuedThreadMessages(tx, row.threadId),
  ).find((members) => members.some((member) => member.id === row.id));
  const updated = { ...row, ...execution };
  return (group ?? []).every(
    (member) =>
      member.id === row.id ||
      queuedMessageGroupingEnvelopeMatches(updated, member),
  );
}

function rescheduleTransition(
  row: QueuedThreadMessageRow,
  sendAt: number | null,
): QueuedMessageTransition | null {
  const pluginWait = storedPluginWait(row);
  if (pluginWait !== null) {
    return {
      event: "wait.recorded",
      sendAt,
      recheckAt: row.recheckAt,
      waitingOn: pluginWait,
    };
  }
  if (sendAt !== null) {
    return {
      event: "wait.recorded",
      sendAt,
      recheckAt: null,
      waitingOn: { kind: "time" },
    };
  }
  return row.sendAt !== null || hasTimeWait(row)
    ? { event: "wait.cleared" }
    : null;
}

function storedPluginWait(
  row: QueuedThreadMessageRow,
): QueuedMessageWaitingOn | null {
  if (row.waitHolder === null || row.waitingOn === null) return null;
  return queuedMessageWaitingOnSchema.parse(JSON.parse(row.waitingOn));
}

function hasTimeWait(row: QueuedThreadMessageRow): boolean {
  if (row.waitingOn === null) return false;
  try {
    const parsed = JSON.parse(row.waitingOn) as { kind?: unknown };
    return parsed.kind === "time";
  } catch {
    return false;
  }
}

export function updateQueuedThreadMessage(
  db: DbConnection,
  notifier: DbNotifier,
  input: UpdateQueuedThreadMessageInput,
): UpdateQueuedThreadMessageResult {
  const result = db.transaction(
    (tx): UpdateQueuedThreadMessageResult => {
      const existing = getQueuedThreadMessage(tx, input.id);
      if (!existing || existing.threadId !== input.threadId) {
        return { kind: "not_found" };
      }
      if (isQueuedThreadMessageClaimed(existing)) {
        return { kind: "claimed" };
      }
      if (existing.updatedAt !== input.expectedUpdatedAt) {
        return { kind: "stale" };
      }

      if (
        input.execution !== null &&
        !executionFitsQueuedMessageGroup(tx, existing, input.execution)
      ) {
        return { kind: "invalid_execution_options" };
      }
      const now = Date.now();
      const contentPatch =
        input.content === null
          ? {}
          : { content: JSON.stringify(input.content), editHeldUntil: null };
      if (input.content !== null) {
        acquireProjectAttachmentOwnership(
          tx,
          input.threadId,
          projectAttachmentPaths(input.content),
        );
      }
      const transition =
        input.reschedule === null
          ? null
          : rescheduleTransition(existing, input.reschedule.sendAt);
      const schedulePatch =
        transition === null
          ? {}
          : queuedMessageTransitionPatch(existing, transition, now);
      const state =
        transition === null
          ? existing.state
          : requireQueuedMessageTransition({
              event: transition.event,
              from: existing.state,
              id: existing.id,
              to: queuedMessageStateOf({ ...existing, ...schedulePatch }),
            });
      const queuedMessage = tx
        .update(queuedThreadMessages)
        .set({
          ...contentPatch,
          ...(input.execution ?? {}),
          ...schedulePatch,
          coalesceKey: null,
          coalesceState: null,
          state,
          updatedAt: Math.max(now, existing.updatedAt + 1),
        })
        .where(eq(queuedThreadMessages.id, input.id))
        .returning()
        .get();
      if (!queuedMessage) {
        return { kind: "not_found" };
      }
      return {
        kind: "updated",
        queuedMessage,
        releasedEditHold:
          input.content !== null && existing.editHeldUntil !== null,
        rescheduled: transition !== null,
      };
    },
    { behavior: "immediate" },
  );

  if (result.kind === "updated") {
    notifier.notifyThread(input.threadId, ["queue-changed"]);
  }
  return result;
}

export function holdQueuedThreadMessageForEdit(
  db: DbConnection,
  args: HoldQueuedThreadMessageForEditArgs,
): HoldQueuedThreadMessageForEditResult {
  return db.transaction(
    (tx): HoldQueuedThreadMessageForEditResult => {
      const existing = getQueuedThreadMessage(tx, args.id);
      if (!existing || existing.threadId !== args.threadId) {
        return { kind: "not_found" };
      }
      if (isQueuedThreadMessageClaimed(existing)) {
        return { kind: "claimed" };
      }
      tx.update(queuedThreadMessages)
        .set({ editHeldUntil: args.heldUntil })
        .where(eq(queuedThreadMessages.id, args.id))
        .run();
      return { kind: "held" };
    },
    { behavior: "immediate" },
  );
}

export function releaseQueuedThreadMessageEditHold(
  db: DbConnection,
  args: QueuedThreadMessageEditHoldArgs,
): boolean {
  return (
    db
      .update(queuedThreadMessages)
      .set({ editHeldUntil: null })
      .where(
        and(
          eq(queuedThreadMessages.id, args.id),
          eq(queuedThreadMessages.threadId, args.threadId),
          isNotNull(queuedThreadMessages.editHeldUntil),
        ),
      )
      .run().changes > 0
  );
}

export function getQueuedThreadMessage(db: DbQueryConnection, id: string) {
  return (
    db
      .select()
      .from(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, id))
      .get() ?? null
  );
}

const prepareHasClaimedQueuedThreadMessages = (db: DbQueryConnection) =>
  db
    .select({ id: queuedThreadMessages.id })
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.threadId, placeholder("threadId")),
        eq(queuedThreadMessages.state, "claimed"),
      ),
    )
    .limit(1)
    .prepare();

export function hasClaimedQueuedThreadMessages(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    prepareCachedQuery(db, prepareHasClaimedQueuedThreadMessages).get({
      threadId,
    }) !== undefined
  );
}

export function deleteQueuedRetriesForThreadEventSuffixInTransaction(
  db: DbTransaction,
  args: {
    cutoffSequence: number;
    oldMaxSequence: number;
    threadId: string;
  },
): QueuedThreadMessageRow[] {
  const retries = db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.threadId, args.threadId),
        eq(queuedThreadMessages.payloadKind, "retry"),
        exists(
          db
            .select({ sequence: events.sequence })
            .from(events)
            .where(
              and(
                eq(events.threadId, args.threadId),
                eq(events.type, "client/turn/requested"),
                sql`${events.sequence} >= ${args.cutoffSequence}`,
                sql`${events.sequence} <= ${args.oldMaxSequence}`,
                sql`json_extract(${events.data}, '$.requestId') = ${queuedThreadMessages.retryOfTurnRequestId}`,
              ),
            ),
        ),
      ),
    )
    .all();
  for (const retry of retries) {
    clearPreviousQueuedMessageGroupEdgeInTransaction(db, retry);
    db.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, retry.id))
      .run();
  }
  return retries;
}

function hasAcceptedQueuedRetryInput(
  db: DbQueryConnection,
  retry: QueuedThreadMessageRow,
): boolean {
  if (retry.retryOfTurnRequestId === null) return false;
  const requestType = "client/turn/requested" satisfies ThreadEventType;
  const origin = db
    .select({ sequence: sql<number>`${events.sequence}` })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, retry.threadId),
        eq(events.type, requestType),
        sql`json_extract(${events.data}, '$.requestId') = ${retry.retryOfTurnRequestId}`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
  const chainStart = origin?.sequence ?? 0;
  const accepted = alias(events, "retry_chain_accepted");
  const chainRequest = alias(events, "retry_chain_request");
  return (
    db
      .select({ sequence: accepted.sequence })
      .from(accepted)
      .where(
        and(
          eq(accepted.threadId, retry.threadId),
          eq(accepted.type, "turn/input/accepted"),
          gte(accepted.sequence, chainStart),
          inArray(
            sql`json_extract(${accepted.data}, '$.clientRequestId')`,
            db
              .select({
                requestId: sql`json_extract(${chainRequest.data}, '$.requestId')`,
              })
              .from(chainRequest)
              .where(
                and(
                  eq(chainRequest.threadId, retry.threadId),
                  eq(chainRequest.type, requestType),
                  gte(chainRequest.sequence, chainStart),
                  or(
                    sql`json_extract(${chainRequest.data}, '$.requestId') = ${retry.retryOfTurnRequestId}`,
                    sql`json_extract(${chainRequest.data}, '$.retryOfRequestId') = ${retry.retryOfTurnRequestId}`,
                  ),
                ),
              ),
          ),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function supersedeQueuedRetriesInTransaction(
  tx: DbTransaction,
  args: { threadId: string; retryOfTurnRequestId: string | null },
): number {
  const overtaken = tx
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.threadId, args.threadId),
        eq(queuedThreadMessages.payloadKind, "retry"),
        liveQueuedThreadMessage(),
        notSupersededQueuedThreadMessage(),
        ...(args.retryOfTurnRequestId === null
          ? []
          : [
              ne(
                queuedThreadMessages.retryOfTurnRequestId,
                args.retryOfTurnRequestId,
              ),
            ]),
      ),
    )
    .all();
  const now = Date.now();
  for (const retry of overtaken) {
    clearPreviousQueuedMessageGroupEdgeInTransaction(tx, retry, now);
    clearQueuedMessageGroupEdgeInTransaction(tx, retry, now);
    if (hasAcceptedQueuedRetryInput(tx, retry)) {
      tx.delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.id, retry.id))
        .run();
      continue;
    }
    const current = getQueuedThreadMessage(tx, retry.id);
    if (current === null) continue;
    transitionQueuedMessage(tx, {
      now,
      row: current,
      transition: {
        event: "wait.recorded",
        sendAt: null,
        recheckAt: null,
        waitingOn: { kind: "superseded" },
      },
    });
  }
  return overtaken.length;
}

function notSupersededQueuedThreadMessage() {
  return or(
    isNull(queuedThreadMessages.waitingOn),
    sql`json_extract(${queuedThreadMessages.waitingOn}, '$.kind') != 'superseded'`,
  );
}

function manuallyStoppedQueuePauseQuery(
  db: DbQueryConnection,
  threadId: string | typeof threads.id | ReturnType<typeof placeholder>,
) {
  const interruption = alias(events, "queue_pause_interruption");
  const laterInterruption = alias(events, "queue_pause_later_interruption");
  const laterRootTurnStart = alias(events, "queue_pause_later_turn_start");
  const laterTurnRequest = alias(events, "queue_pause_later_turn_request");
  return db
    .select({ sequence: interruption.sequence })
    .from(interruption)
    .where(
      and(
        sql`${interruption.threadId} = ${threadId}`,
        eq(interruption.type, "system/thread/interrupted"),
        sql`json_extract(${interruption.data}, '$.reason') = 'manual-stop'`,
        notExists(
          db
            .select({ sequence: laterInterruption.sequence })
            .from(laterInterruption)
            .where(
              and(
                eq(laterInterruption.threadId, interruption.threadId),
                eq(laterInterruption.type, "system/thread/interrupted"),
                sql`${laterInterruption.sequence} > ${interruption.sequence}`,
              ),
            ),
        ),
        notExists(
          db
            .select({ sequence: laterRootTurnStart.sequence })
            .from(laterRootTurnStart)
            .where(
              and(
                eq(laterRootTurnStart.threadId, interruption.threadId),
                eq(laterRootTurnStart.type, "turn/started"),
                isNull(laterRootTurnStart.parentToolCallId),
                sql`${laterRootTurnStart.sequence} > ${interruption.sequence}`,
                exists(
                  db
                    .select({ sequence: laterTurnRequest.sequence })
                    .from(laterTurnRequest)
                    .where(
                      and(
                        eq(laterTurnRequest.threadId, interruption.threadId),
                        eq(laterTurnRequest.type, "client/turn/requested"),
                        sql`${laterTurnRequest.sequence} > ${interruption.sequence}`,
                        sql`${laterTurnRequest.sequence} < ${laterRootTurnStart.sequence}`,
                      ),
                    ),
                ),
              ),
            ),
        ),
      ),
    )
    .limit(1);
}

const prepareIsThreadQueueAutoSendPaused = (db: DbQueryConnection) =>
  manuallyStoppedQueuePauseQuery(db, placeholder("threadId")).prepare();

export function isThreadQueueAutoSendPaused(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    prepareCachedQuery(db, prepareIsThreadQueueAutoSendPaused).get({
      threadId,
    }) !== undefined
  );
}

/**
 * The SQL mirror of {@link isOrdinaryTurnEndQueuedMessage}, negated: the rows
 * the manual-stop queue pause does not apply to. Kept beside the JS predicate
 * it mirrors so the two cannot drift silently.
 */
function notOrdinaryTurnEndQueuedThreadMessage() {
  return or(
    isNotNull(queuedThreadMessages.systemNotice),
    and(
      isNotNull(queuedThreadMessages.waitingOn),
      notInArray(
        sql<string>`json_extract(${queuedThreadMessages.waitingOn}, '$.kind')`,
        [...ORDINARY_TURN_END_WAIT_KINDS],
      ),
    ),
  );
}

export function listReadySystemNoticesOnBusyThreads(
  db: DbQueryConnection,
): QueuedThreadMessageRow[] {
  return db
    .select({ row: queuedThreadMessages })
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .where(
      and(
        eq(queuedThreadMessages.state, "queued"),
        isNotNull(queuedThreadMessages.systemNotice),
        isNull(queuedThreadMessages.waitingOn),
        notInArray(threads.status, ["idle", "pending"]),
        liveThread,
      ),
    )
    .orderBy(asc(queuedThreadMessages.createdAt), asc(queuedThreadMessages.id))
    .all()
    .map(({ row }) => row);
}

export function listWaitingCoalescedSystemNoticesOnActiveThreads(
  db: DbQueryConnection,
): QueuedThreadMessageRow[] {
  return db
    .select({ row: queuedThreadMessages })
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .where(
      and(
        eq(queuedThreadMessages.state, "waiting"),
        isNotNull(queuedThreadMessages.coalesceKey),
        sql`json_extract(${queuedThreadMessages.waitingOn}, '$.kind') = 'thread-busy'`,
        eq(threads.status, "active"),
        liveThread,
      ),
    )
    .orderBy(asc(queuedThreadMessages.createdAt), asc(queuedThreadMessages.id))
    .all()
    .map(({ row }) => row);
}

/**
 * Threads a drain could move right now.
 *
 * `pending` is included alongside `idle`, and the environment join is a LEFT
 * join because of it: a `pending` thread has never provisioned, so it has no
 * environment row to join to, and an inner join silently dropped exactly the
 * threads whose first message is waiting to start them.
 */
export function listIdleThreadsWithQueuedMessages(
  db: DbConnection,
): QueuedMessageThreadRow[] {
  return db
    .select({
      threadId: threads.id,
      oldestQueuedMessageCreatedAt: min(queuedThreadMessages.createdAt),
    })
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        inArray(threads.status, ["idle", "pending"]),
        liveThread,
        or(
          notExists(manuallyStoppedQueuePauseQuery(db, threads.id)),
          notOrdinaryTurnEndQueuedThreadMessage(),
        ),
        or(isNull(threads.environmentId), ne(environments.status, "destroyed")),
        // Only rows an idle thread actually unblocks. A thread whose only
        // queued row is waiting on a clock or a plugin is not a drain
        // candidate, and listing it would re-run the whole send pipeline
        // every sweep tick for a row that cannot move.
        drainableQueuedThreadMessage(),
      ),
    )
    .groupBy(threads.id)
    .orderBy(asc(min(queuedThreadMessages.createdAt)), asc(threads.id))
    .all();
}

function claimQueuedThreadMessagesInTransaction(
  tx: DbTransaction,
  rows: readonly QueuedThreadMessageRow[],
): ClaimedQueuedThreadMessageRow[] | null {
  if (rows.length === 0) return null;

  const now = Date.now();
  const claimToken = createQueuedThreadMessageClaimToken();
  const claimedRows: ClaimedQueuedThreadMessageRow[] = [];
  for (const row of rows) {
    const claimed = requireClaimedQueuedThreadMessage(
      transitionQueuedMessage(tx, {
        now,
        row,
        transition: { event: "dispatch.claimed", claimToken },
      }),
    );
    if (!claimed) return null;
    claimedRows.push(claimed);
  }
  return claimedRows;
}

export type QueuedThreadMessageGroupEligibility = (
  rows: readonly QueuedThreadMessageRow[],
) => boolean;

export type QueuedThreadMessageGroupClaimPolicy =
  | {
      kind: "automatic";
      isGroupEligible: QueuedThreadMessageGroupEligibility;
      /**
       * True only for the retry the row's own `next_attempt_at` booked. A recorded
       * failure hides a row from every other automatic claim — otherwise the
       * idle drain would re-run a failing send every sweep tick — and the one
       * claim that must see through it is the retry of that failure.
       */
      retryingFailure: boolean;
    }
  | { kind: "explicit-send" };

function isAutomaticQueuedThreadMessageGroupClaimAllowed(
  rows: readonly QueuedThreadMessageRow[],
  pauseOrdinaryMessages: boolean,
  retryingFailure: boolean,
  now: number,
): boolean {
  return (
    !isQueuedThreadMessageGroupEditHeld(rows, now) &&
    (retryingFailure ||
      rows.every((row) => !isQueuedMessageFailedState(row.state))) &&
    (!pauseOrdinaryMessages ||
      rows.every((row) => !isOrdinaryTurnEndQueuedMessage(row)))
  );
}

export function claimQueuedThreadMessageGroup(
  db: DbConnection,
  notifier: DbNotifier,
  id: string,
  policy: QueuedThreadMessageGroupClaimPolicy,
): ClaimedQueuedThreadMessageRow[] | null {
  const claimedQueuedMessages = db.transaction(
    (tx) => {
      const existing = getQueuedThreadMessage(tx, id);
      if (!existing || isQueuedThreadMessageClaimed(existing)) {
        return null;
      }

      if (
        policy.kind === "automatic" &&
        hasClaimedQueuedThreadMessages(tx, existing.threadId)
      ) {
        return null;
      }
      const queuedMessages = listQueuedThreadMessages(tx, existing.threadId);
      const group =
        partitionQueuedMessageGroups(queuedMessages).find((rows) =>
          rows.some((row) => row.id === id),
        ) ?? null;
      if (group === null) {
        return null;
      }
      if (
        (policy.kind === "automatic" &&
          !isAutomaticQueuedThreadMessageGroupClaimAllowed(
            group,
            isThreadQueueAutoSendPaused(tx, existing.threadId),
            policy.retryingFailure,
            Date.now(),
          )) ||
        (policy.kind === "automatic" && !policy.isGroupEligible(group))
      ) {
        return null;
      }
      if (policy.kind === "explicit-send" && group[0]?.id !== id) {
        const now = Date.now();
        clearPreviousQueuedMessageGroupEdgeInTransaction(tx, existing, now);
        clearQueuedMessageGroupEdgeInTransaction(tx, existing, now);
        return claimQueuedThreadMessagesInTransaction(tx, [existing]);
      }
      return claimQueuedThreadMessagesInTransaction(tx, group);
    },
    { behavior: "immediate" },
  );

  if (claimedQueuedMessages && claimedQueuedMessages.length > 0) {
    notifier.notifyThread(claimedQueuedMessages[0]!.threadId, [
      "queue-changed",
    ]);
  }
  return claimedQueuedMessages;
}

export function claimNextQueuedThreadMessageGroup(
  db: DbConnection,
  notifier: DbNotifier,
  threadId: string,
  isGroupEligible: QueuedThreadMessageGroupEligibility,
): ClaimedQueuedThreadMessageRow[] | null {
  const claimedQueuedMessages = db.transaction(
    (tx) => {
      // The idle drain takes the first group whose EVERY member it may act
      // on. A group with one waiting member is skipped whole — dispatching
      // its drainable tail alone would split a batch the sender composed as
      // one prompt — and skipping it does not block the independent rows
      // behind it: the queue is a queue, not a pipeline. The one exception is
      // a group someone is editing: the drainable rows behind it wait for the
      // edit, so it still goes first once it is saved or cancelled.
      if (hasClaimedQueuedThreadMessages(tx, threadId)) {
        return null;
      }
      const queuedMessages = listQueuedThreadMessages(tx, threadId);
      const pauseOrdinaryMessages = isThreadQueueAutoSendPaused(tx, threadId);
      const now = Date.now();
      const drainableGroups = partitionQueuedMessageGroups(
        queuedMessages,
      ).filter((rows) => rows.some(isIdleDrainableQueuedMessage));
      const editHeldIndex = drainableGroups.findIndex((rows) =>
        isQueuedThreadMessageGroupEditHeld(rows, now),
      );
      const group =
        drainableGroups
          .slice(0, editHeldIndex === -1 ? undefined : editHeldIndex)
          .find(
            (rows) =>
              isGroupEligible(rows) &&
              isAutomaticQueuedThreadMessageGroupClaimAllowed(
                rows,
                pauseOrdinaryMessages,
                false,
                now,
              ),
          ) ?? null;
      if (group === null) {
        return null;
      }
      return claimQueuedThreadMessagesInTransaction(tx, group);
    },
    { behavior: "immediate" },
  );

  if (claimedQueuedMessages && claimedQueuedMessages.length > 0) {
    notifier.notifyThread(threadId, ["queue-changed"]);
  }
  return claimedQueuedMessages;
}

export function reorderQueuedThreadMessage({
  db,
  groupBoundaryQueuedMessageId,
  nextQueuedMessageId,
  notifier,
  previousQueuedMessageId,
  queuedMessageId,
  threadId,
}: ReorderQueuedThreadMessageArgs): ReorderQueuedThreadMessageResult {
  let result: ReorderQueuedThreadMessageResult;
  try {
    result = db.transaction(
      (tx): ReorderQueuedThreadMessageResult => {
        const movedQueuedMessage = getQueuedThreadMessage(tx, queuedMessageId);
        if (!movedQueuedMessage || movedQueuedMessage.threadId !== threadId) {
          return { kind: "not_found" };
        }
        if (isQueuedThreadMessageClaimed(movedQueuedMessage)) {
          return { kind: "claimed" };
        }

        const previousQueuedMessage = resolveQueuedThreadMessageNeighbor(tx, {
          movedQueuedMessageId: queuedMessageId,
          neighborQueuedMessageId: previousQueuedMessageId,
          threadId,
        });
        const nextQueuedMessage = resolveQueuedThreadMessageNeighbor(tx, {
          movedQueuedMessageId: queuedMessageId,
          neighborQueuedMessageId: nextQueuedMessageId,
          threadId,
        });
        if (previousQueuedMessage === false || nextQueuedMessage === false) {
          return { kind: "stale_neighbor" };
        }
        if (
          previousQueuedMessage !== null &&
          nextQueuedMessage !== null &&
          previousQueuedMessage.sortKey >= nextQueuedMessage.sortKey
        ) {
          return { kind: "invalid_neighbor_order" };
        }

        const currentQueuedMessages = listQueuedThreadMessages(tx, threadId);
        const originalLeadGroupIds = collectLeadGroupIds(currentQueuedMessages);
        const currentIndex = currentQueuedMessages.findIndex(
          (queuedMessage) => queuedMessage.id === queuedMessageId,
        );
        const currentPreviousQueuedMessageId =
          currentQueuedMessages[currentIndex - 1]?.id ?? null;
        const currentNextQueuedMessageId =
          currentQueuedMessages[currentIndex + 1]?.id ?? null;
        if (
          currentPreviousQueuedMessageId === previousQueuedMessageId &&
          currentNextQueuedMessageId === nextQueuedMessageId
        ) {
          if (groupBoundaryQueuedMessageId !== undefined) {
            const groupResult = applyQueuedThreadMessageGroupBoundary(
              tx,
              null,
              threadId,
              groupBoundaryQueuedMessageId,
            );
            if (groupResult.kind === "not_found") {
              return { kind: "stale_neighbor" };
            }
            if (groupResult.kind === "claimed") {
              return { kind: "claimed" };
            }
            if (groupResult.kind === "stale_neighbor") {
              return { kind: "stale_neighbor" };
            }
            if (groupResult.kind === "invalid_sender") {
              return { kind: "invalid_sender" };
            }
            if (groupResult.kind === "invalid_execution_options") {
              return { kind: "invalid_execution_options" };
            }
            if (groupResult.kind === "updated") {
              return {
                kind: "reordered",
                queuedMessages: groupResult.queuedMessages,
              };
            }
          }
          return {
            kind: "unchanged",
            queuedMessages: currentQueuedMessages,
          };
        }

        const sortKey = createOrderKeyBetween({
          previousKey: previousQueuedMessage?.sortKey ?? null,
          nextKey: nextQueuedMessage?.sortKey ?? null,
        });
        const updated = tx
          .update(queuedThreadMessages)
          .set({ sortKey, updatedAt: Date.now() })
          .where(
            and(
              eq(queuedThreadMessages.id, queuedMessageId),
              liveQueuedThreadMessage(),
            ),
          )
          .returning({ id: queuedThreadMessages.id })
          .get();
        if (!updated) {
          return { kind: "stale_neighbor" };
        }

        if (groupBoundaryQueuedMessageId !== undefined) {
          const groupResult = applyQueuedThreadMessageGroupBoundary(
            tx,
            null,
            threadId,
            groupBoundaryQueuedMessageId,
          );
          if (groupResult.kind === "not_found") {
            throw new ReorderQueuedThreadMessageRollback({
              kind: "stale_neighbor",
            });
          }
          if (groupResult.kind === "claimed") {
            throw new ReorderQueuedThreadMessageRollback({ kind: "claimed" });
          }
          if (groupResult.kind === "stale_neighbor") {
            throw new ReorderQueuedThreadMessageRollback({
              kind: "stale_neighbor",
            });
          }
          if (groupResult.kind === "invalid_sender") {
            throw new ReorderQueuedThreadMessageRollback({
              kind: "invalid_sender",
            });
          }
          if (groupResult.kind === "invalid_execution_options") {
            throw new ReorderQueuedThreadMessageRollback({
              kind: "invalid_execution_options",
            });
          }
          if (groupResult.kind === "updated") {
            return {
              kind: "reordered",
              queuedMessages: groupResult.queuedMessages,
            };
          }
        } else {
          return {
            kind: "reordered",
            queuedMessages: applyPreservedLeadGroupAfterReorder(
              tx,
              threadId,
              originalLeadGroupIds,
            ),
          };
        }

        return {
          kind: "reordered",
          queuedMessages: listQueuedThreadMessages(tx, threadId),
        };
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    if (error instanceof ReorderQueuedThreadMessageRollback) {
      result = error.result;
    } else {
      throw error;
    }
  }

  if (result.kind === "reordered") {
    notifier.notifyThread(threadId, ["queue-changed"]);
  }
  return result;
}

export function setQueuedThreadMessageGroupBoundary({
  db,
  expectedGroupedPrefixQueuedMessageIds,
  groupBoundaryQueuedMessageId,
  notifier,
  threadId,
}: SetQueuedThreadMessageGroupBoundaryArgs): SetQueuedThreadMessageGroupBoundaryResult {
  const result = db.transaction(
    (tx) =>
      applyQueuedThreadMessageGroupBoundary(
        tx,
        expectedGroupedPrefixQueuedMessageIds,
        threadId,
        groupBoundaryQueuedMessageId,
      ),
    { behavior: "immediate" },
  );

  if (result.kind === "updated") {
    notifier.notifyThread(threadId, ["queue-changed"]);
  }
  return result;
}

export interface RequeueClaimedQueuedThreadMessagesArgs {
  /** Every row the drain claimed, lead first. */
  claims: readonly ClaimedQueuedThreadMessageMutationArgs[];
  threadId: string;
  waitingOn: QueuedMessageWaitingOn;
  preserveSchedule: boolean;
  recheckAt: number | null;
  compactFirstDone: boolean;
}

export function requeueClaimedQueuedThreadMessages(
  db: DbQueryConnection,
  notifier: DbNotifier,
  args: RequeueClaimedQueuedThreadMessagesArgs,
): QueuedThreadMessageRow[] {
  const lead = args.claims[0];
  if (lead === undefined) return [];
  const queued = db.transaction(
    (tx) => {
      const now = Date.now();
      const requeued: QueuedThreadMessageRow[] = [];
      for (const claim of args.claims) {
        const current = getQueuedThreadMessage(tx, claim.id);
        if (!current || current.threadId !== args.threadId) continue;
        const ownsClaim = current.claimToken === claim.claimToken;
        if (
          !ownsClaim &&
          (claim !== lead || isQueuedThreadMessageClaimed(current))
        )
          continue;
        const row =
          args.compactFirstDone && current.compactFirst
            ? tx
                .update(queuedThreadMessages)
                .set({ compactFirst: false, updatedAt: now })
                .where(eq(queuedThreadMessages.id, current.id))
                .returning()
                .get()
            : current;
        const sendAt =
          args.preserveSchedule &&
          row.sendAt !== null &&
          row.sendAt > now &&
          (!ownsClaim || !hasTimeWait(row))
            ? row.sendAt
            : null;
        const updated = transitionQueuedMessage(tx, {
          now,
          row,
          transition: {
            event: "dispatch.requeued",
            sendAt,
            recheckAt: args.recheckAt,
            waitingOn:
              sendAt === null && args.waitingOn.kind === "time"
                ? null
                : args.waitingOn,
          },
        });
        if (updated !== null) requeued.push(updated);
      }
      return requeued[0]?.id === lead.id ? requeued : [];
    },
    { behavior: "immediate" },
  );
  if (queued.length > 0) {
    notifier.notifyThread(args.threadId, ["queue-changed"]);
  }
  return queued;
}

export interface RequeueClaimedQueuedThreadMessageWithContentArgs {
  claim: { id: string; claimToken: string };
  coalesceState: string;
  compactFirstDone: boolean;
  content: PromptInput[];
  preserveSchedule: boolean;
  recheckAt: number | null;
  systemNotice: QueuedMessageSystemNotice;
  threadId: string;
  waitingOn: QueuedMessageWaitingOn;
}

export function requeueClaimedQueuedThreadMessageWithContentInTransaction(
  tx: DbTransaction,
  args: RequeueClaimedQueuedThreadMessageWithContentArgs,
): QueuedThreadMessageRow | null {
  const current = getQueuedThreadMessage(tx, args.claim.id);
  if (
    !current ||
    current.threadId !== args.threadId ||
    current.claimToken !== args.claim.claimToken
  ) {
    return null;
  }
  const now = Date.now();
  acquireProjectAttachmentOwnership(
    tx,
    args.threadId,
    projectAttachmentPaths(args.content),
  );
  const updatedContent = tx
    .update(queuedThreadMessages)
    .set({
      content: JSON.stringify(args.content),
      systemNotice: JSON.stringify(args.systemNotice),
      coalesceState: args.coalesceState,
      ...(args.compactFirstDone && current.compactFirst
        ? { compactFirst: false }
        : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(queuedThreadMessages.id, current.id),
        eq(queuedThreadMessages.claimToken, args.claim.claimToken),
      ),
    )
    .returning()
    .get();
  if (!updatedContent) {
    return null;
  }
  const sendAt =
    args.preserveSchedule &&
    updatedContent.sendAt !== null &&
    updatedContent.sendAt > now &&
    !hasTimeWait(updatedContent)
      ? updatedContent.sendAt
      : null;
  return transitionQueuedMessage(tx, {
    now,
    row: updatedContent,
    transition: {
      event: "dispatch.requeued",
      sendAt,
      recheckAt: args.recheckAt,
      waitingOn:
        sendAt === null && args.waitingOn.kind === "time"
          ? null
          : args.waitingOn,
    },
  });
}

export function releaseQueuedMessageClaim(
  db: DbConnection,
  notifier: DbNotifier,
  args: ReleaseQueuedMessageClaimArgs,
): boolean {
  const released = db.transaction(
    (tx) => {
      const existing = getQueuedThreadMessage(tx, args.id);
      if (
        !existing ||
        !isQueuedThreadMessageClaimed(existing) ||
        existing.claimToken !== args.claimToken
      ) {
        return null;
      }
      return transitionQueuedMessage(tx, {
        now: Date.now(),
        row: existing,
        transition: { event: "claim.released" },
      });
    },
    { behavior: "immediate" },
  );
  if (!released) {
    return false;
  }

  notifier.notifyThread(released.threadId, ["queue-changed"]);
  return true;
}

export function releaseStaleQueuedMessageClaims(
  db: DbConnection,
  notifier: DbNotifier,
  args: ReleaseStaleQueuedMessageClaimsArgs,
): number {
  const protectedClaimTokens = [...args.protectedClaimTokens];
  const released = db.transaction(
    (tx) => {
      const staleRows = tx
        .select()
        .from(queuedThreadMessages)
        .where(
          and(
            eq(queuedThreadMessages.state, "claimed"),
            lt(queuedThreadMessages.claimedAt, args.claimedBefore),
            ...(protectedClaimTokens.length > 0
              ? [
                  notInArray(
                    queuedThreadMessages.claimToken,
                    protectedClaimTokens,
                  ),
                ]
              : []),
          ),
        )
        .all();
      const now = Date.now();
      return staleRows.flatMap((row) => {
        const updated = transitionQueuedMessage(tx, {
          now,
          row,
          transition: { event: "claim.released" },
        });
        return updated ? [updated] : [];
      });
    },
    { behavior: "immediate" },
  );

  for (const threadId of new Set(released.map((row) => row.threadId))) {
    notifier.notifyThread(threadId, ["queue-changed"]);
  }

  return released.length;
}

export function deleteClaimedQueuedThreadMessageBatchInTransaction(
  db: DbTransaction,
  args: DeleteClaimedQueuedThreadMessageBatchInTransactionArgs,
): boolean {
  if (args.queuedMessages.length === 0) return false;
  const claimToken = args.queuedMessages[0]!.claimToken;
  if (
    args.queuedMessages.some(
      (queuedMessage) => queuedMessage.claimToken !== claimToken,
    )
  ) {
    return false;
  }

  const ids = args.queuedMessages.map((queuedMessage) => queuedMessage.id);
  const existingRows = db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        inArray(queuedThreadMessages.id, ids),
        eq(queuedThreadMessages.claimToken, claimToken),
      ),
    )
    .all();
  if (existingRows.length !== ids.length) {
    return false;
  }

  const deletedRows = db
    .delete(queuedThreadMessages)
    .where(
      and(
        inArray(queuedThreadMessages.id, ids),
        eq(queuedThreadMessages.claimToken, claimToken),
      ),
    )
    .returning({ id: queuedThreadMessages.id })
    .all();
  if (deletedRows.length !== ids.length) {
    return false;
  }

  const removingIds = new Set(ids);
  const now = Date.now();
  for (const existing of existingRows) {
    const previousQueuedMessage = getPreviousUnclaimedQueuedThreadMessage(
      db,
      existing,
    );
    if (
      previousQueuedMessage &&
      !removingIds.has(previousQueuedMessage.id) &&
      previousQueuedMessage.groupWithNext
    ) {
      db.update(queuedThreadMessages)
        .set({ groupWithNext: false, updatedAt: now })
        .where(eq(queuedThreadMessages.id, previousQueuedMessage.id))
        .run();
    }
  }
  return true;
}

/**
 * A row is live while no drain worker holds it. Queueing, re-queueing and
 * clearing a wait are all lost updates against a row that is already being
 * dispatched, so every wait mutation is gated on liveness in the same
 * statement that performs it.
 */
function liveQueuedThreadMessage() {
  return ne(queuedThreadMessages.state, "claimed");
}

function automaticallyDrainableQueuedThreadMessage() {
  return inArray(queuedThreadMessages.state, [
    ...QUEUED_MESSAGE_AUTOMATICALLY_DRAINABLE_STATES,
  ]);
}

/**
 * Rows the IDLE drain may claim: a row with no wait at all, or one waiting
 * on the thread being busy or its turn starting — waits an idle thread
 * clears.
 *
 * Every other wait belongs to a different drain and must be invisible here, or
 * the idle sweep would dispatch a message scheduled for 9am the moment the
 * thread went quiet. That is also why an ineligible row does not BLOCK the
 * ones behind it: the queue is a queue, not a pipeline, so a row queued
 * on a plugin for an hour is overtaken by the follow-up the user sent after
 * it rather than stalling the whole thread. Plain queued rows are all
 * `thread-busy`, so among themselves they keep strict FIFO order, which is
 * what makes today's queue behaviour unchanged.
 */
function drainableQueuedThreadMessage() {
  return and(
    automaticallyDrainableQueuedThreadMessage(),
    or(
      isNull(queuedThreadMessages.waitingOn),
      inArray(
        sql<string>`json_extract(${queuedThreadMessages.waitingOn}, '$.kind')`,
        [...IDLE_DRAINABLE_WAIT_KINDS],
      ),
    ),
  );
}

export interface ListQueuedThreadMessagesForApiArgs {
  threadId?: string;
  waitHolder?: QueuedMessageWaitHolder;
}

/**
 * The cross-thread queued-row list behind `GET /queued-messages`. Both filters
 * are genuinely absent by default: unfiltered means every live row in the
 * workspace, which is what a whole-workspace pending view asks for.
 */
export function listQueuedThreadMessagesForApi(
  db: DbQueryConnection,
  args: ListQueuedThreadMessagesForApiArgs,
): QueuedThreadMessageRow[] {
  return db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        liveQueuedThreadMessage(),
        ...(args.threadId === undefined
          ? []
          : [eq(queuedThreadMessages.threadId, args.threadId)]),
        ...(args.waitHolder === undefined
          ? []
          : [eq(queuedThreadMessages.waitHolder, args.waitHolder)]),
      ),
    )
    .orderBy(asc(queuedThreadMessages.createdAt), asc(queuedThreadMessages.id))
    .all();
}

export interface QueuedThreadMessageCounts {
  threadId: string;
  queuedMessageCount: number;
  /**
   * How many of those rows last failed to dispatch. Counted in the same pass
   * as the total because both answers come from the same rows, and the thread
   * list needs them together: a thread with queued work shows a clock, and one
   * whose queued work failed shows the failure instead.
   */
  failedQueuedMessageCount: number;
  userQueuedMessageCount: number;
}

/**
 * How many live rows each of these threads has queued, and how many of those
 * failed. One grouped query rather than one per thread: the thread list renders
 * a glyph per row and would otherwise issue a query per visible thread.
 *
 * Batched over the SQLite variable limit because the thread list is unbounded —
 * a workspace with tens of thousands of threads builds its sidebar from one
 * call.
 */
export function listQueuedThreadMessageCountsByThreadIds(
  db: DbQueryConnection,
  args: { threadIds: readonly string[] },
): QueuedThreadMessageCounts[] {
  return queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 1 + QUEUED_MESSAGE_FAILED_STATES.length,
    variableCountPerValue: 1,
    values: args.threadIds,
    queryBatch: (threadIds) =>
      db
        .select({
          threadId: queuedThreadMessages.threadId,
          queuedMessageCount: count(queuedThreadMessages.id),
          failedQueuedMessageCount: count(
            sql`CASE WHEN ${inArray(queuedThreadMessages.state, [...QUEUED_MESSAGE_FAILED_STATES])} THEN 1 END`,
          ),
          userQueuedMessageCount: count(
            sql`CASE WHEN ${isNull(queuedThreadMessages.systemNotice)} THEN 1 END`,
          ),
        })
        .from(queuedThreadMessages)
        .where(
          and(
            inArray(queuedThreadMessages.threadId, [...threadIds]),
            liveQueuedThreadMessage(),
          ),
        )
        .groupBy(queuedThreadMessages.threadId)
        .all(),
  });
}

/**
 * The single place `wait_holder` is derived from `waiting_on`. Keeping it here
 * — rather than letting callers pass a holder — is what makes the
 * denormalization safe: the two columns are always written together, from the
 * same value.
 */
function waitHolderFor(
  waitingOn: QueuedMessageWaitingOn | null,
): QueuedMessageWaitHolder | null {
  return waitingOn?.kind === "plugin"
    ? `${QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX}${waitingOn.pluginId}`
    : null;
}

function clearedWaitTransition(
  row: QueuedThreadMessageRow,
  now: number,
): QueuedMessageTransition {
  return row.sendAt !== null && row.sendAt > now
    ? {
        event: "wait.recorded",
        sendAt: row.sendAt,
        recheckAt: null,
        waitingOn: { kind: "time" },
      }
    : { event: "wait.cleared" };
}

/**
 * A `time` wait names its instant. Any other wait keeps the sender's time the
 * row already carries while that time is still ahead, so re-queueing a
 * scheduled row on another wait never sends it early.
 */
export type SetQueuedThreadMessageWaitingOnArgs = {
  id: string;
  threadId: string;
} & (
  | { waitingOn: Extract<QueuedMessageWaitingOn, { kind: "time" }>; sendAt: number }
  | { waitingOn: Exclude<QueuedMessageWaitingOn, { kind: "time" }> }
);

export interface ClearQueuedThreadMessageWaitingOnArgs {
  id: string;
  threadId: string;
}

export interface ListQueuedThreadMessagesWaitingOnKindArgs {
  kind: QueuedMessageWaitingOnKind;
  threadId: string;
}

/**
 * Queue a live row on a typed wait. Returns the updated row, or null when the
 * row is gone, belongs to another thread, or has already been claimed.
 */
export function setQueuedThreadMessageWaitingOn(
  db: DbConnection,
  notifier: DbNotifier,
  args: SetQueuedThreadMessageWaitingOnArgs,
): QueuedThreadMessageRow | null {
  const updated = db.transaction(
    (tx) => {
      const existing = getQueuedThreadMessage(tx, args.id);
      if (
        !existing ||
        existing.threadId !== args.threadId ||
        isQueuedThreadMessageClaimed(existing)
      ) {
        return null;
      }
      const now = Date.now();
      return transitionQueuedMessage(tx, {
        now,
        row: existing,
        transition: {
          event: "wait.recorded",
          sendAt:
            "sendAt" in args
              ? args.sendAt
              : existing.sendAt !== null && existing.sendAt > now
                ? existing.sendAt
                : null,
          recheckAt: null,
          waitingOn: args.waitingOn,
        },
      });
    },
    { behavior: "immediate" },
  );

  if (updated) {
    notifier.notifyThread(args.threadId, ["queue-changed"]);
  }
  return updated;
}

export interface SetQueuedThreadMessageFailureReasonArgs {
  id: string;
  threadId: string;
  failureReason: string;
  now: number;
  /**
   * How long to wait before each further automatic attempt, indexed by the
   * failures already recorded. Running off the end is what makes a failure
   * terminal, so the caller decides how many attempts a row gets and how far
   * apart — the policy is the server's, the counting is this row's.
   */
  retryDelaysMs: readonly number[];
}

/**
 * Records why a drain attempt on this row failed outright.
 *
 * Only the drain writes this: an inline attempt has a caller still listening
 * and reports to them instead. The row's wait is deliberately untouched — it
 * is still waiting on whatever it was waiting on, and the failure is a separate
 * fact about the last attempt rather than a new reason to wait. A later
 * successful re-queue clears it (see `requeueClaimedQueuedThreadMessages`).
 *
 * Recording a failure also spends one of the row's attempts and books the next
 * one. What failed a dispatch is usually a condition with an end — a provider
 * whose plugin is still loading, a workspace mid-rebuild — so the row is owed
 * another try before anybody is asked to look at it. It is terminal only once
 * `retryDelaysMs` runs out, which is the `failed_exhausted` state.
 */
export function setQueuedThreadMessageFailureReason(
  db: DbConnection,
  notifier: DbNotifier,
  args: SetQueuedThreadMessageFailureReasonArgs,
): QueuedThreadMessageRow | null {
  const updated = db.transaction(
    (tx): QueuedThreadMessageRow | null => {
      const existing = getQueuedThreadMessage(tx, args.id);
      if (
        !existing ||
        existing.threadId !== args.threadId ||
        isQueuedThreadMessageClaimed(existing)
      ) {
        return null;
      }
      return transitionQueuedMessage(tx, {
        now: args.now,
        row: existing,
        transition: {
          event: "drain.failed",
          failureReason: args.failureReason,
          retryDelaysMs: args.retryDelaysMs,
        },
      });
    },
    { behavior: "immediate" },
  );

  if (updated) {
    notifier.notifyThread(args.threadId, ["queue-changed"]);
  }
  return updated;
}

/**
 * Every live row whose booked retry has come due, oldest first.
 *
 * Deliberately not filtered by wait: the retry is not the wait's wake firing
 * again, it is core re-asking the whole question from scratch, which is the
 * only thing that can move a row whose wait went stale while it sat failed
 * (a `host-offline` row whose host came back during the failure, say). Rows
 * on archived or deleted threads are excluded for the same reason the due
 * sweep excludes them: nobody is waiting for those to send.
 */
export function listRetryableFailedQueuedThreadMessages(
  db: DbQueryConnection,
  now: number,
): QueuedThreadMessageRow[] {
  return db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.state, "failed_retrying"),
        lte(queuedThreadMessages.nextAttemptAt, now),
        exists(
          db
            .select({ live: sql`1` })
            .from(threads)
            .where(
              and(
                eq(threads.id, queuedThreadMessages.threadId),
                liveThread,
              ),
            ),
        ),
      ),
    )
    .orderBy(
      asc(queuedThreadMessages.nextAttemptAt),
      asc(queuedThreadMessages.id),
    )
    .all();
}

/**
 * Drop a live row's wait, leaving it an ordinary queued row eligible at the
 * next drain. A sender's time still ahead outlives the wait it rode on: the
 * row waits on that time instead, so dropping a plugin's hold never sends a
 * scheduled message early.
 */
export function clearQueuedThreadMessageWaitingOn(
  db: DbConnection,
  notifier: DbNotifier,
  args: ClearQueuedThreadMessageWaitingOnArgs,
): QueuedThreadMessageRow | null {
  const updated = db.transaction(
    (tx) => {
      const existing = getQueuedThreadMessage(tx, args.id);
      if (
        !existing ||
        existing.threadId !== args.threadId ||
        isQueuedThreadMessageClaimed(existing)
      ) {
        return null;
      }
      const now = Date.now();
      return transitionQueuedMessage(tx, {
        now,
        row: existing,
        transition: clearedWaitTransition(existing, now),
      });
    },
    { behavior: "immediate" },
  );

  if (updated) {
    notifier.notifyThread(args.threadId, ["queue-changed"]);
  }
  return updated;
}

/**
 * Rows a drain may act on now because an instant has arrived, oldest-due
 * first: a scheduled row's `sendAt`, or the `recheckAt` a plugin holding the
 * row asked to be re-asked at. Threads that are archived or deleted are excluded here
 * rather than by the caller, so a scheduled send into a thread the user threw
 * away never wakes the sweep every cycle (the #1789 shape).
 *
 * The thread check is a correlated EXISTS rather than a join on purpose. A
 * join lets SQLite drive from `threads` — scanning every live thread to find
 * the few with a due row — which throws away the state due index entirely.
 * EXISTS forces the queue table to be the outer loop, so the sweep costs one
 * index range scan plus a primary-key probe per hit.
 */
export function listDueScheduledQueuedThreadMessages(
  db: DbQueryConnection,
  now: number,
): QueuedThreadMessageRow[] {
  return db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        or(
          and(
            eq(queuedThreadMessages.state, "scheduled"),
            lte(queuedThreadMessages.sendAt, now),
          ),
          and(
            inArray(queuedThreadMessages.state, ["scheduled", "waiting"]),
            lte(queuedThreadMessages.recheckAt, now),
          ),
        ),
        exists(
          db
            .select({ live: sql`1` })
            .from(threads)
            .where(
              and(
                eq(threads.id, queuedThreadMessages.threadId),
                liveThread,
              ),
            ),
        ),
      ),
    )
    .orderBy(
      asc(
        sql`min(ifnull(${queuedThreadMessages.sendAt}, ${queuedThreadMessages.recheckAt}), ifnull(${queuedThreadMessages.recheckAt}, ${queuedThreadMessages.sendAt}))`,
      ),
      asc(queuedThreadMessages.id),
    )
    .all();
}

/**
 * Every live row a given wait owner holds, in queue order. Asked when one
 * plugin's waits must be cleared at once, on its disable or uninstall —
 * clearing by holder is what `wait_holder`'s indexed equality lookup exists
 * for.
 *
 * Ordered by `createdAt` for the same reason as
 * {@link listQueuedThreadMessagesWithPluginWait}: `id` is a random suffix, so
 * it sorts nothing, and one holder's rows span threads so `sortKey` alone
 * cannot order them either.
 */
export function listQueuedThreadMessagesByWaitHolder(
  db: DbQueryConnection,
  waitHolder: QueuedMessageWaitHolder,
): QueuedThreadMessageRow[] {
  return db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.waitHolder, waitHolder),
        automaticallyDrainableQueuedThreadMessage(),
      ),
    )
    .orderBy(
      asc(queuedThreadMessages.createdAt),
      asc(queuedThreadMessages.sortKey),
      asc(queuedThreadMessages.id),
    )
    .all();
}

/** The columns the plugin-wait walkers act on; see the query below. */
export interface QueuedThreadMessagePluginWaitRef {
  id: string;
  threadId: string;
  waitHolder: QueuedMessageWaitHolder;
}

/**
 * Every live row on SOME plugin's wait, across every thread, in queue order.
 *
 * The orphan sweep asks this once per tick and then filters by which plugins
 * are loaded, rather than asking per plugin: the set of holders is not known
 * up front (it is whichever plugins happen to be holding something), and the
 * partial wait index covers exactly these rows, so one range scan answers it.
 *
 * Deliberately a projection, not full rows: both walkers only clear waits or
 * re-attempt by id, so returning prompt bodies here would ship every held
 * message's content on a ten-second timer for nothing.
 *
 * Ordered by `createdAt` and NOT by `id`: row ids are random suffixes, so
 * sorting by them is sorting by nothing. It matters because the requested
 * drain re-offers these rows to the dispatch hook in this order, and a full
 * pool is supposed to drain in the order it filled. `sortKey` cannot do the
 * job either — its fractional keys are seeded per thread, so they order a
 * thread's own rows and are meaningless between threads; it breaks a
 * same-millisecond tie within one thread, and `id` makes the sort total.
 */
export function listQueuedThreadMessagePluginWaitRefs(
  db: DbQueryConnection,
): QueuedThreadMessagePluginWaitRef[] {
  return db
    .select({
      id: queuedThreadMessages.id,
      threadId: queuedThreadMessages.threadId,
      waitHolder: queuedThreadMessages.waitHolder,
    })
    .from(queuedThreadMessages)
    .where(
      and(
        isNotNull(queuedThreadMessages.waitHolder),
        automaticallyDrainableQueuedThreadMessage(),
      ),
    )
    .orderBy(
      asc(queuedThreadMessages.createdAt),
      asc(queuedThreadMessages.sortKey),
      asc(queuedThreadMessages.id),
    )
    .all()
    .flatMap((row) =>
      row.waitHolder === null ? [] : [{ ...row, waitHolder: row.waitHolder }],
    );
}

/**
 * A thread's live rows on one kind of wait, in queue order. Read
 * straight out of the stored JSON so the kind has exactly one home; the
 * thread predicate is what makes this selective, so no index on the extracted
 * kind is warranted.
 */
const prepareListQueuedThreadMessagesWaitingOnKind = (db: DbQueryConnection) =>
  db
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.threadId, placeholder("threadId")),
        sql`json_extract(${queuedThreadMessages.waitingOn}, '$.kind') = ${placeholder("kind")}`,
        automaticallyDrainableQueuedThreadMessage(),
      ),
    )
    .orderBy(asc(queuedThreadMessages.sortKey), asc(queuedThreadMessages.id))
    .prepare();

export function listQueuedThreadMessagesWaitingOnKind(
  db: DbQueryConnection,
  args: ListQueuedThreadMessagesWaitingOnKindArgs,
): QueuedThreadMessageRow[] {
  return prepareCachedQuery(
    db,
    prepareListQueuedThreadMessagesWaitingOnKind,
  ).all({ threadId: args.threadId, kind: args.kind });
}

/**
 * Whether a retry of this original turn request already exists on the queue.
 *
 * Claimed rows count on purpose: a retry a drain has claimed and is deciding
 * about is as live as a waiting one, and the window between its claim and its
 * dispatch is exactly when a second retry of the same turn would otherwise
 * slip past. Targeted on the retry column rather than loading the thread's
 * rows to inspect their payloads.
 */
export function hasQueuedRetryOfTurnRequest(
  db: DbQueryConnection,
  args: { threadId: string; retryOfTurnRequestId: string },
): boolean {
  return (
    db
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, args.threadId),
          eq(
            queuedThreadMessages.retryOfTurnRequestId,
            args.retryOfTurnRequestId,
          ),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function hasLiveQueuedRetry(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    db
      .select({ id: queuedThreadMessages.id })
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, threadId),
          eq(queuedThreadMessages.payloadKind, "retry"),
          ne(queuedThreadMessages.state, "failed_exhausted"),
          notSupersededQueuedThreadMessage(),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function moveQueuedThreadMessageToFrontInTransaction(
  tx: DbTransaction,
  row: QueuedThreadMessageRow,
): QueuedThreadMessageRow {
  const first = tx
    .select()
    .from(queuedThreadMessages)
    .where(
      and(
        eq(queuedThreadMessages.threadId, row.threadId),
        ne(queuedThreadMessages.id, row.id),
      ),
    )
    .orderBy(asc(queuedThreadMessages.sortKey), asc(queuedThreadMessages.id))
    .limit(1)
    .get();
  if (first === undefined || first.sortKey > row.sortKey) {
    return row;
  }
  clearPreviousQueuedMessageGroupEdgeInTransaction(tx, row);
  return tx
    .update(queuedThreadMessages)
    .set({
      sortKey: createOrderKeyBetween({
        previousKey: null,
        nextKey: first.sortKey,
      }),
    })
    .where(eq(queuedThreadMessages.id, row.id))
    .returning()
    .get();
}

export function getFirstUnclaimedQueuedRetry(
  db: DbQueryConnection,
  threadId: string,
): QueuedThreadMessageRow | null {
  return (
    db
      .select()
      .from(queuedThreadMessages)
      .where(
        and(
          eq(queuedThreadMessages.threadId, threadId),
          eq(queuedThreadMessages.payloadKind, "retry"),
          ne(queuedThreadMessages.state, "claimed"),
          notSupersededQueuedThreadMessage(),
        ),
      )
      .orderBy(asc(queuedThreadMessages.sortKey), asc(queuedThreadMessages.id))
      .limit(1)
      .get() ?? null
  );
}

/**
 * Threads on one host with live rows parked on a `host-offline` wait.
 *
 * Joined through the thread's environment by host ID rather than matched on
 * the wait's stored `hostName`: the name on the wait is display text captured
 * at failure time, and a renamed host would orphan every row that matched on
 * it.
 */
export function listThreadIdsWithHostOfflineQueueWaits(
  db: DbQueryConnection,
  hostId: string,
): string[] {
  return db
    .selectDistinct({ threadId: queuedThreadMessages.threadId })
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .innerJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(environments.hostId, hostId),
        liveThread,
        sql`json_extract(${queuedThreadMessages.waitingOn}, '$.kind') = 'host-offline'`,
        automaticallyDrainableQueuedThreadMessage(),
      ),
    )
    .all()
    .map((row) => row.threadId);
}

/**
 * Threads of one provider with live rows parked on a `provisioning` wait.
 */
export function listThreadIdsWithProvisioningQueueWaitsForProvider(
  db: DbQueryConnection,
  providerId: string,
): string[] {
  return db
    .selectDistinct({ threadId: queuedThreadMessages.threadId })
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .where(
      and(
        eq(threads.providerId, providerId),
        liveThread,
        sql`json_extract(${queuedThreadMessages.waitingOn}, '$.kind') = 'provisioning'`,
        automaticallyDrainableQueuedThreadMessage(),
      ),
    )
    .all()
    .map((row) => row.threadId);
}

export function listThreadIdsWithAppUpdateQueueWaits(
  db: DbQueryConnection,
): string[] {
  return db
    .selectDistinct({ threadId: queuedThreadMessages.threadId })
    .from(queuedThreadMessages)
    .where(
      and(
        sql`json_extract(${queuedThreadMessages.waitingOn}, '$.kind') = 'app-update'`,
        automaticallyDrainableQueuedThreadMessage(),
      ),
    )
    .all()
    .map((row) => row.threadId);
}

export function deleteQueuedThreadMessage(
  db: DbConnection,
  notifier: DbNotifier,
  id: string,
) {
  const existing = db.transaction(
    (tx) => {
      const existing = getQueuedThreadMessage(tx, id);
      if (!existing) return null;
      clearPreviousQueuedMessageGroupEdgeInTransaction(tx, existing);
      tx.delete(queuedThreadMessages)
        .where(eq(queuedThreadMessages.id, id))
        .run();
      return existing;
    },
    { behavior: "immediate" },
  );
  if (!existing) return false;
  notifier.notifyThread(existing.threadId, ["queue-changed"]);
  return true;
}
