// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import {
  experimental_makeActionContext,
  fakeService,
} from "@get-bb/plugin/testing";
import type { ThreadAction, ThreadActionTarget } from "@get-bb/plugin/ui";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Notifications, threadLevelTag } from "./contract.js";
import type { ThreadNotificationInputs } from "./preferences.js";

const calls: { method: string; input: unknown }[] = [];
const ok = { ok: true } as const;
function record(method: string) {
  return (input: unknown) => {
    calls.push({ method, input });
    return ok;
  };
}
const app = await loadPluginApp(() => import("./app.js"), {
  pluginId: "push-notifications",
});
const delivery = fakeService(Notifications, {
  acknowledge: record("acknowledge"),
  test: record("test"),
  touch: record("touch"),
});
afterEach(() => {
  calls.length = 0;
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("notification delivery", () => {
  it.each([
    ["thr_open", 0],
    ["thr_other", 1],
  ])(
    "for a notification about %s shows %i notifications while thr_open is focused",
    async (notifiedThreadId, expected) => {
      const shown: string[] = [];
      vi.stubGlobal(
        "Notification",
        class {
          static permission = "granted";
          close = vi.fn();
          constructor(title: string) {
            shown.push(title);
          }
        },
      );
      vi.stubGlobal("isSecureContext", true);
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      const view = renderSlot(
        app.appOverlays[0]!,
        {},
        {
          settings: { webEnabled: true },
          services: [delivery],
          context: { threadId: "thr_open" },
        },
      );
      await view.emitRealtime("svc.push-notifications.delivery.received", {
        id: "event-1",
        title: "Finished",
        body: "Ready",
        threadId: notifiedThreadId,
        channels: ["web"],
      });
      await waitFor(() => expect(shown).toHaveLength(expected));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(shown).toHaveLength(expected);
    },
  );

  it("closes a thread's notification when the server says it was read", async () => {
    const closed: string[] = [];
    vi.stubGlobal(
      "Notification",
      class {
        static permission = "granted";
        readonly tag: string;
        constructor(_title: string, options: NotificationOptions) {
          this.tag = options.tag ?? "";
        }
        close() {
          closed.push(this.tag);
        }
      },
    );
    vi.stubGlobal("isSecureContext", true);
    const view = renderSlot(
      app.appOverlays[0]!,
      {},
      { settings: { webEnabled: true }, services: [delivery] },
    );
    for (const threadId of ["thr_read", "thr_other"]) {
      await view.emitRealtime("svc.push-notifications.delivery.received", {
        id: `event-${threadId}`,
        title: "Finished",
        body: "Ready",
        threadId,
        channels: ["web"],
      });
    }
    await view.emitRealtime("svc.push-notifications.delivery.dismissed", {
      threadId: "thr_read",
    });
    await waitFor(() => expect(closed).toEqual(["bb-thr_read"]));
  });
});

describe("device notification settings", () => {
  it("requests permission only on a click and uses the server test route", async () => {
    const requestPermission = vi.fn(async () => "granted");
    vi.stubGlobal("Notification", { permission: "default", requestPermission });
    vi.stubGlobal("isSecureContext", true);
    const view = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        settings: { webEnabled: true },
        services: [delivery],
      },
    );
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(
      await view.findByRole("button", { name: "Allow notifications" }),
    );
    fireEvent.click(
      await view.findByRole("button", { name: "Send test notification" }),
    );
    await waitFor(() =>
      expect(calls).toEqual([{ method: "test", input: { channel: "web" } }]),
    );
  });

  it("explains denied permission without prompting repeatedly", async () => {
    const requestPermission = vi.fn();
    vi.stubGlobal("Notification", { permission: "denied", requestPermission });
    vi.stubGlobal("isSecureContext", true);
    const view = renderSlot(
      app.settingsSections[0]!,
      {},
      { settings: { webEnabled: true }, services: [delivery] },
    );
    expect(await view.findByText(/Notifications are blocked/)).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
    expect(requestPermission).not.toHaveBeenCalled();
  });
});

const { experimental_useAppPanel, useBbNavigate, useSdk } =
  await import("@get-bb/plugin-sdk/app");
const { notificationsThreadAction } = await import("./notificationsAction.js");

function makeTarget(
  overrides: Partial<ThreadActionTarget> = {},
): ThreadActionTarget {
  return {
    id: "thr_top",
    projectId: "proj_test",
    parentThreadId: null,
    parentNotifications: "auto",
    archivedAt: null,
    pinnedAt: null,
    sectionId: null,
    isUnread: false,
    isHidden: false,
    status: "idle",
    environment: null,
    ...overrides,
  };
}

type ItemFor = (thread: ThreadActionTarget) => ThreadAction | null;
type BulkItemFor = (
  threads: readonly ThreadActionTarget[],
) => ThreadAction | null;

