// @vitest-environment jsdom

import { settleLazyModules } from "@/test/lazy-modules";
import * as graph from "@get-bb/plugin";
import { CORE_PLUGIN_ID } from "@bb/domain";
import { getDefaultStore } from "jotai";
import { pluginPartPickAtom } from "@/lib/plugin-choice-picks";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import * as graphApp from "@get-bb/plugin/app";
import * as graphBbOnly from "@get-bb/plugin/bb-only";
import * as graphEntries from "@get-bb/plugin/bb-only/app";
import { z } from "zod";
import { PluginContext, usePluginId } from "@/components/plugin/plugin-context";
import { HOST_TAILWIND_VERSION } from "@bb/plugin-build/host-tailwind-version";
import type {
  PluginComposerThreadRowStatus,
  PluginContentScriptContext,
  PluginContentScriptRegistration,
} from "@get-bb/plugin-sdk";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  createElement,
  useMemo,
  type ComponentType,
  type ReactElement,
} from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import {
  installForeignDomMutationGuard,
  uninstallForeignDomMutationGuardForTest,
} from "./foreign-dom-mutation-guard";
import { definePluginApp } from "./plugin-app-definition";
import {
  applyPluginCss,
  installPluginRuntime,
  createPluginFrontendReconcileScheduler,
  createPluginFrontendReconcileState,
  discardPluginFrontends,
  fetchFrontendCandidates,
  reconcilePluginFrontends,
  type PluginFrontendCandidate,
  type PluginFrontendCandidates,
  type PluginFrontendReconcileDeps,
} from "./plugin-frontend";
import {
  prefetchPluginCss,
  resetPluginCssForTest,
  retainPluginCss,
} from "./plugin-css";
import {
  beginPluginSlotBatch,
  flushPluginSlotChanges,
  getPluginSlotSnapshot,
  removePluginSlotRegistrations,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  usePluginSlotKind,
} from "./plugin-slots";
import {
  getPluginThreadRowStatus,
  resetPluginThreadRowStatusesForTest,
} from "./plugin-thread-row-status";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { PLUGIN_PANEL_ROUTE_PATH } from "./route-paths";
import { applyAppThemeCss } from "./themes";
import { PluginPanelView } from "@/views/PluginPanelView";
import { makePluginShellSummary } from "@/test/fixtures/plugins";
import { pluginShellSummaryQueryOptions } from "@/hooks/queries/plugin-shell-summary-queries";
import { PLUGIN_SHELL_SUMMARY_VERSION } from "@bb/server-contract";

function candidate(
  pluginId: string,
  hash: string,
  overrides: Partial<PluginFrontendCandidate["bundle"]> = {},
): PluginFrontendCandidate {
  return {
    pluginId,
    bundle: {
      jsUrl: `/api/v1/plugins/${pluginId}/assets/app.js?h=${hash}`,
      cssUrl: `/api/v1/plugins/${pluginId}/assets/app.css?h=${hash}`,
      jsBytes: 1_000,
      hash,
      sdkMajor: 0,
      sdkVersion: "0.1.0",
      compatible: true,
      runtimeSlots: [],
      staticChunkUrls: [],
      lazyChunkUrls: [],
      lazyRuntimeSlots: [],
      ...overrides,
    },
  };
}

function pluginModule(sectionTitle: string): Record<string, unknown> {
  return {
    default: definePluginApp((app) => {
      app.slots.homepageSection({
        id: "section",
        title: sectionTitle,
        component: () => null,
      });
    }),
  };
}

function versionedSectionModule(url: string): Record<string, unknown> {
  const pluginId = /plugins\/([^/]+)\//.exec(url)?.[1] ?? "unknown";
  const version = /[?&]h=([^&]+)/.exec(url)?.[1] ?? "unknown";
  return {
    default: definePluginApp((app) => {
      app.slots.homepageSection({
        id: "section",
        title: version,
        component: () => createElement("div", null, `${pluginId} ${version}`),
      });
    }),
  };
}

function contentScriptModule(
  ...registrations: PluginContentScriptRegistration[]
): Record<string, unknown> {
  return {
    default: definePluginApp((app) => {
      for (const registration of registrations) {
        app.contentScripts.register(registration);
      }
    }),
  };
}

type ThreadRowStatusSetter =
  PluginContentScriptContext["experimental_setThreadRowStatus"];

function runningStatus(label: string): PluginComposerThreadRowStatus {
  return { icon: "AiContentGenerator01", label, tone: "running" };
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetPluginThreadRowStatusesForTest();
  resetPluginSlotStoreForTest();
  resetPluginCssForTest();
  uninstallForeignDomMutationGuardForTest();
});

function renderIntoBody(element: ReactElement): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(element));
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

function MountedHomepageSections() {
  const homepageSections = usePluginSlotKind("homepageSections");
  return createElement(
    "div",
    null,
    ...homepageSections.map((section) =>
      createElement(PluginSlotMount, {
        key: `${section.pluginId}/${section.id}/${section.generation}`,
        pluginId: section.pluginId,
        slotKind: "homepageSection",
        slotId: section.id,
        children: createElement(section.component, { projectId: null }),
      }),
    ),
  );
}

function autoLoadPluginStylesheets(): { loaded: string[]; stop: () => void } {
  const loaded: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (
          !(node instanceof HTMLLinkElement) ||
          (!node.hasAttribute("data-bb-plugin-css") &&
            !node.hasAttribute("data-bb-plugin-css-preload"))
        ) {
          continue;
        }
        queueMicrotask(() => {
          if (!node.isConnected) return;
          loaded.push(node.getAttribute("href") ?? "");
          node.dispatchEvent(new Event("load"));
        });
      }
    }
  });
  observer.observe(document.head, { childList: true });
  const stop = () => observer.disconnect();
  cleanups.push(stop);
  return { loaded, stop };
}

function cssLinks(pluginId: string): HTMLLinkElement[] {
  return [
    ...document.head.querySelectorAll<HTMLLinkElement>(
      `link[data-bb-plugin-css="${pluginId}"]`,
    ),
  ];
}

function cssPreloads(pluginId: string): HTMLLinkElement[] {
  return [
    ...document.head.querySelectorAll<HTMLLinkElement>(
      `link[data-bb-plugin-css-preload="${pluginId}"]`,
    ),
  ];
}

function cssHrefs(pluginId: string): Array<string | null> {
  return cssLinks(pluginId).map((link) => link.getAttribute("href"));
}

function pluginSheet(pluginId: string, version: string): string {
  return `/api/v1/plugins/${pluginId}/assets/app.css?h=${version}&host-tailwind=${HOST_TAILWIND_VERSION}&css-scope=plugin-attribute-v1`;
}

function fireLoad(link: Element | null | undefined): void {
  link?.dispatchEvent(new Event("load"));
}

