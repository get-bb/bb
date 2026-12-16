// @vitest-environment jsdom

import {
  InteractionView,
  type FormProps,
} from "@get-bb/plugin/interaction-view";
import { QuestionFormHostProvider } from "@/components/thread/user-questions/question-form-host-context";
import { afterEach, expect, it, vi } from "vitest";
import { settleLazyModules } from "@/test/lazy-modules";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { z } from "zod";
import {
  defineService,
  describeService,
  method,
  slot,
  state as read,
} from "@get-bb/plugin";
import {
  ThreadView,
  type ThreadViewProps,
  type ThreadActionTabProps,
} from "@get-bb/plugin/thread-view";
import type { PluginRegistrationSet } from "./plugin-slots";
import {
  AppCommands,
  ComposerCommands,
  type ComposerInvocation,
} from "@get-bb/plugin/app-commands";
import { collectPluginAppRegistrations } from "./plugin-app-definition";
import { buildPluginPaletteActions } from "./command-palette/palette-plugin-actions";
import { unavailablePluginActionContext } from "./plugin-action-context-provider";
import { Icon } from "@bb/shared-ui/icon";
import { act } from "@testing-library/react";
import {
  AppIcons,
  ProviderIcons,
  HomeView,
  AppOverlays,
  ThreadDetails,
  MessageLabels,
} from "@get-bb/plugin/app-views";
import { ThreadDecorations } from "@get-bb/plugin/thread-decorations";
import {
  getPluginThreadRowStatus,
  resetPluginThreadRowStatusesForTest,
} from "./plugin-thread-row-status";
import { SettingsView } from "@get-bb/plugin/settings-view";
import {
  definePlugin,
  Outlet,
  useService,
  type Definition,
} from "@get-bb/plugin/app";
import type { AppCatalog, AppRequest } from "@bb/domain/plugin-app-services";
import { PluginSettingsSections } from "@/components/plugin/PluginSettingsSections";
import {
  setPluginSlotRegistrations,
  removePluginSlotRegistrations,
} from "./plugin-slots";
import { PluginContext, usePluginId } from "@/components/plugin/plugin-context";
import { definePluginApp } from "./plugin-app-definition";
import {
  createPluginFrontendReconcileState,
  reconcilePluginFrontends,
  discardPluginFrontends,
  type PluginFrontendCandidate,
  type PluginFrontendReconcileDeps,
} from "./plugin-frontend";
const navigation = vi.hoisted(() => ({
  openTab: vi.fn(() => true),
  toThread: vi.fn(),
  threadId: "composer-thread",
}));
vi.mock("./plugin-sdk-hooks", async (original) => ({
  ...(await original<typeof import("./plugin-sdk-hooks")>()),
  experimental_useAppPanel: () => ({ openTab: navigation.openTab }),
  useComposerView: () => ({
    scope: navigation.threadId
      ? { kind: "thread", threadId: navigation.threadId }
      : { kind: "new-thread" },
  }),
}));
vi.mock("./plugin-navigation-hooks", async (original) => ({
  ...(await original<typeof import("./plugin-navigation-hooks")>()),
  useBbNavigate: () => ({ toThread: navigation.toThread }),
}));

function candidate(pluginId: string, hash: string): PluginFrontendCandidate {
  return {
    pluginId,
    bundle: {
      jsUrl: `/api/v1/plugins/${pluginId}/assets/app.js?h=${hash}`,
      cssUrl: null,
      jsBytes: 1_000,
      hash,
      sdkMajor: 0,
      sdkVersion: "0.1.0",
      compatible: true,
      runtimeSlots: [],
      staticChunkUrls: [],
      lazyChunkUrls: [],
      lazyRuntimeSlots: [],
    },
  };
}

function deps(
  candidates: () => PluginFrontendCandidate[],
): PluginFrontendReconcileDeps {
  return {
    fetchCandidates: async () => ({
      candidates: candidates(),
      startingPluginIds: [],
    }),
    importModule: async () => ({ default: definePluginApp(() => {}) }),
    importRetryDelaysMs: [],
    applyCss: () => {},
    prefetchCss: () => {},
    prefetchModule: () => {},
    retainCss: () => () => {},
    resetCrashedSlots: () => {},
    setRegistrations: () => {},
    removeRegistrations: () => {},
    setLoadingPlugins: () => {},
    settlePluginLoad: () => {},
    beginSlotBatch: () => () => {},
    flushSlotBatch: () => {},
    warn: () => {},
    priorityPluginIds: () => [],
    restoredLazyParts: () => [],
    whenScreenPainted: () => Promise.resolve(),
  };
}

