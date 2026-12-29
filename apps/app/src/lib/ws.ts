import ReconnectingWebSocket from "partysocket/ws";
import {
  realtimeSubscriptionTargetSchema,
  type ThreadTimelineSubscriptionTarget,
} from "@bb/domain";
import {
  ACCESS_CHANGED_CLOSE_CODE,
  changedMessageLenientSchema,
  pluginSignalLenientSchema,
  pongMessageLenientSchema,
  realtimeSubscriptionTargetKey,
  threadOpenSignalLenientSchema,
  threadPaneActionSignalLenientSchema,
  threadTimelineSignalLenientSchema,
} from "@bb/server-contract";
import type {
  ClientMessage,
  ChangedMessage,
  PluginSignal,
  RealtimeSubscriptionTarget,
  ThreadOpenFile,
  ThreadOpenSignal,
  ThreadPaneActionSignal,
  ReceivedThreadTimelineSignal,
} from "@bb/server-contract";
import { buildBrowserWebSocketUrl } from "./dev-websocket-url";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "./document-visibility";

type ChangeCallback = (message: ChangedMessage) => void;
type ThreadOpenCallback = (signal: ThreadOpenSignal) => void;
type ThreadPaneActionCallback = (signal: ThreadPaneActionSignal) => void;
type PluginSignalCallback = (signal: PluginSignal) => void;
type ThreadTimelineCallback = (signal: ReceivedThreadTimelineSignal) => void;
export type WebSocketConnectedEvent =
  | { reconnected: false }
  | {
      reconnected: true;
      disconnectedAt: number;
      /** What this person may see or do has changed. */
      accessChanged?: true;
    };
type ConnectedCallback = (event: WebSocketConnectedEvent) => void;
type ConnectionStateCallback = () => void;
type SocketLostCallback = () => void;
export interface WebSocketResumedEvent {
  releasedTargets: readonly RealtimeSubscriptionTarget[];
  wakeEpisode: number;
}
type ResumedCallback = (event: WebSocketResumedEvent) => void;
export type WebSocketConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting";

export const REALTIME_PING_INTERVAL_MS = 25_000;
export const REALTIME_PONG_TIMEOUT_MS = 5_000;
export const REALTIME_RESUME_PONG_TIMEOUT_MS = 1_500;
export const REALTIME_RESUME_HIDDEN_THRESHOLD_MS = 5_000;
export const REALTIME_MIN_RECONNECTION_DELAY_MS = 250;
export const REALTIME_RECONNECTION_DELAY_JITTER_MS = 250;

export interface WebSocketManagerBrowserEvents {
  subscribeToVisibility: (listener: () => void) => () => void;
  isDocumentVisible: () => boolean;
  subscribeToOnline: (listener: () => void) => () => void;
  subscribeToOffline: (listener: () => void) => () => void;
}

function subscribeToWindowEvent(
  type: "online" | "offline",
  listener: () => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  window.addEventListener(type, listener);
  return () => {
    window.removeEventListener(type, listener);
  };
}

function createDefaultBrowserEvents(): WebSocketManagerBrowserEvents {
  return {
    subscribeToVisibility: subscribeToDocumentVisibility,
    isDocumentVisible,
    subscribeToOnline: (listener) => subscribeToWindowEvent("online", listener),
    subscribeToOffline: (listener) =>
      subscribeToWindowEvent("offline", listener),
  };
}

type HeldThreadTimelineTagSource = (
  target: ThreadTimelineSubscriptionTarget,
) => string | null;

interface ActiveSubscription {
  count: number;
  target: RealtimeSubscriptionTarget;
}

function parseRealtimeMessage(parsed: unknown) {
  if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) {
    return null;
  }
  switch (parsed.type) {
    case "pong":
      return pongMessageLenientSchema.safeParse(parsed);
    case "thread-timeline":
      return threadTimelineSignalLenientSchema.safeParse(parsed);
    case "thread-open":
      return threadOpenSignalLenientSchema.safeParse(parsed);
    case "thread-pane-action":
      return threadPaneActionSignalLenientSchema.safeParse(parsed);
    case "plugin-signal":
      return pluginSignalLenientSchema.safeParse(parsed);
    case "changed":
      return changedMessageLenientSchema.safeParse(parsed);
    default:
      return null;
  }
}