function Probe({
  threadIds,
  onItem,
}: {
  threadIds: readonly string[];
  onItem(item: ItemFor, bulkItem: BulkItemFor): void;
}) {
  const data = notificationsThreadAction.useData!({
    threadIds,
    threads: [],
  });
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const panel = experimental_useAppPanel();
  useLayoutEffect(() => {
    onItem(
      (thread) =>
        notificationsThreadAction.item({
          thread,
          data,
          ...experimental_makeActionContext({ sdk, navigate, panel }),
        }),
      (threads) =>
        notificationsThreadAction.bulkItem?.({
          threads,
          data,
          ...experimental_makeActionContext({ sdk, navigate, panel }),
        }) ?? null,
    );
  });
  return null;
}

function renderNotifications(
  stored: Record<string, ThreadNotificationInputs>,
  threadIds: readonly string[],
  {
    saving,
    offline = false,
  }: { saving?: Promise<void>; offline?: boolean } = {},
) {
  let itemFor: ItemFor | null = null;
  let bulkItemFor: BulkItemFor | null = null;
  const onItem = (next: ItemFor, nextBulk: BulkItemFor) => {
    itemFor = next;
    bulkItemFor = nextBulk;
  };
  let current = stored;
  let failing = offline;
  const service = fakeService(Notifications, {
    async levels({ keys }) {
      if (failing) throw new Error("offline");
      return Object.fromEntries(
        keys.map((id) => [
          id,
          current[id] ?? { own: "inherit", ancestorCap: null },
        ]),
      );
    },
    async setLevel({ threadId, level }) {
      await saving;
      const saved = { own: level, ancestorCap: null };
      current = { ...current, [threadId]: saved };
      return saved;
    },
  });
  const view = renderSlot(
    { component: Probe },
    { threadIds, onItem },
    {
      appContext: app,
      services: [service],
      settings: { defaultLevel: "all", childLevel: "input-only" },
    },
  );
  const item = (overrides: Partial<ThreadActionTarget> = {}) =>
    itemFor?.(makeTarget(overrides)) ?? null;
  const summary = (overrides: Partial<ThreadActionTarget> = {}) => {
    const action = item(overrides);
    return action === null
      ? null
      : {
          detail: action.detail ?? null,
          icon: action.icon,
          hint: action.choices?.hint ?? null,
          selected:
            action.choices?.items.find((choice) => choice.selected)?.id ?? null,
        };
  };
  const bulkItem = (targets: readonly Partial<ThreadActionTarget>[]) =>
    bulkItemFor?.(targets.map(makeTarget)) ?? null;
  return {
    view,
    item,
    bulkItem,
    summary,
    stored: () => current,
    show(ids: readonly string[]) {
      view.rerender(<Probe threadIds={ids} onItem={onItem} />);
    },
    restore(next: Record<string, ThreadNotificationInputs>) {
      current = next;
    },
    reconnect() {
      failing = false;
    },
    async changed(ids: readonly string[]) {
      await act(async () => {
        service.refreshTags(ids.map(threadLevelTag));
        await view.settled();
      });
    },
  };
}