const View = defineService(
  "board/view",
  { badge: slot<{ id: string }>() },
  { on: "app" },
);
const Items = defineService("items", {
  touch: method({ id: z.string(), output: z.string() }),
});
const page = definePlugin({
  provides: [View],
  apply(ctx) {
    ctx.provide(View, {});
  },
});
const marked = (pluginId: string, hash: string) => {
  const entry = candidate(pluginId, hash);
  entry.bundle.jsUrl =
    "/api/v1/plugin-app-assets/" + hash + "/app.js?bb_services=1";
  entry.bundle.cssUrl = hash + ".css";
  return entry;
};
function entry(
  pluginId: string,
  hash: string,
  app: Definition,
  v1Owner?: true,
): AppCatalog[number] {
  return {
    pluginId,
    hash,
    declaration: {
      serviceManifest: app.services,
      ...(v1Owner ? { v1Owner } : {}),
    },
    servers: [],
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("enrolls only verified apps, keeps V1 slots, swaps a caller once, and withdraws the contributor independently", async () => {
  const state = createPluginFrontendReconcileState();
  const legacy = candidate("plain", "legacy");
  const owner = marked("board", "page");
  let extension = marked("extension", "reader");
  let candidates = [legacy];
  const host = deps(() => candidates);
  const requests: AppRequest[] = [];
  const grants: AppCatalog[number]["servers"] = [];
  let saved!: (id: string) => Promise<string>;
  const activations: string[] = [];
  const cleanups: string[] = [];
  const definition = (title: string) =>
    definePlugin({
      inject: [View, Items],
      apply(ctx) {
        ctx.boardView.badge.add({
          id: "flag",
          component: function Flag({ id }) {
            return (
              <span>
                {title} {usePluginId()} {id}
              </span>
            );
          },
        });
        ctx.effect(() => {
          saved = ctx.items.touch;
          activations.push(title);
          return () => {
            cleanups.push(title);
          };
        });
        if (title === "broken") throw Error("refused reader");
      },
    });
  let reader = definition("first");
  const describe = () => [
    entry("board", owner.bundle.hash, page, true),
    { ...entry("extension", extension.bundle.hash, reader), servers: grants },
  ];
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as AppRequest;
    requests.push(request);
    if (request.kind === "describe") return Response.json(describe());
    if (request.kind === "method")
      return Response.json({ result: request.args[0] });
    throw Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetch);
  let Page!: ComponentType;
  const fakeLegacy = vi.fn();
  const v1App = vi.fn((Root: ComponentType<{ children?: ReactNode }>) =>
    definePluginApp((app) => {
      const Screen = () => (
        <Root>
          board page
          <Outlet of={View} slot="badge" props={{ id: "t1" }} />
        </Root>
      );
      app.slots.navPanel({
        id: "board",
        title: "Board",
        icon: "ListTodo",
        path: "board",
        component: Screen,
      });
    }),
  );
  const register = vi.fn<PluginFrontendReconcileDeps["setRegistrations"]>(
    (id, ui) => {
      if (id === "board") Page = ui.navPanels[0].component as ComponentType;
    },
  );
  host.setRegistrations = register;
  host.removeRegistrations = vi.fn();
  const imports = vi.fn(async (url: string) => {
    if (url === legacy.bundle.jsUrl)
      return { default: definePluginApp(() => {}) };
    if (url === owner.bundle.jsUrl) return { default: page, v1App };
    if (url === extension.bundle.jsUrl)
      return { default: reader, v1App: fakeLegacy };
    throw Error("Unexpected URL: " + url);
  });
  host.importModule = imports;
  host.applyCss = vi.fn();
  host.settlePluginLoad = vi.fn();
  const run = async () =>
    settleLazyModules(reconcilePluginFrontends(state, host));
  try {
    await run();
    expect(fetch).not.toHaveBeenCalled();
    expect(imports).toHaveBeenCalledOnce();
    candidates = [extension, legacy, owner];
    await run();
    expect(v1App).toHaveBeenCalledOnce();
    expect(register.mock.calls.map(([id]) => id)).toEqual(["plain", "board"]);
    expect(imports).not.toHaveBeenCalledWith(extension.bundle.jsUrl);
    expect(host.settlePluginLoad).toHaveBeenCalledWith("extension");
    render(<Page />);
    expect(screen.getByText("board page")).toBeDefined();
    const first = crypto.randomUUID();
    grants.push({
      binding: first,
      contract: describeService(Items),
      providerId: "store",
    });
    await run();
    expect(screen.getByText("first extension t1")).toBeDefined();
    const one = saved;
    expect(await one("t1")).toBe("t1");
    await run();
    expect(saved).toBe(one);
    expect(activations).toEqual(["first"]);
    reader = definition("broken");
    extension = marked("extension", "broken");
    candidates[0] = extension;
    await run();
    expect(state.diagnostics.get("extension")).toMatchObject({
      status: "failed",
      active: { hash: "reader" },
      lastFailure: { message: "refused reader" },
    });
    expect(screen.getByText("first extension t1")).toBeDefined();
    expect(cleanups).toEqual([]);
    expect(host.applyCss).not.toHaveBeenCalledWith("extension", "broken.css");
    reader = definition("second");
    extension = marked("extension", "second");
    candidates[0] = extension;
    const second = crypto.randomUUID();
    grants[0] = { ...grants[0], binding: second };
    await run();
    expect(activations).toEqual(["first", "second"]);
    expect(cleanups).toEqual(["first"]);
    expect(screen.getByText("second extension t1")).toBeDefined();
    expect(screen.queryByText("first extension t1")).toBeNull();
    await expect(one("stale")).rejects.toThrow();
    expect(await saved("t2")).toBe("t2");
    expect(
      requests.filter((r) => r.kind === "method").map((r) => r.binding),
    ).toEqual([first, second]);
    expect(fakeLegacy).not.toHaveBeenCalled();
    expect(v1App).toHaveBeenCalledOnce();
    candidates = [owner, legacy];
    await run();
    expect(screen.queryByText("second extension t1")).toBeNull();
    expect(screen.getByText("board page")).toBeDefined();
    expect(cleanups).toEqual(["first", "second"]);
    expect(host.applyCss).toHaveBeenCalledWith("extension", null);
    expect(host.removeRegistrations).not.toHaveBeenCalled();
    candidates = [legacy];
    await run();
    expect(host.removeRegistrations).toHaveBeenCalledExactlyOnceWith("board");
    expect(screen.queryByText("board page")).toBeNull();
    expect(state.diagnostics.get("plain")?.status).toBe("active");
  } finally {
    discardPluginFrontends(state, host);
  }
});

it("does not evaluate a stale catalog entry, run a waiting reader as V1 or take down an unrelated app", async () => {
  const state = createPluginFrontendReconcileState();
  const legacy = candidate("plain", "legacy");
  const owner = marked("board", "page");
  const extra = marked("extra", "extra");
  const host = deps(() => [owner, extra, legacy]);
  const deployed = entry("board", "outdated", page, true);
  const waiting = definePlugin({ inject: [View], apply() {} });
  const catalog: AppCatalog = [deployed, entry("extra", "extra", waiting)];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(catalog)),
  );
  const register = vi.fn();
  host.setRegistrations = register;
  host.warn = vi.fn();
  const imports = vi.fn(async (url: string) => {
    if (url === legacy.bundle.jsUrl)
      return { default: definePluginApp(() => {}) };
    if (url === owner.bundle.jsUrl)
      return { default: page, v1App: () => definePluginApp(() => {}) };
    return { default: page };
  });
  host.importModule = imports;
  try {
    await settleLazyModules(reconcilePluginFrontends(state, host));
    expect(imports).toHaveBeenCalledExactlyOnceWith(legacy.bundle.jsUrl);
    expect(state.diagnostics.get("board")?.status).toBe("failed");
    expect(state.diagnostics.get("extra")?.status).toBe("failed");
    deployed.hash = "page";
    await settleLazyModules(reconcilePluginFrontends(state, host));
    expect(state.diagnostics.get("board")?.status).toBe("active");
    expect(state.diagnostics.get("extra")?.lastFailure?.message).toContain(
      "differ",
    );
    expect(register.mock.calls.map(([id]) => id)).toEqual(["plain", "board"]);
  } finally {
    discardPluginFrontends(state, host);
  }
});

