import {
  getConversationOutlineRewriteGenerations,
  getDatabaseDataVersion,
  type ConversationOutlineRewriteGenerations,
  type DbConnection,
} from "@bb/db";
import type { ClientTurnRequestId } from "@bb/domain";
import type { ThreadConversationOutlineItem } from "@bb/server-contract";
import {
  MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION,
  type SteerRequestSettlement,
  type ThreadEventWithMeta,
} from "@bb/thread-view";

interface ConversationOutlineProjection {
  events: ThreadEventWithMeta[];
  steerSettlements: ReadonlyMap<string, SteerRequestSettlement>;
  items: {
    isPendingSteer: boolean;
    item: ThreadConversationOutlineItem;
    sourceSeqStart: number;
    sourceSeqEnd: number;
  }[];
}

export interface ConversationOutlineSelection {
  events: ThreadEventWithMeta[];
  steerSettlements: ReadonlyMap<string, SteerRequestSettlement>;
  answersFailedSteer: boolean;
  project: () => ConversationOutlineProjection["items"];
}

export interface ConversationOutlineProjectionState {
  includeNestedEvents: boolean;
  summaryCompactionEnabled: boolean;
}

export interface CarriedSteers {
  open: ThreadEventWithMeta[];
  failedWithoutAnswer: ClientTurnRequestId[];
}

interface Checkpoint {
  agentMessageDeltaCount: number;
  items: ThreadConversationOutlineItem[];
  sequenceStart: number;
  turnIds: Set<string>;
  requestIds: Set<string>;
  parentItemIds: Set<string>;
  carriedSteers: CarriedSteers;
  claimsNextCommandFailure: boolean;
}

interface Entry {
  agentMessageDeltaCount: number;
  checkpoint: Checkpoint;
  historySequenceStart: number;
  dataVersion: number;
  generations: ConversationOutlineRewriteGenerations;
  key: string;
  maxSeq: number;
  chars: number;
  projectionState: ConversationOutlineProjectionState;
}

interface OutlineCache {
  entries: Map<string, Entry>;
  chars: number;
}

const caches = new WeakMap<DbConnection, OutlineCache>();
const MAX_ENTRIES = 16;
const MAX_CHARS = 8_000_000;

function referencedRequestId(
  event: ThreadEventWithMeta["event"],
): string | null {
  if (
    event.type === "client/turn/requested" ||
    event.type === "client/turn/rejected"
  ) {
    return event.requestId;
  }
  return event.type === "turn/input/accepted" ? event.clientRequestId : null;
}

function parentItemId(event: ThreadEventWithMeta["event"]): string | null {
  if ("item" in event && "parentToolCallId" in event.item)
    return event.item.parentToolCallId ?? null;
  return "parentToolCallId" in event ? (event.parentToolCallId ?? null) : null;
}

function backgroundItemId(event: ThreadEventWithMeta["event"]): string | null {
  return "item" in event &&
    (event.item.type === "backgroundTask" || event.item.type === "delegation")
    ? event.item.id
    : null;
}

function isThreadError(event: ThreadEventWithMeta["event"]): boolean {
  return (
    event.scope.kind === "thread" &&
    (event.type === "system/error" ||
      event.type === "provider/error" ||
      event.type === "system/thread/interrupted")
  );
}

function canReuse(
  checkpoint: Checkpoint,
  events: ThreadEventWithMeta[],
): boolean {
  let hasTailTurn = false;
  return events.every(({ event }) => {
    if (event.type === "turn/started") hasTailTurn = true;
    const parentId = parentItemId(event);
    if (parentId !== null && checkpoint.parentItemIds.has(parentId))
      return false;
    if (
      "item" in event &&
      (event.item.type === "toolCall" || backgroundItemId(event) !== null) &&
      checkpoint.parentItemIds.has(event.item.id)
    )
      return false;
    if (isThreadError(event) && !hasTailTurn) return false;
    if (
      checkpoint.claimsNextCommandFailure &&
      event.type === "system/error" &&
      event.code === "thread_command_failed"
    )
      return false;
    if (
      event.scope.kind === "turn" &&
      checkpoint.turnIds.has(event.scope.turnId)
    )
      return false;
    const requestId = referencedRequestId(event);
    if (requestId !== null && checkpoint.requestIds.has(requestId))
      return false;
    if (
      event.type === "client/turn/requested" &&
      "expectedTurnId" in event.target
    ) {
      const turnId = event.target.expectedTurnId;
      if (turnId !== null && checkpoint.turnIds.has(turnId)) return false;
    }
    return true;
  });
}