async function flushAsyncWork(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function jsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function accountPoolListResponse(
  overrides: Parameters<typeof makePluginShellSummary>[0] = {},
): Response {
  return jsonResponse({
    version: PLUGIN_SHELL_SUMMARY_VERSION,
    plugins: [
      makePluginShellSummary({
        id: "account-pool",
        app: { hasApp: true, bundle: candidate("account-pool", "v1").bundle },
        ...overrides,
      }),
    ],
  });
}

interface TestReconcileDeps extends PluginFrontendReconcileDeps {
  fetchCandidates: Mock<() => Promise<PluginFrontendCandidates>>;
  importModule: Mock<(url: string) => Promise<unknown>>;
  removeRegistrations: Mock<typeof removePluginSlotRegistrations>;
  setRegistrations: Mock<typeof setPluginSlotRegistrations>;
}

function makeDeps(initial: PluginFrontendCandidate[] = []): TestReconcileDeps {
  return {
    fetchCandidates: vi.fn(async (): Promise<PluginFrontendCandidates> => ({
      candidates: initial,
      startingPluginIds: [],
    })),
    importModule: vi.fn(async (_url: string): Promise<unknown> =>
      pluginModule("hello"),
    ),
    importRetryDelaysMs: [],
    applyCss: vi.fn(),
    prefetchCss: vi.fn(),
    prefetchModule: vi.fn(),
    retainCss: vi.fn(() => vi.fn()),
    resetCrashedSlots: vi.fn(),
    setRegistrations: vi.fn(),
    removeRegistrations: vi.fn(),
    setLoadingPlugins: vi.fn(),
    settlePluginLoad: vi.fn(),
    beginSlotBatch: () => () => {},
    flushSlotBatch: vi.fn(),
    warn: vi.fn(),
    priorityPluginIds: () => [],
    restoredLazyParts: () => [],
    whenScreenPainted: () => Promise.resolve(),
  };
}

interface ReconcileHarnessOptions {
  realCss?: boolean;
  realSlots?: boolean;
}

function reconcileHarness(
  initial: PluginFrontendCandidate[],
  options: ReconcileHarnessOptions = {},
) {
  const state = createPluginFrontendReconcileState();
  const deps = makeDeps(initial);
  if (options.realCss) {
    deps.applyCss = applyPluginCss;
    deps.retainCss = retainPluginCss;
  }
  if (options.realSlots) {
    deps.setRegistrations = vi.fn(setPluginSlotRegistrations);
    deps.removeRegistrations = vi.fn(removePluginSlotRegistrations);
  }
  const reconcile = (next?: PluginFrontendCandidate[]): Promise<void> => {
    if (next)
      deps.fetchCandidates.mockResolvedValue({
        candidates: next,
        startingPluginIds: [],
      });
    return reconcilePluginFrontends(state, deps);
  };
  return { state, deps, reconcile };
}

describe("@get-bb/plugin app entries", () => {
  it("scopes compact activity to the registered agent and removes it on reload", async () => {
    const { deps, reconcile } = reconcileHarness([], { realSlots: true });
    deps.importModule.mockImplementation(async (url) => ({
      default: graphApp.definePlugin({
        inject: [graph.Shell],
        apply({ shell }) {
          const icon = () => null;
          shell.providerIcon.add({
            providerId: "demo",
            providerKind: "agent",
            icon,
            ...(url.endsWith("?h=first") && { activity: "compact" as const }),
          });
          shell.providerIcon.add({
            providerId: "demo",
            providerKind: "machine",
            icon,
          });
        },
      }),
    }));
    const activity = () =>
      getPluginSlotSnapshot().providerIcons.map((slot) => slot.activity);
    await reconcile([candidate("demo", "first")]);
    expect(activity()).toEqual(["compact", undefined]);
    await reconcile([candidate("demo", "second")]);
    expect(activity()).toEqual([undefined, undefined]);
  });

  it("follows the store of an optional UI service while its plugin loads, reloads and leaves", async () => {
    vi.stubGlobal("__bbPluginRuntime", undefined);
    installPluginRuntime();
    const Status = graph.defineService(
      "owner/status",
      { current: graph.local<() => graph.Observable<string>>() },
      { on: "app" },
    );
    const released: string[] = [];
    const page = graphApp.definePlugin({
      inject: [graph.Shell],
      optional: [Status],
      apply(ctx) {
        ctx.shell.homepageSection.add({
          id: "status",
          title: "Status",
          component: function Page() {
            const status = graphApp.useOptionalService(Status);
            const source = useMemo(() => status?.current(), [status]);
            return graphApp.useObserve(source) ?? "offline";
          },
        });
      },
    });
    const { deps, reconcile } = reconcileHarness([], { realSlots: true });
    const root = renderIntoBody(createElement(MountedHomepageSections));
    deps.importModule.mockImplementation(async (url) => {
      const version = url.split("?h=")[1] ?? "";
      return {
        default: url.includes("/reader/")
          ? page
          : graphApp.definePlugin({
              provides: [Status],
              apply(ctx) {
                ctx.provide(Status, {
                  current: () => ({
                    getSnapshot: () => version,
                    subscribe: () => () => void released.push(version),
                  }),
                });
              },
            }),
      };
    });
    const reader = candidate("reader", "1");
    for (const version of ["", "first", "second", ""]) {
      await act(
        async () =>
          await reconcile(
            version ? [reader, candidate("owner", version)] : [reader],
          ),
      );
      expect(root.textContent).toBe(version || "offline");
    }
    expect(released).toEqual(["first", "second"]);
    await act(async () => await reconcile([]));
  });

  it("draws an entry as the plugin that added it, and replaces or drops it with that plugin", async () => {
    vi.stubGlobal("__bbPluginRuntime", undefined);
    installPluginRuntime();
    const View = graph.defineService(
      "owner/view",
      { action: graph.slot<{ message: string }>() },
      { on: "app" },
    );
    const trace: string[] = [];
    const owner = graphApp.definePlugin({
      inject: [graph.Shell],
      provides: [View],
      apply(ctx) {
        ctx.shell.homepageSection.add({
          id: "root",
          title: "Root",
          component: () =>
            createElement(graphApp.Outlet<typeof View, "action">, {
              of: View,
              slot: "action",
              props: { message: "hello" },
              children: "empty",
            }),
        });
      },
    });
    const child = (version: string) =>
      graphApp.definePlugin({
        optional: [View],
        apply(ctx) {
          ctx.inject([View], ({ ownerView }) => {
            ctx.effect(() => {
              trace.push("start " + version);
              return () => void trace.push("stop first " + version);
            });
            ctx.effect(() => {
              if (version === "3") throw new Error("does not start");
              return () => void trace.push("stop second " + version);
            });
            ownerView.action.add({
              id: "child",
              component: function Action({ message }) {
                return createElement(
                  "span",
                  null,
                  message + ":" + usePluginId() + version,
                );
              },
            });
          });
        },
      });
    const { deps, reconcile } = reconcileHarness([], { realSlots: true });
    const root = renderIntoBody(createElement(MountedHomepageSections));
    deps.importModule.mockImplementation(async (url) =>
      url.includes("/older/")
        ? pluginModule("old")
        : {
            default: url.includes("/owner/")
              ? owner
              : child(url.split("?h=")[1] ?? ""),
          },
    );
    const older = candidate("older", "1");
    const load = async (childVersion: string, ownerVersion?: string) =>
      await act(
        async () =>
          await reconcile([
            candidate("child", childVersion),
            ...(ownerVersion ? [candidate("owner", ownerVersion)] : []),
            older,
          ]),
      );
    await load("1");
    expect(root.textContent).toBe("");
    await load("1", "1");
    expect(root.textContent).toBe("hello:child1");
    expect(
      root.querySelector("span")?.closest("[data-bb-plugin]"),
    ).toHaveProperty("dataset.bbPlugin", "child");
    await load("1");
    expect(root.textContent).toBe("");
    await load("1", "2");
    expect(root.textContent).toBe("hello:child1");
    await load("2", "2");
    expect(root.textContent).toBe("hello:child2");
    expect(trace.slice(-3)).toEqual([
      "stop second 1",
      "stop first 1",
      "start 2",
    ]);
    await load("3", "2");
    expect(root.textContent).toBe("empty");
    expect(trace.slice(-4)).toEqual([
      "stop second 2",
      "stop first 2",
      "start 3",
      "stop first 3",
    ]);
    expect(
      getPluginSlotSnapshot().homepageSections.map((slot) => slot.pluginId),
    ).toEqual(["older", "owner"]);
    await act(async () => await reconcile([]));
    expect(
      getPluginSlotSnapshot().appSlots.filter(
        ({ pluginId }) => pluginId !== CORE_PLUGIN_ID,
      ),
    ).toEqual([]);
  });

  it("orders entries by their order, their plugin and when they were added", async () => {
    vi.stubGlobal("__bbPluginRuntime", undefined);
    installPluginRuntime();
    const View = graph.defineService(
      "owner/view",
      { item: graph.slot() },
      { on: "app" },
    );
    const Items = () =>
      createElement(graphApp.Outlet<typeof View, "item">, {
        of: View,
        slot: "item",
      });
    const owner = graphApp.definePlugin({
      inject: [graph.Shell],
      provides: [View],
      apply(ctx) {
        ctx.shell.homepageSection.add({
          id: "root",
          title: "Root",
          component: Items,
        });
      },
    });
    const items = (id: string) =>
      graphApp.definePlugin({
        inject: [View],
        apply(ctx) {
          for (const name of ["z", "a"])
            ctx.ownerView.item.add({
              id: name,
              component: () => id + ":" + name + " ",
            });
          ctx.ownerView.item.add({
            id: "early",
            order: -1,
            component: () => id + ":early ",
          });
        },
      });
    const { deps, reconcile } = reconcileHarness([], { realSlots: true });
    const root = renderIntoBody(createElement(MountedHomepageSections));
    deps.importModule.mockImplementation(async (url) => {
      const id = /plugins\/([^/]+)\//.exec(url)?.[1] ?? "";
      return { default: id === "owner" ? owner : items(id) };
    });
    const load = async (...ids: string[]) =>
      await act(
        async () => await reconcile(ids.map((id) => candidate(id, "1"))),
      );
    await load("owner", "b", "a");
    expect(root.textContent).toBe("a:early b:early a:z a:a b:z b:a ");
    await load("owner", "a");
    expect(root.textContent).toBe("a:early a:z a:a ");
    await load();
  });

  it("fills another plugin's slot, follows its state and calls it", async () => {
    vi.stubGlobal("__bbPluginRuntime", undefined);
    installPluginRuntime();
    const Tasks = graph.defineService("tasks", {
      blockers: graph.state({ id: z.string(), output: z.array(z.string()) }),
      close: graph.method({ id: z.string(), output: z.boolean() }),
      changed: graph.event(z.object({ id: z.string() })),
    });
    const TasksView = graph.defineService(
      "tasks/view",
      {
        detail: graph.slot<{ taskId: string }>(),
        format: graph.local<(id: string) => string>(),
      },
      { on: "app" },
    );
    const requests: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        requests.push([url, JSON.parse(String(init.body))]);
        return jsonResponse({
          ok: true,
          result: url.endsWith("close") ? true : ["A", "B"],
        });
      }),
    );
    const trace: unknown[] = [];
    const owner = graphApp.definePlugin({
      inject: [graph.Shell],
      provides: [TasksView],
      apply(ctx) {
        ctx.provide(TasksView, { format: (id) => `#${id}` });
        ctx.shell.homepageSection.add({
          id: "tasks",
          title: "Tasks",
          component: () =>
            createElement(graphApp.Outlet<typeof TasksView, "detail">, {
              of: TasksView,
              slot: "detail",
              props: { taskId: "1" },
              children: "nothing",
            }),
        });
      },
    });
    const reader = graphApp.definePlugin({
      inject: [Tasks, TasksView],
      apply(ctx) {
        ctx.effect(() => {
          trace.push("start");
          return () => void trace.push("stop");
        });
        ctx.on("tasks/changed", ({ id }) => void trace.push(id));
        ctx.tasksView.detail.add({
          id: "blockers",
          component: function Blockers({ taskId }) {
            const tasks = graphApp.useService(Tasks);
            const view = graphApp.useService(TasksView);
            const blockers = graphApp.useObserve(tasks.blockers(taskId));
            return createElement(
              "button",
              {
                onClick: () =>
                  void tasks.close(taskId).then((done) => trace.push(done)),
              },
              blockers.status === "ready"
                ? view.format(taskId) + ":" + blockers.data.join()
                : blockers.status,
            );
          },
        });
      },
    });
    const { deps, reconcile } = reconcileHarness([], { realSlots: true });
    const root = renderIntoBody(createElement(MountedHomepageSections));
    deps.importModule.mockImplementation(async (url) => ({
      default: url.includes("/tasks/") ? owner : reader,
    }));
    await act(async () => await reconcile([candidate("tasks", "1")]));
    expect(root.textContent).toBe("nothing");
    await act(
      async () =>
        await reconcile([candidate("tasks", "1"), candidate("links", "1")]),
    );
    await settleLazyModules();
    await vi.waitFor(() => expect(root.textContent).toBe("#1:A,B"));
    await act(async () => root.querySelector("button")?.click());
    await settleLazyModules();
    await vi.waitFor(() => expect(trace).toEqual(["start", true]));
    expect(requests).toEqual([
      ["/api/v1/plugins/tasks/rpc/svc.tasks.blockers", "1"],
      ["/api/v1/plugins/tasks/rpc/svc.tasks.close", "1"],
    ]);
    await act(async () => await reconcile([candidate("tasks", "1")]));
    expect(root.textContent).toBe("nothing");
    expect(trace).toEqual(["start", true, "stop"]);
    await act(async () => await reconcile([]));
  });

  it("lets another plugin draw a replaceable part, and keeps the original running as its owner", async () => {
    vi.stubGlobal("__bbPluginRuntime", undefined);
    installPluginRuntime();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const BoardView = graph.defineService(
      "board/view",
      {
        card: graph.slot<{ taskId: string }>({
          replaceable: { title: "Card" },
        }),
      },
      { on: "app" },
    );
    const BoardLabels = graph.defineService(
      "board/labels",
      { label: graph.local<(id: string) => string>() },
      { on: "app" },
    );
    const OwnCard = () =>
      createElement("b", null, graphApp.useService(BoardLabels).label("1"));
    const owner = graphApp.definePlugin({
      inject: [graph.Shell],
      provides: [BoardView, BoardLabels],
      apply(ctx) {
        ctx.provide(BoardLabels, { label: (id) => "own " + id });
        ctx.shell.homepageSection.add({
          id: "board",
          title: "Board",
          component: () =>
            createElement(graphApp.Outlet<typeof BoardView, "card">, {
              of: BoardView,
              slot: "card",
              props: { taskId: "1" },
              children: createElement(OwnCard),
            }),
        });
      },
    });
    let broken = false;
    const replacement = (name: string) =>
      graphApp.definePlugin({
        inject: [BoardView],
        apply(ctx) {
          ctx.boardView.card.add({
            id: "card",
            title: name,
            component: ({ taskId, Original }) => {
              if (broken) throw new Error("broken card");
              return createElement(
                "div",
                null,
                name + " " + taskId + " [",
                createElement(Original),
                "]",
              );
            },
          });
        },
      });
    const { deps, reconcile } = reconcileHarness([], { realSlots: true });
    const root = renderIntoBody(createElement(MountedHomepageSections));
    deps.importModule.mockImplementation(async (url) => ({
      default: url.includes("/board/")
        ? owner
        : replacement(url.includes("/alpha/") ? "alpha" : "beta"),
    }));
    const load = async (...ids: string[]) => {
      await act(
        async () => await reconcile(ids.map((id) => candidate(id, "1"))),
      );
      await settleLazyModules();
    };
    await load("board");
    expect(root.textContent).toBe("own 1");

    await load("board", "alpha", "beta");
    expect(root.textContent).toBe("alpha 1 [own 1]");
    expect(root.querySelector("b")?.closest("[data-bb-plugin]")).toHaveProperty(
      "dataset.bbPlugin",
      "board",
    );

    const pick = pluginPartPickAtom("board:view_card");
    const store = getDefaultStore();
    act(() => store.set(pick, "beta/card"));
    expect(root.textContent).toBe("beta 1 [own 1]");
    act(() => store.set(pick, "__builtin__"));
    expect(root.textContent).toBe("own 1");
    act(() => store.set(pick, "beta/card"));
    await load("board", "alpha");
    expect(root.textContent).toBe("");
    act(markPluginFrontendsSettled);
    cleanups.push(resetPluginFrontendBootStateForTest);
    expect(root.textContent).toBe("alpha 1 [own 1]");

    broken = true;
    await load("board", "alpha", "beta");
    expect(root.textContent).toBe("own 1");
    act(() => store.set(pick, "__automatic__"));
    await load();
  });

  it("reads what each plugin says about its entry, and draws only the chosen one", async () => {
    vi.stubGlobal("__bbPluginRuntime", undefined);
    installPluginRuntime();
    const Book = graph.defineService(
      "book",
      {
        chapter: graphBbOnly.slot<
          { page: number },
          { label: string; words: readonly string[] }
        >(),
      },
      { on: "app" },
    );
    let open: string | undefined;
    const drawn: string[] = [];
    const owner = graphApp.definePlugin({
      inject: [graph.Shell],
      provides: [Book],
      apply(ctx) {
        ctx.shell.homepageSection.add({
          id: "book",
          title: "Book",
          component: function Contents() {
            const chapters = graphEntries.useSlotEntries(Book, "chapter");
            return createElement(
              "div",
              null,
              chapters
                .map(({ key, data }) => key + "=" + data.label + data.words)
                .join(" "),
              " | ",
              open === undefined
                ? null
                : createElement(graphEntries.Outlet<typeof Book, "chapter">, {
                    of: Book,
                    slot: "chapter",
                    props: { page: 3 },
                    only: open,
                    children: "gone",
                  }),
            );
          },
        });
      },
    });
    const writer = (name: string, order: number) =>
      graphApp.definePlugin({
        inject: [Book],
        apply(ctx) {
          ctx.book.chapter.add({
            id: "one",
            order,
            data: { label: name.toUpperCase(), words: [name] },
            component: ({ page }) => {
              drawn.push(name);
              return name + " page " + page;
            },
          });
        },
      });
    const { deps, reconcile } = reconcileHarness([], { realSlots: true });
    const root = renderIntoBody(createElement(MountedHomepageSections));
    deps.importModule.mockImplementation(async (url) => ({
      default: url.includes("/book/")
        ? owner
        : url.includes("/alpha/")
          ? writer("alpha", 2)
          : writer("beta", 1),
    }));
    const load = async (...ids: string[]) => {
      await act(
        async () => await reconcile(ids.map((id) => candidate(id, "1"))),
      );
      await settleLazyModules();
    };
    await load("book", "alpha", "beta");
    expect(root.textContent).toBe("beta:one=BETAbeta alpha:one=ALPHAalpha | ");
    expect(drawn).toEqual([]);

    open = "alpha:one";
    await load("book", "alpha");
    expect(root.textContent).toBe("alpha:one=ALPHAalpha | alpha page 3");
    expect(new Set(drawn)).toEqual(new Set(["alpha"]));

    await load("book", "beta");
    expect(root.textContent).toBe("beta:one=BETAbeta | gone");
    await load();
  });

  it.each([
    ["a function", { label: () => "x" }, "data.label must be plain data"],
    ["a class instance", { when: [new Date()] }, "data.when[0] must be plain"],
    ["nothing", undefined, "needs data"],
  ])("refuses %s as the data of an entry", async (_name, data, error) => {
    const Book = graph.defineService(
      "book",
      { chapter: graphBbOnly.slot<object, object>() },
      { on: "app" },
    );
    const { state, deps, reconcile } = reconcileHarness([]);
    const alpha = graphApp.definePlugin({
      inject: [Book],
      apply: (ctx) =>
        ctx.book.chapter.add({
          id: "one",
          data: data as object,
          component: () => null,
        }),
    });
    const book = graphApp.definePlugin({ provides: [Book], apply() {} });
    deps.importModule.mockImplementation(async (url) => ({
      default: url.includes("/book/") ? book : alpha,
    }));
    await reconcile([candidate("alpha", "1"), candidate("book", "1")]);
    const record = state.records.get("alpha");
    expect(record).toMatchObject({ status: "failed" });
    expect(record).toHaveProperty(
      "error",
      expect.stringContaining('"book.chapter" entry "one"'),
    );
    expect(record).toHaveProperty("error", expect.stringContaining(error));
  });

  it("asks a replacement for the title that Settings shows", async () => {
    const BoardView = graph.defineService(
      "board/view",
      { card: graph.slot({ replaceable: { title: "Card" } }) },
      { on: "app" },
    );
    const { state, deps, reconcile } = reconcileHarness([]);
    const alpha = graphApp.definePlugin({
      inject: [BoardView],
      apply: (ctx) =>
        ctx.boardView.card.add({
          id: "card",
          title: " ",
          component: () => null,
        }),
    });
    const board = graphApp.definePlugin({ provides: [BoardView], apply() {} });
    deps.importModule.mockImplementation(async (url) => ({
      default: url.includes("/board/") ? board : alpha,
    }));
    await reconcile([candidate("alpha", "1"), candidate("board", "1")]);
    expect(state.records.get("alpha")).toMatchObject({
      status: "failed",
      error: '"board/view.card" needs a title to show in Settings',
    });
  });

  it("explains a service that the entry did not inject", async () => {
    const { state, deps, reconcile } = reconcileHarness([]);
    deps.importModule.mockResolvedValue({
      default: graphApp.definePlugin({
        apply: (ctx) => void Reflect.get(ctx, "shell"),
      }),
    });
    await reconcile([candidate("loner", "1")]);
    expect(state.records.get("loner")).toMatchObject({
      status: "failed",
      error: "ctx.shell is not available. Add its contract to inject.",
    });
  });
});

