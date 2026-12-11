// @vitest-environment jsdom

import { cleanup, waitFor } from "@testing-library/react";
import { experimental_makeActionContext } from "@get-bb/plugin-sdk/testing";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BbNavigate,
  PluginBrowserBbSdk,
  PluginThreadAction,
  PluginThreadActionTarget,
} from "@get-bb/plugin-sdk/app";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import { makePluginProject, sdkResult } from "../model/fixtures.js";
import {
  preferenceValueAtom,
  resetPreferencesSyncForTest,
} from "../preferences/preferences-sync.js";

installTestPluginRuntime();
const { experimental_useAppPanel, useBbNavigate, useSdk } =
  await import("@get-bb/plugin-sdk/app");
const { moveThreadAction } = await import("./moveThreadAction.js");

afterEach(() => {
  cleanup();
  resetPreferencesSyncForTest();
});

function makeSection(id: string, name: string) {
  return { id, name, createdAt: 1, updatedAt: 1 };
}

function makeTarget(
  overrides: Partial<PluginThreadActionTarget> = {},
): PluginThreadActionTarget {
  return {
    id: "thr_move",
    projectId: "proj_test",
    parentThreadId: null,
    parentNotifications: "auto",
    incomingMessageDisplay: "full",
    archivedAt: null,
    pinnedAt: null,
    sectionId: "sec_a",
    isUnread: false,
    isHidden: false,
    status: "idle",
    environment: null,
    ...overrides,
  };
}

interface Collected {
  item(thread: PluginThreadActionTarget): PluginThreadAction | null;
  bulkItem(
    threads: readonly PluginThreadActionTarget[],
  ): PluginThreadAction | null;
}

function Probe({ collected }: { collected: { current: Collected | null } }) {
  const useData = moveThreadAction.useData;
  if (useData === undefined) throw new Error("Move reads its destinations");
  const data = useData({ threadIds: [], experimental_threads: [] });
  const sdk: PluginBrowserBbSdk = useSdk();
  const navigate: BbNavigate = useBbNavigate();
  const panel = experimental_useAppPanel();
  collected.current = {
    item: (thread) =>
      moveThreadAction.item({
        thread,
        data,
        ...experimental_makeActionContext({ sdk, navigate, panel }),
      }),
    bulkItem: (threads) =>
      moveThreadAction.experimental_bulkItem?.({
        threads,
        data,
        ...experimental_makeActionContext({ sdk, navigate, panel }),
      }) ?? null,
  };
  return null;
}

function StoreHarness({
  children,
  store,
}: {
  children: ReactNode;
  store: ReturnType<typeof createStore>;
}) {
  return <Provider store={store}>{children}</Provider>;
}

function renderMove(
  organizationMode: "chronological" | "project" = "chronological",
  ancestry: Record<string, string[]> = {},
) {
  const store = createStore();
  const collected: { current: Collected | null } = { current: null };
  const unpin = vi.fn(sdkResult({ ok: true }));
  const update = vi.fn(sdkResult({ ok: true }));
  const experimental_listAncestors = vi.fn(
    ({ threadIds }: { threadIds: readonly string[] }) =>
      Promise.resolve({
        threads: threadIds.map((threadId) => ({
          threadId,
          ancestorIds: ancestry[threadId] ?? [],
        })),
      }),
  );
  const slot = renderSlot(
    { component: StoreHarness },
    { children: <Probe collected={collected} />, store },
    {
      sidebarThreads: {
        threads: [],
        projects: [makePluginProject()],
        sections: [makeSection("sec_a", "Alpha"), makeSection("sec_b", "Beta")],
      },
      sdk: { threads: { unpin, update, experimental_listAncestors } },
      rpc: {
        listPreferences: () => ({
          preferences: {
            organizationMode,
            manualSectionOrder: [
              "pinned",
              "threads",
              "section:sec_b",
              "section:sec_a",
            ],
          },
        }),
      },
    },
  );
  const item = (thread: PluginThreadActionTarget) => {
    if (collected.current === null) throw new Error("Probe did not render");
    return collected.current.item(thread);
  };
  const bulkItem = (threads: readonly PluginThreadActionTarget[]) => {
    if (collected.current === null) throw new Error("Probe did not render");
    return collected.current.bulkItem(threads);
  };
  return {
    item,
    bulkItem,
    sdkCalls: slot.inspection.sdkCalls,
    hydrated: () =>
      waitFor(() =>
        expect(store.get(preferenceValueAtom("organizationMode"))).toBe(
          organizationMode,
        ),
      ),
  };
}

