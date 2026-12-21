// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, expectTypeOf, it, vi } from "vitest";
import * as v from "valibot";
import {
  definePlugin,
  threads,
  hosts,
  type ThreadSnapshot,
  defineService,
  slots,
  state,
  remote,
  type StreamSnapshot,
} from "../../next.js";
import {
  composerCustomization,
  defineSlot,
  navigation,
  settingsSection,
} from "../../slot-contracts.js";
import {
  usePluginContext,
  createContextHook,
  useObserve,
} from "../../next-react.js";
import { loadPluginApp, renderSlot } from "../app.js";

afterEach(cleanup);

it("injects read-only app products only under declared names", async () => {
  const entry = definePlugin({
    runtime: "app",
    inject: { machines: hosts },
    apply(ctx) {
      expect(ctx).not.toHaveProperty("hosts");
      expect(ctx).not.toHaveProperty("legacy");
      expect(ctx.machines.observe().getSnapshot().data).toEqual([]);
      const host = ctx.machines;
      expectTypeOf(host).not.toHaveProperty("suspend");
      expect(host.observe("h").getSnapshot().status).toBe("notFound");
    },
  });
  const roster = {
    getSnapshot: () => ({ status: "ready", data: [] }) as const,
    subscribe: () => () => {},
  };
  const missing = {
    getSnapshot: () => ({ status: "notFound", data: null }) as const,
    subscribe: () => () => {},
  };
  function observe(): typeof roster;
  function observe(id: string): typeof missing;
  function observe(id?: string) {
    return id === undefined ? roster : missing;
  }
  await loadPluginApp(entry, { hosts: { observe } });
});

const tasks = defineService("tasks:data", {
  count: state({ input: v.object({ list: v.string() }), output: v.number() }),
  clear: remote({ input: v.null(), output: v.boolean() }),
});

it("binds nested components to each mount, keeps equivalent inputs subscribed and releases replaced watches", async () => {
  const unwatch = vi.fn();
  const calls = vi.fn(async (_id: string, method: string, input: unknown) =>
    method === "data.clear"
      ? true
      : JSON.stringify(input) === '{"list":"new"}'
        ? 2
        : 1,
  );
  const entry = definePlugin({
    runtime: "app",
    inject: { ui: slots, tasks },
    apply(ctx) {
      ctx.ui.register(navigation, {
        id: "counts",
        title: "Counts",
        icon: "ListTodo",
        path: "counts",
        component: Page,
      });
    },
  });
  const useBB = createContextHook<typeof entry>();
  function Page() {
    const [list, setList] = useState("old");
    return (
      <>
        <button onClick={() => setList("new")}>change</button>
        <Count list={list} />
      </>
    );
  }
  const renders = vi.fn();
  function Count({ list }: { list: string }) {
    const ctx = useBB();
    expectTypeOf(ctx).not.toHaveProperty("legacy");
    expectTypeOf(ctx).not.toHaveProperty("slots");
    expectTypeOf(ctx.ui.register).toBeFunction();
    const value = useObserve(ctx.tasks.count({ list }));
    renders(list, value.status);
    expectTypeOf(value).toEqualTypeOf<StreamSnapshot<number>>();
    return (
      <button onClick={() => void ctx.tasks.clear()}>
        {value.status === "ready" ? value.data : value.status}
      </button>
    );
  }
  const first = await loadPluginApp(entry, {
    remote: {
      signal: new AbortController().signal,
      call: calls,
      onInvalidate: () => unwatch,
    },
  });
  const other = vi.fn(async () => 3);
  const second = await loadPluginApp(entry, {
    remote: { signal: new AbortController().signal, call: other },
  });
  const page = renderSlot(first.navPanels[0]!, { subPath: "" });
  fireEvent.click(await page.findByText("1"));
  await waitFor(() => expect(calls).toHaveBeenCalledTimes(2));
  expect(calls.mock.calls[1]?.[1]).toBe("data.clear");
  expect(unwatch).not.toHaveBeenCalled();
  fireEvent.click(page.getByText("change"));
  await page.findByText("2");
  expect(calls).toHaveBeenCalledTimes(3);
  expect(unwatch).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  page.unmount();
  expect(unwatch).toHaveBeenCalledTimes(2);
  const replacement = renderSlot(second.navPanels[0]!, { subPath: "" });
  await replacement.findByText("3");
  expect(other).toHaveBeenCalledOnce();
  expect(renders.mock.calls).toEqual(
    ["old", "new", "old"].flatMap((list) => [
      [list, "loading"],
      [list, "ready"],
    ]),
  );
});

