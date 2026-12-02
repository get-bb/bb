import type { ClientSettings } from "@do-code/shared/types/settings";
import type { ThreadSummary } from "@do-code/protocol";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal, type Screen } from "../../test/render";
import { threadShellOf } from "../threadShell";

const state = vi.hoisted(() => ({
  mode: "off" as ClientSettings["notificationMode"],
  inApp: true,
  active: { threadId: "other-thread" },
  focused: true,
  visible: "visible",
  live: true,
  completedAt: null as string | null,
  archivedAt: null as string | null,
  input: false,
  approval: false,
  sessionError: false,
  turnError: false,
  limited: false,
  subagent: false,
  add: vi.fn(
    (_toast: { title: string; description: string; actionProps: { onClick: () => void } }) =>
      "toast-1",
  ),
  close: vi.fn(),
  navigate: vi.fn(),
  sound: vi.fn(),
  notification: vi.fn(function (_title: string, options: NotificationOptions) {
    return Object.assign(new EventTarget(), { tag: options.tag, close: vi.fn() });
  }),
}));

const SHELL_NOW = Date.parse("2026-09-13T09:00:00.000Z");

/** The thread's row as the page makes it from its summary (threadShell.ts). */
function mockThreadShell() {
  const failed = state.sessionError || state.turnError || state.limited;
  return threadShellOf({
    id: "thread-1",
    workspaceId: "workspace",
    title: "Fix the login form",
    kind: "chat",
    status: "idle",
    private: false,
    createdBy: "user",
    ownerId: "user",
    settledAt: null,
    settledBy: null,
    autoSettleDisabledAt: null,
    answering: null,
    parentId: state.subagent ? "parent" : null,
    place: null,
    model: "openai/gpt-5.4",
    thinking: "off",
    interactionMode: "default",
    createdAt: SHELL_NOW,
    updatedAt: SHELL_NOW,
    archivedAt: state.archivedAt ? Date.parse(state.archivedAt) : null,
    unread: false,
    pinnedAt: null,
    facts: {
      latestRun: {
        id: "u1",
        status: state.completedAt ? "completed" : failed ? "failed" : "running",
        requestedAt: SHELL_NOW,
        startedAt: SHELL_NOW,
        endedAt: state.completedAt ? Date.parse(state.completedAt) : failed ? SHELL_NOW : null,
      },
      pending: state.input
        ? { id: "request-1", kind: "question", createdAt: SHELL_NOW }
        : state.approval
          ? { id: "request-1", kind: "approval", createdAt: SHELL_NOW }
          : null,
      lastUserMessageAt: null,
      latestMessage: null,
      queued: 0,
      queueHeld: false,
      lastError: failed
        ? { message: "It failed.", ...(state.limited ? { class: "usage_limit" } : {}) }
        : null,
      hasPlan: false,
      pullRequests: [],
    },
  } as ThreadSummary);
}

function mockThreads() {
  return [mockThreadShell()];
}

// The shell is read through a store the test publishes on every render, as the atom would
// publish each change: the coordinator's subscriber re-renders on its own.
const shellStore = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let snapshot: unknown = null;
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => snapshot,
    publish: (next: unknown) => {
      snapshot = next;
      for (const listener of listeners) listener();
    },
  };
});
// The coordinator reads two atoms: whether the rows are live, and the rows. Each is a marker
// here, answered from the one store the test publishes to.
vi.mock(import("../state/shell"), async (original) => ({
  ...(await original()),
  shellStatusAtom: { marker: "status" } as never,
}));
vi.mock(import("../state/threadRows"), async (original) => ({
  ...(await original()),
  threadRowShellsAtom: { marker: "rows" } as never,
}));
vi.mock(import("@effect/atom-react"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original()),
    useAtomValue: ((atom: { marker?: string }) => {
      const shell = useSyncExternalStore(shellStore.subscribe, shellStore.get) as {
        status: string;
        threads: unknown[];
      } | null;
      return atom.marker === "status" ? (shell?.status ?? "empty") : (shell?.threads ?? []);
    }) as never,
  };
});
const publishShell = () =>
  shellStore.publish({
    status: state.live ? "live" : "cached",
    threads: mockThreads(),
  });
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useParams: (() => state.active) as never,
}));
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((
    select: (
      settings: Pick<ClientSettings, "notificationMode" | "inAppNotificationsEnabled">,
    ) => unknown,
  ) => select({ notificationMode: state.mode, inAppNotificationsEnabled: state.inApp })) as never,
  getClientSettings: (() => ({ notificationMode: state.mode })) as never,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIds: (() => ["env-1"]) as never,
}));
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  setNotificationBadge: vi.fn(),
}));
vi.mock(import("~/toasts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: { ...actual.toastManager, add: state.add as never, close: state.close },
  };
});

import { ThreadNotificationCoordinator } from "./ThreadNotificationCoordinator";

