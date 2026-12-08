import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientMessageSchema, type ClientMessage } from "@bb/domain";
import type { RealtimeSubscriptionTarget } from "@bb/server-contract";

const fakeSocketState = vi.hoisted(() => {
  type CloseHandler = () => void;
  type MessageHandler = (event: MessageEvent) => void;
  type OpenHandler = () => void;
  interface ReconnectOptions {
    minReconnectionDelay?: number;
    reconnectionDelayGrowFactor?: number;
  }

  class FakeReconnectingWebSocket {
    onclose: CloseHandler | null = null;
    onmessage: MessageHandler | null = null;
    onopen: OpenHandler | null = null;
    readyState = 1;
    readonly sentMessages: string[] = [];
    readonly options: ReconnectOptions | undefined;

    constructor(
      _url: string,
      _protocols?: unknown,
      options?: ReconnectOptions,
    ) {
      this.options = options;
      instances.push(this);
    }

    close(): void {
      this.readyState = 3;
      this.onclose?.();
    }

    open(): void {
      this.readyState = 1;
      this.onopen?.();
    }

    send(data: string): void {
      this.sentMessages.push(data);
    }
  }

  const instances: FakeReconnectingWebSocket[] = [];

  return {
    FakeReconnectingWebSocket,
    instances,
  };
});

vi.mock("partysocket/ws", () => ({
  default: fakeSocketState.FakeReconnectingWebSocket,
}));

vi.mock("./dev-websocket-url", () => ({
  buildBrowserWebSocketUrl: () => "ws://bb.test/ws",
}));

import {
  REALTIME_PING_INTERVAL_MS,
  REALTIME_PONG_TIMEOUT_MS,
  REALTIME_RESUME_HIDDEN_THRESHOLD_MS,
  REALTIME_RESUME_PONG_TIMEOUT_MS,
  WebSocketManager,
  type WebSocketConnectedEvent,
  type WebSocketManagerBrowserEvents,
  type WebSocketResumedEvent,
} from "./ws";

const THREAD_TARGET = {
  kind: "thread-detail",
  threadId: "thr_1",
} satisfies RealtimeSubscriptionTarget;
const PROJECT_TARGET = {
  kind: "project-list",
} satisfies RealtimeSubscriptionTarget;

interface ConnectedManager {
  manager: WebSocketManager;
  socket: FakeSocket;
}

interface FakeSocket {
  readonly sentMessages: string[];
  close: () => void;
  open: () => void;
}

function installOpenWebSocketConstructor(): void {
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: {
      CONNECTING: 0,
      OPEN: 1,
      CLOSING: 2,
      CLOSED: 3,
    },
  });
}

function readClientMessages(socket: FakeSocket): readonly ClientMessage[] {
  return socket.sentMessages.map((message) =>
    clientMessageSchema.parse(JSON.parse(message)),
  );
}

function getOnlySocket(): FakeSocket {
  const socket = fakeSocketState.instances[0];
  if (!socket) {
    throw new Error("Expected websocket to be created");
  }
  return socket;
}

function createConnectedManager(): ConnectedManager {
  const manager = new WebSocketManager();
  manager.connect();
  const socket = getOnlySocket();
  socket.open();
  return { manager, socket };
}