export class WebSocketManager {
  private socket: ReconnectingWebSocket | null = null;
  private subscriptions = new Map<string, ActiveSubscription>();
  private readonly timelineTags = new Map<string, string>();
  private heldThreadTimelineTag: HeldThreadTimelineTagSource = () => null;
  private callbacks = new Set<ChangeCallback>();
  private threadOpenCallbacks = new Set<ThreadOpenCallback>();
  private threadPaneActionCallbacks = new Set<ThreadPaneActionCallback>();
  private pluginSignalCallbacks = new Set<PluginSignalCallback>();
  private threadTimelineCallbacks = new Set<ThreadTimelineCallback>();
  private pendingOpenFileByThreadId = new Map<string, ThreadOpenFile>();
  private connectedCallbacks = new Set<ConnectedCallback>();
  private connectionStateCallbacks = new Set<ConnectionStateCallback>();
  private socketLostCallbacks = new Set<SocketLostCallback>();
  private resumedCallbacks = new Set<ResumedCallback>();
  private hasConnected = false;
  private connectionState: WebSocketConnectionState = "connecting";
  private readonly browserEvents: WebSocketManagerBrowserEvents;
  private unsubscribeBrowserEvents: (() => void) | null = null;
  private lastServerActivityAt = 0;
  private disconnectedAt: number | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private pongDeadline = 0;
  private pingInFlight = false;
  private probeQueued = false;
  private hiddenAt: number | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private watchesReleased = false;
  private accessChanged = false;
  private wakeEpisodeCount = 0;
  private wakeEpisode: number | null = null;
  private readonly minReconnectionDelay =
    REALTIME_MIN_RECONNECTION_DELAY_MS +
    Math.random() * REALTIME_RECONNECTION_DELAY_JITTER_MS;

  constructor(browserEvents?: WebSocketManagerBrowserEvents) {
    this.browserEvents = browserEvents ?? createDefaultBrowserEvents();
  }

