import {
  emitPluginThreadEvents,
  emitPluginThreadRead,
} from "../services/plugins/plugin-thread-events.js";
import { Buffer } from "node:buffer";
import {
  realtimeSubscriptionTargetKey as subscriptionKey,
  type AccessRole,
  type RealtimeSubscriptionTarget,
  type ChangedMessage,
  type EnvironmentChangeKind,
  type HostChangeKind,
  type ProjectChangeKind,
  type SystemChangeKind,
  type ThreadChangeKind,
  type ThreadChangeMetadata,
  type ThreadEventType,
  type ThreadTimelineSubscriptionTarget,
} from "@bb/domain";
import type { DbNotifier } from "@bb/db";
import type {
  HostPlatform,
  HostDaemonOnlineRpcRequestMessage,
  HostDaemonOnlineRpcResponseMessage,
  HostDaemonServerWsMessage,
  HostDaemonSessionCloseReason,
} from "@bb/host-daemon-contract";
import {
  pluginSignalSchema,
  serverMessageSchema,
  terminalServerMessageSchema,
  threadOpenSignalSchema,
  threadPaneActionSignalSchema,
  type ThreadTimelineSignal,
  type ThreadPaneAction,
  type ThreadOpenFile,
  type ThreadOpenSplit,
  type TerminalServerMessage,
} from "@bb/server-contract";
import { COMPRESSED_SEND } from "./compression.js";
import {
  WatchedTargetRegistry,
  type WatchedTarget,
  type WatchedTargetChange,
  type WatchedTargetKind,
} from "./watched-targets.js";

const TERMINAL_SOCKET_HIGH_WATER_BYTES = 1024 * 1024;
const TERMINAL_SOCKET_MAX_QUEUE_BYTES = 32 * 1024 * 1024;
const TERMINAL_SOCKET_DRAIN_POLL_MS = 10;
const THREAD_LIST_EVENTS_APPENDED_COALESCE_MS = 1_000;
const LIST_RELEVANT_THREAD_EVENT_TYPES: ReadonlySet<ThreadEventType> =
  new Set<ThreadEventType>(["client/turn/requested", "turn/completed"]);

interface HubSocket {
  close(code?: number, reason?: string): void;
  raw?: { bufferedAmount: number };
  send(data: string, options?: { compress: boolean }): void;
}

interface TerminalSocketSendQueue {
  bytes: number;
  payloads: string[];
  timeout: ReturnType<typeof setTimeout> | null;
}

/** Whose window a socket is, and what may be sent to it. */
export interface ClientViewer {
  userId: string;
  /** False for the owner, who gets everything. */
  limited: boolean;
  has(
    role: AccessRole,
    on: "thread" | "project" | "environment" | "host",
    id: string,
  ): boolean;
  sees(
    entity: "thread" | "project" | "environment" | "host" | "plugin",
    id: string,
  ): boolean;
}

/** The person's rights changed. The app connects again and loads everything. */
export const ACCESS_CHANGED_CLOSE_CODE = 4403;

export type ServerChangedMessage =
  | (Extract<
      ChangedMessage,
      { entity: "thread" | "project" | "environment" | "host" }
    > & { id: string })
  | Extract<ChangedMessage, { entity: "system" | "plugin" }>;

type ChangedMessageListener = (message: ServerChangedMessage) => void;
type ThreadTimelineTagListener = (
  target: ThreadTimelineSubscriptionTarget,
  tag: string,
) => void;

export type ThreadTimelineSubscriberBaseline =
  | { kind: "legacy" }
  | { kind: "pending" }
  | { kind: "tag"; tag: string };

export interface ThreadTimelineSubscriber {
  baseline: ThreadTimelineSubscriberBaseline;
  socket: HubSocket;
}

interface PendingThreadListEventsAppended {
  timelineSequence: number | undefined;
  eventTypes: Set<ThreadEventType>;
  merged: boolean;
  timeout: ReturnType<typeof setTimeout>;
}

type ThreadChangedMessage = Extract<ServerChangedMessage, { entity: "thread" }>;

const THREAD_DETAIL_ONLY_CHANGE_KINDS: ReadonlySet<ThreadChangeKind> = new Set([
  "history-compacted",
  "storage-changed",
]);

function isThreadDetailOnlyChange(
  message: Pick<ThreadChangedMessage, "changes">,
): boolean {
  return (
    message.changes.length > 0 &&
    message.changes.every((change) =>
      THREAD_DETAIL_ONLY_CHANGE_KINDS.has(change),
    )
  );
}

function isThreadListRelevantChange(
  message: Pick<ThreadChangedMessage, "changes" | "metadata">,
): boolean {
  if (
    message.changes.some(
      (change) =>
        change !== "events-appended" &&
        !THREAD_DETAIL_ONLY_CHANGE_KINDS.has(change),
    )
  ) {
    return true;
  }
  const metadata = message.metadata;
  if (metadata === undefined) {
    return false;
  }
  return (
    metadata.backgroundActivityChanged === true ||
    metadata.hasPendingInteraction !== undefined ||
    metadata.projectId !== undefined ||
    (metadata.eventTypes?.some((eventType) =>
      LIST_RELEVANT_THREAD_EVENT_TYPES.has(eventType),
    ) ??
      false)
  );
}

function subscriptionKeysForMessage(message: ServerChangedMessage): string[] {
  switch (message.entity) {
    case "thread":
      return [
        subscriptionKey({ kind: "thread-list" }),
        subscriptionKey({ kind: "thread-detail", threadId: message.id }),
      ];
    case "project":
      return [
        subscriptionKey({ kind: "project-list" }),
        subscriptionKey({ kind: "project-detail", projectId: message.id }),
      ];
    case "environment":
      return [
        subscriptionKey({ kind: "environment-list" }),
        subscriptionKey({
          kind: "environment-detail",
          environmentId: message.id,
        }),
      ];
    case "host":
      return [
        subscriptionKey({ kind: "host-list" }),
        subscriptionKey({ kind: "host-detail", hostId: message.id }),
      ];
    case "plugin":
      return [subscriptionKey({ kind: "plugin", pluginId: message.pluginId })];
    case "system":
      return [subscriptionKey({ kind: "system" })];
  }
}

function serializeServerMessage(message: ServerChangedMessage): string | null {
  const parseResult = serverMessageSchema.safeParse(message);
  if (!parseResult.success) {
    console.error("Skipping invalid realtime broadcast", parseResult.error);
    return null;
  }
  return JSON.stringify(parseResult.data);
}

