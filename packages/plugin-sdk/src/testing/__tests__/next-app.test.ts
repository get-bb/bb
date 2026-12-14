import { it, expect, expectTypeOf, vi } from "vitest";
import {
  definePlugin,
  providers,
  slots,
  legacy,
  type AppContext,
  type AppOutlet,
} from "../../next.js";
import {
  collectPluginAppRegistrations as collect,
  registeredComponents,
} from "../../internal/plugin-app-collector.js";
import { loadPluginApp } from "../app.js";
import { experimental_lazy } from "../../app.js";

it("exposes the builder only under its declared alias and reports the token", () => {
  const entry = definePlugin({
    runtime: "app",
    inject: { builder: legacy },
    apply(ctx) {
      expectTypeOf(ctx).not.toHaveProperty("legacy");
      expectTypeOf(ctx).not.toHaveProperty("slots");
      expect(ctx).not.toHaveProperty("legacy");
      expect(ctx).not.toHaveProperty("slots");
      expect(ctx.builder.slots).toBeDefined();
    },
  });
  expect(entry.inject).toEqual({ builder: "@bb/legacy" });
  collect(entry);
  expect(() =>
    collect(
      definePlugin({
        runtime: "app",
        inject: { remote: legacy },
        apply() {},
      }),
    ),
  ).toThrow(/Reserved/);
});

it("waits for lazy parts that close over an outlet during collection", async () => {
  const loaded = vi.fn();
  await loadPluginApp(
    definePlugin({
      runtime: "app",
      inject: ["slots", "legacy"],
      apply(ctx) {
        const Items = ctx.slots.declare("items");
        ctx.legacy.slots.settingsSection({
          id: "demo",
          component: experimental_lazy(async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            loaded(Items);
            return { default: () => null };
          }),
        });
      },
    }),
  );
  expect(loaded).toHaveBeenCalledOnce();
});

it("collects fresh child outlets and legacy slots without running effects", async () => {
  const component = ({ value }: { value: number }) => String(value);
  const mount = vi.fn(() => vi.fn());
  let late: AppContext<{ slots: typeof slots }> | undefined;
  const entry = definePlugin({
    runtime: "app",
    inject: ["slots", "legacy"],
    apply(ctx) {
      late = ctx;
      const Extra = ctx.slots.declare<{ value: number }>("extras");
      expectTypeOf(Extra).toEqualTypeOf<AppOutlet<{ value: number }>>();
      ctx.slots.register("demo:extras", { id: "one", component });
      ctx.slots.register("other:extras", { id: "one", component });
      ctx.effect("sync", mount);
      ctx.legacy.slots.settingsSection({ id: "config", component: () => null });
    },
  });
  const first = collect(entry);
  const second = collect(entry);
  expect(first.appSlots[0]).not.toEqual(second.appSlots[0]);
  expect(registeredComponents(first)).toContain(component);
  expect(() => late?.slots.declare("late")).toThrow(/closed/);
  expect(() =>
    late?.slots.register("demo:extras", { id: "late", component }),
  ).toThrow(/closed/);
  expect(() => late?.effect("late", mount)).toThrow(/closed/);
  const captured = await loadPluginApp(entry);
  expect(captured.settingsSections).toHaveLength(1);
  expect(captured.contentScripts).toHaveLength(1);
  expect(mount).not.toHaveBeenCalled();
});

it("rejects duplicate slots, invalid targets, invalid orders and async registration", () => {
  const run =
    (apply: (ctx: AppContext<{ slots: typeof slots }>) => unknown) => () =>
      collect(definePlugin({ runtime: "app", inject: ["slots"], apply }));
  const registration = { id: "one", component: () => null };
  expect(
    run(({ slots }) => {
      slots.declare("one");
      slots.declare("one");
    }),
  ).toThrow(/duplicate/);
  expect(run(({ slots }) => slots.declare("other:one"))).toThrow(/id/);
  expect(
    run(({ slots }) => {
      slots.register("demo:slot", registration);
      slots.register("demo:slot", registration);
    }),
  ).toThrow(/duplicate/);
  expect(
    run(({ slots }) => slots.register("demo:slot:bad", registration)),
  ).toThrow(/plugin-id/);
  expect(
    run(({ slots }) =>
      slots.register("demo:slot", { ...registration, order: Infinity }),
    ),
  ).toThrow(/finite/);
  expect(
    run(({ slots }) =>
      slots.register("demo:slot", {
        ...registration,
        component: null as never,
      }),
    ),
  ).toThrow(/component/);
  expect(run(async () => {})).toThrow(/synchronous/);
});

