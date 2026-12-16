// @vitest-environment jsdom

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
import { SettingsView } from "@get-bb/plugin/settings-view";
import { definePlugin, Outlet, type Definition } from "@get-bb/plugin/app";
import type { AppCatalog, AppRequest } from "@bb/domain/plugin-app-services";
import { PluginSettingsSections } from "@/components/plugin/PluginSettingsSections";
import {
  setPluginSlotRegistrations,
  removePluginSlotRegistrations,
} from "./plugin-slots";
import { usePluginId } from "@/components/plugin/plugin-context";
import { definePluginApp } from "./plugin-app-definition";
import {
  createPluginFrontendReconcileState,
  reconcilePluginFrontends,
  discardPluginFrontends,
  type PluginFrontendCandidate,
  type PluginFrontendReconcileDeps,
} from "./plugin-frontend";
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

it("recovers a failed read when the browser comes back online even if the live channels stayed open", async () => {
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
      watches++;
      return new Response(
        new ReadableStream({
          start(controller) {
            const push = (message: object) =>
              controller.enqueue(
                new TextEncoder().encode(JSON.stringify(message) + "\n"),
              );
            invalidate = () =>
              push({ kind: "update", binding, member: "item", value: "a" });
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
});