function nextCheckpoint(
  projection: ConversationOutlineProjection,
  previous: Checkpoint,
): Checkpoint {
  const activeTurns = new Set<string>();
  const settlingSteers = new Map<string, number>();
  let completedBoundary = previous.sequenceStart;
  let boundary = previous.sequenceStart;
  for (const { event, meta } of projection.events) {
    if (isThreadError(event)) {
      completedBoundary = boundary;
    }
    if (event.type === "client/turn/requested") {
      const settledSeq = projection.steerSettlements.get(
        event.requestId,
      )?.settledSeq;
      if (settledSeq !== undefined && settledSeq !== null)
        settlingSteers.set(event.requestId, settledSeq);
    }
    if (event.scope.kind !== "turn") continue;
    if (event.type === "turn/started") {
      if (activeTurns.size === 0) boundary = completedBoundary;
      activeTurns.add(event.scope.turnId);
    }
    if (event.type === "turn/completed") {
      activeTurns.delete(event.scope.turnId);
      for (const [requestId, settledSeq] of settlingSteers)
        if (settledSeq <= meta.seq) settlingSteers.delete(requestId);
      if (activeTurns.size === 0 && settlingSteers.size === 0)
        completedBoundary = meta.seq + 1;
    }
  }
  if (boundary <= previous.sequenceStart) return previous;
  const turnIds = new Set(previous.turnIds);
  const requestIds = new Set(previous.requestIds);
  const parentItemIds = new Set(previous.parentItemIds);
  const carriedSteers: CarriedSteers = {
    open: [...previous.carriedSteers.open],
    failedWithoutAnswer: [...previous.carriedSteers.failedWithoutAnswer],
  };
  let claimsNextCommandFailure = previous.claimsNextCommandFailure;
  for (const { event, meta } of projection.events) {
    if (meta.seq >= boundary) continue;
    if (event.scope.kind === "turn") turnIds.add(event.scope.turnId);
    const parentId = parentItemId(event);
    if (parentId !== null) parentItemIds.add(parentId);
    if (
      "item" in event &&
      (event.item.type === "toolCall" || backgroundItemId(event) !== null)
    )
      parentItemIds.add(event.item.id);
    const requestId = referencedRequestId(event);
    if (requestId !== null) requestIds.add(requestId);
    if (event.type !== "client/turn/requested") continue;
    const settlement = projection.steerSettlements.get(event.requestId);
    if (settlement === undefined) continue;
    if (settlement.settledSeq === null)
      carriedSteers.open.push({ event, meta });
    else if (settlement.awaitsAnswer)
      carriedSteers.failedWithoutAnswer.push(event.requestId);
    else if (settlement.claimsNextCommandFailure)
      claimsNextCommandFailure = true;
  }
  const checkpoint: Checkpoint = {
    agentMessageDeltaCount:
      previous.agentMessageDeltaCount +
      projection.events.filter(
        ({ event, meta }) =>
          meta.seq < boundary && event.type === "item/agentMessage/delta",
      ).length,
    items: previous.items,
    sequenceStart: boundary,
    turnIds,
    requestIds,
    parentItemIds,
    carriedSteers,
    claimsNextCommandFailure,
  };
  const tailEvents = projection.events.filter(
    ({ meta }) => meta.seq >= boundary,
  );
  if (!canReuse(checkpoint, tailEvents)) return previous;
  const settledItems = projection.items.filter(
    ({ isPendingSteer, sourceSeqStart }) =>
      !isPendingSteer || sourceSeqStart >= boundary,
  );
  if (
    settledItems.some(
      ({ sourceSeqStart, sourceSeqEnd }) =>
        sourceSeqStart < boundary && sourceSeqEnd >= boundary,
    )
  )
    return previous;
  let reachedTail = false;
  const frozen: ThreadConversationOutlineItem[] = [];
  for (const row of settledItems) {
    if (row.sourceSeqStart >= boundary) reachedTail = true;
    else {
      if (reachedTail) return previous;
      frozen.push(row.item);
    }
  }
  checkpoint.items = [...previous.items, ...frozen];
  return checkpoint;
}

