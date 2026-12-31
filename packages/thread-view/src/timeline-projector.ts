import {
  isLegacyDelegationToolCall,
  getThreadEventScopeTurnId,
} from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import {
  isEventProjectionCallMessage,
  selectActiveBackgroundCommandMessages,
  selectActiveWorkflowMessages,
  type CallMessageLookup,
  type EventProjectionCallMessage,
} from "./build-event-projection.js";
import {
  buildActiveTaskRows,
  convertMessage,
  convertSteerMessage,
  isSuppressedSystemMessage,
  materializeTimelinePlan,
  orderTimelineRows,
  updateTimelineTail,
  type BuildTimelineRowsOptions,
  type ThreadTimelineFromEventsOptions,
  type ThreadTimelineLiveStatus,
} from "./build-thread-timeline.js";
import type { EventProjectionMessage } from "./event-projection-types.js";
import {
  canGroupThreadMessageInTurn,
  createProjectionTurn,
  isVisibleRootUserMessage,
  updateProjectionTurnBounds,
  updateProjectionTurnCompletion,
  type ProjectionTurnDraft,
  type ThreadEventWithMeta,
} from "./group-event-projection-turns.js";
import {
  buildSourceTurn,
  toDelegationMessage,
  toolCallAsDelegationMessage,
} from "./normalize-event-projection.js";
import {
  TimelineProjectorMessages,
  type ProjectedMessage,
} from "./timeline-projector-messages.js";
import { planTurn } from "./timeline-row-plan.js";

export type ThreadTimelineProjectorOptions = Pick<
  ThreadTimelineFromEventsOptions,
  | "completedTurnDisplay"
  | "includeDiagnosticOperations"
  | "includeNestedRows"
  | "omitSettledDelegationChildRows"
  | "providerDisplayName"
  | "summarizeShellCommands"
  | "threadName"
  | "threadStatus"
  | "workspaceRoot"
>;

interface PlacedTurn {
  kind: "turn";
  turnId: string;
  draft: ProjectionTurnDraft;
  messages: PlacedMessage[];
  rows: TimelineRow[] | null;
}

interface PlacedMessage extends ProjectedMessage {
  kind: "message";
  turn: PlacedTurn | null;
  nested: EventProjectionMessage | null;
  rows: TimelineRow[] | null;
}

type Compare<T> = (left: T, right: T) => number;

function compareMessages(left: PlacedMessage, right: PlacedMessage): number {
  return (
    left.message.sourceSeqStart - right.message.sourceSeqStart ||
    left.message.createdAt - right.message.createdAt ||
    left.order - right.order ||
    left.part - right.part
  );
}

function compareEntries(
  left: PlacedTurn | PlacedMessage,
  right: PlacedTurn | PlacedMessage,
): number {
  if (left.kind === "message" && right.kind === "message") {
    return compareMessages(left, right);
  }
  const leftAt = entryStart(left);
  const rightAt = entryStart(right);
  return leftAt.seq - rightAt.seq || leftAt.createdAt - rightAt.createdAt;
}

function entryStart(entry: PlacedTurn | PlacedMessage): {
  seq: number;
  createdAt: number;
} {
  return entry.kind === "turn"
    ? {
        seq: entry.draft.startedSequence,
        createdAt: entry.draft.turn.startedAt,
      }
    : {
        seq: entry.message.sourceSeqStart,
        createdAt: entry.message.createdAt,
      };
}

function compareThreadMessages(
  left: PlacedMessage,
  right: PlacedMessage,
): number {
  return left.turn === right.turn
    ? compareMessages(left, right)
    : compareEntries(left.turn ?? left, right.turn ?? right);
}

function firstNotBefore<T>(
  list: readonly T[],
  item: T,
  compare: Compare<T>,
): number {
  const last = list.at(-1);
  if (last === undefined || compare(last, item) < 0) return list.length;
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compare(list[middle]!, item) < 0) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function insertInOrder<T>(list: T[], item: T, compare: Compare<T>): void {
  list.splice(firstNotBefore(list, item, compare), 0, item);
}