describe("an app entry that uses other plugins", () => {
  const viewService = (version = "1.0") =>
    graph.defineService(
      "board/view",
      {
        note: graph.slot<{ id: string }>(),
        name: graph.local<() => string>(),
      },
      { on: "app", version },
    );
  const View = viewService();
  const Boards = graph.defineService(
    "boards",
    { list: graph.state({ output: z.array(z.string()) }) },
    { version: "1.2" },
  );
  const section = (title: string) => ({
    id: "section",
    title,
    component: () => createElement("p", null, title),
  });
  const owner = (version?: string) => {
    const service = version === undefined ? View : viewService(version);
    return graphApp.definePlugin({
      inject: [graph.Shell],
      provides: [service],
      apply(ctx) {
        ctx.provide(service, { name: () => "board" });
        ctx.shell.homepageSection.add(section("board"));
      },
    });
  };
  const titles = () =>
    getPluginSlotSnapshot().homepageSections.map(({ title }) => title);
  function harness(modules: Record<string, () => unknown>) {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    cleanups.push(resetPluginSlotStoreForTest);
    const { state, deps } = reconcileHarness([], {
      realSlots: true,
    });
    deps.importModule.mockImplementation(async (url) => ({
      default: modules[/plugins\/([^/]+)\//.exec(url)![1]!]!(),
    }));
    return {
      state,
      deps,
      load: (
        ids: readonly string[],
        services?: Readonly<Record<string, string>>,
        plugin = "board",
        hash = "1",
      ) => {
        deps.fetchCandidates.mockResolvedValue({
          candidates: ids.map((id) => candidate(id, hash)),
          startingPluginIds: [],
          serverServices: services
            ? new Map(
                Object.entries(services).map(([id, version]) => [
                  id,
                  { version, plugin },
                ]),
              )
            : null,
        });
        return reconcilePluginFrontends(state, deps);
      },
    };
  }

  it("shares a component and a hook, and switches both when their plugin is replaced", async () => {
    vi.stubGlobal("__bbPluginRuntime", undefined);
    installPluginRuntime();
    const Own = graph.defineService(
      "board/own",
      { version: graph.local<() => string>() },
      { on: "app" },
    );
    const Parts = graph.defineService(
      "board/parts",
      {
        Chip: graph.component<{ id: string }>(),
        useLabel: graph.reactHook<(id: string) => string>(),
      },
      { on: "app" },
    );
    let version = "1";
    const board = () => {
      const current = version;
      const useVersion = (id: string) =>
        id + graphApp.useService(Own).version();
      const useMemoizedVersion = (id: string) => {
        const label = useVersion(id);
        return useMemo(() => label, [label]);
      };
      const useLabel = current === "1" ? useVersion : useMemoizedVersion;
      return graphApp.definePlugin({
        provides: [Own, Parts],
        apply(ctx) {
          ctx.provide(Own, { version: () => "v" + current });
          ctx.provide(Parts, {
            Chip: ({ id }) => createElement("b", null, useLabel(id)),
            useLabel,
          });
        },
      });
    };
    const uses = (inject: readonly (typeof Parts | typeof graph.Shell)[]) =>
      graphApp.definePlugin({
        inject: [graph.Shell, ...inject],
        apply(ctx) {
          ctx.shell.homepageSection.add({
            id: "section",
            title: "reader",
            component: function Reader() {
              const label = Parts.useLabel("hook ");
              return createElement(
                "p",
                null,
                label + ", ",
                createElement(Parts.Chip, { id: "chip " }),
              );
            },
          });
        },
      });
    const { state, deps } = harness({
      board,
      reader: () => uses([Parts]),
      careless: () => uses([]),
    });
    const root = renderIntoBody(createElement(MountedHomepageSections));
    const load = (ids: readonly string[]) =>
      act(async () => {
        deps.fetchCandidates.mockResolvedValue({
          candidates: ids.map((id) =>
            candidate(id, id === "board" ? version : "1"),
          ),
          startingPluginIds: [],
          serverServices: null,
        });
        await reconcilePluginFrontends(state, deps);
      });
    await load(["reader", "board"]);
    expect(root.textContent).toBe("hook v1, chip v1");
    version = "2";
    await load(["reader", "board"]);
    expect(root.textContent).toBe("hook v2, chip v2");
    await load(["reader"]);
    expect(root.textContent).toBe("");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await load(["careless", "board"]);
    expect(vi.mocked(console.warn).mock.calls.flat().join()).toContain(
      '"board/parts" is not available here. Add it to this app entry\'s inject.',
    );
  });

  it("waits for a UI service, starts with it, and stops when it goes away", async () => {
    const stopped = vi.fn();
    const reader = () =>
      graphApp.definePlugin({
        inject: [View, graph.Shell],
        apply(ctx) {
          ctx.signal.addEventListener("abort", stopped);
          ctx.shell.homepageSection.add(section("reader"));
        },
      });
    const { state, deps, load } = harness({ board: owner, reader });
    await load(["reader"]);
    expect(titles()).toEqual([]);
    expect(state.diagnostics.get("reader")).toMatchObject({
      status: "waiting",
      detail: "Waiting for board/view",
    });
    expect(deps.settlePluginLoad).toHaveBeenCalledWith("reader");

    await load(["reader", "board"]);
    expect(titles().sort()).toEqual(["board", "reader"]);
    expect(state.diagnostics.get("reader")).toMatchObject({ status: "active" });

    await load(["reader"]);
    expect(titles()).toEqual([]);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(state.records.get("reader")?.status).toBe("waiting");

    await load(["reader", "board"]);
    expect(titles().sort()).toEqual(["board", "reader"]);
    expect(deps.importModule).toHaveBeenCalledTimes(3);
  });

  it("waits for a server service of another plugin, but not for its own", async () => {
    const Own = graph.defineService("reader", { a: graph.method() });
    const reader = () =>
      graphApp.definePlugin({
        inject: [Boards, Own, graph.Shell],
        apply: (ctx) => ctx.shell.homepageSection.add(section("reader")),
      });
    const { state, load } = harness({ reader });
    await load(["reader"], {});
    expect(state.diagnostics.get("reader")).toMatchObject({
      detail: "Waiting for boards",
    });
    await load(["reader"], { boards: "1.1" });
    expect(state.diagnostics.get("reader")).toMatchObject({
      detail: "Waiting for boards ^1.2 (found 1.1)",
    });
    await load(["reader"], { boards: "1.3" });
    expect(titles()).toEqual(["reader"]);
    await load(["reader"], { boards: "2.0" });
    expect(titles()).toEqual([]);
  });

  it("waits while the UI service has a version that does not fit", async () => {
    const reader = () =>
      graphApp.definePlugin({
        inject: [View, graph.Shell],
        apply: (ctx) => ctx.shell.homepageSection.add(section("reader")),
      });
    const { state, load } = harness({ board: () => owner("2.0"), reader });
    await load(["reader", "board"]);
    expect(titles()).toEqual(["board"]);
    expect(state.diagnostics.get("reader")).toMatchObject({
      detail: "Waiting for board/view ^1.0 (found 2.0)",
    });
  });

  it("refuses the bb-only parts in a plugin installed from elsewhere", async () => {
    const seen = vi.fn();
    const needs = () =>
      graphApp.definePlugin({
        inject: [graph.Shell, graphBbOnly.SetupGuide],
        apply(ctx) {
          ctx.shell.homepageSection.add(section("needs"));
        },
      });
    const tries = () =>
      graphApp.definePlugin({
        inject: [graph.Shell],
        optional: [graphBbOnly.SetupGuide],
        apply(ctx) {
          ctx.shell.homepageSection.add(section("tries"));
          ctx.inject([graphBbOnly.SetupGuide], seen);
        },
      });
    for (const published of [false, true]) {
      const { state, deps, reconcile } = reconcileHarness(
        ["needs", "tries"].map((id) => ({
          ...candidate(id, "v1"),
          ...(published ? { published } : {}),
        })),
        { realSlots: true },
      );
      deps.importModule.mockImplementation(async (url) => ({
        default: url.includes("needs") ? needs() : tries(),
      }));
      await reconcile();
      expect(titles().sort()).toEqual(
        published ? ["tries"] : ["needs", "tries"],
      );
      expect(seen).toHaveBeenCalledTimes(1);
      if (published)
        expect(JSON.stringify(state.records.get("needs"))).toContain(
          "only for plugins that ship with bb",
        );
      await reconcile([]);
    }
  });

  it("applies the entry again when an optional service comes or goes", async () => {
    const seen: (string | undefined)[] = [];
    const cleanup = vi.fn();
    const reader = () =>
      graphApp.definePlugin({
        inject: [graph.Shell],
        optional: [View],
        apply(ctx) {
          seen.push(undefined);
          ctx.shell.homepageSection.add(section("reader"));
          ctx.inject([View], ({ boardView }) => {
            boardView.note.add({ id: "note", component: () => null });
            ctx.effect(() => void seen.push(boardView.name()));
            return cleanup;
          });
        },
      });
    const { load } = harness({ board: owner, reader });
    await load(["reader", "board"]);
    expect(titles().sort()).toEqual(["board", "reader"]);
    expect(seen).toEqual([undefined, "board"]);

    await load(["reader"]);
    expect(titles()).toEqual(["reader"]);
    expect(seen).toEqual([undefined, "board", undefined]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(
      getPluginSlotSnapshot().appSlots.filter(
        ({ pluginId }) => pluginId === "reader",
      ),
    ).toEqual([]);

    await load(["reader", "board"]);
    expect(seen).toEqual([undefined, "board", undefined, undefined, "board"]);
    await load(["reader", "board"]);
    expect(seen).toHaveLength(5);
  });

  describe("with several providers", () => {
    const provider = (name: string, provides = [View]) =>
      graphApp.definePlugin({
        inject: [graph.Shell],
        provides,
        apply(ctx) {
          for (const service of provides)
            ctx.provide(service, { name: () => name });
          ctx.shell.homepageSection.add({
            ...section(name),
            component: () =>
              graphApp.Outlet({
                of: View,
                slot: "note",
                props: { id: name },
              }),
          });
        },
      });
    const reader = (seen: string[]) =>
      graphApp.definePlugin({
        inject: [View, graph.Shell],
        apply(ctx) {
          ctx.effect(() => void seen.push(ctx.boardView.name()));
          ctx.shell.homepageSection.add(section("reader"));
          ctx.boardView.note.add({
            id: "note",
            component: ({ id }) => createElement("p", null, "note in " + id),
          });
        },
      });
    const outlets = () =>
      getPluginSlotSnapshot().appSlots.flatMap((slot) =>
        slot.kind === "outlet"
          ? [`${slot.pluginId} draws ${slot.owner ?? slot.pluginId}:${slot.id}`]
          : [],
      );

    it("uses the owner until the person picks another plugin", async () => {
      const seen: string[] = [];
      const { state, deps, load } = harness({
        board: () => provider("board"),
        team: () => provider("team"),
        reader: () => reader(seen),
      });
      await load(["reader", "team", "board"]);
      expect(titles().sort()).toEqual(["board", "reader"]);
      expect(outlets()).toEqual(["board draws board:view_note"]);
      expect(seen).toEqual(["board"]);
      expect(state.diagnostics.get("team")).toMatchObject({
        status: "waiting",
        detail: "On standby: board provides board/view",
      });

      deps.uiServicePicks = () => new Map([["board/view", "team"]]);
      await load(["reader", "team", "board"]);
      expect(titles().sort()).toEqual(["reader", "team"]);
      expect(outlets()).toEqual(["team draws board:view_note"]);
      expect(seen).toEqual(["board", "team"]);
      expect(state.diagnostics.get("board")).toMatchObject({
        detail: "On standby: team provides board/view",
      });

      await load(["reader", "board"]);
      expect(titles().sort()).toEqual(["board", "reader"]);
      expect(seen).toEqual(["board", "team", "board"]);
    });

    it("follows the plugin that provides the owner's server service", async () => {
      const { load } = harness({
        board: () => provider("board"),
        team: () => provider("team"),
      });
      await load(["team", "board"], { board: "1.0" });
      expect(titles()).toEqual(["board"]);
      await load(["team", "board"], { board: "1.0" }, "team");
      expect(titles()).toEqual(["team"]);
    });

    it("takes the UI that uses a service off the screen before the service", async () => {
      const order: string[] = [];
      const ending = (name: string, plugin: () => object) => () => {
        const entry = plugin() as { apply(ctx: object): void };
        return {
          ...entry,
          apply(ctx: { signal: AbortSignal }) {
            ctx.signal.addEventListener("abort", () =>
              order.push(`${name} ends, on screen: ${titles().join()}`),
            );
            entry.apply(ctx);
          },
        };
      };
      const { deps, load } = harness({
        board: ending("board", () => provider("board")),
        team: () => provider("team"),
        reader: ending("reader", () => reader([])),
      });
      await load(["board", "team", "reader"]);
      deps.uiServicePicks = () => new Map([["board/view", "team"]]);
      await load(["board", "team", "reader"]);
      expect(order).toEqual([
        "reader ends, on screen: board",
        "board ends, on screen: ",
      ]);
      expect(titles().sort()).toEqual(["reader", "team"]);
      await load(["board", "reader"]);
      expect(order[2]).toBe("reader ends, on screen: team");
      expect(titles().sort()).toEqual(["board", "reader"]);
      await load(["board", "reader"], undefined, undefined, "2");
      expect(order.slice(3)).toEqual([
        "reader ends, on screen: board",
        "board ends, on screen: board",
      ]);
      expect(titles().sort()).toEqual(["board", "reader"]);
    });

    it("draws what others add in the plugin that is in use", async () => {
      const { deps, load } = harness({
        board: () => provider("board"),
        team: () => provider("team"),
        reader: () => reader([]),
      });
      deps.uiServicePicks = () => new Map([["board/view", "team"]]);
      installPluginRuntime();
      await load(["reader", "team", "board"]);
      const { component } = getPluginSlotSnapshot().homepageSections.find(
        ({ title }) => title === "team",
      )!;
      const container = renderIntoBody(
        createElement(
          MemoryRouter,
          null,
          createElement(
            PluginContext.Provider,
            { value: "team" },
            createElement(component as ComponentType),
          ),
        ),
      );
      expect(container.textContent).toBe("note in team");
    });

    it("applies the picked plugin once while bb starts, whatever loads first", async () => {
      for (const order of [
        ["board", "reader", "team"],
        ["team", "reader", "board"],
      ]) {
        const seen: string[] = [];
        const { state, deps, load } = harness({
          board: () => provider("board"),
          team: () => provider("team"),
          reader: () => reader(seen),
        });
        deps.uiServicePicks = () => new Map([["board/view", "team"]]);
        await load(order);
        expect(seen).toEqual(["team"]);
        expect(state.generationByPluginId.get("team")).toBe(1);
        expect(state.generationByPluginId.has("board")).toBe(false);
      }
    });

    it("asks when the owner is gone and several are left", async () => {
      const seen: string[] = [];
      const { state, load } = harness({
        crew: () => provider("crew"),
        team: () => provider("team"),
        reader: () => reader(seen),
      });
      await load(["reader", "crew", "team"]);
      expect(titles()).toEqual([]);
      expect(state.diagnostics.get("reader")).toMatchObject({
        detail: "Waiting for board/view (choose crew or team)",
      });
      expect(state.diagnostics.get("team")).toMatchObject({
        detail:
          "On standby: choose which plugin provides board/view in Settings",
      });
      await load(["reader", "team"]);
      expect(seen).toEqual(["team"]);
    });

    it("keeps the rest of a plugin that another one replaces in part", async () => {
      const Extra = graph.defineService(
        "team/view",
        { name: graph.local<() => string>() },
        { on: "app" },
      );
      const { state, deps, load } = harness({
        board: () => provider("board"),
        team: () => provider("team", [View, Extra as never]),
      });
      await load(["team", "board"]);
      expect(titles().sort()).toEqual(["board", "team"]);
      expect(outlets()).toEqual(["board draws board:view_note"]);
      deps.uiServicePicks = () => new Map([["board/view", "team"]]);
      await load(["team", "board"]);
      expect(titles()).toEqual(["team"]);
      expect(outlets()).toEqual(["team draws board:view_note"]);
      expect(state.generationByPluginId.get("team")).toBe(2);
    });
  });

  it("starts one of two entries that each use the other when it is there", async () => {
    const Other = graph.defineService(
      "reader/view",
      { name: graph.local<() => string>() },
      { on: "app" },
    );
    const mutual = (own: typeof View | typeof Other, other: typeof View) =>
      graphApp.definePlugin({
        inject: [graph.Shell],
        optional: [other],
        provides: [own],
        apply(ctx) {
          ctx.provide(own as typeof Other, { name: () => own.id });
          ctx.shell.homepageSection.add(section(own.id));
        },
      });
    const { load } = harness({
      board: () => mutual(View, Other as never),
      reader: () => mutual(Other, View),
    });
    await load(["reader", "board"]);
    expect(titles().sort()).toEqual(["board/view", "reader/view"]);
  });
});

async function loadHelloThenFetchInventory(
  fetchInventory: () => Promise<Response>,
) {
  const harness = reconcileHarness([candidate("hello", "v1")]);
  await harness.reconcile();
  harness.deps.removeRegistrations.mockClear();
  vi.mocked(harness.deps.applyCss).mockClear();
  const queryClient = newQueryClient();
  vi.stubGlobal("fetch", vi.fn(fetchInventory));
  harness.deps.fetchCandidates = vi.fn(() =>
    fetchFrontendCandidates(queryClient, "await-refresh"),
  );
  return harness;
}

function renderReactOwnedLink(testId: string) {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  installForeignDomMutationGuard();
  const container = renderIntoBody(
    createElement(
      "a",
      { href: "?path=src/app.ts", "data-testid": testId },
      "src/app.ts",
    ),
  );
  const link = container.querySelector(`[data-testid='${testId}']`);
  expect(link).toBeInstanceOf(HTMLAnchorElement);
  return { container, link, reactParent: link?.parentNode };
}

function wrapLinkInButtonGroup(testId: string): void {
  const control = document.querySelector(`[data-testid='${testId}']`);
  if (!(control instanceof HTMLElement) || control.parentNode === null) {
    return;
  }
  const group = document.createElement("span");
  const button = document.createElement("button");
  control.parentNode.insertBefore(group, control);
  group.append(control, button);
}

describe("reconcilePluginFrontends", () => {
  it.each(["running", "needs-configuration", "degraded"] as const)(
    "loads frontend candidates for a plugin with %s status",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => accountPoolListResponse({ status })),
      );

      await expect(
        fetchFrontendCandidates(newQueryClient(), "await-refresh"),
      ).resolves.toEqual({
        candidates: [candidate("account-pool", "v1")],
        startingPluginIds: [],
      });
    },
  );

  it.each([
    {
      cancelledBy: "its last observer unmounting",
      start: (queryClient: QueryClient) => {
        const observer = new QueryObserver(
          queryClient,
          pluginShellSummaryQueryOptions(),
        );
        const unsubscribe = observer.subscribe(() => {});
        return () => unsubscribe();
      },
    },
    {
      cancelledBy: "cancelQueries",
      start: (queryClient: QueryClient) => () =>
        void queryClient.cancelQueries(),
    },
  ])(
    "fetches frontend candidates again when the shared plugin list fetch is cancelled by $cancelledBy",
    async ({ start }) => {
      const queryClient = newQueryClient();
      const fetchMock = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            if (fetchMock.mock.calls.length === 1) {
              init?.signal?.addEventListener("abort", () =>
                reject(new DOMException("Aborted", "AbortError")),
              );
              return;
            }
            resolve(accountPoolListResponse());
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const cancel = start(queryClient);
      const candidates = fetchFrontendCandidates(queryClient, "await-refresh");
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      cancel();

      await expect(candidates).resolves.toEqual({
        candidates: [candidate("account-pool", "v1")],
        startingPluginIds: [],
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("re-imports a plugin exactly once when its bundle hash changes, replacing registrations wholesale", async () => {
    const other = candidate("other", "s1", { cssUrl: null });
    const { deps, reconcile } = reconcileHarness([
      candidate("hello", "aaa"),
      other,
    ]);

    await reconcile();
    expect(deps.importModule).toHaveBeenCalledTimes(2);
    expect(deps.setRegistrations).toHaveBeenCalledTimes(2);

    deps.importModule.mockClear();
    deps.setRegistrations.mockClear();
    await reconcile();
    expect(deps.importModule).not.toHaveBeenCalled();
    expect(deps.setRegistrations).not.toHaveBeenCalled();

    await reconcile([candidate("hello", "bbb"), other]);
    expect(deps.importModule).toHaveBeenCalledTimes(1);
    expect(deps.importModule).toHaveBeenCalledWith(
      "/api/v1/plugins/hello/assets/app.js?h=bbb",
    );
    expect(deps.setRegistrations).toHaveBeenCalledTimes(1);
    expect(deps.setRegistrations).toHaveBeenCalledWith(
      "hello",
      expect.objectContaining({
        homepageSections: [expect.objectContaining({ id: "section" })],
      }),
    );
    expect(deps.resetCrashedSlots).toHaveBeenCalledWith("hello");
    expect(deps.applyCss).toHaveBeenCalledWith(
      "hello",
      "/api/v1/plugins/hello/assets/app.css?h=bbb",
    );
  });

  it("waits for the stylesheet before publishing registrations", async () => {
    const { deps, reconcile } = reconcileHarness([candidate("hello", "aaa")]);
    const cssGate: { release: (() => void) | null } = { release: null };
    vi.mocked(deps.applyCss).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          cssGate.release = resolve;
        }),
    );

    const done = reconcile();
    for (let tick = 0; tick < 20; tick++) await Promise.resolve();
    expect(deps.applyCss).toHaveBeenCalledWith(
      "hello",
      "/api/v1/plugins/hello/assets/app.css?h=aaa",
    );
    expect(deps.setRegistrations).not.toHaveBeenCalled();

    cssGate.release?.();
    await done;
    expect(deps.setRegistrations).toHaveBeenCalledWith(
      "hello",
      expect.anything(),
    );
  });

  it("reloading twice leaves exactly one homepage section registered (design §9 exit criterion)", async () => {
    const { reconcile } = reconcileHarness([candidate("hello", "v1")], {
      realSlots: true,
    });

    await reconcile();
    await reconcile([candidate("hello", "v2")]);
    await reconcile([candidate("hello", "v3")]);

    const snapshot = getPluginSlotSnapshot();
    expect(snapshot.homepageSections).toHaveLength(1);
    expect(snapshot.homepageSections[0]).toMatchObject({
      pluginId: "hello",
      id: "section",
      generation: 3,
    });
  });

  it("loads CSS before a cold deep-link panel registration can render", async () => {
    const stylesheets = autoLoadPluginStylesheets();
    const loadedDuringRender = vi.fn();
    const { deps, reconcile } = reconcileHarness([candidate("hello", "cold")], {
      realCss: true,
      realSlots: true,
    });
    deps.importModule.mockResolvedValue({
      default: definePluginApp((app) => {
        app.slots.navPanel({
          id: "panel",
          icon: "PanelTop",
          path: "panel",
          title: "Cold panel",
          component: ({ subPath }) => {
            loadedDuringRender([...stylesheets.loaded]);
            return createElement("div", null, `cold panel body:${subPath}`);
          },
        });
      }),
    });
    const container = renderIntoBody(
      createElement(
        MemoryRouter,
        { initialEntries: ["/plugins/hello/panel/notes/today.md"] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: PLUGIN_PANEL_ROUTE_PATH,
            element: createElement(PluginPanelView, {
              pluginId: "hello",
              panelPath: "panel",
              subPath: "notes/today.md",
            }),
          }),
        ),
      ),
    );

    await act(async () => {
      await reconcile();
    });

    expect(loadedDuringRender).toHaveBeenCalledWith([
      pluginSheet("hello", "cold"),
    ]);
    expect(container.textContent).toContain("cold panel body:notes/today.md");
    expect(cssLinks("hello")).not.toHaveLength(0);
  });

  it("retains CSS for a content script's whole generation, including cleanup", async () => {
    autoLoadPluginStylesheets();
    const { deps, reconcile } = reconcileHarness(
      [candidate("shell-owner", "v1")],
      { realCss: true },
    );
    const events: string[] = [];
    const stylesheetIsActive = () => cssLinks("shell-owner").length > 0;
    deps.importModule.mockResolvedValue(
      contentScriptModule({
        id: "shell-dom",
        mount() {
          events.push(`mount:${stylesheetIsActive()}`);
          return () => {
            events.push(`dispose:${stylesheetIsActive()}`);
          };
        },
      }),
    );

    await reconcile();
    expect(events).toEqual(["mount:true"]);
    expect(stylesheetIsActive()).toBe(true);

    await reconcile([]);
    expect(events).toEqual(["mount:true", "dispose:true"]);
    expect(stylesheetIsActive()).toBe(false);
  });

  it("keeps the previous generation and its sheet on screen until the replacement stylesheet settles", async () => {
    const { deps, reconcile } = reconcileHarness([candidate("hello", "v1")], {
      realCss: true,
      realSlots: true,
    });
    deps.importModule.mockImplementation(async (url) =>
      versionedSectionModule(url),
    );
    const sheet = (version: string) => pluginSheet("hello", version);
    const container = renderIntoBody(createElement(MountedHomepageSections));

    const bootV1 = reconcile();
    await flushAsyncWork();
    expect(deps.setRegistrations).not.toHaveBeenCalled();
    fireLoad(cssPreloads("hello")[0]);
    await act(async () => {
      await bootV1;
    });
    expect(container.textContent).toContain("hello v1");
    fireLoad(cssLinks("hello")[0]);

    const reloadV2 = reconcile([candidate("hello", "v2")]);
    await flushAsyncWork();
    expect(cssHrefs("hello")).toEqual([sheet("v1"), sheet("v2")]);
    expect(deps.setRegistrations).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("hello v1");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    cssLinks("hello")[1]?.dispatchEvent(new Event("error"));
    await act(async () => {
      await reloadV2;
    });
    warn.mockRestore();
    expect(container.textContent).toContain("hello v2");
    expect(cssHrefs("hello")).toEqual([sheet("v1"), sheet("v2")]);

    const reloadV3 = reconcile([candidate("hello", "v3")]);
    await flushAsyncWork();
    expect(cssHrefs("hello")).toEqual([sheet("v1"), sheet("v3")]);
    expect(container.textContent).toContain("hello v2");
    fireLoad(cssLinks("hello")[1]);
    await act(async () => {
      await reloadV3;
    });
    expect(cssHrefs("hello")).toEqual([sheet("v3")]);
    expect(container.textContent).toContain("hello v3");
  });

  it("publishes the replacement anyway when its stylesheet never settles within the timeout", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    deps.cssReadyTimeoutMs = 20;
    vi.mocked(deps.applyCss).mockImplementation(
      () => new Promise<void>(() => {}),
    );

    await reconcile();
    expect(deps.setRegistrations).toHaveBeenCalledWith(
      "hello",
      expect.anything(),
    );
    expect(deps.warn).toHaveBeenCalledWith(
      expect.stringContaining("did not load within 20ms"),
    );
    expect(state.diagnostics.get("hello")).toMatchObject({ status: "active" });
  });

  it("swaps the sheet later when a timed-out replacement stylesheet finally loads", async () => {
    const stylesheets = autoLoadPluginStylesheets();
    const { deps, reconcile } = reconcileHarness([candidate("hello", "v1")], {
      realCss: true,
      realSlots: true,
    });
    deps.cssReadyTimeoutMs = 20;
    deps.importModule.mockImplementation(async (url) =>
      versionedSectionModule(url),
    );
    const container = renderIntoBody(createElement(MountedHomepageSections));
    await act(async () => {
      await reconcile();
    });
    expect(container.textContent).toContain("hello v1");
    stylesheets.stop();

    await act(async () => {
      await reconcile([candidate("hello", "v2")]);
    });
    expect(deps.warn).toHaveBeenCalledWith(
      expect.stringContaining("did not load within 20ms"),
    );
    expect(container.textContent).toContain("hello v2");
    expect(cssHrefs("hello")).toEqual([
      pluginSheet("hello", "v1"),
      pluginSheet("hello", "v2"),
    ]);

    fireLoad(
      document.head.querySelector(
        'link[data-bb-plugin-css="hello"][href*="h=v2"]',
      ),
    );
    expect(cssHrefs("hello")).toEqual([pluginSheet("hello", "v2")]);
  });

  it("publishes a replacement the moment its sheet loads while another plugin's sheet is still pending in the slot batch", async () => {
    const { deps, reconcile } = reconcileHarness(
      [candidate("alpha", "v1"), candidate("beta", "v1")],
      { realCss: true, realSlots: true },
    );
    deps.beginSlotBatch = () => beginPluginSlotBatch({ maxHoldMs: 150 });
    deps.flushSlotBatch = flushPluginSlotChanges;
    deps.importModule.mockImplementation(async (url) =>
      versionedSectionModule(url),
    );
    const container = renderIntoBody(createElement(MountedHomepageSections));

    const boot = reconcile();
    await flushAsyncWork();
    for (const preload of document.head.querySelectorAll(
      "link[data-bb-plugin-css-preload]",
    )) {
      fireLoad(preload);
    }
    await act(async () => {
      await boot;
    });
    expect(container.textContent).toContain("alpha v1");
    expect(container.textContent).toContain("beta v1");
    fireLoad(cssLinks("alpha")[0]);
    fireLoad(cssLinks("beta")[0]);

    const reload = reconcile([
      candidate("alpha", "v2"),
      candidate("beta", "v2"),
    ]);
    await flushAsyncWork();
    expect(cssHrefs("alpha")).toEqual([
      pluginSheet("alpha", "v1"),
      pluginSheet("alpha", "v2"),
    ]);
    expect(cssHrefs("beta")).toEqual([
      pluginSheet("beta", "v1"),
      pluginSheet("beta", "v2"),
    ]);

    await act(async () => {
      fireLoad(cssLinks("alpha")[1]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(cssHrefs("alpha")).toEqual([pluginSheet("alpha", "v2")]);
    expect(container.textContent).toContain("alpha v2");
    expect(container.textContent).toContain("beta v1");

    await act(async () => {
      fireLoad(cssLinks("beta")[1]);
      await reload;
    });
    expect(container.textContent).toContain("beta v2");
    expect(cssHrefs("beta")).toEqual([pluginSheet("beta", "v2")]);
  });

  it("drops registrations, CSS, and record when a plugin disappears from the inventory", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    await reconcile();
    expect(state.records.get("hello")?.status).toBe("loaded");

    await reconcile([]);
    expect(deps.removeRegistrations).toHaveBeenCalledWith("hello");
    expect(deps.applyCss).toHaveBeenLastCalledWith("hello", null);
    expect(state.records.has("hello")).toBe(false);
    expect(state.appliedHashes.has("hello")).toBe(false);
  });

  it.each([401, 403])(
    "removes active frontends when plugin inventory access fails with %s",
    async (status) => {
      const { state, deps, reconcile } = await loadHelloThenFetchInventory(
        async () =>
          jsonResponse(
            { code: "unauthorized", message: "Unauthorized" },
            status,
          ),
      );

      await reconcile();

      expect(deps.removeRegistrations).toHaveBeenCalledWith("hello");
      expect(deps.applyCss).toHaveBeenLastCalledWith("hello", null);
      expect(state.records.has("hello")).toBe(false);
      expect(state.appliedHashes.has("hello")).toBe(false);
    },
  );

  it("preserves active frontends when the plugin inventory request fails", async () => {
    const { state, deps, reconcile } = await loadHelloThenFetchInventory(
      async () => {
        throw new TypeError("offline");
      },
    );

    await expect(reconcile()).rejects.toThrow("offline");
    expect(state.records.get("hello")?.status).toBe("loaded");
    expect(state.appliedHashes.get("hello")).toBe("v1");
    expect(deps.removeRegistrations).not.toHaveBeenCalled();
    expect(deps.applyCss).not.toHaveBeenCalled();
  });

  it("deactivates stale UI when a replacement import fails or needs an SDK update", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    await reconcile();

    deps.importModule.mockRejectedValueOnce(new Error("SyntaxError"));
    await reconcile([candidate("hello", "v2")]);
    expect(state.records.get("hello")).toMatchObject({ status: "failed" });
    expect(deps.removeRegistrations).toHaveBeenCalledWith("hello");
    expect(deps.applyCss).toHaveBeenLastCalledWith("hello", null);
    expect(state.appliedHashes.has("hello")).toBe(false);
    expect(state.diagnostics.get("hello")).toMatchObject({
      status: "failed",
      active: null,
      lastFailure: { phase: "load" },
    });

    deps.removeRegistrations.mockClear();
    await reconcile([
      candidate("hello", "v3", { compatible: false, sdkMajor: 9 }),
    ]);
    expect(state.records.get("hello")).toMatchObject({
      status: "needs-update",
    });
    expect(deps.removeRegistrations).not.toHaveBeenCalled();
    expect(state.appliedHashes.has("hello")).toBe(false);
  });

  it("uses a fresh module URL when retrying a failed unchanged bundle", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    deps.importModule.mockRejectedValueOnce(new Error("blocked by client"));

    await reconcile();
    await reconcile();
    await reconcile();

    expect(deps.importModule).toHaveBeenCalledTimes(2);
    expect(deps.importModule).toHaveBeenNthCalledWith(
      1,
      "/api/v1/plugins/hello/assets/app.js?h=v1",
    );
    expect(deps.importModule).toHaveBeenNthCalledWith(
      2,
      "/api/v1/plugins/hello/assets/app.js?h=v1&bb_retry=1",
    );
    expect(state.records.get("hello")?.status).toBe("loaded");
  });

  it("retries a failed import with a fresh module URL within the same reconcile", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    deps.importRetryDelaysMs = [0, 0];
    const networkError = new TypeError(
      "Failed to fetch dynamically imported module",
    );
    deps.importModule
      .mockRejectedValueOnce(networkError)
      .mockRejectedValueOnce(networkError);

    await reconcile();

    expect(deps.importModule.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/plugins/hello/assets/app.js?h=v1",
      "/api/v1/plugins/hello/assets/app.js?h=v1&bb_retry=1",
      "/api/v1/plugins/hello/assets/app.js?h=v1&bb_retry=2",
    ]);
    expect(state.records.get("hello")?.status).toBe("loaded");
    expect(deps.setRegistrations).toHaveBeenCalledWith(
      "hello",
      expect.anything(),
    );
  });

  it("mounts once, skips repeated reconciliation, and disposes exactly once on reload and removal", async () => {
    const { deps, reconcile } = reconcileHarness([candidate("hello", "v1")]);
    const events: string[] = [];
    deps.importModule.mockImplementation(async (url: string) => {
      const version = url.includes("h=v2") ? "v2" : "v1";
      return contentScriptModule({
        id: "enhance",
        mount({ pluginId, generation, signal }) {
          events.push(`${version}:mount:${pluginId}:${generation}`);
          signal.addEventListener(
            "abort",
            () => events.push(`${version}:abort`),
            { once: true },
          );
          return () => {
            events.push(`${version}:dispose`);
          };
        },
      });
    });

    await reconcile();
    await reconcile();
    expect(events).toEqual(["v1:mount:hello:1"]);

    await reconcile([candidate("hello", "v2")]);
    const reloaded = [
      "v1:mount:hello:1",
      "v1:abort",
      "v1:dispose",
      "v2:mount:hello:2",
    ];
    expect(events).toEqual(reloaded);

    await reconcile([]);
    await reconcile();
    expect(events).toEqual([...reloaded, "v2:abort", "v2:dispose"]);
  });

  it("keeps content-script thread statuses across routes and clears them on deactivation", async () => {
    const { deps, reconcile } = reconcileHarness([
      candidate("prompt-shaper", "v1"),
    ]);
    const status = runningStatus("Improve Prompt is improving the draft");
    deps.importModule.mockResolvedValue(
      contentScriptModule({
        id: "thread-status",
        mount({ experimental_setThreadRowStatus }) {
          experimental_setThreadRowStatus?.("thr_source", status);
        },
      }),
    );

    await reconcile();
    expect(getPluginThreadRowStatus("thr_source")).toEqual({
      icon: "AiContentGenerator01",
      label: "Improve Prompt is improving the draft",
      tone: "running",
    });

    await reconcile([]);
    expect(getPluginThreadRowStatus("thr_source")).toBeNull();
  });

  it("rolls back a status from a partially mounted generation and rejects its retained setter", async () => {
    const { deps, reconcile } = reconcileHarness([
      candidate("prompt-shaper", "v1"),
    ]);
    let retainedSetter: ThreadRowStatusSetter;
    deps.importModule.mockResolvedValue(
      contentScriptModule(
        {
          id: "thread-status",
          mount({ experimental_setThreadRowStatus }) {
            retainedSetter = experimental_setThreadRowStatus;
            retainedSetter?.("thr_source", runningStatus("Partial generation"));
          },
        },
        {
          id: "broken",
          mount() {
            throw new Error("later mount failed");
          },
        },
      ),
    );

    await reconcile();
    expect(getPluginThreadRowStatus("thr_source")).toBeNull();

    retainedSetter?.("thr_source", runningStatus("Stale callback"));
    expect(getPluginThreadRowStatus("thr_source")).toBeNull();
  });

  it("does not let a retained old-generation setter overwrite its replacement", async () => {
    const { deps, reconcile } = reconcileHarness([
      candidate("prompt-shaper", "v1"),
    ]);
    let oldSetter: ThreadRowStatusSetter;
    deps.importModule.mockImplementation(async (url: string) =>
      contentScriptModule({
        id: "thread-status",
        mount({ experimental_setThreadRowStatus }) {
          if (url.includes("h=v1")) {
            oldSetter = experimental_setThreadRowStatus;
          }
          experimental_setThreadRowStatus?.(
            "thr_source",
            runningStatus(
              url.includes("h=v1")
                ? "Old generation"
                : "Replacement generation",
            ),
          );
        },
      }),
    );

    await reconcile();
    await reconcile([candidate("prompt-shaper", "v2")]);
    expect(getPluginThreadRowStatus("thr_source")?.label).toBe(
      "Replacement generation",
    );

    oldSetter?.("thr_source", runningStatus("Late old generation"));
    expect(getPluginThreadRowStatus("thr_source")?.label).toBe(
      "Replacement generation",
    );
  });

  it("warns and ignores non-string and blank content-script thread ids", async () => {
    const { deps, reconcile } = reconcileHarness([
      candidate("prompt-shaper", "v1"),
    ]);
    deps.importModule.mockResolvedValue(
      contentScriptModule({
        id: "thread-status",
        mount({ experimental_setThreadRowStatus }) {
          const setStatus = experimental_setThreadRowStatus as
            | ((threadId: unknown, status: unknown) => void)
            | undefined;
          setStatus?.(42, {
            icon: "AiContentGenerator01",
            label: "Invalid number id",
          });
          setStatus?.("   ", {
            icon: "AiContentGenerator01",
            label: "Invalid blank id",
          });
        },
      }),
    );

    await expect(reconcile()).resolves.toBeUndefined();
    expect(getPluginThreadRowStatus("42")).toBeNull();
    expect(deps.warn).toHaveBeenCalledTimes(2);
    expect(deps.warn).toHaveBeenCalledWith(
      expect.stringContaining('"threadId" must be a non-empty string'),
    );
  });

  it("disposes the old generation and rolls back a failed multi-script candidate in reverse order", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    const events: string[] = [];
    let oldSignal: AbortSignal | undefined;
    const tracked = (id: string): PluginContentScriptRegistration => ({
      id,
      mount() {
        events.push(`${id}:mount`);
        return () => {
          events.push(`${id}:dispose`);
        };
      },
    });
    deps.importModule.mockResolvedValueOnce(
      contentScriptModule({
        id: "old",
        mount(context) {
          oldSignal = context.signal;
          return tracked("old").mount(context);
        },
      }),
    );
    await reconcile();

    deps.importModule.mockResolvedValueOnce(
      contentScriptModule(
        tracked("first"),
        tracked("second"),
        {
          id: "broken",
          mount() {
            events.push("broken:mount");
            throw new Error("candidate exploded");
          },
        },
        {
          id: "never",
          mount() {
            events.push("never:mount");
          },
        },
      ),
    );
    await reconcile([candidate("hello", "v2")]);

    expect(events).toEqual([
      "old:mount",
      "old:dispose",
      "first:mount",
      "second:mount",
      "broken:mount",
      "second:dispose",
      "first:dispose",
    ]);
    expect(oldSignal?.aborted).toBe(true);
    expect(deps.setRegistrations).toHaveBeenCalledTimes(1);
    expect(state.appliedHashes.has("hello")).toBe(false);
    expect(state.diagnostics.get("hello")).toMatchObject({
      status: "failed",
      active: null,
      lastFailure: {
        phase: "mount",
        scriptId: "broken",
        message: "candidate exploded",
      },
    });
  });

  it("activates a plugin that still passes experimental_sidebarAccessory and warns about it", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    function Panel() {
      return null;
    }
    deps.importModule.mockResolvedValueOnce({
      default: definePluginApp((app) => {
        app.slots.navPanel({
          id: "board",
          title: "Board",
          icon: "Columns",
          path: "board",
          component: Panel,
          experimental_sidebarAccessory: Panel,
        } as never);
      }),
    });

    await reconcile();

    expect(state.appliedHashes.has("hello")).toBe(true);
    expect(state.diagnostics.get("hello")?.lastFailure).toBeNull();
    expect(deps.setRegistrations).toHaveBeenCalledWith(
      "hello",
      expect.objectContaining({
        navPanels: [expect.objectContaining({ id: "board" })],
      }),
    );
    expect(deps.warn).toHaveBeenCalledWith(
      '[plugin:hello] slots.navPanel: "experimental_sidebarAccessory" is ignored: it was replaced by "experimental_useBadge", a hook returning a badge value, in SDK 0.6.53',
    );
  });

  it("contains a throwing replacement setup and deactivates the stale generation", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    const cleanup = vi.fn();
    deps.importModule.mockResolvedValueOnce(
      contentScriptModule({ id: "old", mount: () => cleanup }),
    );
    await reconcile();

    deps.importModule.mockResolvedValueOnce({
      default: definePluginApp(() => {
        throw new Error("setup failed");
      }),
    });
    await reconcile([candidate("hello", "v2")]);

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(state.appliedHashes.has("hello")).toBe(false);
    expect(state.diagnostics.get("hello")?.lastFailure).toMatchObject({
      phase: "setup",
      message: "setup failed",
    });
  });

  it("times out a stuck async mount without preventing another plugin from activating", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("stuck", "v1"),
      candidate("fine", "v1"),
    ]);
    deps.mountTimeoutMs = 1;
    deps.importModule.mockImplementation(async (url: string) =>
      url.includes("/stuck/")
        ? contentScriptModule({
            id: "never-settles",
            mount: () => new Promise<void>(() => {}),
          })
        : contentScriptModule({ id: "fine", mount: () => {} }),
    );

    await reconcile();

    expect(state.diagnostics.get("stuck")).toMatchObject({
      status: "failed",
      lastFailure: {
        phase: "mount",
        scriptId: "never-settles",
        message: "mount timed out after 1ms",
      },
    });
    expect(state.diagnostics.get("fine")).toMatchObject({ status: "active" });
    expect(deps.setRegistrations).toHaveBeenCalledWith(
      "fine",
      expect.any(Object),
    );
  });

  it("aborts async work before cleanup and contains async disposer failures", async () => {
    const { deps, reconcile } = reconcileHarness([candidate("hello", "v1")]);
    const events: string[] = [];
    deps.importModule.mockResolvedValue(
      contentScriptModule({
        id: "async-work",
        async mount({ signal }) {
          events.push("mount");
          signal.addEventListener("abort", () => events.push("abort"), {
            once: true,
          });
          await Promise.resolve();
          return async () => {
            events.push(`dispose:${signal.aborted}`);
            throw new Error("cleanup rejected");
          };
        },
      }),
    );
    await reconcile();
    await reconcile([]);

    expect(events).toEqual(["mount", "abort", "dispose:true"]);
    expect(deps.warn).toHaveBeenCalledWith(
      expect.stringContaining("cleanup rejected"),
    );
  });

  it("cleans up content scripts on an unloading page without unmounting plugin UI", async () => {
    autoLoadPluginStylesheets();
    const { state, deps, reconcile } = reconcileHarness(
      [candidate("hello", "v1")],
      { realCss: true, realSlots: true },
    );
    const events: string[] = [];
    const signals: AbortSignal[] = [];
    deps.importModule.mockResolvedValue({
      default: definePluginApp((app) => {
        app.slots.homepageSection({
          id: "section",
          title: "Section",
          component: () => createElement("div", null, "hello section"),
        });
        for (const id of ["first", "second"]) {
          app.contentScripts.register({
            id,
            mount({ signal }) {
              signals.push(signal);
              return () => {
                events.push(`dispose:${id}:${signal.aborted}`);
              };
            },
          });
        }
      }),
    });
    const container = renderIntoBody(createElement(MountedHomepageSections));
    await act(async () => {
      await reconcile();
    });
    expect(container.textContent).toContain("hello section");

    act(() => discardPluginFrontends(state, deps));
    discardPluginFrontends(state, deps);
    await flushAsyncWork();

    expect(events).toEqual(["dispose:second:true", "dispose:first:true"]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    expect(container.textContent).toContain("hello section");
    expect(cssLinks("hello")).toHaveLength(1);
    expect(deps.removeRegistrations).not.toHaveBeenCalled();

    await reconcile([candidate("hello", "v2")]);
    expect(deps.importModule).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(2);
  });

  it("keeps independent instances per app window and discards each once", async () => {
    const signals: AbortSignal[] = [];
    const cleanup = vi.fn();
    const module = contentScriptModule({
      id: "per-window",
      mount({ signal }) {
        signals.push(signal);
        return cleanup;
      },
    });
    const windowA = reconcileHarness([candidate("hello", "v1")]);
    const windowB = reconcileHarness([candidate("hello", "v1")]);
    windowA.deps.importModule.mockResolvedValue(module);
    windowB.deps.importModule.mockResolvedValue(module);

    await Promise.all([windowA.reconcile(), windowB.reconcile()]);
    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);

    discardPluginFrontends(windowA.state, windowA.deps);
    discardPluginFrontends(windowA.state, windowA.deps);
    await flushAsyncWork();
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);

    discardPluginFrontends(windowB.state, windowB.deps);
    await flushAsyncWork();
    expect(signals[1]?.aborted).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("aborts a pending mount when the page unloads and never commits it afterward", async () => {
    const { state, deps, reconcile } = reconcileHarness([
      candidate("hello", "v1"),
    ]);
    const cleanup = vi.fn();
    const signals: AbortSignal[] = [];
    let resolveMount: ((dispose: () => void) => void) | undefined;
    deps.importModule.mockResolvedValue(
      contentScriptModule({
        id: "pending",
        mount: ({ signal }) => {
          signals.push(signal);
          return new Promise<() => void>((resolve) => {
            resolveMount = resolve;
          });
        },
      }),
    );

    const pending = reconcile();
    await vi.waitFor(() => expect(resolveMount).toBeTypeOf("function"));
    discardPluginFrontends(state, deps);
    expect(signals[0]?.aborted).toBe(true);
    resolveMount?.(cleanup);
    await pending;

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(deps.setRegistrations).not.toHaveBeenCalled();
    expect(state.activeGenerations.size).toBe(0);
  });

  it("removes a stale CSS link when the new bundle ships no CSS", async () => {
    const { deps, reconcile } = reconcileHarness([candidate("hello", "v1")]);
    await reconcile();
    expect(deps.applyCss).toHaveBeenCalledWith(
      "hello",
      "/api/v1/plugins/hello/assets/app.css?h=v1",
    );

    await reconcile([candidate("hello", "v2", { cssUrl: null })]);
    expect(deps.applyCss).toHaveBeenLastCalledWith("hello", null);
  });

  it("does not let a content script steal a React-owned host node", async () => {
    const { container, link, reactParent } = renderReactOwnedLink("file-link");
    const { deps, reconcile } = reconcileHarness([
      candidate("file-reveal", "v1"),
    ]);
    deps.importModule.mockResolvedValue(
      contentScriptModule({
        id: "file-reveal-buttons",
        mount() {
          wrapLinkInButtonGroup("file-link");
        },
      }),
    );

    await reconcile();
    expect(link?.parentNode).toBe(reactParent);
    expect(container.querySelector("button")).not.toBeNull();
  });

  it("does not let an async content-script mount steal a React-owned node", async () => {
    const { link, reactParent } = renderReactOwnedLink("async-file-link");
    const { deps, reconcile } = reconcileHarness([
      candidate("file-reveal", "v1"),
    ]);
    deps.importModule.mockResolvedValue(
      contentScriptModule({
        id: "file-reveal-buttons",
        async mount() {
          await Promise.resolve();
          wrapLinkInButtonGroup("async-file-link");
        },
      }),
    );

    await reconcile();
    expect(link?.parentNode).toBe(reactParent);
  });
});