it("publishes app and composer commands through the palette as a unit, scoped to one activation and invocation", async () => {
  const state = createPluginFrontendReconcileState();
  const pluginId = "pilot";
  const item = marked(pluginId, "one");
  let candidates = [item];
  const host = deps(() => candidates);
  const installed: PluginRegistrationSet[] = [];
  host.setRegistrations = vi.fn<
    PluginFrontendReconcileDeps["setRegistrations"]
  >((id, set) => {
    expect(id).toBe(pluginId);
    installed.push(set);
  });
  host.removeRegistrations = vi.fn();
  const shortcut = { key: "c" };
  const appCommand = {
    id: "create",
    title: "Create",
    defaultShortcut: shortcut,
  };
  const composerCommand = {
    id: "insert",
    title: "Insert",
    scopes: ["thread"] as const,
    defaultShortcut: { key: "i", alt: true },
  };
  const control = collectPluginAppRegistrations(
    definePluginApp((app) => {
      app.slots.commandPaletteAction({
        ...appCommand,
        experimental_keyScope: "pluginPage",
        run() {},
      });
      app.composer.experimental_registerCommand({
        ...composerCommand,
        run() {},
      });
    }),
  );
  const invoked = vi.fn();
  const available = vi.fn(() => true);
  let edit!: ComposerInvocation;
  let late!: () => void;
  let release: (() => void) | undefined;
  const make = (name: string) =>
    definePlugin({
      inject: [AppCommands, ComposerCommands, SettingsView],
      apply(ctx) {
        const register = () =>
          ctx.pluginCommands.register({
            ...appCommand,
            keyScope: name === "bare" ? undefined : "pluginPage",
            isAvailable: (target) => target.threadId !== null,
            run(target) {
              invoked(name, target);
            },
          });
        register();
        ctx.pluginComposerCommands.register({
          ...composerCommand,
          id: name === "duplicate" ? "create" : "insert",
          isAvailable: available,
          run(action) {
            edit = action;
            action.focus();
            if (name === "two")
              return new Promise<void>((resolve) => {
                release = resolve;
              }).then(() => action.insertText("sample"));
            action.insertText("sample");
          },
        });
        if (name === "broken") throw Error("refused activation");
        if (name === "two")
          ctx.settingsView.section.add({ id: "side", component: () => null });
        ctx.effect(() => {
          late = register;
        });
      },
    });
  let current = make("one");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json([entry(pluginId, item.bundle.hash, current)]),
    ),
  );
  host.importModule = async () => ({ default: current });
  const run = () => settleLazyModules(reconcilePluginFrontends(state, host));
  const rows = () => installed.at(-1)!.commandPaletteActions!;
  const pair = () => {
    const [app, composer] = rows();
    if (app?.target !== "app" || composer?.target !== "composer")
      throw Error("Expected two commands");
    return { app, composer };
  };
  const focus = vi.fn(),
    insert = vi.fn();
  const scope = {
    kind: "thread",
    threadId: "t",
    projectId: "p",
    environmentId: null,
  };
  const context = {
    composer: {
      scope: { ...scope, private: true },
      layout: "compact",
      isRunning: false,
      isSubmitting: false,
      isEmpty: true,
      text: "private",
      key: "editor",
      focus,
      insert,
    },
  } as unknown as Parameters<ReturnType<typeof pair>["composer"]["run"]>[0];
  try {
    await run();
    expect(installed).toHaveLength(1);
    const first = pair();
    const metadata = (
      list: typeof control.commandPaletteActions | ReturnType<typeof rows>,
    ) => list.map(({ run, isAvailable, ...rest }) => rest);
    expect(metadata(rows())).toEqual(metadata(control.commandPaletteActions));
    expect(late).toThrow(/during activation/);
    const palette = (threadId: string | null) =>
      buildPluginPaletteActions({
        slots: [{ ...first.app, pluginId, generation: 1 }],
        threadId,
        projectId: "p",
        actionContext: unavailablePluginActionContext,
      });
    expect(palette(null)).toEqual([]);
    const [action] = palette("t");
    expect(action?.id).toBe("plugin:pilot/create");
    action!.run();
    expect(invoked).toHaveBeenCalledExactlyOnceWith("one", {
      threadId: "t",
      projectId: "p",
    });
    expect(first.composer.isAvailable?.(context)).toBe(true);
    expect(available).toHaveBeenCalledExactlyOnceWith({
      scope,
      layout: "compact",
      isRunning: false,
      isSubmitting: false,
      isEmpty: true,
    });
    const completed = first.composer.run(context);
    expect(() => edit.insertText("after return")).toThrow(/ended/);
    await completed;
    expect(focus).toHaveBeenCalledOnce();
    expect(insert).toHaveBeenCalledExactlyOnceWith("sample");
    expect(edit).not.toHaveProperty("text");
    expect(() => edit.insertText("again")).toThrow(/ended/);
    await run();
    for (const [bad, diagnostic] of [
      ["bare", /shortcut|key/i],
      ["duplicate", /Duplicate command/],
      ["broken", /refused activation/],
    ] as const) {
      current = make(bad);
      item.bundle.hash = bad;
      await run();
      expect(state.diagnostics.get(pluginId)?.lastFailure?.message).toMatch(
        diagnostic,
      );
      expect(installed).toHaveLength(1);
      expect(palette("t")).toHaveLength(1);
    }
    current = make("two");
    item.bundle.hash = "two";
    await run();
    expect(installed).toHaveLength(2);
    expect(installed[1]!.settingsSections).toHaveLength(1);
    expect(palette("t")).toEqual([]);
    await expect(first.composer.run(context)).rejects.toThrow();
    const second = pair();
    const pending = second.composer.run(context);
    expect(release).toBeDefined();
    candidates = [];
    await run();
    expect(host.removeRegistrations).toHaveBeenCalledExactlyOnceWith(pluginId);
    expect(second.composer.isAvailable?.(context)).toBe(false);
    expect(() => edit.focus()).toThrow();
    release?.();
    await expect(pending).rejects.toThrow();
    expect(insert).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledTimes(2);
  } finally {
    release?.();
    discardPluginFrontends(state, host);
  }
});