function removeInOrder<T>(list: T[], item: T, compare: Compare<T>): void {
  const index = list.indexOf(item, firstNotBefore(list, item, compare));
  if (index === -1) throw new Error("Timeline projector lost a message");
  list.splice(index, 1);
}

function listAt<T>(lists: Map<string, T[]>, key: string): T[] {
  const existing = lists.get(key);
  if (existing !== undefined) return existing;
  const created: T[] = [];
  lists.set(key, created);
  return created;
}

function messageKey(message: EventProjectionMessage): string {
  return "callId" in message ? message.callId : message.id;
}

export class ThreadTimelineProjector {
  private readonly messages: TimelineProjectorMessages;
  private readonly rowOptions: BuildTimelineRowsOptions;
  private readonly placedByMessage = new Map<ProjectedMessage, PlacedMessage>();
  private readonly turnsById = new Map<string, PlacedTurn>();
  private readonly entries: (PlacedTurn | PlacedMessage)[] = [];
  private readonly childrenByCallId = new Map<string, PlacedMessage[]>();
  private readonly messagesByKey = new Map<string, PlacedMessage[]>();
  private readonly userMessages: PlacedMessage[] = [];
  private readonly taskMessages: PlacedMessage[] = [];
  private readonly callMessageById: CallMessageLookup = {
    get: (callId) => this.latestCall(callId),
  };
  private lastSequence = Number.NEGATIVE_INFINITY;
  private currentRows: TimelineRow[] | null = null;
  private pendingEvents = false;
  private tailChanges: {
    removed: TimelineRow[];
    dirty: Set<PlacedMessage>;
  } | null = null;

  constructor(options: ThreadTimelineProjectorOptions) {
    this.messages = new TimelineProjectorMessages({
      includeDiagnosticOperations: options.includeDiagnosticOperations,
      providerDisplayName: options.providerDisplayName,
      threadName: options.threadName,
      threadStatus: options.threadStatus,
    });
    this.rowOptions = {
      completedTurnDisplay: options.completedTurnDisplay,
      includeNestedRows: options.includeNestedRows,
      omitSettledDelegationChildRows: options.omitSettledDelegationChildRows,
      rowIdPrefix: "",
      summarizeShellCommands: options.summarizeShellCommands,
      workspaceRoot: options.workspaceRoot,
      convertedRows: new WeakMap(),
    };
  }

  append(events: readonly ThreadEventWithMeta[]): boolean {
    let previous = this.lastSequence;
    for (const { meta } of events) {
      if (meta.seq <= previous) return false;
      previous = meta.seq;
    }
    if (!this.messages.prepare(events)) return false;
    this.lastSequence = previous;
    for (const entry of events) {
      this.applyTurnEvent(entry);
      this.messages.fold(entry);
    }
    if (events.length > 0) this.pendingEvents = true;
    return true;
  }

  setThreadStatus(
    status: ThreadTimelineProjectorOptions["threadStatus"],
  ): void {
    if (this.messages.setThreadStatus(status)) this.currentRows = null;
  }

  rows(): readonly TimelineRow[] {
    if (!this.pendingEvents && this.currentRows !== null) {
      return this.currentRows;
    }
    const { added, removed, steersChanged } = this.messages.takeChanges();
    if (this.currentRows !== null && !steersChanged) {
      this.tailChanges = { removed: [], dirty: new Set() };
    }
    for (const each of removed) this.remove(each);
    for (const each of added) this.add(each);

    this.currentRows = this.updateTail() ?? this.buildRows();
    this.tailChanges = null;
    this.pendingEvents = false;
    return this.currentRows;
  }

  private updateTail(): TimelineRow[] | null {
    if (this.currentRows === null || this.tailChanges === null) return null;
    const { removed, dirty } = this.tailChanges;
    const added: TimelineRow[] = [];
    for (const placed of dirty) {
      if (placed.turn && this.messages.isDelegatedTurn(placed.turn.turnId)) {
        continue;
      }
      for (const row of this.messageRows(placed)) added.push(row);
    }
    if (removed.length === 0 && added.length === 0) return this.currentRows;
    return updateTimelineTail(this.currentRows, removed, added);
  }