  connect(): void {
    if (this.socket) return;

    const url = buildBrowserWebSocketUrl("/ws");

    const socket = new ReconnectingWebSocket(url, undefined, {
      minReconnectionDelay: this.minReconnectionDelay,
      maxReconnectionDelay: 30000,
      reconnectionDelayGrowFactor: 2,
      connectionTimeout: 10000,
      maxRetries: Infinity,
    });
    this.socket = socket;

    socket.onopen = () => {
      const disconnectedAt = this.disconnectedAt;
      this.disconnectedAt = null;
      this.lastServerActivityAt = Date.now();
      this.pingInFlight = false;
      const reconnected = this.hasConnected;
      this.hasConnected = true;
      this.setConnectionState("connected");
      this.startPingLoop();
      if (this.watchesReleased)
        this.sendMessage({ type: "visibility", visible: false });
      const targets = this.activeSubscriptionTargets();
      if (targets.length > 0)
        this.sendMessage({
          type: "subscribe",
          targets,
          ...this.timelineTagsFor(targets),
        });
      const event: WebSocketConnectedEvent = reconnected
        ? {
            reconnected,
            disconnectedAt: disconnectedAt ?? Date.now(),
            ...(this.accessChanged && { accessChanged: true }),
          }
        : { reconnected };
      this.accessChanged = false;
      for (const callback of this.connectedCallbacks) {
        callback(event);
      }
    };

    socket.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== "string") return;
      this.noteServerActivity();
      this.handleIncomingMessage(event.data);
    };

    socket.onclose = (event) => {
      if (event?.code === ACCESS_CHANGED_CLOSE_CODE) this.accessChanged = true;
      if (this.pongTimer !== null) {
        this.replaceSocket(this.lastServerActivityAt);
        return;
      }
      this.markSocketLost(Date.now());
    };

    this.installBrowserEvents();
  }

  reconnectNow(): void {
    const socket = this.socket;
    if (!socket) {
      return;
    }
    this.replaceSocket(
      socket.readyState === WebSocket.OPEN
        ? this.lastServerActivityAt
        : Date.now(),
    );
  }

  private replaceSocket(disconnectedAt: number): void {
    const socket = this.socket;
    if (!socket) {
      return;
    }
    this.markSocketLost(disconnectedAt);
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.close();
    this.socket = null;
    this.connect();
  }

  private installBrowserEvents(): void {
    if (this.unsubscribeBrowserEvents) {
      return;
    }
    if (!this.browserEvents.isDocumentVisible()) {
      this.hiddenAt ??= Date.now();
      this.scheduleWatchRelease();
    }
    const unsubscribeVisibility = this.browserEvents.subscribeToVisibility(
      () => {
        this.handleVisibilityChange();
      },
    );
    const unsubscribeOnline = this.browserEvents.subscribeToOnline(() => {
      this.handleOnline();
    });
    const unsubscribeOffline = this.browserEvents.subscribeToOffline(() => {
      this.wakeEpisode = null;
    });
    this.unsubscribeBrowserEvents = () => {
      unsubscribeVisibility();
      unsubscribeOnline();
      unsubscribeOffline();
    };
  }

  private handleVisibilityChange(): void {
    if (!this.browserEvents.isDocumentVisible()) {
      this.hiddenAt ??= Date.now();
      this.wakeEpisode = null;
      this.stopPingLoop();
      this.scheduleWatchRelease();
      return;
    }
    const hiddenAt = this.hiddenAt;
    this.hiddenAt = null;
    const releasedTargets = this.resumeWatching();
    if (
      hiddenAt !== null &&
      Date.now() - hiddenAt >= REALTIME_RESUME_HIDDEN_THRESHOLD_MS
    ) {
      this.notifyResumed(releasedTargets);
    }
    this.probeOrReconnect();
    this.startPingLoop();
  }

  private handleOnline(): void {
    if (!this.browserEvents.isDocumentVisible()) {
      return;
    }
    this.notifyResumed([]);
    this.probeOrReconnect();
  }

  private scheduleWatchRelease(): void {
    if (this.releaseTimer !== null || this.watchesReleased) {
      return;
    }
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      if (this.browserEvents.isDocumentVisible()) {
        return;
      }
      this.watchesReleased = true;
      this.sendMessage({ type: "visibility", visible: false });
    }, REALTIME_RESUME_HIDDEN_THRESHOLD_MS);
  }

  private resumeWatching(): RealtimeSubscriptionTarget[] {
    if (this.releaseTimer !== null) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    if (!this.watchesReleased) {
      return [];
    }
    this.watchesReleased = false;
    this.sendMessage({ type: "visibility", visible: true });
    return this.activeSubscriptionTargets();
  }

  private activeSubscriptionTargets(): RealtimeSubscriptionTarget[] {
    return [...this.subscriptions.values()]
      .filter((subscription) => subscription.count > 0)
      .map((subscription) => subscription.target);
  }

  private notifyResumed(
    releasedTargets: readonly RealtimeSubscriptionTarget[],
  ): void {
    if (!this.socket) {
      return;
    }
    if (this.wakeEpisode === null) {
      this.wakeEpisodeCount += 1;
      this.wakeEpisode = this.wakeEpisodeCount;
    }
    const event: WebSocketResumedEvent = {
      releasedTargets,
      wakeEpisode: this.wakeEpisode,
    };
    for (const callback of this.resumedCallbacks) {
      callback(event);
    }
  }

  private probeOrReconnect(): void {
    if (!this.socket || !this.browserEvents.isDocumentVisible()) {
      return;
    }
    switch (this.socket.readyState) {
      case WebSocket.OPEN:
        this.sendPing({
          ignoreRecentActivity: true,
          timeoutMs: REALTIME_RESUME_PONG_TIMEOUT_MS,
        });
        return;
      case WebSocket.CONNECTING:
        return;
      default:
        this.reconnectNow();
    }
  }

  private startPingLoop(): void {
    if (this.pingTimer !== null || !this.browserEvents.isDocumentVisible()) {
      return;
    }
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return;
    }
    this.pingTimer = setInterval(() => {
      this.sendPing({
        ignoreRecentActivity: false,
        timeoutMs: REALTIME_PONG_TIMEOUT_MS,
      });
    }, REALTIME_PING_INTERVAL_MS);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.clearPongTimer();
  }

  private sendPing({
    ignoreRecentActivity,
    timeoutMs,
  }: {
    ignoreRecentActivity: boolean;
    timeoutMs: number;
  }): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      return;
    }
    const now = Date.now();
    if (
      !ignoreRecentActivity &&
      now - this.lastServerActivityAt < REALTIME_PONG_TIMEOUT_MS
    ) {
      return;
    }
    const deadline = now + timeoutMs;
    if (this.pongTimer === null) {
      if (this.pingInFlight) {
        this.probeQueued = true;
      } else {
        this.sendProbe();
      }
    } else if (this.pongDeadline <= deadline) {
      return;
    } else {
      clearTimeout(this.pongTimer);
    }
    this.pongDeadline = deadline;
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      this.reconnectNow();
    }, timeoutMs);
  }

  private sendProbe(): void {
    this.sendMessage({ type: "ping" });
    this.pingInFlight = true;
  }

  private clearPongTimer(): void {
    this.probeQueued = false;
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private noteServerActivity(): void {
    this.lastServerActivityAt = Date.now();
  }

  private markSocketLost(at: number): void {
    this.stopPingLoop();
    if (this.hasConnected && this.disconnectedAt === null) {
      this.disconnectedAt = at;
    }
    this.setConnectionState(this.hasConnected ? "reconnecting" : "connecting");
    for (const callback of this.socketLostCallbacks) {
      callback();
    }
  }

  handleIncomingMessage(data: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }

    const result = parseRealtimeMessage(parsed);
    if (result === null) {
      console.error("Ignored invalid realtime message", parsed);
      return;
    }
    if (!result.success) {
      console.error("Ignored invalid realtime message", result.error);
      return;
    }
    const message = result.data;
    switch (message.type) {
      case "pong":
        this.pingInFlight = false;
        if (this.probeQueued) {
          this.probeQueued = false;
          this.sendProbe();
          return;
        }
        this.clearPongTimer();
        return;
      case "thread-timeline": {
        const { target, timeline } = message;
        const key = realtimeSubscriptionTargetKey(target);
        if (timeline !== null && this.subscriptions.has(key)) {
          this.timelineTags.set(key, timeline.tag);
        }
        for (const cb of this.threadTimelineCallbacks) {
          cb(message);
        }
        return;
      }
      case "thread-open":
        if (message.file !== null) {
          this.pendingOpenFileByThreadId.set(message.threadId, message.file);
        }
        for (const cb of this.threadOpenCallbacks) {
          cb(message);
        }
        return;
      case "thread-pane-action":
        for (const cb of this.threadPaneActionCallbacks) {
          cb(message);
        }
        return;
      case "plugin-signal":
        for (const cb of this.pluginSignalCallbacks) {
          cb(message);
        }
        return;
      case "changed":
        for (const cb of this.callbacks) {
          cb(message);
        }
    }
  }

  disconnect(): void {
    this.stopPingLoop();
    if (this.hasConnected && this.disconnectedAt === null) {
      this.disconnectedAt = Date.now();
    }
    if (this.unsubscribeBrowserEvents) {
      this.unsubscribeBrowserEvents();
      this.unsubscribeBrowserEvents = null;
    }
    this.hiddenAt = null;
    this.wakeEpisode = null;
    if (this.releaseTimer !== null) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    this.watchesReleased = false;
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
    this.setConnectionState("connecting");
  }

  subscribe(target: RealtimeSubscriptionTarget): void {
    const key = realtimeSubscriptionTargetKey(target);
    const existing = this.subscriptions.get(key);
    if (existing) {
      existing.count += 1;
      return;
    }
    if (!realtimeSubscriptionTargetSchema.safeParse(target).success) {
      console.error(
        "Skipped invalid realtime subscription target",
        target.kind,
      );
      return;
    }

    this.subscriptions.set(key, { count: 1, target });
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.sendMessage({
        type: "subscribe",
        target,
        ...this.timelineTagsFor([target]),
      });
    }
  }

  syncThreadTimelineTag(
    target: ThreadTimelineSubscriptionTarget,
    tag: string,
  ): void {
    const key = realtimeSubscriptionTargetKey(target);
    if (this.timelineTags.get(key) === tag) {
      return;
    }
    this.timelineTags.set(key, tag);
    const subscription = this.subscriptions.get(key);
    if (
      subscription !== undefined &&
      subscription.count > 0 &&
      this.socket?.readyState === WebSocket.OPEN
    ) {
      this.sendMessage({
        type: "subscribe",
        target,
        timelineTags: { [key]: tag },
      });
    }
  }

  setHeldThreadTimelineTagSource(
    source: HeldThreadTimelineTagSource,
  ): () => void {
    this.heldThreadTimelineTag = source;
    return () => {
      if (this.heldThreadTimelineTag === source) {
        this.heldThreadTimelineTag = () => null;
      }
    };
  }

  private timelineTagsFor(targets: readonly RealtimeSubscriptionTarget[]): {
    timelineTags?: Record<string, string | null>;
  } {
    const timelineTargets = targets.filter(
      (target): target is ThreadTimelineSubscriptionTarget =>
        target.kind === "thread-timeline",
    );
    if (timelineTargets.length === 0) {
      return {};
    }
    return {
      timelineTags: Object.fromEntries(
        timelineTargets.map((target) => {
          const key = realtimeSubscriptionTargetKey(target);
          const tag =
            this.heldThreadTimelineTag(target) ??
            this.timelineTags.get(key) ??
            null;
          if (tag !== null) {
            this.timelineTags.set(key, tag);
          }
          return [key, tag];
        }),
      ),
    };
  }

  unsubscribe(target: RealtimeSubscriptionTarget): void {
    const key = realtimeSubscriptionTargetKey(target);
    const existing = this.subscriptions.get(key);
    if (!existing || existing.count === 0) {
      return;
    }
    existing.count -= 1;
    if (existing.count > 0) {
      return;
    }
    queueMicrotask(() => {
      if (this.subscriptions.get(key) !== existing || existing.count > 0) {
        return;
      }
      this.subscriptions.delete(key);
      this.timelineTags.delete(key);
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.sendMessage({ type: "unsubscribe", target });
      }
    });
  }

  onChanged(callback: ChangeCallback): () => void {
    this.callbacks.add(callback);
    return () => {
      this.callbacks.delete(callback);
    };
  }

  onThreadTimeline(callback: ThreadTimelineCallback): () => void {
    this.threadTimelineCallbacks.add(callback);
    return () => {
      this.threadTimelineCallbacks.delete(callback);
    };
  }

  onThreadOpen(callback: ThreadOpenCallback): () => void {
    this.threadOpenCallbacks.add(callback);
    return () => {
      this.threadOpenCallbacks.delete(callback);
    };
  }

  onThreadPaneAction(callback: ThreadPaneActionCallback): () => void {
    this.threadPaneActionCallbacks.add(callback);
    return () => {
      this.threadPaneActionCallbacks.delete(callback);
    };
  }

  onPluginSignal(callback: PluginSignalCallback): () => void {
    this.pluginSignalCallbacks.add(callback);
    return () => {
      this.pluginSignalCallbacks.delete(callback);
    };
  }

  consumePendingOpenFile(threadId: string): ThreadOpenFile | null {
    const pending = this.pendingOpenFileByThreadId.get(threadId);
    if (!pending) {
      return null;
    }
    this.pendingOpenFileByThreadId.delete(threadId);
    return pending;
  }

  onConnected(callback: ConnectedCallback): () => void {
    this.connectedCallbacks.add(callback);
    return () => {
      this.connectedCallbacks.delete(callback);
    };
  }

  onResumed(callback: ResumedCallback): () => void {
    this.resumedCallbacks.add(callback);
    return () => {
      this.resumedCallbacks.delete(callback);
    };
  }

  onConnectionStateChange(callback: ConnectionStateCallback): () => void {
    this.connectionStateCallbacks.add(callback);
    return () => {
      this.connectionStateCallbacks.delete(callback);
    };
  }

  onSocketLost(callback: SocketLostCallback): () => void {
    this.socketLostCallbacks.add(callback);
    return () => {
      this.socketLostCallbacks.delete(callback);
    };
  }

  getConnectionState(): WebSocketConnectionState {
    return this.connectionState;
  }

  private sendMessage(msg: ClientMessage): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(msg));
    }
  }

  private setConnectionState(nextState: WebSocketConnectionState): void {
    if (this.connectionState === nextState) {
      return;
    }
    this.connectionState = nextState;
    for (const callback of this.connectionStateCallbacks) {
      callback();
    }
  }
}

function createOrReuse(): WebSocketManager {
  if (import.meta.hot?.data) {
    const existing = import.meta.hot.data.wsManager as
      | WebSocketManager
      | undefined;
    if (existing) return existing;
    const instance = new WebSocketManager();
    import.meta.hot.data.wsManager = instance;
    return instance;
  }
  return new WebSocketManager();
}

export const wsManager = createOrReuse();