function encodeTerminalServerMessage(message: TerminalServerMessage): string {
  return JSON.stringify(
    message.type === "output"
      ? message
      : terminalServerMessageSchema.parse(message),
  );
}

function subjectOf(
  message: ServerChangedMessage,
): Parameters<ClientViewer["sees"]> | null {
  switch (message.entity) {
    case "system":
      return null;
    case "plugin":
      return ["plugin", message.pluginId];
    default:
      return [message.entity, message.id];
  }
}

function subjectOfTarget(
  target: RealtimeSubscriptionTarget,
): Parameters<ClientViewer["sees"]> | null {
  if ("threadId" in target) return ["thread", target.threadId];
  if ("projectId" in target) return ["project", target.projectId];
  if ("environmentId" in target) return ["environment", target.environmentId];
  if ("hostId" in target) return ["host", target.hostId];
  if ("pluginId" in target) return ["plugin", target.pluginId];
  return null;
}

type SessionTimers = Map<string, ReturnType<typeof setTimeout>>;

function cancelTimer(timers: SessionTimers, sessionId: string): void {
  const timeout = timers.get(sessionId);
  if (!timeout) {
    return;
  }
  clearTimeout(timeout);
  timers.delete(sessionId);
}

function scheduleTimer(
  timers: SessionTimers,
  sessionId: string,
  delayMs: number,
  callback: () => void,
): void {
  cancelTimer(timers, sessionId);
  const timeout = setTimeout(() => {
    timers.delete(sessionId);
    callback();
  }, delayMs);
  timers.set(sessionId, timeout);
}