  private buildRows(): TimelineRow[] {
    const planned: TimelineRow[] = [];
    for (const entry of this.entries) {
      const rows =
        entry.kind === "turn" ? this.turnRows(entry) : this.messageRows(entry);
      for (const row of rows) planned.push(row);
    }
    for (const message of this.messages.readSteerMessages()) {
      if (
        message.turnRequest.status !== "pending" &&
        !isSuppressedSystemMessage(message)
      ) {
        planned.push(convertSteerMessage(message, ""));
      }
    }
    return orderTimelineRows(planned);
  }

  liveStatus(): ThreadTimelineLiveStatus {
    this.rows();
    const tasks = this.taskMessages.map(({ message }) => message);
    return {
      activeThinking: this.messages.activeThinking(),
      activeWorkflows: buildActiveTaskRows(selectActiveWorkflowMessages(tasks)),
      activeBackgroundCommands: buildActiveTaskRows(
        selectActiveBackgroundCommandMessages(tasks, this.callMessageById),
      ),
      pendingSteers: this.messages
        .readSteerMessages()
        .filter(
          (message) =>
            message.turnRequest.status === "pending" &&
            !isSuppressedSystemMessage(message),
        )
        .map((message) => convertSteerMessage(message, "")),
    };
  }

  private applyTurnEvent({ event, meta }: ThreadEventWithMeta): void {
    if (
      event.type !== "turn/started" &&
      event.type !== "turn/completed" &&
      event.type !== "turn/input/accepted"
    ) {
      return;
    }
    this.currentRows = null;
    const turnId = getThreadEventScopeTurnId(event.scope) ?? "";
    const turn = this.turnsById.get(turnId);
    if (event.type === "turn/started") {
      if (turn !== undefined) return;
      const started: PlacedTurn = {
        kind: "turn",
        turnId,
        draft: createProjectionTurn(event, meta),
        messages: [],
        rows: null,
      };
      this.turnsById.set(turnId, started);
      insertInOrder(this.entries, started, compareEntries);
      return;
    }
    if (turn === undefined) {
      throw new Error(
        `Timeline projection found ${event.type} without turn/started for ${turnId}`,
      );
    }
    turn.rows = null;
    if (event.type === "turn/completed") {
      updateProjectionTurnCompletion(turn.draft, event, meta);
      return;
    }
    const requestMeta = this.messages.requestMeta(event.clientRequestId);
    if (requestMeta !== undefined) {
      updateProjectionTurnBounds(turn.draft, {
        threadId: event.threadId,
        sourceSeqStart: requestMeta.seq,
        sourceSeqEnd: requestMeta.seq,
        createdAt: requestMeta.createdAt,
      });
    }
  }

  private add(projected: ProjectedMessage): void {
    const { message } = projected;
    const placed: PlacedMessage = {
      ...projected,
      kind: "message",
      turn: this.turnOf(message),
      nested: null,
      rows: null,
    };
    this.placedByMessage.set(projected, placed);
    if (placed.turn === null) {
      insertInOrder(this.entries, placed, compareEntries);
    } else {
      insertInOrder(placed.turn.messages, placed, compareMessages);
    }
    listAt(this.messagesByKey, messageKey(message)).push(placed);
    if (message.parentToolCallId) {
      insertInOrder(
        listAt(this.childrenByCallId, message.parentToolCallId),
        placed,
        compareThreadMessages,
      );
    }
    if (isVisibleRootUserMessage(message)) {
      insertInOrder(this.userMessages, placed, compareMessages);
    }
    if (message.kind === "workflow") {
      insertInOrder(this.taskMessages, placed, compareMessages);
    }
    this.invalidateAround(placed);
  }