it("installs app glyphs and provider artwork independently by kind and restores the original on removal", async () => {
  const state = createPluginFrontendReconcileState();
  const pluginId = "marks";
  const item = marked(pluginId, "first");
  let candidates = [item];
  const host = deps(() => candidates);
  let published: PluginRegistrationSet | undefined;
  host.setRegistrations = (id, set) => {
    published = set;
    setPluginSlotRegistrations(id, set);
  };
  host.removeRegistrations = removePluginSlotRegistrations;
  const make = (mode: string) =>
    definePlugin({
      inject: [AppIcons, ProviderIcons],
      apply(ctx) {
        const art = (name: string) =>
          function Artwork({ className }: { className?: string }) {
            const grant = useService(AppIcons);
            return (
              <svg
                data-testid={mode + "-" + name}
                className={className}
                data-grant={typeof grant.glyph.add}
              />
            );
          };
        ctx.pluginIcons.glyph.add({
          id: "marks/receipt",
          component: art("glyph"),
        });
        ctx.pluginProviderIcons.agentIcon.add({
          id: "same",
          component: art("agent"),
        });
        ctx.pluginProviderIcons.machineIcon.add({
          id: "same",
          component: art("machine"),
        });
        ctx.pluginProviderIcons.environmentIcon.add({
          id: "same",
          component: art("environment"),
        });
        if (mode === "duplicate")
          ctx.pluginIcons.glyph.add({
            id: "marks/receipt",
            component: art("other"),
          });
        if (mode === "bad")
          ctx.pluginProviderIcons.agentIcon.add({
            id: "bad/key",
            component: art("bad"),
          });
      },
    });
  let current = make("first");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json([entry(pluginId, item.bundle.hash, current)]),
    ),
  );
  host.importModule = async () => ({ default: current });
  const run = async (mode: string) => {
    current = make(mode);
    item.bundle.hash = mode;
    await act(async () => {
      await settleLazyModules(reconcilePluginFrontends(state, host));
    });
  };
  const view = render(<Icon name="marks/receipt" fallback="Check" />);
  try {
    await run("first");
    expect(screen.getByTestId("first-glyph").getAttribute("data-grant")).toBe(
      "function",
    );
    const icons = published!.providerIcons!;
    expect(icons.map((row) => [row.providerId, row.providerKind])).toEqual([
      ["same", "agent"],
      ["same", "machine"],
      ["same", "environment"],
    ]);
    const drawings = render(
      <>
        {icons.map(({ providerKind, icon: Art }) => (
          <Art key={providerKind} className="size-3" />
        ))}
      </>,
    );
    for (const kind of ["agent", "machine", "environment"])
      expect(
        screen.getByTestId("first-" + kind).classList.contains("size-3"),
      ).toBe(true);
    drawings.unmount();
    for (const bad of ["duplicate", "bad"]) {
      await run(bad);
      expect(
        state.diagnostics.get(pluginId)?.lastFailure?.message,
      ).toBeTruthy();
      expect(screen.getByTestId("first-glyph")).toBeDefined();
    }
    await run("second");
    expect(screen.getByTestId("second-glyph")).toBeDefined();
    candidates = [];
    await run("removed");
    expect(view.container.querySelector('[data-icon="Check"]')).not.toBeNull();
  } finally {
    discardPluginFrontends(state, host);
    removePluginSlotRegistrations(pluginId);
  }
});
it("projects home, overlay, thread and message slots under the contributor with validated registration metadata", async () => {
  const state = createPluginFrontendReconcileState();
  const pluginId = "display";
  const item = marked(pluginId, "v1");
  let candidates = [item];
  const host = deps(() => candidates);
  const updates: PluginRegistrationSet[] = [];
  host.setRegistrations = vi.fn<
    PluginFrontendReconcileDeps["setRegistrations"]
  >((id, set) => {
    expect(id).toBe(pluginId);
    updates.push(set);
  });
  host.removeRegistrations = vi.fn();
  const group = { group: "usage", order: -2 };
  const ordered = { order: 10 };
  const title = { title: "Resources" };
  const placement = { placement: "actionRow" as const };
  const control = collectPluginAppRegistrations(
    definePluginApp((app) => {
      const component = () => null;
      const slots = app.slots;
      slots.homepageSection({ id: "start", ...title, component });
      slots.experimental_appOverlay({ id: "refresh", component });
      slots.experimental_threadInfoRow({ id: "info", ...group, component });
      slots.experimental_threadInfoSection({
        id: "details",
        ...group,
        component,
      });
      slots.experimental_threadContextCardRow({
        id: "card",
        ...group,
        component,
      });
      slots.experimental_threadContextCardSection({
        id: "more",
        ...group,
        component,
      });
      slots.experimental_threadHeaderRow({
        id: "header",
        ...ordered,
        component,
      });
      slots.experimental_threadHeaderTitle({ id: "title", component });
      slots.experimental_threadRail({ id: "right", ...ordered, component });
      slots.experimental_threadRailOutline({ id: "outline", component });
      slots.experimental_messageMetadata({
        id: "time",
        ...placement,
        component,
      });
    }),
  );
  const seen = new Map<string, object>();
  function capture(id: string) {
    return function Capture(props: object) {
      const details = useService(ThreadDetails);
      seen.set(id, props);
      return (
        <span>
          {typeof details.rail.add}:{id}
        </span>
      );
    };
  }
  const make = (mode: string) =>
    definePlugin({
      inject: [ThreadDetails, HomeView, AppOverlays, MessageLabels],
      apply(ctx) {
        const details = ctx.threadsDetails;
        ctx.pluginHome.homeSection.add({
          id: "start",
          options: mode === "title" ? { title: "" } : title,
          component: capture("start"),
        });
        ctx.pluginOverlays.overlay.add({
          id: "refresh",
          component: capture("refresh"),
        });
        details.infoRow.add({
          id: "info",
          options: group,
          component: capture("info"),
        });
        details.infoSection.add({
          id: "details",
          options: group,
          component: capture("details"),
        });
        details.cardRow.add({
          id: "card",
          options: group,
          component: capture("card"),
        });
        details.cardSection.add({
          id: "more",
          options: mode === "group" ? { group: "" } : group,
          component: capture("more"),
        });
        details.headerRow.add({
          id: "header",
          options: ordered,
          component: capture("header"),
        });
        details.headerTitle.add({ id: "title", component: capture("title") });
        details.rail.add({
          id: "right",
          options: mode === "order" ? { order: Infinity } : ordered,
          component: capture("right"),
        });
        details.railOutline.add({
          id: "outline",
          component: capture("outline"),
        });
        ctx.threadsMessageLabels.messageLabel.add({
          id: "time",
          options:
            mode === "placement" ? { placement: "bad" as never } : placement,
          component: capture("time"),
        });
      },
    });
  let current = make("ok");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json([entry(pluginId, item.bundle.hash, current)]),
    ),
  );
  host.importModule = async () => ({ default: current });
  const run = () => settleLazyModules(reconcilePluginFrontends(state, host));
  try {
    await run();
    expect(updates).toHaveLength(1);
    const set = updates[0]!;
    for (const key of [
      "homepageSections",
      "appOverlays",
      "threadInfoRows",
      "threadInfoSections",
      "threadContextCardRows",
      "threadContextCardSections",
      "threadHeaderRows",
      "threadHeaderTitles",
      "threadRails",
      "threadRailOutlines",
      "messageMetadata",
    ] as const) {
      expect(set[key]).toEqual([
        { ...control[key][0], component: expect.any(Function) },
      ]);
    }
    const Home = set.homepageSections[0]!.component;
    const Overlay = set.appOverlays![0]!.component;
    const Rail = set.threadRails![0]!.component;
    const Outline = set.threadRailOutlines![0]!.component;
    const Label = set.messageMetadata![0]!.component;
    const panels = [
      set.threadInfoRows!,
      set.threadInfoSections!,
      set.threadContextCardRows!,
      set.threadContextCardSections!,
      set.threadHeaderRows!,
      set.threadHeaderTitles!,
    ];
    const position = {
      threadId: "thread",
      projectId: "project",
      environment: { id: "env", secret: "ignore" },
      unrelated: true,
    };
    const common = {
      id: "message",
      threadId: "thread",
      createdAt: 10,
      messageSeq: 5,
      turnId: null,
    };
    const user = {
      ...common,
      role: "user" as const,
      initiator: "agent" as const,
    };
    const assistant = { ...common, role: "assistant" as const };
    const view = render(
      <>
        <Home projectId={null} />
        <Overlay />
        <Rail {...position} visible={false} />
        <Outline {...position} environment={null} visible />
        {panels.map(([item]) => {
          const Panel = item!.component;
          return <Panel key={item!.id} {...position} />;
        })}
        <Label message={{ ...user, text: "ignore" } as typeof user} />
      </>,
    );
    expect(screen.getAllByText(/^function:/)).toHaveLength(11);
    expect(seen.get("start")).toEqual({ projectId: null });
    expect(seen.get("refresh")).toEqual({});
    const snapshot = {
      threadId: "thread",
      projectId: "project",
      environmentId: "env",
    };
    expect(seen.get("right")).toEqual({ ...snapshot, visible: false });
    expect(seen.get("outline")).toEqual({
      ...snapshot,
      environmentId: null,
      visible: true,
    });
    for (const id of ["info", "details", "card", "more", "header", "title"])
      expect(seen.get(id)).toEqual(snapshot);
    expect(seen.get("time")).toEqual({ message: user });
    view.rerender(
      <Label
        message={{ ...assistant, initiator: "user" } as typeof assistant}
      />,
    );
    expect(seen.get("time")).toEqual({ message: assistant });
    for (const bad of ["title", "group", "order", "placement"]) {
      current = make(bad);
      item.bundle.hash = bad;
      await run();
      expect(
        state.diagnostics.get(pluginId)?.lastFailure?.message,
      ).toBeTruthy();
      expect(updates).toHaveLength(1);
      expect(screen.getByText("function:time")).toBeDefined();
    }
    current = make("ok");
    item.bundle.hash = "v2";
    await run();
    expect(updates).toHaveLength(2);
    candidates = [];
    await run();
    expect(host.removeRegistrations).toHaveBeenCalledExactlyOnceWith(pluginId);
  } finally {
    discardPluginFrontends(state, host);
  }
});
it("releases app styles and reports effect failures including untyped async starts", async () => {
  const state = createPluginFrontendReconcileState();
  const id = "bad-effects";
  const item = marked(id, "one");
  let candidates = [item];
  const host = deps(() => candidates);
  const release = vi.fn();
  const late = vi.fn();
  host.retainCss = vi.fn(() => release);
  host.warn = vi.fn();
  const app = definePlugin({
    apply(ctx) {
      ctx.effect(() => {
        throw Error("startup failed");
      });
      ctx.effect((async () => {
        throw Error("async error");
      }) as never);
      ctx.effect((async () => late) as never);
      ctx.effect(() => async () => {
        throw Error("cleanup failed");
      });
    },
  });
  host.importModule = async () => ({ default: app });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([entry(id, item.bundle.hash, app)])),
  );
  const run = () => settleLazyModules(reconcilePluginFrontends(state, host));
  try {
    await run();
    expect(late).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledTimes(3);
    expect(host.warn).toHaveBeenCalledWith(
      expect.stringContaining("App effects must start synchronously"),
    );
    expect(host.warn).toHaveBeenCalledWith(
      expect.stringContaining("async error"),
    );
    expect(host.warn).toHaveBeenCalledWith(
      expect.stringContaining("startup failed"),
    );
    candidates = [];
    await run();
    expect(host.warn).toHaveBeenCalledWith(
      expect.stringContaining("cleanup failed"),
    );
    expect(release).toHaveBeenCalledTimes(4);
    expect(late).toHaveBeenCalledOnce();
  } finally {
    discardPluginFrontends(state, host);
  }
});