interface ThreadEventWaiter {
  resolve: (changes: readonly ThreadChangeKind[] | null) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface DaemonRegistrationWaiter {
  resolve: (registered: boolean) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface DaemonSessionCloseWaiter {
  resolve: (closed: boolean) => void;
  timeout: ReturnType<typeof setTimeout>;
}

interface HostOnlineRpcWaiter {
  detachAbortListener: () => void;
  reject: (reason?: Error) => void;
  resolve: (message: HostDaemonOnlineRpcResponseMessage) => void;
  sessionId: string;
  timeout: ReturnType<typeof setTimeout>;
}

interface RecordHostOnlineRpcResponseArgs {
  message: HostDaemonOnlineRpcResponseMessage;
  sessionId: string;
}

type HostOnlineRpcResponseDisposition =
  | { handled: true }
  | { handled: false; reason: "stale" }
  | {
      expectedSessionId: string;
      handled: false;
      reason: "session_mismatch";
    };

export class HostOnlineRpcTimeoutError extends Error {
  constructor() {
    super("Timed out waiting for host RPC response");
    this.name = "HostOnlineRpcTimeoutError";
  }
}

export class HostOnlineRpcCancelledError extends Error {
  constructor() {
    super("Host RPC request was cancelled");
    this.name = "HostOnlineRpcCancelledError";
  }
}

export class HostOnlineRpcUnavailableError extends Error {
  constructor() {
    super("Host daemon is not connected");
    this.name = "HostOnlineRpcUnavailableError";
  }
}

export class HostOnlineRpcConnectionLostError extends HostOnlineRpcUnavailableError {
  constructor() {
    super();
    this.name = "HostOnlineRpcConnectionLostError";
  }
}

export class NotificationHub implements DbNotifier {
  private readonly clientKeysBySocket = new Map<
    HubSocket,
    Map<string, RealtimeSubscriptionTarget>
  >();
  private readonly clientSocketsByKey = new Map<string, Set<HubSocket>>();
  private readonly hiddenClients = new Set<HubSocket>();
  private readonly viewersBySocket = new Map<HubSocket, ClientViewer>();
  private presenceListener: (() => void) | null = null;
  private readonly timelineTagsBySocket = new Map<
    HubSocket,
    Map<string, string | null>
  >();
  private readonly timelineTagListeners = new Set<ThreadTimelineTagListener>();
  private readonly watchedTargets = new WatchedTargetRegistry();
  private readonly daemonSessions = new Map<
    string,
    {
      connectedAt: number;
      heardSinceLivenessCheck: boolean;
      hostId: string;
      leaseRenewedAt: number;
      localApiPort: number | null;
      platform: HostPlatform;
      quietLivenessChecks: number;
      socket: HubSocket;
    }
  >();
  private readonly daemonSessionLocalApiPortsBySessionId = new Map<
    string,
    number | null
  >();
  private readonly daemonSessionPlatformsBySessionId = new Map<
    string,
    HostPlatform
  >();
  private readonly daemonRegistrationWaiters = new Map<
    string,
    Set<DaemonRegistrationWaiter>
  >();
  private readonly daemonSessionCloseWaiters = new Map<
    string,
    Set<DaemonSessionCloseWaiter>
  >();
  private readonly daemonSessionIdsByHost = new Map<string, string>();
  private readonly hostOnlineRpcWaiters = new Map<
    string,
    HostOnlineRpcWaiter
  >();
  private readonly hostProtocolUpdateRetryRequests = new Set<string>();
  private readonly changedMessageListeners = new Set<ChangedMessageListener>();
  private readonly pendingDaemonDisconnects = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly terminalClientSocketsById = new Map<
    string,
    Set<HubSocket>
  >();
  private readonly terminalSocketSendQueues = new Map<
    HubSocket,
    TerminalSocketSendQueue
  >();
  private readonly terminalIdsByClientSocket = new Map<
    HubSocket,
    Set<string>
  >();
  private readonly terminalResizeOwnerById = new Map<string, HubSocket>();
  private readonly threadEventWaiters = new Map<
    string,
    Set<ThreadEventWaiter>
  >();
  private readonly pendingThreadListEventsAppendedByThread = new Map<
    string,
    PendingThreadListEventsAppended
  >();
  private clientChangeNotificationsStopped = false;

  stopClientChangeNotifications(): void {
    this.clientChangeNotificationsStopped = true;
  }

  notifyPluginChanged(pluginId: string, tags: readonly string[] | null): void {
    this.notifyClients({
      type: "changed",
      entity: "plugin",
      pluginId,
      tags: tags === null ? null : [...tags],
    });
  }

  hasClients(): boolean {
    return this.clientKeysBySocket.size > 0;
  }

  /** Says whose socket this is. A terminal's socket has no subscriptions. */
  identify(socket: HubSocket, viewer: ClientViewer): void {
    this.viewersBySocket.set(socket, viewer);
    this.presenceListener?.();
  }

  forget(socket: HubSocket): void {
    this.viewersBySocket.delete(socket);
  }

  registerClient(socket: HubSocket): void {
    if (!this.clientKeysBySocket.has(socket)) {
      this.clientKeysBySocket.set(socket, new Map());
    }
  }

  private maySee(
    socket: HubSocket,
    subject: Parameters<ClientViewer["sees"]> | null,
  ): boolean {
    if (subject === null) return true;
    return this.viewersBySocket.get(socket)?.sees(...subject) ?? true;
  }

  private belongsTo(socket: HubSocket, userId: string): boolean {
    const viewer = this.viewersBySocket.get(socket);
    return viewer === undefined || viewer.userId === userId;
  }

  /**
   * Closes the windows and terminals of a person, so they connect again with
   * the rights they have now. Without a person: of everyone but the owner.
   */
  closeWindows(filter: { userId: string } | { except: string }): void {
    for (const [socket, viewer] of [...this.viewersBySocket]) {
      const affected =
        "userId" in filter
          ? viewer.userId === filter.userId
          : viewer.userId !== filter.except;
      if (!affected) continue;
      this.unregisterClient(socket);
      try {
        socket.close(ACCESS_CHANGED_CLOSE_CODE, "access changed");
      } catch {}
    }
  }

  /** Called each time somebody opens, shows, hides or leaves a thread. */
  onPresence(listener: (() => void) | null): void {
    this.presenceListener = listener;
  }

  listViewers(): { viewer: ClientViewer; threadIds: Set<string> }[] {
    return [...this.viewersBySocket].flatMap(([socket, viewer]) => {
      const targets = this.clientKeysBySocket.get(socket);
      if (targets === undefined || this.hiddenClients.has(socket)) return [];
      const threadIds = new Set<string>();
      for (const target of targets.values())
        if (target.kind === "thread-timeline") threadIds.add(target.threadId);
      return [{ viewer, threadIds }];
    });
  }

  setClientVisible(socket: HubSocket, visible: boolean): void {
    this.registerClient(socket);
    if (visible !== this.hiddenClients.has(socket)) {
      return;
    }
    this.presenceListener?.();
    const targets = this.clientKeysBySocket.get(socket) ?? new Map();
    if (visible) {
      this.hiddenClients.delete(socket);
      this.watchedTargets.update(
        [...targets].map(([key, target]) => ({ key, target: { ...target } })),
        [],
      );
      return;
    }
    this.hiddenClients.add(socket);
    this.watchedTargets.update(
      [],
      [...targets.keys()].filter((key) => !this.isWatched(key)),
    );
  }

  private isWatched(key: string): boolean {
    for (const socket of this.clientSocketsByKey.get(key) ?? []) {
      if (!this.hiddenClients.has(socket)) {
        return true;
      }
    }
    return false;
  }

  unregisterClient(socket: HubSocket): void {
    if (this.viewersBySocket.delete(socket)) this.presenceListener?.();
    this.unregisterTerminalClientSocket(socket);
    const keys = this.clientKeysBySocket.get(socket);
    if (!keys) {
      return;
    }

    const stoppedKeys: string[] = [];
    for (const key of keys.keys()) {
      const sockets = this.clientSocketsByKey.get(key);
      if (!sockets) {
        continue;
      }
      sockets.delete(socket);
      if (sockets.size === 0) {
        this.clientSocketsByKey.delete(key);
      }
      if (!this.isWatched(key)) {
        stoppedKeys.push(key);
      }
    }

    this.clientKeysBySocket.delete(socket);
    this.hiddenClients.delete(socket);
    this.timelineTagsBySocket.delete(socket);
    this.watchedTargets.update([], stoppedKeys);
  }

  onWatchedTargets<Kind extends WatchedTargetKind>(
    kinds: readonly Kind[],
    listener: (change: WatchedTargetChange<WatchedTarget<Kind>>) => void,
  ): () => void {
    return this.watchedTargets.listen(kinds, listener);
  }

  listWatchedTargets<Kind extends WatchedTargetKind>(
    kind: Kind,
  ): WatchedTarget<Kind>[] {
    return this.watchedTargets.list(kind);
  }

  onChangedMessage(listener: ChangedMessageListener): () => void {
    this.changedMessageListeners.add(listener);
    return () => {
      this.changedMessageListeners.delete(listener);
    };
  }

  registerTerminalClient(terminalId: string, socket: HubSocket): void {
    const sockets =
      this.terminalClientSocketsById.get(terminalId) ?? new Set<HubSocket>();
    sockets.add(socket);
    this.terminalClientSocketsById.set(terminalId, sockets);

    const terminalIds =
      this.terminalIdsByClientSocket.get(socket) ?? new Set<string>();
    terminalIds.add(terminalId);
    this.terminalIdsByClientSocket.set(socket, terminalIds);
  }

  claimTerminalResizeOwnership(terminalId: string, socket: HubSocket): void {
    this.terminalResizeOwnerById.set(terminalId, socket);
  }

  isTerminalResizeOwner(terminalId: string, socket: HubSocket): boolean {
    return this.terminalResizeOwnerById.get(terminalId) === socket;
  }

  unregisterTerminalClient(terminalId: string, socket: HubSocket): void {
    const sockets = this.terminalClientSocketsById.get(terminalId);
    if (sockets) {
      sockets.delete(socket);
      if (sockets.size === 0) {
        this.terminalClientSocketsById.delete(terminalId);
      }
    }
    this.releaseTerminalResizeOwnership(terminalId, socket, sockets);

    const terminalIds = this.terminalIdsByClientSocket.get(socket);
    if (!terminalIds) {
      return;
    }
    terminalIds.delete(terminalId);
    if (terminalIds.size === 0) {
      this.terminalIdsByClientSocket.delete(socket);
      this.clearTerminalSocketSendQueue(socket);
    }
  }

  unregisterTerminalClientSocket(socket: HubSocket): void {
    const terminalIds = this.terminalIdsByClientSocket.get(socket);
    if (!terminalIds) {
      return;
    }

    for (const terminalId of terminalIds) {
      const sockets = this.terminalClientSocketsById.get(terminalId);
      if (!sockets) {
        continue;
      }
      sockets.delete(socket);
      if (sockets.size === 0) {
        this.terminalClientSocketsById.delete(terminalId);
      }
      this.releaseTerminalResizeOwnership(terminalId, socket, sockets);
    }

    this.terminalIdsByClientSocket.delete(socket);
    this.clearTerminalSocketSendQueue(socket);
  }

  private releaseTerminalResizeOwnership(
    terminalId: string,
    socket: HubSocket,
    sockets: Set<HubSocket> | undefined,
  ): void {
    if (this.terminalResizeOwnerById.get(terminalId) !== socket) {
      return;
    }
    let replacement: HubSocket | undefined;
    for (const candidate of sockets ?? []) {
      replacement = candidate;
    }
    if (replacement === undefined) {
      this.terminalResizeOwnerById.delete(terminalId);
    } else {
      this.terminalResizeOwnerById.set(terminalId, replacement);
    }
  }

  sendTerminalSocketMessage(
    socket: HubSocket,
    message: TerminalServerMessage,
  ): void {
    this.sendOrQueueTerminalPayload(
      socket,
      encodeTerminalServerMessage(message),
    );
  }

  hasTerminalClients(terminalId: string): boolean {
    return (this.terminalClientSocketsById.get(terminalId)?.size ?? 0) > 0;
  }

  sendTerminalClientMessage(
    terminalId: string,
    message: TerminalServerMessage,
  ): void {
    const sockets = this.terminalClientSocketsById.get(terminalId);
    if (!sockets) {
      return;
    }

    const payload = encodeTerminalServerMessage(message);
    for (const socket of [...sockets]) {
      this.sendOrQueueTerminalPayload(socket, payload);
    }
  }

  private sendOrQueueTerminalPayload(socket: HubSocket, payload: string): void {
    const existingQueue = this.terminalSocketSendQueues.get(socket);
    if (
      !existingQueue &&
      (socket.raw?.bufferedAmount ?? 0) <= TERMINAL_SOCKET_HIGH_WATER_BYTES
    ) {
      try {
        socket.send(payload, COMPRESSED_SEND);
        return;
      } catch {
        this.dropTerminalSocket(socket, "terminal-send-failed");
        return;
      }
    }

    const queue = existingQueue ?? {
      bytes: 0,
      payloads: [],
      timeout: null,
    };
    const payloadBytes = Buffer.byteLength(payload, "utf8");
    if (queue.bytes + payloadBytes > TERMINAL_SOCKET_MAX_QUEUE_BYTES) {
      this.dropTerminalSocket(socket, "terminal-backpressure");
      return;
    }
    queue.payloads.push(payload);
    queue.bytes += payloadBytes;
    this.terminalSocketSendQueues.set(socket, queue);
    this.scheduleTerminalSocketDrain(socket, queue);
  }

  private scheduleTerminalSocketDrain(
    socket: HubSocket,
    queue: TerminalSocketSendQueue,
  ): void {
    if (queue.timeout !== null) {
      return;
    }
    queue.timeout = setTimeout(() => {
      queue.timeout = null;
      this.flushTerminalSocketQueue(socket, queue);
    }, TERMINAL_SOCKET_DRAIN_POLL_MS);
  }

  private flushTerminalSocketQueue(
    socket: HubSocket,
    queue: TerminalSocketSendQueue,
  ): void {
    if (this.terminalSocketSendQueues.get(socket) !== queue) {
      return;
    }
    while (
      queue.payloads.length > 0 &&
      (socket.raw?.bufferedAmount ?? 0) <= TERMINAL_SOCKET_HIGH_WATER_BYTES
    ) {
      const payload = queue.payloads[0];
      if (payload === undefined) {
        break;
      }
      try {
        socket.send(payload, COMPRESSED_SEND);
      } catch {
        this.dropTerminalSocket(socket, "terminal-send-failed");
        return;
      }
      queue.payloads.shift();
      queue.bytes -= Buffer.byteLength(payload, "utf8");
    }
    if (queue.payloads.length === 0) {
      this.clearTerminalSocketSendQueue(socket);
      return;
    }
    this.scheduleTerminalSocketDrain(socket, queue);
  }

  private dropTerminalSocket(socket: HubSocket, reason: string): void {
    this.unregisterTerminalClientSocket(socket);
    try {
      socket.close(1013, reason);
    } catch {}
  }

  private clearTerminalSocketSendQueue(socket: HubSocket): void {
    const queue = this.terminalSocketSendQueues.get(socket);
    if (!queue) {
      return;
    }
    if (queue.timeout !== null) {
      clearTimeout(queue.timeout);
    }
    this.terminalSocketSendQueues.delete(socket);
  }

  subscribe(
    socket: HubSocket,
    target: RealtimeSubscriptionTarget,
    timelineTag?: string | null,
  ): void {
    this.registerClient(socket);
    if (!this.maySee(socket, subjectOfTarget(target))) return;
    const key = subscriptionKey(target);
    this.clientKeysBySocket.get(socket)?.set(key, target);
    if (target.kind === "thread-timeline") this.presenceListener?.();
    if (target.kind === "thread-timeline" && timelineTag !== undefined) {
      const tags = this.timelineTagsBySocket.get(socket) ?? new Map();
      tags.set(key, timelineTag);
      this.timelineTagsBySocket.set(socket, tags);
    }

    const sockets = this.clientSocketsByKey.get(key) ?? new Set<HubSocket>();
    sockets.add(socket);
    this.clientSocketsByKey.set(key, sockets);
    if (this.hiddenClients.has(socket)) {
      return;
    }
    this.watchedTargets.update([{ key, target: { ...target } }], []);
    if (target.kind === "thread-timeline" && typeof timelineTag === "string") {
      for (const listener of [...this.timelineTagListeners]) {
        listener(target, timelineTag);
      }
    }
  }

  unsubscribe(socket: HubSocket, target: RealtimeSubscriptionTarget): void {
    const key = subscriptionKey(target);
    this.clientKeysBySocket.get(socket)?.delete(key);
    if (target.kind === "thread-timeline") this.presenceListener?.();
    this.timelineTagsBySocket.get(socket)?.delete(key);

    const sockets = this.clientSocketsByKey.get(key);
    if (!sockets) {
      return;
    }
    sockets.delete(socket);
    if (sockets.size === 0) {
      this.clientSocketsByKey.delete(key);
    }
    if (!this.isWatched(key)) {
      this.watchedTargets.update([], [key]);
    }
  }

  onThreadTimelineTag(listener: ThreadTimelineTagListener): () => void {
    this.timelineTagListeners.add(listener);
    return () => {
      this.timelineTagListeners.delete(listener);
    };
  }

  listThreadTimelineSubscribers(
    target: ThreadTimelineSubscriptionTarget,
  ): ThreadTimelineSubscriber[] {
    const key = subscriptionKey(target);
    return [...(this.clientSocketsByKey.get(key) ?? [])].map((socket) => {
      const tags = this.timelineTagsBySocket.get(socket);
      if (tags === undefined || !tags.has(key)) {
        return { baseline: { kind: "legacy" }, socket };
      }
      const tag = tags.get(key) ?? null;
      return {
        baseline: tag === null ? { kind: "pending" } : { kind: "tag", tag },
        socket,
      };
    });
  }

  listThreadTimelineTags(threadId: string): Set<string> {
    const held = new Set<string>();
    for (const [socket, tags] of this.timelineTagsBySocket) {
      const targets = this.clientKeysBySocket.get(socket);
      for (const [key, tag] of tags) {
        const target = targets?.get(key);
        if (
          tag !== null &&
          target?.kind === "thread-timeline" &&
          target.threadId === threadId
        ) {
          held.add(tag);
        }
      }
    }
    return held;
  }

  sendThreadTimelineSignal(
    subscribers: readonly ThreadTimelineSubscriber[],
    signal: ThreadTimelineSignal,
  ): number {
    const key = subscriptionKey(signal.target);
    const payload = JSON.stringify(signal);
    for (const { baseline, socket } of subscribers) {
      if (baseline.kind !== "legacy") {
        this.timelineTagsBySocket.get(socket)?.set(key, signal.timeline.tag);
      }
    }
    this.notifyClientsByKeySet(
      subscribers.map(({ socket }) => socket),
      payload,
      ["thread", signal.target.threadId],
    );
    return payload.length;
  }

  recordDaemonSessionPlatform(sessionId: string, platform: HostPlatform): void {
    this.daemonSessionPlatformsBySessionId.set(sessionId, platform);
  }

  recordDaemonSessionLocalApiPort(
    sessionId: string,
    localApiPort: number | null,
  ): void {
    this.daemonSessionLocalApiPortsBySessionId.set(sessionId, localApiPort);
  }

  registerDaemon(sessionId: string, hostId: string, socket: HubSocket): void {
    this.cancelPendingDaemonDisconnect(sessionId);
    const existingSessionId = this.daemonSessionIdsByHost.get(hostId);
    if (existingSessionId && existingSessionId !== sessionId) {
      this.cancelPendingDaemonDisconnect(existingSessionId);
      this.unregisterDaemon(existingSessionId);
    }
    const connectedAt = Date.now();
    this.daemonSessions.set(sessionId, {
      connectedAt,
      heardSinceLivenessCheck: true,
      hostId,
      leaseRenewedAt: connectedAt,
      localApiPort:
        this.daemonSessionLocalApiPortsBySessionId.get(sessionId) ?? null,
      platform:
        this.daemonSessionPlatformsBySessionId.get(sessionId) ?? "unknown",
      quietLivenessChecks: 0,
      socket,
    });
    this.daemonSessionIdsByHost.set(hostId, sessionId);
    this.resolveDaemonRegistrationWaiters(hostId);
    this.notifyHost(hostId, ["host-connected"]);
  }

  unregisterDaemon(sessionId: string): void {
    const entry = this.daemonSessions.get(sessionId);
    if (!entry) {
      return;
    }
    this.daemonSessions.delete(sessionId);
    this.daemonSessionLocalApiPortsBySessionId.delete(sessionId);
    this.daemonSessionPlatformsBySessionId.delete(sessionId);
    this.rejectHostOnlineRpcWaitersForSession(sessionId);
    if (this.daemonSessionIdsByHost.get(entry.hostId) === sessionId) {
      this.daemonSessionIdsByHost.delete(entry.hostId);
    }
    const waiters = this.daemonSessionCloseWaiters.get(sessionId);
    if (waiters !== undefined) {
      this.daemonSessionCloseWaiters.delete(sessionId);
      for (const waiter of waiters) {
        clearTimeout(waiter.timeout);
        waiter.resolve(true);
      }
    }
  }

  recordDaemonActivity(sessionId: string): void {
    const entry = this.daemonSessions.get(sessionId);
    if (entry) {
      entry.heardSinceLivenessCheck = true;
    }
  }

  getDaemonSessionSocket(sessionId: string): HubSocket | null {
    return this.daemonSessions.get(sessionId)?.socket ?? null;
  }

  takeDaemonLeaseRenewal(
    sessionId: string,
    now: number,
    renewalIntervalMs: number,
  ): boolean {
    const entry = this.daemonSessions.get(sessionId);
    if (
      entry === undefined ||
      (now >= entry.leaseRenewedAt &&
        now - entry.leaseRenewedAt < renewalIntervalMs)
    ) {
      return false;
    }
    entry.leaseRenewedAt = now;
    return true;
  }

  takeSilentDaemonSessionIds(maxQuietChecks: number): string[] {
    const silentSessionIds: string[] = [];
    for (const [sessionId, entry] of this.daemonSessions) {
      if (this.pendingDaemonDisconnects.has(sessionId)) {
        continue;
      }
      if (entry.heardSinceLivenessCheck) {
        entry.heardSinceLivenessCheck = false;
        entry.quietLivenessChecks = 0;
        continue;
      }
      entry.quietLivenessChecks += 1;
      if (entry.quietLivenessChecks >= maxQuietChecks) {
        silentSessionIds.push(sessionId);
      }
    }
    return silentSessionIds;
  }

  hasDaemonForHost(hostId: string): boolean {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);
    return sessionId !== undefined && this.daemonSessions.has(sessionId);
  }

  getDaemonConnectedAtForHost(hostId: string): number | null {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);
    if (sessionId === undefined) {
      return null;
    }
    return this.daemonSessions.get(sessionId)?.connectedAt ?? null;
  }