describe("applyPluginCss", () => {
  afterEach(() => {
    resetPluginCssForTest();
    vi.useRealTimers();
  });

  const sheet = (hash: string) =>
    `/assets/app.css?h=${hash}&host-tailwind=${HOST_TAILWIND_VERSION}&css-scope=plugin-attribute-v1`;

  it("keys plugin UI labeled the old way once it requests a stylesheet", async () => {
    retainPluginCss("hello");
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    const overlay = document.createElement("div");
    overlay.dataset.bbPlugin = "hello";
    document.body.append(overlay);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(overlay.hasAttribute("data-bb-plugin-scope-hello")).toBe(true);
    overlay.remove();
  });

  it("keeps the same element for an unchanged URL and removes it on null", () => {
    retainPluginCss("hello");
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    const first = cssLinks("hello")[0];
    expect(first?.getAttribute("href")).toBe(sheet("aaa"));
    prefetchPluginCss("/assets/prefetched.css");
    expect(
      document
        .querySelector("link[data-bb-plugin-css-prefetch]")
        ?.getAttribute("href"),
    ).toBe(
      `/assets/prefetched.css?host-tailwind=${HOST_TAILWIND_VERSION}&css-scope=plugin-attribute-v1`,
    );
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    expect(cssLinks("hello")[0]).toBe(first);

    void applyPluginCss("hello", null);
    expect(cssLinks("hello")).toHaveLength(0);
  });

  it("settles once the sheet loads, fails, or is cleared", async () => {
    const preloaded = applyPluginCss("idle", "/assets/app.css?h=p");
    fireLoad(cssPreloads("idle")[0]);
    await preloaded;

    retainPluginCss("hello");
    const first = applyPluginCss("hello", "/assets/app.css?h=aaa");
    let firstSettled = false;
    void first.then(() => {
      firstSettled = true;
    });
    await Promise.resolve();
    expect(firstSettled).toBe(false);
    fireLoad(cssLinks("hello")[0]);
    await first;
    await applyPluginCss("hello", "/assets/app.css?h=aaa");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failed = applyPluginCss("hello", "/assets/app.css?h=bbb");
    cssLinks("hello")[1]?.dispatchEvent(new Event("error"));
    await failed;
    warn.mockRestore();
    expect(cssHrefs("hello")).toEqual([sheet("aaa")]);

    const cleared = applyPluginCss("hello", "/assets/app.css?h=ccc");
    await applyPluginCss("hello", null);
    await cleared;
    expect(cssLinks("hello")).toHaveLength(0);
  });

  it("keeps a newer sheet gated when a superseded link fires late", async () => {
    retainPluginCss("hello");
    const first = applyPluginCss("hello", "/assets/app.css?h=aaa");
    const superseded = cssLinks("hello")[0];
    let firstSettled = false;
    void first.then(() => {
      firstSettled = true;
    });

    const second = applyPluginCss("hello", "/assets/app.css?h=bbb");
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
    });
    await Promise.resolve();
    expect(firstSettled).toBe(true);
    expect(superseded?.isConnected).toBe(false);

    fireLoad(superseded);
    await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(cssHrefs("hello")).toEqual([sheet("bbb")]);

    fireLoad(cssLinks("hello")[0]);
    await second;
  });

  it("hands a repeated apply to the link that is already pending", async () => {
    retainPluginCss("hello");
    const first = applyPluginCss("hello", "/assets/app.css?h=aaa");
    const again = applyPluginCss("hello", "/assets/app.css?h=aaa");
    expect(cssLinks("hello")).toHaveLength(1);
    fireLoad(cssLinks("hello")[0]);
    await Promise.all([first, again]);

    const idle = applyPluginCss("other", "/assets/app.css?h=p");
    const idleAgain = applyPluginCss("other", "/assets/app.css?h=p");
    expect(cssPreloads("other")).toHaveLength(1);
    fireLoad(cssPreloads("other")[0]);
    await Promise.all([idle, idleAgain]);
  });

  it("settles through the replacement preload when the last consumer releases mid-load", async () => {
    vi.useFakeTimers();
    const release = retainPluginCss("hello");
    const pending = applyPluginCss("hello", "/assets/app.css?h=aaa");
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    release();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(0);
    expect(cssPreloads("hello")).toHaveLength(1);
    expect(cssPreloads("hello")[0]?.fetchPriority).toBe("low");
    expect(settled).toBe(false);

    fireLoad(cssPreloads("hello")[0]);
    await pending;
  });

  it("preloads inactive CSS and removes the sheet only after its final consumer releases", async () => {
    vi.useFakeTimers();
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    expect(cssPreloads("hello")).toHaveLength(1);
    expect(cssPreloads("hello")[0]?.fetchPriority).not.toBe("low");
    expect(cssPreloads("hello")[0]?.getAttribute("href")).toBe(sheet("aaa"));
    expect(cssLinks("hello")).toHaveLength(0);

    fireLoad(cssPreloads("hello")[0]);
    expect(cssPreloads("hello")).toHaveLength(0);
    const releaseFirst = retainPluginCss("hello");
    const releaseSecond = retainPluginCss("hello");
    expect(cssLinks("hello")).toHaveLength(1);

    releaseFirst();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(1);
    releaseSecond();
    await vi.advanceTimersByTimeAsync(0);
    expect(cssLinks("hello")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(0);
    expect(cssPreloads("hello")).toHaveLength(0);
  });

  it("keeps the same sheet when a consumer retains within the grace window", async () => {
    vi.useFakeTimers();
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    fireLoad(cssPreloads("hello")[0]);
    const releaseFirst = retainPluginCss("hello");
    const first = cssLinks("hello")[0];
    expect(first).toBeDefined();
    fireLoad(first);

    releaseFirst();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cssLinks("hello")[0]).toBe(first);
    const releaseSecond = retainPluginCss("hello");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(cssLinks("hello")).toHaveLength(1);
    expect(cssLinks("hello")[0]).toBe(first);
    expect(cssPreloads("hello")).toHaveLength(0);

    releaseSecond();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(0);
  });

  it("reattaches the sheet when its load completes during the grace and a consumer retains", async () => {
    vi.useFakeTimers();
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    fireLoad(cssPreloads("hello")[0]);
    const releaseFirst = retainPluginCss("hello");
    const first = cssLinks("hello")[0];
    expect(first).toBeDefined();

    releaseFirst();
    await vi.advanceTimersByTimeAsync(200);
    fireLoad(first);
    expect(cssLinks("hello")[0]).toBe(first);
    await vi.advanceTimersByTimeAsync(300);
    const releaseSecond = retainPluginCss("hello");
    expect(cssLinks("hello")).toHaveLength(1);
    expect(cssLinks("hello")[0]).toBe(first);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(cssLinks("hello")).toHaveLength(1);
    expect(cssPreloads("hello")).toHaveLength(0);

    releaseSecond();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(0);
  });

  it("adopts a changed URL that finishes loading during the grace and reuses it on retain", async () => {
    vi.useFakeTimers();
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    fireLoad(cssPreloads("hello")[0]);
    const releaseFirst = retainPluginCss("hello");
    fireLoad(cssLinks("hello")[0]);

    void applyPluginCss("hello", "/assets/app.css?h=bbb");
    const fresh = cssLinks("hello")[1];
    expect(fresh?.getAttribute("href")).toBe(sheet("bbb"));
    releaseFirst();
    await vi.advanceTimersByTimeAsync(200);
    fireLoad(fresh);
    expect(cssHrefs("hello")).toEqual([sheet("bbb")]);
    await vi.advanceTimersByTimeAsync(300);
    const releaseSecond = retainPluginCss("hello");
    expect(cssHrefs("hello")).toEqual([sheet("bbb")]);
    expect(cssLinks("hello")[0]).toBe(fresh);
    expect(cssPreloads("hello")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    releaseSecond();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(0);
  });

  it("applies a URL that is republished after a flip-flop discarded its in-flight sheet", async () => {
    vi.useFakeTimers();
    retainPluginCss("hello");
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    fireLoad(cssLinks("hello")[0]);

    void applyPluginCss("hello", "/assets/app.css?h=bbb");
    const inflight = cssLinks("hello")[1];
    expect(inflight?.getAttribute("href")).toBe(sheet("bbb"));
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    fireLoad(inflight);
    expect(cssHrefs("hello")).toEqual([sheet("aaa")]);

    void applyPluginCss("hello", "/assets/app.css?h=bbb");
    expect(cssHrefs("hello")).toEqual([sheet("aaa"), sheet("bbb")]);
    retainPluginCss("hello");
    expect(cssLinks("hello")).toHaveLength(2);
    fireLoad(
      cssLinks("hello").find((l) => l.getAttribute("href") === sheet("bbb")),
    );
    expect(cssHrefs("hello")).toEqual([sheet("bbb")]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("removes the sheet at once and cancels the timer when the URL is cleared during the grace", async () => {
    vi.useFakeTimers();
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    fireLoad(cssPreloads("hello")[0]);
    const release = retainPluginCss("hello");
    expect(cssLinks("hello")).toHaveLength(1);

    release();
    expect(vi.getTimerCount()).toBe(1);
    void applyPluginCss("hello", null);
    expect(cssLinks("hello")).toHaveLength(0);
    expect(cssPreloads("hello")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(0);
    expect(cssPreloads("hello")).toHaveLength(0);
  });

  it("swaps to one preload of the new URL when it changes during the grace", async () => {
    vi.useFakeTimers();
    void applyPluginCss("hello", "/assets/app.css?h=aaa");
    fireLoad(cssPreloads("hello")[0]);
    const release = retainPluginCss("hello");
    fireLoad(cssLinks("hello")[0]);
    expect(cssLinks("hello")).toHaveLength(1);

    release();
    void applyPluginCss("hello", "/assets/app.css?h=bbb");
    expect(cssLinks("hello")).toHaveLength(0);
    const preloadHrefs = () =>
      cssPreloads("hello").map((l) => l.getAttribute("href"));
    expect(preloadHrefs()).toEqual([sheet("bbb")]);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("hello")).toHaveLength(0);
    expect(preloadHrefs()).toEqual([sheet("bbb")]);
  });

  it("never ties app-wide bb.themes palette CSS to plugin UI mounts", async () => {
    vi.useFakeTimers();
    const paletteCss = ":root { --canvas: rebeccapurple; }";
    applyAppThemeCss(paletteCss);
    const palette = document.getElementById("bb-app-theme");
    expect(palette?.textContent).toBe(paletteCss);

    void applyPluginCss("palette-owner", "/assets/app.css?h=palette-owner");
    fireLoad(cssPreloads("palette-owner")[0]);
    expect(cssLinks("palette-owner")).toHaveLength(0);
    expect(document.getElementById("bb-app-theme")).toBe(palette);
    expect(palette?.textContent).toBe(paletteCss);

    const release = retainPluginCss("palette-owner");
    release();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(cssLinks("palette-owner")).toHaveLength(0);
    expect(document.getElementById("bb-app-theme")).toBe(palette);
    expect(palette?.textContent).toBe(paletteCss);

    applyAppThemeCss("");
    palette?.remove();
  });
});

describe("createPluginFrontendReconcileScheduler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("serializes runs: a schedule landing mid-run queues one follow-up, never overlaps", async () => {
    vi.useFakeTimers();
    let active = 0;
    let maxActive = 0;
    let release = (): void => {};
    const run = vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      active -= 1;
    });
    const scheduler = createPluginFrontendReconcileScheduler({
      run,
      debounceMs: 250,
    });

    scheduler.schedule();
    await vi.advanceTimersByTimeAsync(250);
    expect(run).toHaveBeenCalledTimes(1);

    scheduler.schedule();
    await vi.advanceTimersByTimeAsync(250);
    scheduler.schedule();
    await vi.advanceTimersByTimeAsync(250);
    expect(run).toHaveBeenCalledTimes(1);

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
