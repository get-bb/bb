import { expect, expectTypeOf, it, vi } from "vitest";
import { definePlugin, type AppContext } from "../app.js";
import { loadPluginApp } from "../bb-only/testing/app.js";
import { experimental_makeActionContext } from "../bb-only/testing/index.js";
import { Shell, ThreadsView } from "../index.js";
import type { SidebarFooterDisclosureController } from "../ui.js";

const services = [Shell, ThreadsView] as const;
const load = (apply: (ctx: AppContext<typeof services>) => void) =>
  loadPluginApp(definePlugin({ inject: services, apply }), {
    pluginId: "notes",
  });

it("gives a command the thread, project and panel, and keeps its shortcut", async () => {
  const seen = vi.fn();
  const { commands } = await load(({ shell }) => {
    shell.command.add({
      id: "open",
      title: "Open",
      keyScope: "pluginPage",
      defaultShortcut: { key: "o" },
      isAvailable(input) {
        seen(input);
        return input.threadId !== null;
      },
      run(input) {
        seen(input);
        input.panel.close();
      },
    });
  });
  const [command] = commands;
  expect(command).toMatchObject({
    id: "open",
    experimental_keyScope: "pluginPage",
    defaultShortcut: { key: "o" },
  });
  const context = {
    ...experimental_makeActionContext(),
    threadId: "t1",
    projectId: "p1",
  };
  const close = vi.spyOn(context.panel, "close");
  expect(command!.isAvailable!(context)).toBe(true);
  expect(command!.isAvailable!({ ...context, threadId: null })).toBe(false);
  await command!.run(context);
  expect(close).toHaveBeenCalledOnce();
  const { panel } = context;
  expect(seen.mock.calls).toStrictEqual([
    [{ threadId: "t1", projectId: "p1", panel }],
    [{ threadId: null, projectId: "p1", panel }],
    [{ threadId: "t1", projectId: "p1", panel }],
  ]);
});

it("reads a thread action's data once for all threads, and gives it to each item", async () => {
  const seen = vi.fn();
  const { threadActions } = await load(({ threadsView }) => {
    threadsView.action.add({
      id: "mark",
      title: "Mark",
      group: "state",
      icon: "Bell",
      useData(input) {
        seen(input);
        return new Set(input.threads.map(({ id }) => id));
      },
      item(input) {
        expectTypeOf(input.data).toEqualTypeOf<Set<string>>();
        seen(input);
        return null;
      },
      bulkItem(input) {
        expectTypeOf(input.data).toEqualTypeOf<Set<string>>();
        seen(input);
        return null;
      },
    });
  });
  const action = threadActions[0]!;
  const thread = {
    id: "t1",
    projectId: "p1",
    parentThreadId: null,
    parentNotifications: "auto",
    archivedAt: null,
    pinnedAt: null,
    sectionId: null,
    isUnread: false,
    isHidden: false,
    status: "idle",
    environment: null,
  } as const;
  const threads = [thread, { ...thread, id: "t2" }];
  const threadIds = threads.map(({ id }) => id);
  const data = action.useData!({ threadIds, experimental_threads: threads });
  expect(data).toEqual(new Set(threadIds));
  const context = experimental_makeActionContext();
  action.item({ ...context, thread, data });
  action.experimental_bulkItem!({ ...context, threads, data });
  const { panel } = context;
  expect(seen.mock.calls).toStrictEqual([
    [{ threadIds, threads }],
    [{ thread, data, panel }],
    [{ threads, data, panel }],
  ]);
});