it("retains styles for committed effects and hands the same row from V1 to a service generation and back", async () => {
  const state = createPluginFrontendReconcileState();
  const id = "activity";
  const legacy = candidate(id, "legacy");
  const item = marked(id, "first");
  let candidates = [legacy];
  const host = deps(() => candidates);
  const leases = new Set<symbol>();
  const release = vi.fn();
  host.retainCss = vi.fn((pluginId) => {
    expect(pluginId).toBe(id);
    const key = Symbol(id);
    leases.add(key);
    return () => {
      release(key);
      leases.delete(key);
    };
  });
  const badge = (label: string) => ({
    icon: "Check",
    label,
    tone: "running" as const,
  });
  const row = () => getPluginThreadRowStatus("t");
  const log: string[] = [];
  const before = definePluginApp((app) => {
    app.contentScripts.register({
      id: "activity",
      mount(context) {
        context.experimental_setThreadRowStatus!("t", badge("legacy"));
        log.push("legacy:on");
        return () => {
          log.push("legacy:off:" + context.signal.aborted);
        };
      },
    });
  });
  let paint!: (label: string) => void;
  const make = (version: string) =>
    definePlugin({
      inject: [ThreadDecorations],
      apply(ctx) {
        if (version === "draft")
          ctx.threadsDecorations.set("t", badge("invalid"));
        ctx.effect(() => {
          log.push(version + ":on");
          paint = (label) => ctx.threadsDecorations.set("t", badge(label));
          paint(version);
          return async () => {
            await Promise.resolve();
            log.push(version + ":off:" + ctx.signal.aborted);
          };
        });
        if (version === "broken") throw Error("Reject this app");
      },
    });
  let current = make("first");
  host.importModule = async (url) =>
    url === legacy.bundle.jsUrl ? { default: before } : { default: current };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([entry(id, item.bundle.hash, current)])),
  );
  const run = () => settleLazyModules(reconcilePluginFrontends(state, host));
  try {
    await run();
    expect(row()).toEqual(badge("legacy"));
    candidates = [item];
    await run();
    expect(row()).toEqual(badge("first"));
    expect(log).toEqual(["legacy:on", "first:on", "legacy:off:true"]);
    const saved = paint;
    expect(() => saved("")).toThrow();
    expect(row()).toEqual(badge("first"));
    await run();
    for (const invalid of ["broken", "draft"]) {
      current = make(invalid);
      item.bundle.hash = invalid;
      await run();
      expect(state.diagnostics.get(id)?.lastFailure).toBeTruthy();
      expect(leases.size).toBe(1);
      expect(row()).toEqual(badge("first"));
    }
    item.bundle.hash = "second";
    current = make("second");
    await run();
    expect(() => saved("stale")).toThrow();
    expect(row()).toEqual(badge("second"));
    expect(log.slice(3)).toEqual(["second:on", "first:off:true"]);
    expect(leases.size).toBe(1);
    candidates = [legacy];
    await run();
    expect(log.slice(-2)).toEqual(["second:off:true", "legacy:on"]);
    expect(row()).toEqual(badge("legacy"));
    candidates = [];
    await run();
    expect(log.at(-1)).toBe("legacy:off:true");
    expect(row()).toBeNull();
    expect(leases.size).toBe(0);
    expect(release).toHaveBeenCalledTimes(4);
  } finally {
    discardPluginFrontends(state, host);
    resetPluginThreadRowStatusesForTest();
  }
});
it("publishes committed settings sections through the host collector, without leaking failed or replaced entries", async () => {
  const state = createPluginFrontendReconcileState();
  const pluginId = "pilot";
  const item = marked(pluginId, "one");
  let candidates = [item];
  const host = deps(() => candidates);
  const sections = new Map<string, ComponentType>();
  host.setRegistrations = vi.fn<
    PluginFrontendReconcileDeps["setRegistrations"]
  >((id, set) => {
    for (const section of set.settingsSections)
      sections.set(id + "/" + section.id, section.component);
  });
  host.removeRegistrations = vi.fn();
  const make = (name: string) =>
    definePlugin({
      inject: [SettingsView],
      apply(ctx) {
        ctx.settingsView.section.add({
          id: "panel",
          component: () => <div>{name}</div>,
        });
        if (name === "broken") throw Error("refused setup");
      },
    });
  let current = make("one");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json([entry(pluginId, item.bundle.hash, current)]),
    ),
  );
  host.importModule = async () => ({ default: current });
  const run = () => settleLazyModules(reconcilePluginFrontends(state, host));
  try {
    await run();
    expect(host.setRegistrations).toHaveBeenCalledOnce();
    const First = sections.get("pilot/panel")!;
    const view = render(<First />);
    expect(screen.getByText("one")).toBeDefined();
    await run();
    expect(host.setRegistrations).toHaveBeenCalledOnce();
    item.bundle.hash = "bad";
    current = make("broken");
    await run();
    expect(state.diagnostics.get(pluginId)?.lastFailure?.message).toContain(
      "refused setup",
    );
    expect(screen.getByText("one")).toBeDefined();
    expect(host.setRegistrations).toHaveBeenCalledOnce();
    item.bundle.hash = "two";
    current = make("two");
    await run();
    const Second = sections.get("pilot/panel")!;
    view.rerender(<Second />);
    expect(screen.getByText("two")).toBeDefined();
    expect(host.setRegistrations).toHaveBeenCalledTimes(2);
    candidates = [];
    await run();
    expect(host.removeRegistrations).toHaveBeenCalledExactlyOnceWith(pluginId);
  } finally {
    discardPluginFrontends(state, host);
  }
});