// The mocked modules read `state`, so every test starts by resetting all of it. The first
// render is left to the test because some tests change state before the coordinator mounts.
function setup() {
  vi.clearAllMocks();
  Object.assign(state, {
    mode: "off",
    inApp: true,
    active: { threadId: "other-thread" },
    focused: true,
    visible: "visible",
    live: true,
    completedAt: null,
    archivedAt: null,
    input: false,
    approval: false,
    sessionError: false,
    turnError: false,
    limited: false,
    subagent: false,
  });
  const stack = new AsyncDisposableStack();
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => state.visible as DocumentVisibilityState),
  );
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => state.focused));
  stack.use(
    stubGlobal("Notification", Object.assign(state.notification, { permission: "granted" })),
  );
  let screen: Screen | undefined;
  const renderCoordinator = async () => {
    if (screen) {
      await act(() => publishShell());
      await screen.rerender(<ThreadNotificationCoordinator />);
    } else {
      publishShell();
      screen = stack.use(await render(<ThreadNotificationCoordinator />));
    }
  };
  return {
    render: renderCoordinator,
    complete: async () => {
      state.completedAt = "2026-09-13T10:00:00.000Z";
      await renderCoordinator();
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

describe("thread notifications", () => {
  it.each([true, false])("keeps subagents silent with focus=%s", async (focused) => {
    await using app = setup();
    state.subagent = true;
    state.focused = focused;
    state.mode = "notifications-and-sound";
    await app.render();
    await app.complete();
    state.input = true;
    await app.render();
    expect(state.sound).not.toHaveBeenCalled();
    expect(state.add).not.toHaveBeenCalled();
    expect(state.notification).not.toHaveBeenCalled();
  });

  it("alerts once with system alerts off and opens the completed thread", async () => {
    await using app = setup();
    await app.render();
    await app.complete();
    await app.render();
    expect(state.add).toHaveBeenCalledTimes(1);
    const toast = state.add.mock.calls[0]?.[0];
    expect(toast?.title).toBe("Thread completed");
    expect(toast?.description).toBe("Fix the login form");
    toast?.actionProps.onClick();
    expect(state.close).toHaveBeenCalledWith("toast-1");
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$threadId",
      params: { threadId: "thread-1" },
    });
    expect(state.notification).not.toHaveBeenCalled();
  });

  it.each(["active", "blurred", "hidden", "archived", "disabled"])(
    "does not show a completion toast for %s threads",
    async (condition) => {
      await using app = setup();
      await app.render();
      if (condition === "active") state.active.threadId = "thread-1";
      if (condition === "blurred") state.focused = false;
      if (condition === "hidden") state.visible = "hidden";
      if (condition === "archived") state.archivedAt = "2026-09-13T09:00:00.000Z";
      if (condition === "disabled") state.inApp = false;
      await app.complete();
      expect(state.add).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["input", "Input needed"],
    ["approval", "Approval needed"],
    ["sessionError", "Thread failed"],
    ["turnError", "Thread failed"],
    ["limited", "Usage limit reached"],
  ] as const)("uses the same %s event for in-app and desktop alerts", async (event, title) => {
    await using app = setup();
    state.mode = "notifications-and-sound";
    await app.render();
    state[event] = true;
    await app.render();
    await app.render();
    expect(state.add).toHaveBeenCalledTimes(1);
    expect(state.add).toHaveBeenLastCalledWith(expect.objectContaining({ title }));
    expect(state.sound).toHaveBeenCalledWith("input", expect.any(Function));
    expect(state.notification).not.toHaveBeenCalled();

    state[event] = false;
    await app.render();
    state.focused = false;
    state[event] = true;
    await app.render();
    await app.render();
    expect(state.add).toHaveBeenCalledTimes(1);
    expect(state.notification).toHaveBeenCalledTimes(1);
    expect(state.notification).toHaveBeenCalledWith(title, {
      body: "Fix the login form",
      tag: expect.any(String),
      silent: true,
    });
  });

  it("keeps background desktop alerts when in-app notifications are disabled", async () => {
    await using app = setup();
    state.focused = false;
    state.inApp = false;
    state.mode = "notifications";
    await app.render();
    await app.complete();
    expect(state.add).not.toHaveBeenCalled();
    expect(state.notification).toHaveBeenCalledTimes(1);
    state.inApp = true;
    await app.render();
    expect(state.add).not.toHaveBeenCalled();
  });

  it("does not replay a completion when opting in from all alerts off", async () => {
    await using app = setup();
    state.inApp = false;
    await app.render();
    await app.complete();
    state.inApp = true;
    await app.render();
    expect(state.add).not.toHaveBeenCalled();
  });

  it("does not replay completed threads on first load or reconnect", async () => {
    await using app = setup();
    await app.complete();
    state.live = false;
    await app.render();
    state.live = true;
    await app.render();
    expect(state.add).not.toHaveBeenCalled();
  });

  it("keeps sound but replaces the system popup when showing a toast", async () => {
    await using app = setup();
    state.mode = "notifications-and-sound";
    await app.render();
    await app.complete();
    expect(state.sound).toHaveBeenCalledWith("completion", expect.any(Function));
    expect(state.add).toHaveBeenCalledTimes(1);
    expect(state.notification).not.toHaveBeenCalled();
  });

  // do-code: the server's push is on its way for the same thing.
  it("leaves the system alert to the server's push where push notifications are on in this browser", async () => {
    await using app = setup();
    state.mode = "notifications-and-sound";
    state.focused = false;
    localStorage.setItem("do-code:push", "on");
    using _push = { [Symbol.dispose]: () => localStorage.removeItem("do-code:push") };
    await app.render();
    await app.complete();
    expect(state.notification).not.toHaveBeenCalled();
    expect(state.sound).toHaveBeenCalledTimes(1);
  });

  it("keeps system alerts when the app is in the background", async () => {
    await using app = setup();
    state.mode = "notifications";
    state.focused = false;
    await app.render();
    await app.complete();
    expect(state.add).not.toHaveBeenCalled();
    expect(state.notification).toHaveBeenCalledWith("Thread completed", {
      body: "Fix the login form",
      tag: expect.any(String),
      silent: true,
    });
  });
});
