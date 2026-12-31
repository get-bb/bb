import {
  getThreadEventScopeTurnId,
  type ActiveThinking,
  type ThreadEvent,
} from "@bb/domain";
import {
  EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
  type AcceptedClientRequest,
} from "./accepted-client-request-context.js";
import {
  buildAcceptedRootClientTurnIds,
  buildClientTurnRequestById,
  foldProjectionEvent,
  shouldSettleStreamingText,
  type ClientTurnRequestedWithMeta,
} from "./build-event-projection.js";
import { buildPendingSteerMessagesFromEvents } from "./build-thread-timeline.js";
import { getEventParentToolCallId } from "./event-decode.js";
import {
  createProjectionState,
  finalizeProjectionMessage,
} from "./event-projection-state.js";
import type {
  BuildEventProjectionMessagesOptions,
  EventProjectionMessage,
  EventProjectionUserMessage,
} from "./event-projection-types.js";
import type { ThreadEventWithMeta } from "./group-event-projection-turns.js";
import {
  readItemRecordMessages,
  selectItemRecordActiveThinking,
} from "./item-record-messages.js";
import type { ItemRecord } from "./item-records.js";
import { normalizeProvisioningFailures } from "./normalize-provisioning-failures.js";

export interface ProjectedMessage {
  message: EventProjectionMessage;
  order: number;
  part: number;
}

export interface ProjectedMessageChanges {
  steersChanged: boolean;
  added: readonly ProjectedMessage[];
  removed: readonly ProjectedMessage[];
}

interface MessageSource {
  order: number;
  read: () => readonly EventProjectionMessage[];
  isRunning: () => boolean;
  raw: readonly EventProjectionMessage[];
  shown: ProjectedMessage[];
}

function never(): boolean {
  return false;
}

function isPending(message: EventProjectionMessage): boolean {
  return "status" in message && message.status === "pending";
}

function isProvisioningMessage(message: EventProjectionMessage): boolean {
  return (
    (message.kind === "operation" && message.provisioning !== undefined) ||
    (message.kind === "error" &&
      message.systemErrorCode === "thread_provisioning_failed")
  );
}

function runningTaskCallIds(
  messages: readonly EventProjectionMessage[],
): string[] {
  return messages.flatMap((message) =>
    message.kind === "workflow" &&
    message.status === "pending" &&
    message.parentToolCallId
      ? [message.parentToolCallId]
      : [],
  );
}

export class TimelineProjectorMessages {
  private readonly state = createProjectionState();
  private readonly clientRequestById = new Map<
    string,
    ClientTurnRequestedWithMeta
  >();
  private readonly acceptedClientRequestById = new Map<
    string,
    AcceptedClientRequest
  >();
  private readonly acceptedRootClientTurnIds = new Set<string>();
  private readonly rejectedClientRequestIds = new Set<string>();
  private readonly startedTurnIds = new Set<string>();
  private readonly turnIdsStartedWithParent = new Set<string>();
  private readonly lookups = {
    acceptedClientRequestById: this.acceptedClientRequestById,
    acceptedRootClientTurnIds: this.acceptedRootClientTurnIds,
    clientRequestById: this.clientRequestById,
    rejectedClientRequestIds: this.rejectedClientRequestIds,
    selectedStartedTurnIds: this.startedTurnIds,
  };

  private readonly touchedMessages = new Set<EventProjectionMessage>();
  private readonly touchedRecords = new Set<ItemRecord>();
  private readonly sources: MessageSource[] = [];
  private readonly sourceByMessage = new Map<
    EventProjectionMessage,
    MessageSource
  >();
  private readonly sourceByRecord = new Map<ItemRecord, MessageSource>();
  private readonly sourcesByItemId = new Map<string, MessageSource[]>();
  private readonly requestEventsById = new Map<
    string,
    { events: ThreadEventWithMeta[]; source: MessageSource }
  >();
  private readonly dirty = new Set<MessageSource>();
  private readonly unsettled = new Set<MessageSource>();
  private readonly runningTaskCalls = new Map<string, number>();

  private readonly provisioningSources = new Set<MessageSource>();
  private readonly provisioningEvents: ThreadEventWithMeta[] = [];
  private readonly steerEvents: ThreadEventWithMeta[] = [];
  private steerMessages: EventProjectionUserMessage[] | null = null;

  constructor(private options: BuildEventProjectionMessagesOptions) {
    this.state.touched = this.touchedMessages;
    this.state.items.touched = this.touchedRecords;
  }

  prepare(events: readonly ThreadEventWithMeta[]): boolean {
    const batch = [...events];
    for (const [id, request] of buildClientTurnRequestById(batch)) {
      this.clientRequestById.set(id, request);
    }
    for (const turnId of buildAcceptedRootClientTurnIds(
      batch,
      this.clientRequestById,
    )) {
      if (
        !this.acceptedRootClientTurnIds.has(turnId) &&
        this.turnIdsStartedWithParent.has(turnId)
      ) {
        return false;
      }
      this.acceptedRootClientTurnIds.add(turnId);
    }
    return true;
  }