it("publishes only committed form renderers and revokes answers, cancellation and shortcuts with their mount", async () => {
  const state = createPluginFrontendReconcileState();
  const id = "review-labels";
  let candidates = [marked(id, "one")];
  const host = deps(() => candidates);
  const registrations: PluginRegistrationSet[] = [];
  host.setRegistrations = (owner, set) => {
    expect(owner).toBe(id);
    registrations.push(set);
  };
  host.removeRegistrations = vi.fn();
  const seen = new Map<string, FormProps>();
  const make = (version: string) =>
    definePlugin({
      inject: [InteractionView],
      apply(ctx) {
        function Form(props: FormProps) {
          const client = useService(InteractionView);
          const { interaction } = props;
          seen.set(interaction.id, props);
          return (
            <span>
              {[
                usePluginId(),
                version,
                interaction.id,
                interaction.threadId,
                props.density,
                props.promptShownAbove,
                typeof client.form.add,
              ].join(":")}
            </span>
          );
        }
        const slot = {
          id: version === "bad" ? "invalid/name" : "pick",
          component: Form,
        };
        ctx.interactionsView.form.add(slot);
        if (version === "duplicate") ctx.interactionsView.form.add(slot);
      },
    });
  let app = make("one");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(candidates.map((c) => entry(id, c.bundle.hash, app))),
    ),
  );
  host.importModule = async () => ({ default: app });
  const run = () => settleLazyModules(reconcilePluginFrontends(state, host));
  try {
    await run();
    expect(
      registrations,
      state.diagnostics.get(id)?.lastFailure?.message,
    ).toHaveLength(1);
    expect(registrations[0].pendingInteractions).toMatchObject([
      { id: "pick" },
    ]);
    const First = registrations[0].pendingInteractions![0].component;
    const submit = vi.fn(async () => {}),
      cancel = vi.fn(async () => {});
    const unregister = vi.fn();
    const choices = vi.fn((_fn: (n: number) => boolean) => unregister);
    const actions = vi.fn(
      (_fn: (action: "submit" | "cancel" | "previous" | "next") => boolean) =>
        unregister,
    );
    const renderForm = (key: string, owner = id, Component = First) => (
      <QuestionFormHostProvider
        value={{
          density: "compact",
          promptShownAbove: "Label?",
          shortcuts: new Map([["0", { label: "1", ariaKeyshortcuts: "1" }]]),
          actionShortcuts: new Map(),
          registerChoiceHandler: choices,
          registerActionHandler: actions,
        }}
      >
        <PluginContext.Provider value={owner}>
          <Component
            interaction={{
              id: key,
              threadId: "child",
              title: "Label",
              payload: { label: "Proposal" },
              createdAt: 123,
              expiresAt: 456,
            }}
            submit={submit}
            cancel={cancel}
          />
        </PluginContext.Provider>
      </QuestionFormHostProvider>
    );
    const root = render(renderForm("other", "not-owner"));
    await settleLazyModules();
    expect(seen.size).toBe(0);
    root.rerender(renderForm("q1"));
    await settleLazyModules();
    expect(
      screen.getByText("review-labels:one:q1:child:compact:Label?:function"),
    ).toBeDefined();
    const first = seen.get("q1")!;
    expect(first.interaction).toMatchObject({
      payload: { label: "Proposal" },
      createdAt: 123,
      expiresAt: 456,
    });
    expect(first.shortcuts.get("0")?.label).toBe("1");
    const handle = vi.fn(() => true);
    first.onAction(handle);
    first.onChoice(handle);
    expect(choices.mock.calls[0][0](0)).toBe(true);
    expect(actions.mock.calls[0][0]("previous")).toBe(true);
    root.rerender(renderForm("q1", "foreign"));
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(choices.mock.calls[0][0](0)).toBe(false);
    expect(handle).toHaveBeenCalledTimes(2);
    await expect(first.submit({ label: "stale" })).rejects.toThrow();
    await expect(first.cancel()).rejects.toThrow();
    expect(submit).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    root.rerender(renderForm("q1"));
    const remounted = seen.get("q1")!;
    await expect(first.submit("old")).rejects.toThrow();
    root.rerender(renderForm("q2"));
    await expect(remounted.submit("old")).rejects.toThrow();
    const second = seen.get("q2")!;
    for (const failure of ["bad", "duplicate"]) {
      app = make(failure);
      candidates = [marked(id, failure)];
      await run();
      expect(state.diagnostics.get(id)?.lastFailure).toBeDefined();
      expect(registrations).toHaveLength(1);
    }
    await expect(
      Reflect.apply(second.submit, null, [{ label: Infinity }]),
    ).rejects.toThrow();
    expect(submit).not.toHaveBeenCalled();
    submit.mockRejectedValueOnce(Error("offline"));
    await expect(second.submit("Proposal")).rejects.toThrow("offline");
    const sending = second.submit({ label: "Issue" });
    const done = second.onAction(handle);
    expect(actions.mock.calls[1][0]("submit")).toBe(false);
    done();
    await expect(second.cancel()).rejects.toThrow();
    await sending;
    expect(submit.mock.calls).toEqual([["Proposal"], [{ label: "Issue" }]]);
    expect(cancel).not.toHaveBeenCalled();
    root.rerender(renderForm("q3"));
    const third = seen.get("q3")!;
    const release = third.onChoice(handle);
    app = make("two");
    candidates = [marked(id, "two")];
    await run();
    expect(registrations).toHaveLength(2);
    await expect(third.cancel()).rejects.toThrow();
    expect(() => third.onAction(handle)).toThrow();
    expect(choices.mock.calls[1][0](1)).toBe(false);
    release();
    release();
    const Next = registrations[1].pendingInteractions![0].component;
    root.rerender(renderForm("q4", id, Next));
    expect(unregister).toHaveBeenCalledTimes(4);
    await seen.get("q4")!.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    root.rerender(renderForm("q5", id, Next));
    const pending = seen.get("q5")!;
    candidates = [];
    await run();
    await expect(pending.submit("missing")).rejects.toThrow();
    expect(host.removeRegistrations).toHaveBeenCalledExactlyOnceWith(id);
    expect(submit).toHaveBeenCalledTimes(2);
  } finally {
    discardPluginFrontends(state, host);
  }
});