export function projectConversationOutlineIncrementally(args: {
  db: DbConnection;
  threadId: string;
  key: string;
  maxSeq: number;
  historySequenceStart: number;
  resolveProjectionState: (
    sequenceStart: number,
    previous: ConversationOutlineProjectionState | null,
  ) => ConversationOutlineProjectionState;
  select: (
    sequenceStart: number,
    precedingAgentMessageDeltaCount: number,
    carriedSteers: CarriedSteers,
    projectionState: ConversationOutlineProjectionState,
  ) => ConversationOutlineSelection;
}): ThreadConversationOutlineItem[] {
  let cache = caches.get(args.db);
  if (cache === undefined) {
    cache = { entries: new Map(), chars: 0 };
    caches.set(args.db, cache);
  }
  const dataVersion = getDatabaseDataVersion(args.db);
  const generations = getConversationOutlineRewriteGenerations(args.threadId);
  const entry = cache.entries.get(args.threadId);
  if (entry !== undefined) {
    cache.entries.delete(args.threadId);
    cache.chars -= entry.chars;
  }
  const empty: Checkpoint = {
    agentMessageDeltaCount: 0,
    items: [],
    sequenceStart: args.historySequenceStart,
    turnIds: new Set(),
    requestIds: new Set(),
    parentItemIds: new Set(),
    carriedSteers: { open: [], failedWithoutAnswer: [] },
    claimsNextCommandFailure: false,
  };
  const canReuseEntry =
    entry !== undefined &&
    entry.key === args.key &&
    entry.dataVersion === dataVersion &&
    entry.generations.exceptCompletedDeltas ===
      generations.exceptCompletedDeltas &&
    entry.historySequenceStart === args.historySequenceStart &&
    entry.maxSeq <= args.maxSeq;
  const previousState = canReuseEntry ? entry.projectionState : null;
  const projectionState = args.resolveProjectionState(
    canReuseEntry ? entry.maxSeq + 1 : args.historySequenceStart,
    previousState,
  );
  let checkpoint =
    canReuseEntry &&
    (entry.generations.all === generations.all ||
      projectionState.summaryCompactionEnabled) &&
    previousState?.includeNestedEvents ===
      projectionState.includeNestedEvents &&
    previousState.summaryCompactionEnabled ===
      projectionState.summaryCompactionEnabled
      ? entry.checkpoint
      : empty;
  let selection = args.select(
    checkpoint.sequenceStart,
    checkpoint.agentMessageDeltaCount,
    checkpoint.carriedSteers,
    projectionState,
  );
  let agentMessageDeltaCount =
    checkpoint.agentMessageDeltaCount +
    selection.events.filter(
      ({ event }) => event.type === "item/agentMessage/delta",
    ).length;
  const crossedCompactionThreshold =
    entry !== undefined &&
    entry.agentMessageDeltaCount <
      MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION &&
    agentMessageDeltaCount >= MIN_AGENT_MESSAGE_DELTAS_FOR_SUMMARY_COMPACTION;
  if (
    checkpoint !== empty &&
    (crossedCompactionThreshold ||
      !canReuse(checkpoint, selection.events) ||
      selection.answersFailedSteer ||
      checkpoint.carriedSteers.open.some(({ event }) => {
        const requestId = referencedRequestId(event);
        return (
          requestId !== null &&
          selection.steerSettlements.get(requestId)?.settledSeq !== null
        );
      }))
  ) {
    checkpoint = empty;
    selection = args.select(
      checkpoint.sequenceStart,
      0,
      checkpoint.carriedSteers,
      projectionState,
    );
    agentMessageDeltaCount = selection.events.filter(
      ({ event }) => event.type === "item/agentMessage/delta",
    ).length;
  }
  const projection = {
    events: selection.events,
    steerSettlements: selection.steerSettlements,
    items: selection.project(),
  };
  const items = [
    ...checkpoint.items,
    ...projection.items.map(({ item }) => item),
  ];
  const next = nextCheckpoint(projection, checkpoint);
  if (next.sequenceStart > args.historySequenceStart) {
    const chars =
      next === entry?.checkpoint
        ? entry.chars
        : JSON.stringify([next.items, next.carriedSteers]).length +
          [...next.turnIds, ...next.requestIds, ...next.parentItemIds].reduce(
            (sum, id) => sum + id.length,
            0,
          );
    if (chars <= MAX_CHARS) {
      cache.entries.set(args.threadId, {
        agentMessageDeltaCount,
        checkpoint: next,
        historySequenceStart: args.historySequenceStart,
        dataVersion,
        generations,
        key: args.key,
        maxSeq: args.maxSeq,
        chars,
        projectionState,
      });
      cache.chars += chars;
    }
  }
  while (cache.entries.size > MAX_ENTRIES || cache.chars > MAX_CHARS) {
    const oldest = cache.entries.keys().next().value;
    if (oldest === undefined) break;
    cache.chars -= cache.entries.get(oldest)!.chars;
    cache.entries.delete(oldest);
  }
  return items;
}
