import { expect, it, vi, expectTypeOf } from "vitest";
import { definePlugin } from "../../next.js";
import { command, threadAction } from "../../slot-contracts.js";
import { collectPluginAppRegistrations as collect } from "../../internal/plugin-app-collector.js";
import { makeActionContext } from "../fixtures.js";
import { loadPluginApp } from "../app.js";

it("uses the existing command palette and forwards the focused panel, not an ambient SDK", async () => {
  const seen = vi.fn();
  const loaded = await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.register(command, {
          id: "open",
          title: "Open",
          keyScope: "pluginPage",
          defaultShortcut: { key: "o" },
          isAvailable(input) {
            expectTypeOf(input).not.toHaveProperty("sdk");
            seen(input);
            return input.threadId !== null;
          },
          run(input) {
            seen(input);
            input.panel.close();
          },
        });
      },
    }),
  );
  const [registration] = loaded.commands;
  expect(registration).toMatchObject({
    id: "open",
    experimental_keyScope: "pluginPage",
    defaultShortcut: { key: "o" },
  });
  const context = {
    ...makeActionContext(),
    threadId: "one",
    projectId: "project",
  };
  const close = vi.spyOn(context.panel, "close");
  expect(registration!.isAvailable!(context)).toBe(true);
  await registration!.run(context);
  expect(close).toHaveBeenCalledOnce();
  for (const [value] of seen.mock.calls)
    expect(value).toStrictEqual({
      threadId: "one",
      projectId: "project",
      panel: context.panel,
    });
});

it("preserves typed batched input and selection callbacks through the existing thread action registry", async () => {
  const seen = vi.fn();
  const loaded = await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.register(threadAction, {
          id: "mark",
          title: "Mark",
          group: "state",
          icon: "Bell",
          useData(input) {
            seen(input);
            return new Set(input.threads.map((t) => t.id));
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
      },
    }),
  );
  const action = loaded.threadActions[0]!;
  const one = {
    id: "one",
    projectId: "p",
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
  const threads = [one, { ...one, id: "two" }];
  const threadIds = threads.map((t) => t.id);
  const data = action.useData!({ threadIds, experimental_threads: threads });
  expect(data).toEqual(new Set(threadIds));
  const ctx = makeActionContext();
  action.item({ ...ctx, thread: one, data });
  action.experimental_bulkItem!({ ...ctx, threads, data });
  expect(seen.mock.calls).toStrictEqual([
    [{ threadIds, threads }],
    [{ thread: one, data, panel: ctx.panel }],
    [{ threads, data, panel: ctx.panel }],
  ]);
});

it("shares duplicate IDs and shortcut validation with V1", () => {
  const entry = (mode: "new" | "old" | "bare") =>
    definePlugin({
      runtime: "app",
      inject: ["slots", "legacy"],
      apply(ctx) {
        const row = { id: "x", title: "Open", run() {} };
        ctx.slots.register(command, row);
        if (mode === "new") ctx.legacy.commands.register(row);
        else if (mode === "old") ctx.legacy.slots.commandPaletteAction(row);
        else
          ctx.slots.register(command, {
            ...row,
            id: "bare",
            defaultShortcut: { key: "x" },
          });
      },
    });
  expect(() => collect(entry("new"))).toThrow(/duplicate id/);
  expect(() => collect(entry("old"))).toThrow(/duplicate id/);
  expect(() => collect(entry("bare"))).toThrow(/bare keys/i);
});

it("rejects missing or malformed callbacks before wrapping them", () => {
  for (const [target, row] of [
    [command, { run: 1 }],
    [threadAction, { item: () => null, bulkItem: true }],
  ]) {
    expect(() =>
      collect(
        definePlugin({
          runtime: "app",
          inject: ["slots"],
          apply(ctx) {
            Reflect.apply(ctx.slots.register, ctx.slots, [target, row]);
          },
        }),
      ),
    ).toThrow(/must be a function/);
  }
});