it("publishes thread banners, directives and tabs with settings, refusing invalid replacements as a unit", async () => {
  const state = createPluginFrontendReconcileState();
  const id = "flows";
  let candidates = [marked(id, "start")];
  const host = deps(() => candidates);
  const published: PluginRegistrationSet[] = [];
  host.setRegistrations = (owner, slots) => {
    expect(owner).toBe(id);
    published.push(slots);
  };
  host.removeRegistrations = vi.fn();
  const seen = new Map<string, ThreadViewProps>();
  function Report(props: {
    kind: string;
    input: ThreadViewProps;
    value: string;
  }) {
    const client = useService(ThreadView);
    const pluginId = usePluginId();
    seen.set(props.kind, props.input);
    return (
      <span>
        {[
          pluginId,
          props.kind,
          props.input.threadId,
          props.value,
          typeof client.actionTab.add,
        ].join(":")}
      </span>
    );
  }
  const make = (mode: string) =>
    definePlugin({
      inject: [SettingsView, ThreadView],
      apply(ctx) {
        ctx.settingsView.section.add({
          id: "preferences",
          component: () => null,
        });
        ctx.threadsView.banner.add({
          id: "runs",
          component: (props) => (
            <Report kind="banner" input={props} value={mode} />
          ),
        });
        ctx.threadsView.directive.add({
          id: mode === "invalid" ? "bad_name" : "run-preview",
          component: (props) => (
            <Report
              kind="directive"
              input={props}
              value={props.source + props.attributes.run}
            />
          ),
        });
        const options = {
          title: "Run",
          icon: "Workflow",
          layout: "flush" as const,
        };
        if (mode === "bad-tab") options.icon = "";
        const item = {
          id: "details",
          options,
          component: (props: ThreadActionTabProps) => (
            <Report
              kind="tab"
              input={props}
              value={JSON.stringify(props.params)}
            />
          ),
        };
        ctx.threadsView.actionTab.add(item);
        options.title = "changed after registration";
        if (mode === "duplicate") ctx.threadsView.actionTab.add(item);
      },
    });
  let app = make("start");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json([entry(id, candidates[0].bundle.hash, app)]),
    ),
  );
  host.importModule = async () => ({ default: app });
  const run = () => settleLazyModules(reconcilePluginFrontends(state, host));
  try {
    await run();
    expect(
      published,
      state.diagnostics.get(id)?.lastFailure?.message,
    ).toHaveLength(1);
    expect(published[0]).toMatchObject({
      settingsSections: [{ id: "preferences" }],
      composerCustomizations: [
        {
          id: "runs",
          scopes: ["thread"],
          banners: [{ id: "runs", chrome: "bare" }],
        },
      ],
      messageDirectives: [{ id: "run-preview" }],
      tabs: [
        {
          id: "details",
          title: "Run",
          icon: "Workflow",
          layout: "flush",
          availability: "action",
          context: { kind: "thread" },
        },
      ],
    });
    await run();
    expect(published).toHaveLength(1);
    const Banner =
      published[0].composerCustomizations![0].banners![0].component;
    const Card = published[0].messageDirectives[0].component;
    const Tab = published[0].tabs![0].component as ComponentType<{
      threadId: string;
      params: { run: string };
      environment: null;
    }>;
    const surfaces = (owner = id) => (
      <PluginContext.Provider value={owner}>
        <Banner />
        <Card
          message={{
            id: "message",
            threadId: "card-thread",
            turnId: null,
            projectId: null,
          }}
          attributes={{ run: "42" }}
          source="card"
          openWorkspaceFile={null}
        />
        <Tab threadId="tab-thread" params={{ run: "42" }} environment={null} />
      </PluginContext.Provider>
    );
    const rendered = render(surfaces());
    await settleLazyModules();
    expect(
      screen.getByText("flows:banner:composer-thread:start:function"),
    ).toBeDefined();
    expect(
      screen.getByText("flows:directive:card-thread:card42:function"),
    ).toBeDefined();
    expect(
      screen.getByText('flows:tab:tab-thread:{"run":"42"}:function'),
    ).toBeDefined();
    rendered.rerender(surfaces("wrong-owner"));
    expect(screen.queryByText(/flows:directive/)).toBeNull();
    expect(screen.queryByText(/wrong-owner/)).toBeNull();
    expect(seen.get("directive")).not.toHaveProperty("message");
    expect(seen.get("tab")).not.toHaveProperty("environment");
    const retained = seen.get("directive")!;
    navigation.threadId = "";
    rendered.rerender(surfaces());
    expect(screen.queryByText(/flows:banner/)).toBeNull();
    const options = { title: "Details", params: { run: "42" } };
    expect(retained.openTab("details", options)).toBe(true);
    expect(navigation.openTab).toHaveBeenCalledExactlyOnceWith({
      tab: {
        context: { kind: "thread" },
        availability: "action",
        id: "details",
      },
      ...options,
    });
    seen.get("tab")!.toThread("worker-thread");
    expect(navigation.toThread).toHaveBeenCalledExactlyOnceWith(
      "worker-thread",
    );
    for (const invalid of ["invalid", "bad-tab", "duplicate"]) {
      candidates = [marked(id, invalid)];
      app = make(invalid);
      await run();
      expect(state.diagnostics.get(id)?.lastFailure?.message).toBeTruthy();
      expect(published).toHaveLength(1);
      expect(host.removeRegistrations).not.toHaveBeenCalled();
    }
    expect(retained.openTab("details", options)).toBe(true);
    candidates = [marked(id, "fresh")];
    app = make("fresh");
    await run();
    expect(published).toHaveLength(2);
    expect(retained.openTab("details", options)).toBe(false);
    retained.toThread("not-called");
    expect(navigation.openTab).toHaveBeenCalledTimes(2);
    expect(navigation.toThread).toHaveBeenCalledTimes(1);
    candidates = [];
    await run();
    expect(host.removeRegistrations).toHaveBeenCalledExactlyOnceWith(id);
  } finally {
    navigation.threadId = "composer-thread";
    discardPluginFrontends(state, host);
  }
});