function run(action: PluginThreadAction | null, value: string) {
  if (action === null) throw new Error("Move is hidden");
  return action.run({ value, requestRename: () => {} });
}

describe("Move to section", () => {
  it("offers the sections in the list's order and marks the current one", async () => {
    const { item, hydrated } = renderMove();
    await hydrated();
    await waitFor(() =>
      expect(item(makeTarget())?.choices?.items).toEqual([
        { id: "threads", label: "Threads", selected: false, disabled: false },
        { id: "sec_b", label: "Beta", selected: false, disabled: false },
        { id: "sec_a", label: "Alpha", selected: true, disabled: true },
      ]),
    );
  });

  it.each([
    ["a child thread", makeTarget({ parentThreadId: "thr_parent" })],
    ["an archived thread", makeTarget({ archivedAt: 5 })],
    ["a hidden thread", makeTarget({ isHidden: true })],
  ])("is hidden for %s", async (_label, thread) => {
    const { item, hydrated } = renderMove();
    await hydrated();
    expect(item(thread)).toBeNull();
  });

  it("is hidden when the list is not organized chronologically", async () => {
    const { item, hydrated } = renderMove("project");
    await hydrated();
    await waitFor(() => expect(item(makeTarget())).toBeNull());
  });

  it("moves an unpinned thread with one update", async () => {
    const { item, sdkCalls, hydrated } = renderMove();
    await hydrated();
    await run(item(makeTarget()), "sec_b");
    await waitFor(() =>
      expect(sdkCalls).toEqual([
        {
          method: "threads.update",
          args: [{ threadId: "thr_move", sectionId: "sec_b" }],
        },
      ]),
    );
  });

  it("unpins a pinned thread before moving it, and only unpins for its own section", async () => {
    const { item, sdkCalls, hydrated } = renderMove();
    await hydrated();
    const pinned = makeTarget({ pinnedAt: 2 });
    await run(item(pinned), "threads");
    await waitFor(() =>
      expect(sdkCalls).toEqual([
        { method: "threads.unpin", args: [{ threadId: "thr_move" }] },
        {
          method: "threads.update",
          args: [{ threadId: "thr_move", sectionId: null }],
        },
      ]),
    );
    sdkCalls.length = 0;
    await run(item(pinned), "sec_a");
    await waitFor(() =>
      expect(sdkCalls).toEqual([
        { method: "threads.unpin", args: [{ threadId: "thr_move" }] },
      ]),
    );
  });
});

describe("Move to section for a selection", () => {
  it("moves selected roots while preserving descendants and detaching independently selected children", async () => {
    const { bulkItem, sdkCalls, hydrated } = renderMove("chronological", {
      child: ["parent"],
      grandchild: ["middle", "parent"],
      independent: ["other-parent"],
    });
    await hydrated();
    const action = await waitFor(() => {
      const evaluated = bulkItem([
        makeTarget({ id: "parent" }),
        makeTarget({ id: "child", parentThreadId: "parent" }),
        makeTarget({ id: "grandchild", parentThreadId: "middle" }),
        makeTarget({
          id: "independent",
          parentThreadId: "other-parent",
          pinnedAt: 1,
        }),
      ]);
      expect(evaluated).not.toBeNull();
      return evaluated;
    });
    await run(action, "sec_b");
    expect(
      sdkCalls.filter(
        (call) => call.method !== "threads.experimental_listAncestors",
      ),
    ).toEqual([
      {
        method: "threads.update",
        args: [{ threadId: "parent", sectionId: "sec_b" }],
      },
      { method: "threads.unpin", args: [{ threadId: "independent" }] },
      {
        method: "threads.update",
        args: [
          { threadId: "independent", sectionId: "sec_b", parentThreadId: null },
        ],
      },
    ]);
  });

  it("marks a section current only when every selected thread is already in it", async () => {
    const { bulkItem, hydrated } = renderMove();
    await hydrated();
    await waitFor(() =>
      expect(
        bulkItem([
          makeTarget({ id: "a" }),
          makeTarget({ id: "b", sectionId: "sec_b" }),
        ])?.choices?.items.map((choice) => choice.selected),
      ).toEqual([false, false, false]),
    );
    expect(
      bulkItem([
        makeTarget({ id: "a" }),
        makeTarget({ id: "b" }),
      ])?.choices?.items.map((choice) => choice.selected),
    ).toEqual([false, false, true]);
  });
});