describe("WebSocketManager subscriptions", () => {
  it("never sends a target the server would reject", () => {
    const { manager, socket } = createConnectedManager();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const oversized = {
      kind: "plugin-read",
      pluginId: "usage",
      method: "getUsage",
      read: { input: "x".repeat(17_000) },
    } satisfies RealtimeSubscriptionTarget;
    try {
      manager.subscribe(oversized);
      manager.subscribe(THREAD_TARGET);
      manager.unsubscribe(oversized);
      socket.close();
      socket.open();

      expect(readClientMessages(socket)).toEqual([
        { type: "subscribe", target: THREAD_TARGET },
        { type: "subscribe", targets: [THREAD_TARGET] },
      ]);
      expect(errors).toHaveBeenCalledTimes(1);
    } finally {
      errors.mockRestore();
    }
  });

  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    fakeSocketState.instances.length = 0;
    installOpenWebSocketConstructor();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      value: originalWebSocket,
    });
  });

  it("ref-counts duplicate subscriptions and unsubscribes only after the final cleanup", async () => {
    const { manager, socket } = createConnectedManager();

    manager.subscribe(THREAD_TARGET);
    manager.subscribe(THREAD_TARGET);

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        target: THREAD_TARGET,
      },
    ]);

    manager.unsubscribe(THREAD_TARGET);

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        target: THREAD_TARGET,
      },
    ]);

    manager.unsubscribe(THREAD_TARGET);
    await Promise.resolve();

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        target: THREAD_TARGET,
      },
      {
        type: "unsubscribe",
        target: THREAD_TARGET,
      },
    ]);
  });

  it("keeps a subscription that a remount releases and retakes in the same task", async () => {
    const { manager, socket } = createConnectedManager();

    manager.subscribe(THREAD_TARGET);
    manager.unsubscribe(THREAD_TARGET);
    manager.subscribe(THREAD_TARGET);
    await Promise.resolve();
    manager.unsubscribe(THREAD_TARGET);
    manager.unsubscribe(THREAD_TARGET);
    await Promise.resolve();

    expect(readClientMessages(socket)).toEqual([
      { type: "subscribe", target: THREAD_TARGET },
      { type: "unsubscribe", target: THREAD_TARGET },
    ]);
  });

  it("resends active subscriptions when the websocket reconnects", () => {
    const { manager, socket } = createConnectedManager();

    manager.subscribe(THREAD_TARGET);
    manager.subscribe(PROJECT_TARGET);
    socket.sentMessages.length = 0;

    socket.close();
    socket.open();

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        targets: [THREAD_TARGET, PROJECT_TARGET],
      },
    ]);
  });
});

describe("WebSocketManager thread timeline tags", () => {
  const timelineTarget = {
    kind: "thread-timeline",
    threadId: "thr_1",
    segmentLimit: null,
    deferContent: true,
  } as const;
  const timelineKey = "thread-timeline:thr_1:default:deferred";

  beforeEach(() => {
    installOpenWebSocketConstructor();
    fakeSocketState.instances.length = 0;
  });

  function timelineSignal(tag: string): string {
    return JSON.stringify({
      type: "thread-timeline",
      target: timelineTarget,
      afterSequence: null,
      timeline: {
        maxSeq: 2,
        tag,
        delta: { afterTag: "older", upsertRows: [], fields: {} },
      },
    });
  }

  it("subscribes without a tag, then sends the tag its GET returned", () => {
    const { manager, socket } = createConnectedManager();
    manager.subscribe(timelineTarget);
    manager.syncThreadTimelineTag(timelineTarget, "fetched");
    manager.syncThreadTimelineTag(timelineTarget, "fetched");

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        target: timelineTarget,
        timelineTags: { [timelineKey]: null },
      },
      {
        type: "subscribe",
        target: timelineTarget,
        timelineTags: { [timelineKey]: "fetched" },
      },
    ]);
  });

  it("treats a pushed tag as known and resends the held tag on reconnect", () => {
    const { manager, socket } = createConnectedManager();
    manager.subscribe(timelineTarget);
    manager.handleIncomingMessage(timelineSignal("pushed"));
    manager.syncThreadTimelineTag(timelineTarget, "pushed");
    socket.sentMessages.length = 0;

    socket.close();
    socket.open();

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        targets: [timelineTarget],
        timelineTags: { [timelineKey]: "pushed" },
      },
    ]);
  });

  it("forgets the tag once the last subscriber leaves", async () => {
    const { manager, socket } = createConnectedManager();
    manager.subscribe(timelineTarget);
    manager.syncThreadTimelineTag(timelineTarget, "fetched");
    manager.unsubscribe(timelineTarget);
    await Promise.resolve();
    socket.sentMessages.length = 0;

    manager.subscribe(timelineTarget);

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        target: timelineTarget,
        timelineTags: { [timelineKey]: null },
      },
    ]);
  });

  it("does not keep the tag of a push that lands after the last subscriber left", async () => {
    const { manager, socket } = createConnectedManager();
    manager.subscribe(timelineTarget);
    manager.unsubscribe(timelineTarget);
    await Promise.resolve();
    manager.handleIncomingMessage(timelineSignal("in-flight"));
    socket.sentMessages.length = 0;

    manager.subscribe(timelineTarget);

    expect(readClientMessages(socket)).toEqual([
      {
        type: "subscribe",
        target: timelineTarget,
        timelineTags: { [timelineKey]: null },
      },
    ]);
  });
});