it("isolates each installed settings owner from invalid, incompatible and reserved declarations", async () => {
  const state = createPluginFrontendReconcileState();
  const section = (id: string) => ({
    id,
    component: function Content() {
      return <span>Section for {usePluginId()}</span>;
    },
  });
  const good = definePlugin({
    inject: [SettingsView],
    apply(ctx) {
      ctx.settingsView.section.add(section("panel"));
    },
  });
  const optional = definePlugin({
    optional: [SettingsView],
    apply(ctx) {
      ctx.inject([SettingsView], (child) =>
        child.settingsView.section.add(section("panel")),
      );
    },
  });
  const bad = definePlugin({
    inject: [SettingsView],
    apply(ctx) {
      ctx.settingsView.section.add(section("panel/escape"));
    },
  });
  const duplicate = definePlugin({
    inject: [SettingsView],
    apply(ctx) {
      ctx.settingsView.section.add(section("panel"));
      ctx.settingsView.section.add(section("panel"));
    },
  });
  const reserved = definePlugin({
    provides: [SettingsView],
    apply(ctx) {
      ctx.provide(SettingsView, {});
    },
  });
  const unsupported = defineService(
    "settings/view",
    { unknownSlot: slot<object>() },
    { on: "app" },
  );
  const mismatch = definePlugin({ inject: [unsupported], apply() {} });
  const modules = new Map(
    Object.entries({ good, bad, duplicate, optional, reserved, mismatch }),
  );
  const candidates = [...modules.keys()].map((id) => marked(id, id));
  const host = deps(() => candidates);
  host.setRegistrations = setPluginSlotRegistrations;
  host.removeRegistrations = removePluginSlotRegistrations;
  const imported: string[] = [];
  host.importModule = async (url) => {
    const id = candidates.find(
      (candidate) => candidate.bundle.jsUrl === url,
    )!.pluginId;
    imported.push(id);
    return { default: modules.get(id) };
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        [...modules].map(([id, definition]) => entry(id, id, definition)),
      ),
    ),
  );
  try {
    await settleLazyModules(reconcilePluginFrontends(state, host));
    const failure = (id: string) =>
      state.diagnostics.get(id)?.lastFailure?.message;
    expect(failure("reserved")).toContain("Reserved core service");
    expect(failure("bad")).toContain("Invalid settings section ID");
    expect(failure("duplicate")).toContain("Duplicate contribution");
    expect(failure("mismatch")).toContain("incompatible member");
    expect(imported.sort()).toEqual(["bad", "duplicate", "good", "optional"]);
    render(
      <>
        {[...modules.keys()].map((id) => (
          <PluginSettingsSections key={id} pluginId={id} />
        ))}
      </>,
    );
    await settleLazyModules();
    expect(screen.getByText("Section for good")).toBeDefined();
    expect(screen.getByText("Section for optional")).toBeDefined();
    expect(screen.getAllByText(/Section for/)).toHaveLength(2);
  } finally {
    cleanup();
    discardPluginFrontends(state, host);
    for (const id of modules.keys()) removePluginSlotRegistrations(id);
  }
});

it.each([false, true])(
  "recovers an offline read even if live channels stayed open (producer: %s)",
  recoverRead,
);
async function recoverRead(producer: boolean) {
  const state = createPluginFrontendReconcileState();
  const Feed = defineService("feed", {
    item: read({ id: z.string(), output: z.string() }),
    save: method({ output: z.boolean() }),
  });
  let latest = "initial";
  let offline = false;
  let commits = 0;
  let value = "";
  let command!: () => Promise<boolean>;
  let watches = 0;
  const app = definePlugin({
    inject: [Feed],
    apply(ctx) {
      ctx.effect(() => {
        commits++;
        command = ctx.feed.save;
        const observation = ctx.feed.item("a");
        return observation.subscribe(() => {
          const result = observation.getSnapshot();
          value = result.status === "ready" ? result.data : result.status;
        });
      });
    },
  });
  const item = entry("reader", "v1", app);
  const binding = crypto.randomUUID();
  item.servers.push({
    ...(producer ? { producers: ["item"] } : {}),
    contract: describeService(Feed),
    providerId: "owner",
    binding,
  });
  const host = deps(() => [marked("reader", "v1")]);
  host.importModule = async () => ({ default: app });
  let attempts = 0;
  let invalidate!: () => void;
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as AppRequest;
    if (request.kind === "describe") return Response.json([item]);
    if (request.kind === "watch") {
      const keyed = request.targets[0]!;
      expect(keyed.query?.args).toEqual(producer ? ["a"] : undefined);
      expect(request.targets).toHaveLength(1);
      watches++;
      return new Response(
        new ReadableStream({
          start(controller) {
            const push = (message: object) =>
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify(message) + "\n"),
              );
            invalidate = () =>
              push({
                kind: "update",
                binding,
                member: "item",
                value: "a",
                key: keyed.query?.key,
              });
            init.signal!.addEventListener("abort", () => controller.close(), {
              once: true,
            });
            push({ kind: "ready" });
          },
        }),
      );
    }
    if (request.kind === "method") attempts++;
    if (offline) throw TypeError("offline");
    if (request.kind === "method") return Response.json({ result: true });
    return Response.json(
      request.reads.map(({ key }) => ({ key, data: latest })),
    );
  });
  vi.stubGlobal("fetch", send);
  try {
    await settleLazyModules(reconcilePluginFrontends(state, host));
    await vi.waitFor(() => expect(value).toBe("initial"));
    offline = true;
    latest = "renamed";
    invalidate();
    await expect(command()).rejects.toThrow("offline");
    await vi.waitFor(() => expect(value).toBe("error"));
    offline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(value).toBe("renamed"));
    expect(commits).toBe(1);
    expect(watches).toBe(2);
    expect(attempts).toBe(1);
  } finally {
    discardPluginFrontends(state, host);
  }
  const count = send.mock.calls.length;
  window.dispatchEvent(new Event("online"));
  await Promise.resolve();
  expect(send).toHaveBeenCalledTimes(count);
}