describe("thread notifications action", () => {
  it("summarizes a selection and sets the level on every active selected thread", async () => {
    const { bulkItem, stored } = renderNotifications(
      {
        thr_a: { own: "muted", ancestorCap: null },
        thr_b: { own: "muted", ancestorCap: null },
        thr_c: { own: "all", ancestorCap: null },
      },
      ["thr_a", "thr_b", "thr_c", "thr_d"],
    );
    const shared = [{ id: "thr_a" }, { id: "thr_b" }];
    await waitFor(() => expect(bulkItem(shared)?.detail).toBe("Muted"));
    expect(
      bulkItem(shared)?.choices?.items.find((choice) => choice.selected)?.id,
    ).toBe("muted");
    const mixed = bulkItem([{ id: "thr_a" }, { id: "thr_c" }]);
    expect(mixed?.detail).toBe("Mixed");
    expect(mixed?.icon).toBe("BellDot");
    expect(mixed?.choices?.items.some((choice) => choice.selected)).toBe(false);
    expect(
      bulkItem([
        { id: "thr_a", archivedAt: 1 },
        { id: "thr_b", archivedAt: 1 },
      ]),
    ).toBeNull();
    await act(() =>
      bulkItem([
        { id: "thr_a" },
        { id: "thr_c" },
        { id: "thr_d", archivedAt: 1 },
      ])!.run({ value: "input-only", requestRename: () => {} }),
    );
    expect(stored()).toMatchObject({
      thr_a: { own: "input-only" },
      thr_b: { own: "muted" },
      thr_c: { own: "input-only" },
    });
    expect(stored()).not.toHaveProperty("thr_d");
  });

  it("resolves each shown thread's level and hint", async () => {
    const { summary } = renderNotifications(
      {
        thr_top: { own: "muted", ancestorCap: null },
        thr_child: {
          own: "inherit",
          ancestorCap: { level: "muted", threadId: "thr_top" },
        },
        thr_grandchild: {
          own: "inherit",
          ancestorCap: { level: "muted", threadId: "thr_top" },
        },
      },
      ["thr_child", "thr_grandchild", "thr_new", "thr_other", "thr_top"],
    );
    await waitFor(() => expect(summary()?.selected).toBe("muted"));
    expect(summary()).toEqual({
      detail: "Muted",
      icon: "push-notifications/off",
      hint: null,
      selected: "muted",
    });
    expect(summary({ id: "thr_child", parentThreadId: "thr_top" })).toEqual({
      detail: "Muted",
      icon: "push-notifications/off",
      hint: "Limited by a parent thread",
      selected: "inherit",
    });
    expect(
      summary({ id: "thr_grandchild", parentThreadId: "thr_child" }),
    ).toEqual({
      detail: "Muted",
      icon: "push-notifications/off",
      hint: "Limited by an ancestor thread",
      selected: "inherit",
    });
    expect(summary({ id: "thr_other", parentThreadId: "thr_top" })).toEqual({
      detail: "Needs input only",
      icon: "BellDot",
      hint: null,
      selected: "inherit",
    });
    expect(summary({ id: "thr_new" })).toEqual({
      detail: "All activity",
      icon: "push-notifications/ringing",
      hint: null,
      selected: "inherit",
    });
    expect(summary({ id: "thr_unshown" })).toEqual({
      detail: "All activity",
      icon: "push-notifications/ringing",
      hint: null,
      selected: "inherit",
    });
    expect(summary({ archivedAt: 1 })).toBeNull();
  });

  it("shows an unarchived thread's stored level without a reload", async () => {
    const { show, summary } = renderNotifications(
      { thr_top: { own: "muted", ancestorCap: null } },
      [],
    );
    expect(summary({ archivedAt: 1 })).toBeNull();
    show(["thr_top"]);
    await waitFor(() => expect(summary()?.selected).toBe("muted"));
  });

  it("refreshes shown levels after its own write and a change from another client", async () => {
    const { changed, item, summary, restore } = renderNotifications({}, [
      "thr_top",
    ]);
    await waitFor(() => expect(summary()?.selected).toBe("inherit"));
    await act(() => item()!.run({ value: "muted", requestRename: () => {} }));
    await waitFor(() => expect(summary()?.selected).toBe("muted"));
    restore({ thr_top: { own: "all", ancestorCap: null } });
    await changed(["thr_top"]);
    await waitFor(() => expect(summary()?.selected).toBe("all"));
  });
  it("shows a new level before the server confirms it", async () => {
    let save = () => {};
    const saving = new Promise<void>((resolve) => {
      save = resolve;
    });
    const { item, stored, summary } = renderNotifications({}, ["thr_top"], {
      saving,
    });
    await waitFor(() => expect(summary()?.selected).toBe("inherit"));
    const done = item()!.run({ value: "muted", requestRename: () => {} });
    await waitFor(() => expect(summary()?.selected).toBe("muted"));
    expect(stored()).toEqual({});
    save();
    await act(async () => done);
    expect(summary()?.selected).toBe("muted");
  });

  it("reads levels that failed to load again on Retry", async () => {
    const { item, reconnect, summary } = renderNotifications(
      { thr_top: { own: "muted", ancestorCap: null } },
      ["thr_top"],
      { offline: true },
    );
    await waitFor(() =>
      expect(summary()).toMatchObject({ detail: "Notifications unavailable" }),
    );
    reconnect();
    await act(async () =>
      item()!.run({ value: "retry", requestRename: () => {} }),
    );
    await waitFor(() => expect(summary()?.selected).toBe("muted"));
  });

  it("reflects a parent cap changed by another client", async () => {
    const { changed, summary, restore } = renderNotifications({}, [
      "thr_child",
      "thr_top",
    ]);
    await waitFor(() => expect(summary()?.selected).toBe("inherit"));
    const child = { id: "thr_child", parentThreadId: "thr_top" };
    expect(summary(child)?.detail).toBe("Needs input only");

    restore({
      thr_top: { own: "muted", ancestorCap: null },
      thr_child: {
        own: "inherit",
        ancestorCap: { level: "muted", threadId: "thr_top" },
      },
    });
    await changed(["thr_top", "thr_child"]);
    expect(summary(child)).toMatchObject({
      detail: "Muted",
      hint: "Limited by a parent thread",
    });
    expect(summary()?.selected).toBe("muted");
  });
});