describe("WebSocketManager thread-open signals", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    fakeSocketState.instances.length = 0;
    installOpenWebSocketConstructor();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      value: originalWebSocket,
    });
  });

  function dispatchRaw(payload: unknown): void {
    const instance = fakeSocketState.instances[0];
    if (!instance) {
      throw new Error("Expected websocket instance");
    }
    instance.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  it("notifies layout listeners and buffers an included file once", () => {
    const { manager } = createConnectedManager();
    const threadOpen = vi.fn();
    const changed = vi.fn();
    manager.onThreadOpen(threadOpen);
    manager.onChanged(changed);

    const signal = {
      type: "thread-open",
      projectId: "proj_1",
      threadId: "thr_1",
      split: "right",
      file: {
        source: "workspace",
        path: "src/index.ts",
        lineNumber: 7,
      },
    };
    dispatchRaw(signal);

    expect(threadOpen).toHaveBeenCalledWith(signal);
    expect(changed).not.toHaveBeenCalled();
    expect(manager.consumePendingOpenFile("thr_1")).toEqual(signal.file);
    expect(manager.consumePendingOpenFile("thr_1")).toBeNull();
  });

  it("still routes changed messages to onChanged", () => {
    const { manager } = createConnectedManager();
    const changed = vi.fn();
    const threadOpen = vi.fn();
    const pluginSignals = vi.fn();
    manager.onChanged(changed);
    manager.onThreadOpen(threadOpen);
    manager.onPluginSignal(pluginSignals);

    dispatchRaw({
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
    });

    expect(changed).toHaveBeenCalledTimes(1);
    expect(threadOpen).not.toHaveBeenCalled();
    expect(pluginSignals).not.toHaveBeenCalled();
  });

  it("routes typed thread-pane actions separately", () => {
    const { manager } = createConnectedManager();
    const paneAction = vi.fn();
    const threadOpen = vi.fn();
    manager.onThreadPaneAction(paneAction);
    manager.onThreadOpen(threadOpen);

    const signal = {
      type: "thread-pane-action",
      projectId: "proj_1",
      threadId: "thr_1",
      action: "spotlight",
    } as const;
    dispatchRaw(signal);

    expect(paneAction).toHaveBeenCalledWith(signal);
    expect(threadOpen).not.toHaveBeenCalled();
  });
});

interface FakeBrowserEvents extends WebSocketManagerBrowserEvents {
  setVisible: (visible: boolean, options?: { notify: boolean }) => void;
  goOnline: () => void;
  goOffline: () => void;
}