it("gives a message action its message under bb's own names, and what was selected", async () => {
  const seen = vi.fn();
  const { messageActions } = await load(({ threadsView }) => {
    threadsView.messageAction.add({ id: "run", title: "Run", run: seen });
    threadsView.messageAction.add({
      id: "item",
      title: "Item",
      surfaces: ["thread-view"],
      group: "notes",
      placement: "menu",
      order: 2,
      useData: ({ threadId }) => threadId.length,
      item(input) {
        expectTypeOf(input.data).toEqualTypeOf<number>();
        seen(input);
        return null;
      },
      selectionItem(input) {
        seen(input);
        return null;
      },
    });
  });
  const [run, item] = messageActions;
  expect(item).toMatchObject({
    experimental_surfaces: ["thread-view"],
    experimental_group: "notes",
    experimental_placement: "menu",
    experimental_order: 2,
  });
  expect(item!.experimental_useData!({ threadId: "abc" } as never)).toBe(3);
  const { panel } = experimental_makeActionContext();
  const message = { id: "m1", experimental_turnId: "u1" };
  const selection = { text: "ok", markdown: "ok" };
  const shown = { panel, composer: null, data: 3, requestEdit: null };
  const input = {
    ...experimental_makeActionContext(),
    ...shown,
    message,
    selection,
    threadId: "t1",
    selectedText: "ok",
  } as never;
  void run!.run!(input);
  item!.experimental_item!(input);
  item!.experimental_selectionItem!(input);
  const plain = { ...message, turnId: "u1" };
  expect(seen.mock.calls).toStrictEqual([
    [
      {
        threadId: "t1",
        message: plain,
        selectedText: "ok",
        composer: null,
        panel,
      },
    ],
    [{ ...shown, message: plain }],
    [{ ...shown, message: plain, selection }],
  ]);
});

it("controls a disclosure in the sidebar's footer, and tells an action where to open details", async () => {
  let usage!: SidebarFooterDisclosureController;
  const seen = vi.fn();
  const app = await load(({ shell }) => {
    usage = shell.sidebarFooter.add({
      kind: "disclosure",
      id: "usage",
      label: "Usage",
      icon: "ChartColumn",
      component: () => null,
    });
    shell.sidebarFooter.add({
      kind: "action",
      id: "details",
      label: "Details",
      icon: "Settings",
      onActivate(input) {
        seen(input);
        input.openPluginDetails();
      },
    });
  });
  const [disclosure, details] = app.experimentalSidebarFooterItems;
  const { runtime } = disclosure!;
  usage.open();
  const first = runtime.getSnapshot().command!;
  expect(first.kind).toBe("open");
  usage.toggle();
  runtime.acknowledgeCommand(first.sequence);
  expect(runtime.getSnapshot().command?.kind).toBe("toggle");
  usage.close();
  expect(runtime.getSnapshot().command?.kind).toBe("close");

  if (details?.kind !== "action") throw new Error("Expected a footer action");
  const openPluginDetails = vi.fn();
  const context = { ...experimental_makeActionContext(), openPluginDetails };
  await details.onActivate(context);
  expect(seen.mock.calls).toStrictEqual([
    [{ panel: context.panel, openPluginDetails }],
  ]);
  expect(openPluginDetails).toHaveBeenCalledOnce();
});

it("refuses actions that bb could not show or run", async () => {
  const command = { id: "x", title: "Open", run() {} };
  const footer = {
    kind: "disclosure",
    id: "usage",
    label: "Usage",
    icon: "Settings",
    component: () => null,
  } as const;
  const thread = { id: "x", title: "X", group: "x", icon: "Bell" } as const;
  const wrong: [(ctx: AppContext<typeof services>) => void, RegExp][] = [
    [
      ({ shell }) => {
        shell.command.add(command);
        shell.command.add(command);
      },
      /duplicate id/,
    ],
    [
      ({ shell }) =>
        shell.command.add({ ...command, defaultShortcut: { key: "x" } }),
      /bare keys/i,
    ],
    [
      ({ shell }) => shell.command.add({ ...command, run: 1 as never }),
      /"run" must be a function/,
    ],
    [
      ({ shell }) =>
        shell.command.add({ ...command, isAvailable: true as never }),
      /"isAvailable" must be a function/,
    ],
    [
      ({ threadsView }) =>
        threadsView.action.add({
          ...thread,
          item: () => null,
          bulkItem: true as never,
        }),
      /"bulkItem" must be a function/,
    ],
    [
      ({ threadsView }) =>
        threadsView.messageAction.add({
          id: "x",
          title: "X",
          item: () => null,
          run() {},
        }),
      /run.*alone/,
    ],
    [
      ({ shell }) => {
        shell.sidebarFooter.add(footer);
        shell.sidebarFooter.add(footer);
      },
      /duplicate id "usage"/,
    ],
  ];
  for (const [apply, reason] of wrong)
    await expect(load(apply)).rejects.toThrow(reason);
});