it("injects a read-only provider roster without leaking server controls", async () => {
  const snapshot = { status: "ready", data: [] } as const;
  const roster = { getSnapshot: () => snapshot, subscribe: () => () => {} };
  const entry = definePlugin({
    runtime: "app",
    inject: { directory: providers },
    apply(ctx) {
      expectTypeOf(ctx.directory).not.toHaveProperty("register");
      expectTypeOf(ctx.directory).not.toHaveProperty("setEnabled");
      expect(ctx.directory).not.toHaveProperty("byId");
      expectTypeOf(ctx.directory).not.toHaveProperty("byId");
      expect(ctx).not.toHaveProperty("providers");
      expect(ctx.directory.observe().getSnapshot()).toBe(snapshot);
    },
  });
  await loadPluginApp(entry, {
    providers: {
      ...{
        byId() {
          throw Error("Unexpected legacy lookup");
        },
      },
      observe: () => roster,
      models() {
        throw Error("Unexpected model lookup");
      },
      state() {
        throw Error("Unexpected state lookup");
      },
      usage() {
        throw Error("Unexpected usage lookup");
      },
    },
  });
});

it("routes aliased navigation to the owning surface and revokes retained commands", async () => {
  const { appActions, scopeAppActions } =
    await import("../../internal/app-actions.js");
  const owner = new AbortController();
  const root = vi.fn(),
    panel = vi.fn();
  const actions = appActions(owner.signal, () => ({
    navigate: {
      toPluginPanel: root,
    } as unknown as import("@get-bb/plugin-sdk").BbNavigate,
  }));
  const context = { go: actions["@bb/navigate"] };
  const current = scopeAppActions(context, () => ({
    navigate: {
      toPluginPanel: panel,
    } as unknown as import("@get-bb/plugin-sdk").BbNavigate,
  })) as typeof context;
  current.go.toPluginPanel("list", { search: "one=1" });
  expect(panel).toHaveBeenCalledWith("list", { experimental_search: "one=1" });
  expect(root).not.toHaveBeenCalled();
  context.go.toPluginPanel("list");
  expect(root).toHaveBeenCalledOnce();
  owner.abort();
  expect(() => current.go.toPluginPanel("list")).toThrow();
  expect(panel).toHaveBeenCalledOnce();
});

it("opens a draft without sending and resolves the active composer on every edit", async () => {
  const { appActions } = await import("../../internal/app-actions.js");
  const controller = new AbortController();
  const toCompose = vi.fn(),
    focus = vi.fn(),
    insert = vi.fn();
  let mounted = false;
  const composer = appActions(controller.signal, () => ({
    navigate: {
      toCompose,
    } as unknown as import("@get-bb/plugin-sdk").BbNavigate,
    composer: mounted
      ? ({
          focus,
          insert,
        } as unknown as import("@get-bb/plugin-sdk").PluginComposerApi)
      : null,
  }))["@bb/composer"];
  expect(composer.focus()).toBe(false);
  composer.open({ initialPrompt: "draft", replacePrompt: true });
  expect(toCompose).toHaveBeenCalledWith({
    initialPrompt: "draft",
    experimental_replacePrompt: true,
  });
  mounted = true;
  expect(composer.focus()).toBe(true);
  expect(focus).toHaveBeenCalledOnce();
  expect(composer.insert([])).toBe(true);
  expect(insert).toHaveBeenCalledWith([]);
  mounted = false;
  expect(composer.insert([])).toBe(false);
  controller.abort();
  expect(() => composer.open()).toThrow();
});

it("uses local split placement for workspace focus without stale actions", async () => {
  const { appActions } = await import("../../internal/app-actions.js");
  const controller = new AbortController(),
    toThread = vi.fn();
  const workspace = appActions(controller.signal, () => ({
    navigate: {
      toThread,
    } as unknown as import("@get-bb/plugin-sdk").BbNavigate,
  }))["@bb/workspace"];
  const ref = workspace.thread("t");
  ref.open();
  ref.focus();
  expect(toThread.mock.calls).toEqual([["t"], ["t", { split: true }]]);
  controller.abort();
  expect(() => ref.focus()).toThrow();
});

it("targets file and terminal intents through the surface and rejects stale opens", async () => {
  const { appActions } = await import("../../internal/app-actions.js");
  const owner = new AbortController();
  const preview = vi.fn(() => true),
    external = vi.fn(() => false),
    terminal = vi.fn(async () => true);
  const nav = appActions(owner.signal, () => ({
    navigate: {
      experimental_openFilePreview: preview,
      experimental_openFileExternally: external,
      experimental_openTerminal: terminal,
    } as unknown as import("@get-bb/plugin-sdk").BbNavigate,
  }))["@bb/navigate"];
  const file = {
    target: { kind: "host" as const, hostId: "h", path: "/file" },
    location: null,
  };
  expect(nav.openFilePreview({ ...file, opener: "pdf" })).toBe(true);
  expect(preview).toHaveBeenCalledWith({ ...file, opener: "pdf" });
  expect(nav.openFileExternally(file)).toBe(false);
  expect(external).toHaveBeenCalledWith(file);
  expect(await nav.openTerminal({ terminalId: "t" })).toBe(true);
  owner.abort();
  await expect(nav.openTerminal({ terminalId: "t" })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(terminal).toHaveBeenCalledOnce();
});