  private remove(projected: ProjectedMessage): void {
    const placed = this.placedByMessage.get(projected);
    if (placed === undefined) return;
    const { message } = placed;
    this.placedByMessage.delete(projected);
    if (placed.turn === null) {
      removeInOrder(this.entries, placed, compareEntries);
    } else {
      removeInOrder(placed.turn.messages, placed, compareMessages);
    }
    const key = messageKey(message);
    const sameKey = listAt(this.messagesByKey, key);
    sameKey.splice(sameKey.indexOf(placed), 1);
    if (sameKey.length === 0) this.messagesByKey.delete(key);
    if (message.parentToolCallId) {
      const siblings = listAt(this.childrenByCallId, message.parentToolCallId);
      removeInOrder(siblings, placed, compareThreadMessages);
      if (siblings.length === 0) {
        this.childrenByCallId.delete(message.parentToolCallId);
      }
    }
    if (isVisibleRootUserMessage(message)) {
      removeInOrder(this.userMessages, placed, compareMessages);
    }
    if (message.kind === "workflow") {
      removeInOrder(this.taskMessages, placed, compareMessages);
    }
    this.invalidateAround(placed);
    this.tailChanges?.dirty.delete(placed);
  }

  private latestCall(callId: string): EventProjectionCallMessage | undefined {
    let latest: PlacedMessage | undefined;
    let call: EventProjectionCallMessage | undefined;
    for (const each of this.messagesByKey.get(callId) ?? []) {
      if (
        isEventProjectionCallMessage(each.message) &&
        (latest === undefined || compareMessages(latest, each) < 0)
      ) {
        latest = each;
        call = each.message;
      }
    }
    return call;
  }

  private invalidateAround(placed: PlacedMessage): void {
    const { message } = placed;
    this.invalidate(placed);
    this.invalidateSameKey(placed);
    if (message.parentToolCallId) {
      this.invalidateCall(message.parentToolCallId, new Set());
    }
    if ("callId" in message) {
      for (const child of this.childrenByCallId.get(message.callId) ?? []) {
        this.invalidateSameKey(child);
      }
    }
    if (isVisibleRootUserMessage(message)) {
      for (const turn of this.turnsById.values()) {
        const { completionSequence, startedSequence } = turn.draft;
        if (
          completionSequence !== null &&
          startedSequence < message.sourceSeqStart &&
          message.sourceSeqStart < completionSequence
        ) {
          turn.rows = null;
          this.tailChanges = null;
        }
      }
    }
  }

  private invalidate(placed: PlacedMessage): void {
    if (placed.turn !== null && !this.isFlat(placed.turn)) {
      this.tailChanges = null;
    }
    if (this.tailChanges !== null) {
      this.tailChanges.dirty.add(placed);
      for (const row of placed.rows ?? []) this.tailChanges.removed.push(row);
    }
    placed.nested = null;
    placed.rows = null;
    if (placed.turn !== null) placed.turn.rows = null;
  }

  private invalidateSameKey(placed: PlacedMessage): void {
    const sameKey = this.messagesByKey.get(messageKey(placed.message));
    if (sameKey === undefined || sameKey.length < 2) return;
    for (const each of sameKey) this.invalidate(each);
  }

  private invalidateCall(callId: string, seen: Set<string>): void {
    if (seen.has(callId)) return;
    seen.add(callId);
    for (const call of this.messagesByKey.get(callId) ?? []) {
      this.invalidate(call);
      if (call.message.parentToolCallId) {
        this.invalidateCall(call.message.parentToolCallId, seen);
      }
    }
  }

  private turnOf(message: EventProjectionMessage): PlacedTurn | null {
    if (message.scope.kind === "turn") {
      const turn = this.turnsById.get(message.scope.turnId);
      if (turn === undefined) {
        throw new Error(
          `Timeline projection found message ${message.id} for turn ${message.scope.turnId} without turn/started`,
        );
      }
      return turn;
    }
    if (!canGroupThreadMessageInTurn(message)) return null;
    let running: PlacedTurn | null = null;
    for (const turn of this.turnsById.values()) {
      const { completionSequence, startedSequence } = turn.draft;
      if (startedSequence >= message.sourceSeqStart) break;
      if (
        (completionSequence === null ||
          completionSequence >= message.sourceSeqStart) &&
        !this.messages.isDelegatedTurn(turn.turnId)
      ) {
        running = turn;
      }
    }
    return running;
  }