it("binds the installed service to a nested composer banner until unmount", async () => {
  const entry = definePlugin({
    runtime: "app",
    inject: ["slots", tasks],
    apply(ctx) {
      ctx.slots.register(composerCustomization, {
        id: "counts",
        banners: [{ id: "counter", component: Counter }],
      });
    },
  });
  function Counter() {
    const ctx = usePluginContext<typeof entry>();
    const snapshot = useObserve(ctx.data.count({ list: "banner" }));
    return (
      <span>{snapshot.status === "ready" ? snapshot.data : "pending"}</span>
    );
  }
  const stop = vi.fn();
  const app = await loadPluginApp(entry, {
    remote: {
      signal: new AbortController().signal,
      call: async () => 7,
      onInvalidate: () => stop,
    },
  });
  const slot = renderSlot(app.composerCustomizations[0]!.banners![0]!, {});
  await slot.findByText("7");
  slot.unmount();
  expect(stop).toHaveBeenCalledOnce();
});

it("rejects foreign outlets and collisions across both registration paths", async () => {
  const actions = defineSlot<{ id: string }>("owner:actions");
  await expect(
    loadPluginApp(
      definePlugin({
        runtime: "app",
        inject: ["slots"],
        apply(ctx) {
          ctx.slots.declare(actions);
        },
      }),
      { pluginId: "other" },
    ),
  ).rejects.toThrow(/owned slot/);
  await expect(
    loadPluginApp(
      definePlugin({
        runtime: "app",
        inject: ["slots", "legacy"],
        apply(ctx) {
          const section = { id: "same", component: () => null };
          ctx.legacy.slots.settingsSection(section);
          ctx.slots.register(settingsSection, section);
        },
      }),
    ),
  ).rejects.toThrow(/duplicate/);
});

it("reuses native field validation and does not give a slot another entry's dependencies", async () => {
  const entry = definePlugin({
    runtime: "app",
    inject: ["slots"],
    apply(ctx) {
      ctx.slots.register(navigation, {
        id: "tasks",
        title: "Tasks",
        icon: "ListTodo",
        path: "tasks",
        sidebar: () => null,
        hideFromNavigation: true,
        component: () => null,
      });
      ctx.slots.register(settingsSection, {
        id: "options",
        page: "mobile",
        component: Options,
      });
    },
  });
  function Options() {
    const ctx = usePluginContext<typeof entry>();
    return (
      <span>{"legacy" in ctx ? "unexpected" : typeof ctx.slots.register}</span>
    );
  }
  const captured = await loadPluginApp(entry);
  expect(captured.navPanels[0]).toMatchObject({
    experimental_hideFromNavigation: true,
    experimental_sidebar: expect.any(Function),
  });
  expect(captured.settingsSections[0]?.experimental_page).toBe("mobile");
  expect(
    renderSlot(captured.settingsSections[0]!, {}).getByText("function"),
  ).toBeTruthy();
});

it("observes only declared app handles and releases on unmount", async () => {
  const entry = definePlugin({
    runtime: "app",
    inject: { work: threads, slots },
    apply(ctx) {
      expect(ctx).not.toHaveProperty("threads");
      expect(ctx).not.toHaveProperty("legacy");
      expectTypeOf(ctx.work).not.toHaveProperty("spawn");
      ctx.slots.register(navigation, {
        id: "live",
        title: "Live",
        icon: "ListTodo",
        path: "live",
        component: Live,
      });
    },
  });
  function Live() {
    const ctx = usePluginContext<typeof entry>();
    const state = useObserve(ctx.work.observe("thread"));
    expectTypeOf(state).toEqualTypeOf<ThreadSnapshot>();
    return <span>{state.status}</span>;
  }
  let snapshot: ThreadSnapshot = { status: "loading", thread: null };
  const release = vi.fn();
  let update = () => {};
  const source = {
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      update = notify;
      return release;
    },
  };
  const app = await loadPluginApp(entry, {
    threads: {
      observe(id) {
        expect(id).toBe("thread");
        return source;
      },
    },
  });
  const view = renderSlot(app.navPanels[0]!, { subPath: "" });
  expect(view.getByText("loading")).toBeDefined();
  act(() => {
    snapshot = { status: "notFound", thread: null };
    update();
  });
  expect(view.getByText("notFound")).toBeDefined();
  view.unmount();
  expect(release).toHaveBeenCalledOnce();
});
