import { RegistryContext } from "@effect/atom-react";
import type { ThreadSummary } from "@do-code/protocol";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal, type Screen } from "../../test/render";
import { threadShellOf } from "../threadShell";

const state = vi.hoisted(() => ({
  mode: "notifications",
  inApp: false,
  toast: vi.fn(),
  shells: null as unknown as { set: (id: string, value: unknown) => void },
  navigate: vi.fn(),
  sound: vi.fn(),
  badge: vi.fn(),
  environmentIds: ["one", "two"],
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useParams: (() => ({})) as never,
}));
vi.mock(import("~/toasts"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.toast as never } };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    shellStatusAtom: Atom.make(
      (get) => (get(shellAtom("one")) as { status?: string } | null)?.status ?? "empty",
    ) as never,
  };
});
vi.mock(import("../state/threadRows"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const OptionModule = await import("effect/Option");
  return {
    ...actual,
    threadRowShellsAtom: Atom.make((get) => {
      const value = get(shellAtom("one")) as {
        snapshot?: Parameters<typeof OptionModule.getOrNull>[0];
      } | null;
      const snapshot =
        value?.snapshot === undefined
          ? null
          : (OptionModule.getOrNull(value.snapshot) as { threads?: unknown[] } | null);
      return snapshot?.threads ?? [];
    }) as never,
  };
});
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentIds: (() => state.environmentIds) as never,
}));
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useClientSettings: ((
    select: (settings: { notificationMode: string; inAppNotificationsEnabled: boolean }) => unknown,
  ) => select({ notificationMode: state.mode, inAppNotificationsEnabled: state.inApp })) as never,
  getClientSettings: (() => ({ notificationMode: state.mode })) as never,
}));
vi.mock(import("../threadNotifications"), async (original) => ({
  ...(await original()),
  playNotificationSound: state.sound,
  unlockNotificationAudio: vi.fn(),
  setNotificationBadge: state.badge,
}));

import { ThreadNotificationCoordinator } from "./ThreadNotificationCoordinator";

let registry: AtomRegistry.AtomRegistry;
const shellAtom = Atom.family((_id: string) => Atom.make<unknown>(null));
state.shells = { set: (id, value) => registry.set(shellAtom(id), value) };

class TestNotification extends EventTarget {
  static permission = "granted";
  static sent: TestNotification[] = [];
  close = vi.fn();
  get tag() {
    return this.options.tag ?? "";
  }
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    TestNotification.sent.push(this);
  }
}

const thread = {
  id: "thread",
  title: "Test thread",
  archivedAt: null as string | null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  session: null as { status: string } | null,
  latestTurn: { turnId: "turn", state: "running", completedAt: null as string | null },
};
let focused = false;
let visibility = "visible";

const SHELL_NOW = Date.parse("2026-09-13T07:00:00.000Z");

/** The thread's row as the page makes it from its summary (threadShell.ts). */
function toThreadShell(input: typeof thread) {
  const latestTurn = input.latestTurn;
  const failed = latestTurn.state === "error" || input.session?.status === "error";
  return threadShellOf({
    id: input.id,
    workspaceId: "workspace",
    title: input.title,
    kind: "chat",
    status: "idle",
    private: false,
    createdBy: "user",
    ownerId: "user",
    settledAt: null,
    settledBy: null,
    autoSettleDisabledAt: null,
    answering: null,
    parentId: null,
    place: null,
    model: "openai/gpt-5.4",
    thinking: "off",
    interactionMode: "default",
    createdAt: SHELL_NOW,
    updatedAt: SHELL_NOW,
    archivedAt: input.archivedAt ? Date.parse(input.archivedAt) : null,
    unread: false,
    pinnedAt: null,
    facts: {
      latestRun: {
        id: latestTurn.turnId,
        status: latestTurn.state === "completed" ? "completed" : failed ? "failed" : "running",
        requestedAt: SHELL_NOW,
        startedAt: SHELL_NOW,
        endedAt: latestTurn.completedAt
          ? Date.parse(latestTurn.completedAt)
          : failed
            ? SHELL_NOW
            : null,
      },
      pending: input.hasPendingUserInput
        ? { id: "request-1", kind: "question", createdAt: SHELL_NOW }
        : input.hasPendingApprovals
          ? { id: "request-1", kind: "approval", createdAt: SHELL_NOW }
          : null,
      lastUserMessageAt: null,
      latestMessage: null,
      queued: 0,
      queueHeld: false,
      lastError: failed ? { message: "It failed." } : null,
      hasPlan: false,
      pullRequests: [],
    },
  } as ThreadSummary);
}