  private turnRows(turn: PlacedTurn): TimelineRow[] {
    turn.rows ??= this.buildTurnRows(turn);
    return turn.rows;
  }

  private isFlat(turn: PlacedTurn): boolean {
    return (
      turn.draft.turn.completedAt === null ||
      this.rowOptions.completedTurnDisplay === "flat"
    );
  }

  private buildTurnRows(turn: PlacedTurn): TimelineRow[] {
    if (this.messages.isDelegatedTurn(turn.turnId)) return [];
    if (this.isFlat(turn)) {
      const rows: TimelineRow[] = [];
      for (const each of turn.messages) {
        for (const row of this.messageRows(each)) rows.push(row);
      }
      return rows;
    }
    const messages = turn.messages
      .filter((each) => this.isAtRoot(each))
      .map((each) => this.nest(each));
    if (messages.length === 0) return [];
    const draft = { ...turn.draft, turn: { ...turn.draft.turn } };
    for (const { message } of turn.messages) {
      updateProjectionTurnBounds(draft, message);
    }
    const boundaries = this.userBoundariesDuring(turn);
    if (boundaries.length > 0) {
      draft.turn.externalUserBoundarySeqs = boundaries;
    }
    return planTurn(
      buildSourceTurn(draft.turn, messages),
      this.rowOptions.completedTurnDisplay,
      this.rowOptions.rowIdPrefix,
    ).flatMap((item) => materializeTimelinePlan(item, this.rowOptions));
  }

  private userBoundariesDuring(turn: PlacedTurn): number[] {
    const { completionSequence, startedSequence } = turn.draft;
    const sequences = new Set<number>();
    for (const each of this.userMessages) {
      const sequence = each.message.sourceSeqStart;
      if (completionSequence !== null && sequence >= completionSequence) break;
      if (sequence > startedSequence && each.turn !== turn) {
        sequences.add(sequence);
      }
    }
    return [...sequences];
  }

  private messageRows(placed: PlacedMessage): TimelineRow[] {
    placed.rows ??= this.isAtRoot(placed)
      ? convertMessage(this.nest(placed), this.rowOptions)
      : [];
    return placed.rows;
  }

  private isAtRoot(placed: PlacedMessage): boolean {
    if (placed.message.parentToolCallId !== undefined) return false;
    const sameKey = this.messagesByKey.get(messageKey(placed.message)) ?? [];
    if (sameKey.length < 2) return true;
    const { id } = this.withDelegation(placed);
    return !sameKey.some(
      (each) =>
        this.isUnderDelegation(each) && this.withDelegation(each).id === id,
    );
  }

  private isUnderDelegation({ message }: PlacedMessage): boolean {
    if (!message.parentToolCallId) return false;
    const calls = this.messagesByKey.get(message.parentToolCallId) ?? [];
    return calls.some(
      (call) =>
        call.message.kind === "delegation" || call.message.kind === "tool-call",
    );
  }

  private withDelegation({ message }: PlacedMessage): EventProjectionMessage {
    if (message.kind !== "tool-call") return message;
    const delegates = isLegacyDelegationToolCall({
      tool: message.toolName,
      presentation: message.presentation,
    });
    return delegates || this.childrenByCallId.has(message.callId)
      ? toolCallAsDelegationMessage(message, delegates)
      : message;
  }

  private nest(placed: PlacedMessage): EventProjectionMessage {
    if (placed.nested !== null) return placed.nested;
    const message = this.withDelegation(placed);
    if (message.kind !== "delegation") {
      placed.nested = message;
      return message;
    }
    const childById = new Map<string, EventProjectionMessage>();
    for (const child of this.childrenByCallId.get(message.callId) ?? []) {
      const nested = this.nest(child);
      childById.set(nested.id, nested);
    }
    placed.nested = toDelegationMessage(message, {
      state: {
        activeThinking: null,
        activeWorkflows: [],
        activeBackgroundCommands: [],
      },
      entries: Array.from(childById.values(), (child) => ({
        kind: "projected-message",
        message: child,
      })),
    });
    return placed.nested;
  }
}