  getDaemonSessionIdForHost(hostId: string): string | null {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);
    if (!sessionId || !this.daemonSessions.has(sessionId)) {
      return null;
    }
    return sessionId;
  }

  getDaemonPlatformForHost(hostId: string): HostPlatform | null {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);
    if (!sessionId) {
      return null;
    }
    return this.daemonSessions.get(sessionId)?.platform ?? null;
  }

  listDaemonLocalApiPorts(): number[] {
    const ports = new Set<number>();
    for (const session of this.daemonSessions.values()) {
      if (session.localApiPort !== null) {
        ports.add(session.localApiPort);
      }
    }
    return [...ports].sort((left, right) => left - right);
  }

  listConnectedHostIds(): string[] {
    return [...this.daemonSessionIdsByHost.keys()];
  }

  async waitForDaemonForHost(
    hostId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    if (this.hasDaemonForHost(hostId)) {
      return true;
    }

    return new Promise<boolean>((resolve) => {
      const waiter: DaemonRegistrationWaiter = {
        resolve,
        timeout: setTimeout(() => {
          this.deleteDaemonRegistrationWaiter(hostId, waiter);
          resolve(false);
        }, timeoutMs),
      };
      const waiters =
        this.daemonRegistrationWaiters.get(hostId) ??
        new Set<DaemonRegistrationWaiter>();
      waiters.add(waiter);
      this.daemonRegistrationWaiters.set(hostId, waiters);
    });
  }

  async waitForDaemonSessionClose(
    sessionId: string,
    timeoutMs: number,
  ): Promise<boolean> {
    if (!this.daemonSessions.has(sessionId)) {
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const waiter: DaemonSessionCloseWaiter = {
        resolve,
        timeout: setTimeout(() => {
          const waiters = this.daemonSessionCloseWaiters.get(sessionId);
          waiters?.delete(waiter);
          if (waiters?.size === 0) {
            this.daemonSessionCloseWaiters.delete(sessionId);
          }
          resolve(false);
        }, timeoutMs),
      };
      const waiters =
        this.daemonSessionCloseWaiters.get(sessionId) ??
        new Set<DaemonSessionCloseWaiter>();
      waiters.add(waiter);
      this.daemonSessionCloseWaiters.set(sessionId, waiters);
    });
  }

  requestDaemonShutdown(sessionId: string): boolean {
    const entry = this.daemonSessions.get(sessionId);
    if (entry === undefined) {
      return false;
    }
    entry.socket.send(JSON.stringify({ type: "machine.shutdown" }));
    return true;
  }

  closeDaemonSession(
    sessionId: string,
    reason: HostDaemonSessionCloseReason,
  ): void {
    const entry = this.daemonSessions.get(sessionId);
    if (entry) {
      entry.socket.send(JSON.stringify({ type: "session-close", reason }));
    }
    this.closeDaemonSessionSocket(sessionId, reason);
  }

  closeDaemonSessionSocket(
    sessionId: string,
    reason: HostDaemonSessionCloseReason,
  ): void {
    this.cancelPendingDaemonDisconnect(sessionId);
    const entry = this.daemonSessions.get(sessionId);
    if (!entry) {
      return;
    }
    entry.socket.close(1000, reason);
    this.unregisterDaemon(sessionId);
  }

  scheduleDaemonDisconnect(
    sessionId: string,
    delayMs: number,
    callback: () => void,
  ): void {
    scheduleTimer(this.pendingDaemonDisconnects, sessionId, delayMs, callback);
  }

  cancelPendingDaemonDisconnect(sessionId: string): void {
    cancelTimer(this.pendingDaemonDisconnects, sessionId);
  }

  requestHostOnlineRpc(args: {
    hostId: string;
    message: HostDaemonOnlineRpcRequestMessage;
    signal?: AbortSignal;
    timeoutMs: number;
  }): Promise<HostDaemonOnlineRpcResponseMessage> {
    const sessionId = this.daemonSessionIdsByHost.get(args.hostId);
    if (!sessionId) {
      return Promise.reject(new HostOnlineRpcUnavailableError());
    }
    const session = this.daemonSessions.get(sessionId);
    if (!session) {
      return Promise.reject(new HostOnlineRpcUnavailableError());
    }
    const signal = args.signal;
    if (signal?.aborted) {
      return Promise.reject(new HostOnlineRpcCancelledError());
    }
    const requestId = args.message.requestId;

    return new Promise<HostDaemonOnlineRpcResponseMessage>(
      (resolve, reject) => {
        const abandon = (error: Error): void => {
          this.deleteHostOnlineRpcWaiter(requestId, waiter);
          this.sendHostOnlineRpcCancel(sessionId, requestId);
          reject(error);
        };
        const onAbort = (): void => {
          abandon(new HostOnlineRpcCancelledError());
        };
        const waiter: HostOnlineRpcWaiter = {
          detachAbortListener: () => {
            signal?.removeEventListener("abort", onAbort);
          },
          reject,
          resolve,
          sessionId,
          timeout: setTimeout(() => {
            abandon(new HostOnlineRpcTimeoutError());
          }, args.timeoutMs),
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.hostOnlineRpcWaiters.set(requestId, waiter);
        try {
          session.socket.send(JSON.stringify(args.message));
        } catch (error) {
          this.deleteHostOnlineRpcWaiter(requestId, waiter);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      },
    );
  }

  recordHostOnlineRpcResponse(
    args: RecordHostOnlineRpcResponseArgs,
  ): HostOnlineRpcResponseDisposition {
    const waiter = this.hostOnlineRpcWaiters.get(args.message.requestId);
    if (!waiter) {
      return { handled: false, reason: "stale" };
    }
    if (waiter.sessionId !== args.sessionId) {
      return {
        expectedSessionId: waiter.sessionId,
        handled: false,
        reason: "session_mismatch",
      };
    }
    this.deleteHostOnlineRpcWaiter(args.message.requestId, waiter);
    waiter.resolve(args.message);
    return { handled: true };
  }

  registerThreadEventWaiter(
    threadId: string,
    timeoutMs: number,
  ): {
    promise: Promise<readonly ThreadChangeKind[] | null>;
    cancel: () => void;
  } {
    let waiter: ThreadEventWaiter;
    const promise = new Promise<readonly ThreadChangeKind[] | null>(
      (resolve) => {
        waiter = {
          resolve,
          timeout: setTimeout(() => {
            this.deleteThreadEventWaiter(threadId, waiter);
            resolve(null);
          }, timeoutMs),
        };
        const waiters =
          this.threadEventWaiters.get(threadId) ?? new Set<ThreadEventWaiter>();
        waiters.add(waiter);
        this.threadEventWaiters.set(threadId, waiters);
      },
    );
    const cancel = () => {
      this.deleteThreadEventWaiter(threadId, waiter!);
    };
    return { promise, cancel };
  }

  notifyThread(
    threadId: string,
    changes: ThreadChangeKind[],
    metadata?: ThreadChangeMetadata,
  ): void {
    if (changes.includes("events-appended")) emitPluginThreadEvents(threadId);
    if (changes.includes("read-state-changed")) emitPluginThreadRead(threadId);
    const message: ThreadChangedMessage = {
      type: "changed",
      entity: "thread",
      id: threadId,
      ...(metadata ? { metadata } : {}),
      changes,
    };
    if (isThreadDetailOnlyChange(message)) {
      this.notifyThreadDetailSubscribers(threadId, message);
    } else if (isThreadListRelevantChange(message)) {
      this.notifyClients(message);
    } else {
      this.notifyThreadEventsAppendedCoalesced(threadId, message);
    }

    const threadEventWaiters = this.threadEventWaiters.get(threadId);
    if (threadEventWaiters) {
      for (const waiter of threadEventWaiters) {
        clearTimeout(waiter.timeout);
        waiter.resolve(changes);
      }
      this.threadEventWaiters.delete(threadId);
    }
  }

  /**
   * Something about a thread that only one person sees, such as what they read.
   * Plugins and other listeners of this server aren't told.
   */
  notifyPersonOfThread(
    userId: string,
    threadId: string,
    changes: ThreadChangeKind[],
  ): void {
    this.notifyPerson(userId, {
      type: "changed",
      entity: "thread",
      id: threadId,
      changes,
    });
  }

  notifyPerson(userId: string, message: ServerChangedMessage): void {
    const payload = serializeServerMessage(message);
    if (payload === null) return;
    const sockets = new Set<HubSocket>();
    for (const key of subscriptionKeysForMessage(message))
      for (const socket of this.clientSocketsByKey.get(key) ?? [])
        if (this.belongsTo(socket, userId)) sockets.add(socket);
    this.notifyClientsByKeySet(sockets, payload, subjectOf(message));
  }

  notifyThreadOpen(
    thread: { projectId: string; threadId: string },
    request: { split: ThreadOpenSplit; file: ThreadOpenFile | null },
    userId: string,
  ): number {
    return this.broadcastToPerson(
      userId,
      JSON.stringify(
        threadOpenSignalSchema.parse({
          type: "thread-open",
          projectId: thread.projectId,
          threadId: thread.threadId,
          split: request.split,
          file: request.file,
        }),
      ),
    );
  }

  notifyThreadPaneAction(
    thread: { projectId: string; threadId: string },
    action: ThreadPaneAction,
    userId: string,
  ): number {
    return this.broadcastToPerson(
      userId,
      JSON.stringify(
        threadPaneActionSignalSchema.parse({
          type: "thread-pane-action",
          projectId: thread.projectId,
          threadId: thread.threadId,
          action,
        }),
      ),
    );
  }

  /** Without an audience, only people who may do everything get it. */
  notifyPluginSignal(
    pluginId: string,
    channel: string,
    payload: unknown,
    audience?: (viewer: ClientViewer) => boolean,
  ): number {
    return this.broadcast(
      (socket) => {
        const viewer = this.viewersBySocket.get(socket);
        return (
          viewer === undefined ||
          (audience === undefined ? !viewer.limited : audience(viewer))
        );
      },
      JSON.stringify(
        pluginSignalSchema.parse({
          type: "plugin-signal",
          pluginId,
          channel,
          payload,
        }),
      ),
    );
  }

  private broadcastToPerson(userId: string, payload: string): number {
    return this.broadcast((socket) => this.belongsTo(socket, userId), payload);
  }

  private broadcast(
    to: (socket: HubSocket) => boolean,
    payload: string,
  ): number {
    let delivered = 0;
    for (const socket of this.clientKeysBySocket.keys()) {
      if (!to(socket)) continue;
      socket.send(payload, COMPRESSED_SEND);
      delivered += 1;
    }
    return delivered;
  }

  notifyProject(projectId: string, changes: ProjectChangeKind[]): void {
    this.notifyClients({
      type: "changed",
      entity: "project",
      id: projectId,
      changes,
    });
  }

  notifyEnvironment(
    environmentId: string,
    changes: EnvironmentChangeKind[],
  ): void {
    this.notifyClients({
      type: "changed",
      entity: "environment",
      id: environmentId,
      changes,
    });
  }

  notifyHost(hostId: string, changes: HostChangeKind[]): void {
    this.notifyClients({
      type: "changed",
      entity: "host",
      id: hostId,
      changes,
    });
  }

  requestHostProtocolUpdateRetry(hostId: string): void {
    this.hostProtocolUpdateRetryRequests.add(hostId);
  }

  takeHostProtocolUpdateRetry(hostId: string): boolean {
    if (!this.hostProtocolUpdateRetryRequests.has(hostId)) {
      return false;
    }
    this.hostProtocolUpdateRetryRequests.delete(hostId);
    return true;
  }

  notifySystem(changes: SystemChangeKind[]): void {
    this.notifyClients({
      type: "changed",
      entity: "system",
      changes,
    });
  }

  private deleteThreadEventWaiter(
    threadId: string,
    waiter: ThreadEventWaiter,
  ): void {
    const waiters = this.threadEventWaiters.get(threadId);
    if (!waiters) {
      return;
    }
    clearTimeout(waiter.timeout);
    waiters.delete(waiter);
    if (waiters.size === 0) {
      this.threadEventWaiters.delete(threadId);
    }
  }

  private deleteHostOnlineRpcWaiter(
    requestId: string,
    waiter: HostOnlineRpcWaiter,
  ): void {
    clearTimeout(waiter.timeout);
    waiter.detachAbortListener();
    if (this.hostOnlineRpcWaiters.get(requestId) === waiter) {
      this.hostOnlineRpcWaiters.delete(requestId);
    }
  }

  private sendHostOnlineRpcCancel(sessionId: string, requestId: string): void {
    try {
      this.sendDaemonSessionMessage(sessionId, {
        type: "host-rpc.cancel",
        requestId,
      });
    } catch {
      return;
    }
  }

  private rejectHostOnlineRpcWaitersForSession(sessionId: string): void {
    for (const [requestId, waiter] of this.hostOnlineRpcWaiters) {
      if (waiter.sessionId !== sessionId) {
        continue;
      }
      this.deleteHostOnlineRpcWaiter(requestId, waiter);
      waiter.reject(new HostOnlineRpcConnectionLostError());
    }
  }

  private deleteDaemonRegistrationWaiter(
    hostId: string,
    waiter: DaemonRegistrationWaiter,
  ): void {
    clearTimeout(waiter.timeout);
    const waiters = this.daemonRegistrationWaiters.get(hostId);
    if (!waiters) {
      return;
    }
    waiters.delete(waiter);
    if (waiters.size === 0) {
      this.daemonRegistrationWaiters.delete(hostId);
    }
  }

  private resolveDaemonRegistrationWaiters(hostId: string): void {
    const waiters = this.daemonRegistrationWaiters.get(hostId);
    if (!waiters) {
      return;
    }
    for (const waiter of waiters) {
      clearTimeout(waiter.timeout);
      waiter.resolve(true);
    }
    this.daemonRegistrationWaiters.delete(hostId);
  }

  private notifyThreadDetailSubscribers(
    threadId: string,
    message: ThreadChangedMessage,
  ): string | null {
    const payload = serializeServerMessage(message);
    if (payload === null) {
      return null;
    }
    const detailSockets = this.clientSocketsByKey.get(
      subscriptionKey({ kind: "thread-detail", threadId }),
    );
    if (detailSockets) {
      this.notifyClientsByKeySet(detailSockets, payload, ["thread", threadId]);
    }
    this.notifyChangedMessageListeners(message);
    return payload;
  }

  private notifyThreadEventsAppendedCoalesced(
    threadId: string,
    message: ThreadChangedMessage,
  ): void {
    const payload = this.notifyThreadDetailSubscribers(threadId, message);
    if (payload === null) {
      return;
    }

    const eventTypes = message.metadata?.eventTypes ?? [];
    const pending = this.pendingThreadListEventsAppendedByThread.get(threadId);
    if (pending) {
      for (const eventType of eventTypes) {
        pending.eventTypes.add(eventType);
      }
      if (message.metadata?.timelineSequence !== undefined) {
        pending.timelineSequence = Math.max(
          pending.timelineSequence ?? 0,
          message.metadata.timelineSequence,
        );
      }
      pending.merged = true;
      return;
    }

    this.notifyThreadListOnlySockets(threadId, payload);
    const timeout = setTimeout(() => {
      this.flushPendingThreadListEventsAppended(threadId);
    }, THREAD_LIST_EVENTS_APPENDED_COALESCE_MS);
    timeout.unref?.();
    this.pendingThreadListEventsAppendedByThread.set(threadId, {
      eventTypes: new Set(eventTypes),
      timelineSequence: message.metadata?.timelineSequence,
      merged: false,
      timeout,
    });
  }

  private flushPendingThreadListEventsAppended(threadId: string): void {
    const pending = this.pendingThreadListEventsAppendedByThread.get(threadId);
    if (!pending) {
      return;
    }
    this.pendingThreadListEventsAppendedByThread.delete(threadId);
    if (!pending.merged) {
      return;
    }
    const message: ThreadChangedMessage = {
      type: "changed",
      entity: "thread",
      id: threadId,
      ...(pending.eventTypes.size > 0 || pending.timelineSequence !== undefined
        ? {
            metadata: {
              ...(pending.eventTypes.size > 0
                ? { eventTypes: [...pending.eventTypes] }
                : {}),
              ...(pending.timelineSequence !== undefined
                ? { timelineSequence: pending.timelineSequence }
                : {}),
            },
          }
        : {}),
      changes: ["events-appended"],
    };
    const payload = serializeServerMessage(message);
    if (payload === null) {
      return;
    }
    this.notifyThreadListOnlySockets(threadId, payload);
  }

  private notifyThreadListOnlySockets(threadId: string, payload: string): void {
    const listSockets = this.clientSocketsByKey.get(
      subscriptionKey({ kind: "thread-list" }),
    );
    if (!listSockets) {
      return;
    }
    const detailKey = subscriptionKey({ kind: "thread-detail", threadId });
    for (const socket of listSockets) {
      if (
        this.clientKeysBySocket.get(socket)?.has(detailKey) ||
        !this.maySee(socket, ["thread", threadId])
      ) {
        continue;
      }
      socket.send(payload, COMPRESSED_SEND);
    }
  }

  private notifyClients(message: ServerChangedMessage): void {
    if (this.clientChangeNotificationsStopped) {
      this.notifyChangedMessageListeners(message);
      return;
    }
    const sockets = new Set<HubSocket>();
    for (const key of subscriptionKeysForMessage(message)) {
      const specificSockets = this.clientSocketsByKey.get(key);
      if (!specificSockets) {
        continue;
      }
      for (const socket of specificSockets) {
        sockets.add(socket);
      }
    }

    const payload = serializeServerMessage(message);
    if (payload === null) {
      return;
    }
    this.notifyClientsByKeySet(sockets, payload, subjectOf(message));
    this.notifyChangedMessageListeners(message);
  }

  private notifyClientsByKeySet(
    sockets: Iterable<HubSocket>,
    payload: string,
    subject: Parameters<ClientViewer["sees"]> | null,
  ): void {
    for (const socket of sockets) {
      if (!this.maySee(socket, subject)) continue;
      socket.send(payload, COMPRESSED_SEND);
    }
  }

  private notifyChangedMessageListeners(message: ServerChangedMessage): void {
    for (const listener of this.changedMessageListeners) {
      listener(message);
    }
  }

  sendDaemonMessage(
    hostId: string,
    message: HostDaemonServerWsMessage,
  ): boolean {
    const sessionId = this.daemonSessionIdsByHost.get(hostId);
    if (!sessionId) {
      return false;
    }
    return this.sendDaemonSessionMessage(sessionId, message);
  }

  sendDaemonSessionMessage(
    sessionId: string,
    message: HostDaemonServerWsMessage,
  ): boolean {
    const session = this.daemonSessions.get(sessionId);
    if (!session) {
      return false;
    }
    session.socket.send(JSON.stringify(message));
    return true;
  }
}