function createListenerSet() {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify: () => {
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

function createFakeBrowserEvents(initiallyVisible = true): FakeBrowserEvents {
  let visible = initiallyVisible;
  const visibility = createListenerSet();
  const online = createListenerSet();
  const offline = createListenerSet();
  return {
    isDocumentVisible: () => visible,
    subscribeToVisibility: visibility.subscribe,
    subscribeToOnline: online.subscribe,
    subscribeToOffline: offline.subscribe,
    setVisible: (nextVisible, { notify } = { notify: true }) => {
      visible = nextVisible;
      if (notify) {
        visibility.notify();
      }
    },
    goOnline: online.notify,
    goOffline: offline.notify,
  };
}

function getSocketAt(index: number): FakeSocket & {
  onmessage: ((event: MessageEvent) => void) | null;
  readyState: number;
} {
  const socket = fakeSocketState.instances[index];
  if (!socket) {
    throw new Error(`Expected websocket instance #${index}`);
  }
  return socket;
}

function receive(
  socket: { onmessage: ((event: MessageEvent) => void) | null },
  payload: unknown,
): void {
  socket.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
}

function pingCount(socket: FakeSocket): number {
  return readClientMessages(socket).filter((message) => message.type === "ping")
    .length;
}

describe("WebSocketManager liveness", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    fakeSocketState.instances.length = 0;
    installOpenWebSocketConstructor();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      value: originalWebSocket,
    });
  });

  function createLiveManager(browserEvents = createFakeBrowserEvents()) {
    const manager = new WebSocketManager(browserEvents);
    const connectedEvents: WebSocketConnectedEvent[] = [];
    manager.onConnected((event) => connectedEvents.push(event));
    manager.connect();
    const socket = getSocketAt(0);
    socket.open();
    return { browserEvents, connectedEvents, manager, socket };
  }

  it("pings an idle visible socket on the interval and reconnects when no frame answers", () => {
    const { connectedEvents, socket } = createLiveManager();
    const openedAt = Date.now();

    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS);
    expect(pingCount(socket)).toBe(1);
    receive(socket, { type: "pong" });
    vi.advanceTimersByTime(REALTIME_PONG_TIMEOUT_MS);
    expect(fakeSocketState.instances).toHaveLength(1);

    vi.advanceTimersByTime(
      REALTIME_PING_INTERVAL_MS - REALTIME_PONG_TIMEOUT_MS,
    );
    expect(pingCount(socket)).toBe(2);
    const lastActivityAt = openedAt + REALTIME_PING_INTERVAL_MS;
    vi.advanceTimersByTime(REALTIME_PONG_TIMEOUT_MS);

    expect(fakeSocketState.instances).toHaveLength(2);
    expect(socket.readyState).toBe(3);
    const replacement = getSocketAt(1);
    replacement.open();
    expect(connectedEvents).toEqual([
      { reconnected: false },
      { reconnected: true, disconnectedAt: lastActivityAt },
    ]);
  });

  it("treats any inbound frame as liveness and skips pings while frames flow", () => {
    const { socket } = createLiveManager();

    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS - 1000);
    receive(socket, {
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(1000);
    expect(pingCount(socket)).toBe(0);

    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS);
    expect(pingCount(socket)).toBe(1);
    receive(socket, { type: "pong" });
    vi.advanceTimersByTime(REALTIME_PONG_TIMEOUT_MS);
    expect(fakeSocketState.instances).toHaveLength(1);
  });

  it("does not ping while hidden and probes once on becoming visible", () => {
    const { browserEvents, socket } = createLiveManager();

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS * 4);
    expect(pingCount(socket)).toBe(0);

    browserEvents.setVisible(true);
    expect(pingCount(socket)).toBe(1);
    receive(socket, { type: "pong" });
    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS);
    expect(pingCount(socket)).toBe(2);
  });

  it("probes on becoming visible even when buffered frames land on resume", () => {
    const { browserEvents, socket } = createLiveManager();

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS * 4);
    receive(socket, {
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
    });
    browserEvents.setVisible(true);

    expect(pingCount(socket)).toBe(1);
    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS);
    expect(fakeSocketState.instances).toHaveLength(2);
  });

  it("replaces the socket when a stale frame arrives instead of a pong", () => {
    const { browserEvents, socket } = createLiveManager();

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS * 4);
    browserEvents.setVisible(true);
    expect(pingCount(socket)).toBe(1);

    receive(socket, {
      type: "changed",
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
    });
    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS);

    expect(fakeSocketState.instances).toHaveLength(2);
  });

  it("reconnects a silent socket 1.5 s after a resume probe, not after 5 s", () => {
    const { browserEvents, socket } = createLiveManager();

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS * 4);
    browserEvents.setVisible(true);
    expect(pingCount(socket)).toBe(1);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS - 100);
    expect(fakeSocketState.instances).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(fakeSocketState.instances).toHaveLength(2);
  });

  it("shortens an outstanding interval probe's deadline on resume instead of sending a second ping", () => {
    const { browserEvents, socket } = createLiveManager();

    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS);
    expect(pingCount(socket)).toBe(1);
    browserEvents.goOnline();
    expect(pingCount(socket)).toBe(1);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS);
    expect(fakeSocketState.instances).toHaveLength(2);
  });

  it("keeps the resume probe as the only outstanding ping when the interval fires", () => {
    const { browserEvents, socket } = createLiveManager();

    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS - 100);
    browserEvents.goOnline();
    vi.advanceTimersByTime(100);
    expect(pingCount(socket)).toBe(1);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS - 101);
    expect(fakeSocketState.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(fakeSocketState.instances).toHaveLength(2);
  });

  function hideAfterAnIntervalPing() {
    const live = createLiveManager();
    let pongs = 0;
    const unanswered = () => pingCount(live.socket) - pongs;
    const pong = () => {
      pongs += 1;
      receive(live.socket, { type: "pong" });
    };
    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS);
    expect(pingCount(live.socket)).toBe(1);
    expect(unanswered()).toBe(1);
    live.browserEvents.setVisible(false);
    vi.advanceTimersByTime(60_000);
    return { ...live, pong, unanswered };
  }

  it("waits for the pong to a ping sent before the page hid, then sends the wake probe inside the wake deadline", () => {
    const { browserEvents, pong, socket, unanswered } =
      hideAfterAnIntervalPing();

    browserEvents.setVisible(true);
    expect(pingCount(socket)).toBe(1);
    expect(unanswered()).toBe(1);

    vi.advanceTimersByTime(500);
    expect(unanswered()).toBe(1);
    pong();
    expect(pingCount(socket)).toBe(2);
    expect(unanswered()).toBe(1);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS - 501);
    expect(unanswered()).toBe(1);
    expect(fakeSocketState.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(fakeSocketState.instances).toHaveLength(2);
    expect(socket.readyState).toBe(3);
  });

  it("reconnects 1.5 s after a wake when the ping sent before the page hid is never answered", () => {
    const { browserEvents, socket, unanswered } = hideAfterAnIntervalPing();

    browserEvents.setVisible(true);
    browserEvents.goOnline();
    expect(pingCount(socket)).toBe(1);
    expect(unanswered()).toBe(1);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS - 1);
    expect(pingCount(socket)).toBe(1);
    expect(fakeSocketState.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(fakeSocketState.instances).toHaveLength(2);
    expect(socket.readyState).toBe(3);
  });

  it("keeps a socket after a wake once the pong to the pre-hide ping and the wake probe's own pong both arrive", () => {
    const { browserEvents, pong, socket, unanswered } =
      hideAfterAnIntervalPing();

    browserEvents.setVisible(true);
    pong();
    expect(unanswered()).toBe(1);
    pong();
    expect(unanswered()).toBe(0);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS);
    expect(fakeSocketState.instances).toHaveLength(1);
    vi.advanceTimersByTime(REALTIME_PING_INTERVAL_MS);
    expect(pingCount(socket)).toBe(3);
    expect(unanswered()).toBe(1);
  });

  it("sends the wake probe at once when the pre-hide ping was answered while the page was hidden", () => {
    const { browserEvents, pong, socket, unanswered } =
      hideAfterAnIntervalPing();
    pong();
    expect(unanswered()).toBe(0);

    browserEvents.setVisible(true);
    expect(pingCount(socket)).toBe(2);
    expect(unanswered()).toBe(1);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS);
    expect(fakeSocketState.instances).toHaveLength(2);
  });

  it("drops a wake probe still waiting behind the pre-hide ping when the page hides again", () => {
    const { browserEvents, pong, socket, unanswered } =
      hideAfterAnIntervalPing();
    browserEvents.setVisible(true);
    browserEvents.setVisible(false);

    pong();
    expect(pingCount(socket)).toBe(1);
    expect(unanswered()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(fakeSocketState.instances).toHaveLength(1);
  });

  it("sends one probe per socket generation across a wake burst of visibilitychange, focus, pageshow and online", () => {
    const { browserEvents, socket } = createLiveManager();

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(60_000);
    browserEvents.setVisible(true);
    browserEvents.setVisible(true);
    browserEvents.setVisible(true);
    vi.advanceTimersByTime(50);
    browserEvents.goOnline();
    expect(pingCount(socket)).toBe(1);

    vi.advanceTimersByTime(REALTIME_RESUME_PONG_TIMEOUT_MS - 51);
    expect(fakeSocketState.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(fakeSocketState.instances).toHaveLength(2);

    const replacement = getSocketAt(1);
    replacement.open();
    browserEvents.goOnline();
    browserEvents.setVisible(true);
    expect(pingCount(replacement)).toBe(1);
    receive(replacement, { type: "pong" });
    browserEvents.goOnline();
    expect(pingCount(replacement)).toBe(2);
    expect(pingCount(socket)).toBe(1);
  });

  it("coalesces a wake episode's later signals onto its first catch-up, and starts a fresh one after an offline or the next hide", () => {
    const { browserEvents, manager } = createLiveManager();
    const resumed: WebSocketResumedEvent[] = [];
    manager.onResumed((event) => resumed.push(event));
    manager.subscribe(THREAD_TARGET);

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS + 1_000);
    browserEvents.setVisible(true);
    vi.advanceTimersByTime(900);
    browserEvents.goOnline();
    browserEvents.setVisible(true);
    expect(resumed).toEqual([
      { releasedTargets: [THREAD_TARGET], wakeEpisode: 1 },
      { releasedTargets: [], wakeEpisode: 1 },
    ]);

    vi.advanceTimersByTime(10_000);
    browserEvents.goOffline();
    vi.advanceTimersByTime(2_000);
    browserEvents.goOnline();
    browserEvents.goOnline();
    expect(resumed.slice(2)).toEqual([
      { releasedTargets: [], wakeEpisode: 2 },
      { releasedTargets: [], wakeEpisode: 2 },
    ]);

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS + 1_000);
    browserEvents.setVisible(true);
    expect(resumed.slice(4)).toEqual([
      { releasedTargets: [THREAD_TARGET], wakeEpisode: 3 },
    ]);
  });

  it("unions targets released by a visible signal that lands after an online in the same wake", () => {
    const { browserEvents, manager } = createLiveManager();
    const resumed: WebSocketResumedEvent[] = [];
    manager.onResumed((event) => resumed.push(event));
    manager.subscribe(THREAD_TARGET);

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS + 1_000);
    browserEvents.setVisible(true, { notify: false });
    browserEvents.goOnline();
    vi.advanceTimersByTime(20);
    browserEvents.setVisible(true);

    expect(resumed).toEqual([
      { releasedTargets: [], wakeEpisode: 1 },
      { releasedTargets: [THREAD_TARGET], wakeEpisode: 1 },
    ]);
  });

  it("fires onResumed once after a long hide, never after a short hide, and on online", () => {
    const { browserEvents, manager } = createLiveManager();
    const onResumed = vi.fn();
    manager.onResumed(onResumed);

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS - 3_000);
    browserEvents.setVisible(true);
    expect(onResumed).not.toHaveBeenCalled();

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS + 1_000);
    browserEvents.setVisible(true);
    browserEvents.setVisible(true);
    expect(onResumed).toHaveBeenCalledTimes(1);

    browserEvents.goOnline();
    expect(onResumed).toHaveBeenCalledTimes(2);
  });

  it("fires onResumed when a tab that started hidden becomes visible after the threshold", () => {
    const { browserEvents, manager } = createLiveManager(
      createFakeBrowserEvents(false),
    );
    const onResumed = vi.fn();
    manager.onResumed(onResumed);

    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS + 1_000);
    browserEvents.setVisible(true);

    expect(onResumed).toHaveBeenCalledTimes(1);
  });

  it("does not fire onResumed for online events while hidden", () => {
    const { browserEvents, manager } = createLiveManager();
    const onResumed = vi.fn();
    manager.onResumed(onResumed);

    browserEvents.setVisible(false);
    browserEvents.goOnline();

    expect(onResumed).not.toHaveBeenCalled();
  });

  it("stops watching after a long hide, across reconnects, until visible again", () => {
    const { browserEvents, manager, socket } = createLiveManager();
    const onResumed = vi.fn();
    manager.onResumed(onResumed);
    manager.subscribe(THREAD_TARGET);
    const nonPingMessages = () =>
      readClientMessages(socket).filter((message) => message.type !== "ping");

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS - 1);
    browserEvents.setVisible(true);
    browserEvents.setVisible(false);
    vi.advanceTimersByTime(REALTIME_RESUME_HIDDEN_THRESHOLD_MS);
    socket.close();
    socket.open();
    manager.subscribe(PROJECT_TARGET);
    browserEvents.setVisible(true);

    expect(nonPingMessages()).toEqual([
      { type: "subscribe", target: THREAD_TARGET },
      { type: "visibility", visible: false },
      { type: "visibility", visible: false },
      { type: "subscribe", targets: [THREAD_TARGET] },
      { type: "subscribe", target: PROJECT_TARGET },
      { type: "visibility", visible: true },
    ]);
    expect(onResumed).toHaveBeenCalledTimes(1);
    expect(onResumed).toHaveBeenCalledWith({
      releasedTargets: [THREAD_TARGET, PROJECT_TARGET],
      wakeEpisode: 1,
    });

    browserEvents.goOnline();
    expect(onResumed).toHaveBeenLastCalledWith({
      releasedTargets: [],
      wakeEpisode: 1,
    });
  });

  it("tells socket-loss listeners about every close, including each refused reconnect", () => {
    const { manager, socket } = createLiveManager();
    const losses: string[] = [];
    manager.onSocketLost(() => losses.push(manager.getConnectionState()));

    socket.close();
    socket.close();
    socket.close();

    expect(losses).toEqual(["reconnecting", "reconnecting", "reconnecting"]);
  });

  it("reconnects immediately on visible or online when the socket is closed", () => {
    const { browserEvents, connectedEvents, socket } = createLiveManager();

    browserEvents.setVisible(false);
    socket.close();
    const closedAt = Date.now();
    vi.advanceTimersByTime(500);
    expect(fakeSocketState.instances).toHaveLength(1);

    browserEvents.setVisible(true);
    expect(fakeSocketState.instances).toHaveLength(2);
    getSocketAt(1).open();
    expect(connectedEvents.at(-1)).toEqual({
      reconnected: true,
      disconnectedAt: closedAt,
    });

    getSocketAt(1).close();
    browserEvents.goOnline();
    expect(fakeSocketState.instances).toHaveLength(3);
  });

  it("reconnects immediately when the socket closes while a probe is outstanding", () => {
    const { browserEvents, connectedEvents, socket } = createLiveManager();
    const openedAt = Date.now();

    browserEvents.setVisible(false);
    vi.advanceTimersByTime(60_000);
    browserEvents.setVisible(true);
    expect(pingCount(socket)).toBe(1);
    vi.advanceTimersByTime(1000);
    socket.close();

    expect(fakeSocketState.instances).toHaveLength(2);
    getSocketAt(1).open();
    expect(connectedEvents.at(-1)).toEqual({
      reconnected: true,
      disconnectedAt: openedAt,
    });
    vi.advanceTimersByTime(REALTIME_PONG_TIMEOUT_MS);
    expect(fakeSocketState.instances).toHaveLength(2);
  });

  it("re-sends subscriptions on the replacement socket after a failed probe", () => {
    const { manager } = createLiveManager();
    manager.subscribe(THREAD_TARGET);

    vi.advanceTimersByTime(
      REALTIME_PING_INTERVAL_MS + REALTIME_PONG_TIMEOUT_MS,
    );
    const replacement = getSocketAt(1);
    replacement.open();

    expect(readClientMessages(replacement)).toEqual([
      { type: "subscribe", targets: [THREAD_TARGET] },
    ]);
    expect(manager.getConnectionState()).toBe("connected");
  });
});