function shell(overrides: Partial<typeof thread> = {}, ...others: Partial<typeof thread>[]) {
  return {
    status: "live",
    snapshot: Option.some({
      threads: [overrides, ...others].map((override) => toThreadShell({ ...thread, ...override })),
    }),
  };
}
function complete(environment = "one", completedAt = "2026-09-13T08:00:00Z") {
  state.shells.set(
    environment,
    shell({ latestTurn: { turnId: "turn", state: "completed", completedAt } }),
  );
}
// The mocked modules read `state`, the registry and the focus flags, so every test starts by
// resetting them. The first render is left to the test because some tests change state first.
function setup() {
  vi.clearAllMocks();
  const stack = new AsyncDisposableStack();
  registry = AtomRegistry.make();
  const testRegistry = registry;
  stack.defer(() => testRegistry.dispose());
  state.mode = "notifications";
  state.inApp = false;
  state.environmentIds = ["one", "two"];
  state.shells.set("one", shell());
  state.shells.set("two", shell());
  focused = false;
  visibility = "visible";
  TestNotification.permission = "granted";
  TestNotification.sent = [];
  stack.use(stubGlobal("Notification", TestNotification));
  stack.use(vi.spyOn(window, "focus").mockImplementation(() => undefined));
  stack.use(vi.spyOn(document, "hasFocus").mockImplementation(() => focused));
  stack.use(
    vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility as DocumentVisibilityState),
  );
  const ui = () => (
    <RegistryContext.Provider value={testRegistry}>
      <ThreadNotificationCoordinator />
    </RegistryContext.Provider>
  );
  let screen: Screen | undefined;
  return {
    async render() {
      if (screen) await screen.rerender(ui());
      else screen = stack.use(await render(ui()));
    },
    unmount: () => screen!.unmount(),
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it("does not badge old completions on first load or reconnect", async () => {
  await using app = setup();
  complete();
  await app.render();
  state.shells.set("one", { status: "connecting", snapshot: Option.none() });
  await app.render();
  complete("one", "2026-09-13T08:01:00Z");
  await app.render();
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.badge.mock.calls.every(([count]) => count === 0)).toBe(true);
});

it.each(["off", "sound", "focused", "denied", "archived"])(
  "does not show visual alerts when %s",
  async (condition) => {
    await using app = setup();
    if (condition === "off" || condition === "sound") state.mode = condition;
    if (condition === "focused") focused = true;
    if (condition === "denied") TestNotification.permission = "denied";
    await app.render();
    complete();
    if (condition === "archived")
      state.shells.set(
        "one",
        shell({
          archivedAt: "2026-09-13T08:00:00Z",
          hasPendingApprovals: true,
        }),
      );
    await app.render();
    expect(TestNotification.sent).toHaveLength(0);
    expect(state.badge.mock.calls.every(([count]) => count === 0)).toBe(true);
  },
);

it.each(["hasPendingApprovals", "hasPendingUserInput"] as const)(
  "badges %s and clears when notifications are disabled",
  async (flag) => {
    await using app = setup();
    await app.render();
    state.shells.set("one", shell({ [flag]: true }));
    await app.render();
    expect(state.badge).toHaveBeenLastCalledWith(1);
    const notification = TestNotification.sent[0]!;
    notification.dispatchEvent(new Event("click"));
    expect(state.navigate).toHaveBeenCalledWith({
      to: "/$threadId",
      params: { threadId: "thread" },
    });
    state.mode = "sound";
    await app.render();
    expect(state.badge).toHaveBeenLastCalledWith(0);
    expect(notification.close).toHaveBeenCalled();
  },
);

it("shows in-app alerts without adding a badge while focused", async () => {
  await using app = setup();
  state.inApp = true;
  focused = true;
  await app.render();
  complete();
  await app.render();
  expect(state.toast).toHaveBeenCalledOnce();
  expect(TestNotification.sent).toHaveLength(0);
  expect(state.badge.mock.calls.every(([count]) => count === 0)).toBe(true);
});

it("badges background failures with in-app notifications enabled", async () => {
  await using app = setup();
  state.inApp = true;
  await app.render();
  state.shells.set("one", shell({ latestTurn: { ...thread.latestTurn, state: "error" } }));
  await app.render();
  expect(TestNotification.sent[0]?.title).toBe("Thread failed");
  expect(state.badge).toHaveBeenLastCalledWith(1);
  expect(state.toast).not.toHaveBeenCalled();
});