  fold(entry: ThreadEventWithMeta): void {
    const { event, meta } = entry;
    this.recordSteerEvent(entry);
    switch (event.type) {
      case "client/turn/requested":
        this.foldRequestEvent(event.requestId, entry);
        return;
      case "client/turn/rejected":
        if (!this.acceptedClientRequestById.has(event.requestId)) {
          this.rejectedClientRequestIds.add(event.requestId);
        }
        this.foldRequestEvent(event.requestId, entry);
        return;
      case "turn/input/accepted": {
        const turnId = getThreadEventScopeTurnId(event.scope);
        const requestId = event.clientRequestId;
        if (turnId && !this.acceptedClientRequestById.has(requestId)) {
          this.acceptedClientRequestById.set(requestId, { meta, turnId });
        }
        this.rejectedClientRequestIds.delete(requestId);
        this.foldRequestEvent(requestId, entry);
        return;
      }
      case "turn/started":
        this.foldTurnStarted(event, entry);
        return;
      case "turn/completed":
      case "system/thread/interrupted":
        this.foldEvent(entry);
        this.touchUnsettled();
        return;
      case "system/thread-provisioning":
        this.provisioningEvents.push(entry);
        this.foldEvent(entry);
        return;
      case "system/error":
        if (event.code === "thread_provisioning_failed") {
          this.provisioningEvents.push(entry);
        }
        this.foldEvent(entry);
        return;
      default:
        this.foldEvent(entry);
    }
  }

  setThreadStatus(
    threadStatus: BuildEventProjectionMessagesOptions["threadStatus"],
  ): boolean {
    if (threadStatus === this.options.threadStatus) return false;
    this.options = { ...this.options, threadStatus };
    this.steerMessages = null;
    this.touchUnsettled();
    return true;
  }

  isDelegatedTurn(turnId: string): boolean {
    return this.state.delegationParentToolCallIdsByTurnId.has(turnId);
  }

  activeThinking(): ActiveThinking | null {
    return this.options.threadStatus === "active"
      ? selectItemRecordActiveThinking(this.state.items)
      : null;
  }

  requestMeta(requestId: string): ThreadEventWithMeta["meta"] | undefined {
    return this.clientRequestById.get(requestId)?.meta;
  }

  readSteerMessages(): readonly EventProjectionUserMessage[] {
    this.steerMessages ??= buildPendingSteerMessagesFromEvents(
      EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      this.steerEvents,
      this.options,
    );
    return this.steerMessages;
  }

  takeChanges(): ProjectedMessageChanges {
    for (const source of this.dirty) this.readSource(source);
    if ([...this.dirty].some((each) => this.provisioningSources.has(each))) {
      for (const source of this.provisioningSources) this.dirty.add(source);
    }
    const settledBySource = new Map<MessageSource, EventProjectionMessage[]>();
    for (const source of this.dirty) {
      settledBySource.set(
        source,
        source.raw.map((message) => this.settle(message)),
      );
    }
    this.mergeProvisioningFailures(settledBySource);

    const added: ProjectedMessage[] = [];
    const removed: ProjectedMessage[] = [];
    for (const [source, messages] of settledBySource) {
      for (const each of source.shown) removed.push(each);
      source.shown = messages.map((message, part) => ({
        message,
        order: source.order,
        part,
      }));
      for (const each of source.shown) added.push(each);
    }
    this.dirty.clear();
    return { added, removed, steersChanged: this.steerMessages === null };
  }

  private foldEvent(entry: ThreadEventWithMeta): void {
    foldProjectionEvent(this.state, this.lookups, this.options, entry);
    for (const message of this.state.messages.splice(0)) {
      this.sourceByMessage.set(
        message,
        this.addSource(() => [message], never),
      );
    }
    for (const message of this.touchedMessages) {
      const source = this.sourceByMessage.get(message);
      if (source !== undefined) this.dirty.add(source);
    }
    this.touchedMessages.clear();
    for (const record of this.touchedRecords) this.touchRecord(record);
    this.touchedRecords.clear();
  }

  private foldTurnStarted(
    event: Extract<ThreadEvent, { type: "turn/started" }>,
    entry: ThreadEventWithMeta,
  ): void {
    if (this.provisioningEvents.at(-1)?.event.type !== "turn/started") {
      this.provisioningEvents.push(entry);
    }
    const turnId = getThreadEventScopeTurnId(event.scope);
    if (!turnId) {
      this.foldEvent(entry);
      return;
    }
    const parents = this.state.delegationParentToolCallIdsByTurnId;
    const isRestart = this.startedTurnIds.has(turnId);
    const previousParent = parents.get(turnId);
    this.startedTurnIds.add(turnId);
    if (getEventParentToolCallId(event)) {
      this.turnIdsStartedWithParent.add(turnId);
    }
    this.foldEvent(entry);
    if (isRestart && parents.get(turnId) !== previousParent) {
      for (const source of this.sources) this.dirty.add(source);
    }
  }

  private foldRequestEvent(id: string, entry: ThreadEventWithMeta): void {
    const known = this.requestEventsById.get(id);
    if (known !== undefined) {
      known.events.push(entry);
      this.dirty.add(known.source);
      return;
    }
    const events = [entry];
    const source = this.addSource(() => {
      const request = createProjectionState();
      for (const each of events) {
        foldProjectionEvent(request, this.lookups, this.options, each);
      }
      return request.messages;
    }, never);
    this.requestEventsById.set(id, { events, source });
  }

  private touchRecord(record: ItemRecord): void {
    const known = this.sourceByRecord.get(record);
    for (const each of this.sourcesByItemId.get(record.itemId) ?? []) {
      this.dirty.add(each);
    }
    if (known !== undefined) return;
    const source = this.addSource(
      () =>
        readItemRecordMessages(record, shouldSettleStreamingText(this.options)),
      () => !record.finished && record.stop === null && !record.dropped,
    );
    this.sourceByRecord.set(record, source);
    const sameItem = this.sourcesByItemId.get(record.itemId);
    if (sameItem === undefined) {
      this.sourcesByItemId.set(record.itemId, [source]);
    } else {
      sameItem.push(source);
    }
  }

  private addSource(
    read: MessageSource["read"],
    isRunning: MessageSource["isRunning"],
  ): MessageSource {
    const source: MessageSource = {
      order: this.sources.length,
      read,
      isRunning,
      raw: [],
      shown: [],
    };
    this.sources.push(source);
    this.dirty.add(source);
    return source;
  }

  private touchUnsettled(): void {
    for (const source of this.unsettled) this.dirty.add(source);
  }

  private readSource(source: MessageSource): void {
    const previous = source.raw;
    source.raw = source.read();
    if (source.isRunning() || source.raw.some(isPending)) {
      this.unsettled.add(source);
    } else {
      this.unsettled.delete(source);
    }
    if (source.raw.some(isProvisioningMessage)) {
      this.provisioningSources.add(source);
    }
    for (const callId of runningTaskCallIds(source.raw)) {
      this.countRunningTask(callId, 1);
    }
    for (const callId of runningTaskCallIds(previous)) {
      this.countRunningTask(callId, -1);
    }
  }

  private countRunningTask(callId: string, change: 1 | -1): void {
    const count = (this.runningTaskCalls.get(callId) ?? 0) + change;
    if (count > 0) {
      this.runningTaskCalls.set(callId, count);
      if (count > 1 || change < 0) return;
    } else {
      this.runningTaskCalls.delete(callId);
    }
    for (const source of this.sourcesByItemId.get(callId) ?? []) {
      this.dirty.add(source);
    }
  }

  private settle(message: EventProjectionMessage): EventProjectionMessage {
    const settled = { ...message };
    finalizeProjectionMessage({
      message: settled,
      options: this.options,
      state: this.state,
      stillRunningCallIds: this.runningTaskCalls,
    });
    if (!settled.parentToolCallId && settled.scope.kind === "turn") {
      const parentToolCallId =
        this.state.delegationParentToolCallIdsByTurnId.get(
          settled.scope.turnId,
        );
      if (parentToolCallId) settled.parentToolCallId = parentToolCallId;
    }
    return settled;
  }

  private mergeProvisioningFailures(
    settledBySource: Map<MessageSource, EventProjectionMessage[]>,
  ): void {
    const provisioning = [...this.provisioningSources].filter((source) =>
      settledBySource.has(source),
    );
    if (provisioning.length === 0) return;
    const kept = new Set(
      normalizeProvisioningFailures(
        this.provisioningEvents,
        provisioning.flatMap((source) => settledBySource.get(source) ?? []),
      ),
    );
    for (const source of provisioning) {
      settledBySource.set(
        source,
        (settledBySource.get(source) ?? []).filter((each) => kept.has(each)),
      );
    }
  }

  private recordSteerEvent(entry: ThreadEventWithMeta): void {
    const { event } = entry;
    const isSteerEvent =
      event.type === "client/turn/requested" ||
      event.type === "client/turn/rejected" ||
      event.type === "turn/input/accepted" ||
      (event.type === "system/error" && event.code === "thread_command_failed");
    if (
      isSteerEvent ||
      this.steerEvents.at(-1)?.event.type === "client/turn/rejected"
    ) {
      this.steerEvents.push(entry);
      this.steerMessages = null;
    }
  }
}
