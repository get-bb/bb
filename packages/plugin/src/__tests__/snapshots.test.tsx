// @vitest-environment jsdom
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  Environments,
  Hosts,
  Projects,
  Providers,
  Shell,
  System,
  Threads,
  ThreadsView,
  Workspace,
  type Client,
  type Snapshot,
} from "../index.js";
import {
  loadPluginApp as loadBbOnly,
  type LoadPluginAppOptions,
} from "../bb-only/testing/app.js";
import {
  addedTo,
  fakeInApp,
  loadPluginApp,
  renderSlot,
} from "../testing/app.js";
import { definePlugin, useObserve, useService } from "../app.js";

function source<T>(first: T) {
  let value = first;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: T) {
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
}
const inject = [
  Environments,
  Hosts,
  Projects,
  Providers,
  System,
  Threads,
  Workspace,
] as const;

function capture() {
  let ctx: Context | undefined;
  const plugin = definePlugin({
    inject,
    apply(context) {
      ctx = context;
    },
  });
  return { plugin, ctx: () => ctx! };
}
type Context = {
  [S in (typeof inject)[number] as S["id"]]: Client<S, "app">;
};
async function inApp(products: object) {
  const { plugin, ctx } = capture();
  await loadBbOnly(plugin, products as LoadPluginAppOptions);
  return ctx();
}

describe("one snapshot shape", () => {
  it("is the same for every value that bb's services can follow", async () => {
    const offline = new Error("offline");
    const old = {
      loading: { status: "loading", data: null },
      ready: { status: "ready", data: { id: "one" } },
      notFound: { status: "notFound", data: null },
      error: { status: "error", data: null, error: offline },
    } as const;
    const wanted = {
      loading: { status: "loading" },
      ready: { status: "ready", data: { id: "one" } },
      notFound: { status: "notFound" },
      error: { status: "error", error: offline },
    } as const;
    for (const status of ["loading", "ready", "notFound", "error"] as const) {
      const from = { observe: () => source(old[status]) };
      const reads = {
        ...from,
        models: from.observe,
        state: from.observe,
        usage: from.observe,
      };
      const thread = source(
        status === "ready"
          ? { status, thread: { id: "one" } }
          : { ...old[status], data: undefined, thread: null },
      );
      const ctx = await inApp({
        projects: from,
        hosts: from,
        environments: from,
        system: from,
        providers: reads,
        threads: { observe: () => thread },
        workspace: {
          observe: () => source({ focusedPaneId: null, panes: [] }),
          tabs: () => from,
        },
      });
      for (const followed of [
        ctx.projects.observe(),
        ctx.projects.observe("one"),
        ctx.hosts.observe(),
        ctx.environments.observe("one"),
        ctx.system.observe(),
        ctx.providers.observe(),
        ctx.providers.models("one"),
        ctx.providers.state("one"),
        ctx.providers.usage("one"),
        ctx.threads.observe("one"),
        ctx.workspace.thread("one").tabs.observe(),
      ]) {
        expect(followed.getSnapshot()).toEqual(wanted[status]);
        expect(followed.getSnapshot()).toBe(followed.getSnapshot());
      }
      expect(ctx.workspace.observe().getSnapshot()).toEqual({
        focusedPaneId: null,
        panes: [],
      });
    }
  });

  it("is the one that a test's stand-in gives", async () => {
    const { plugin, ctx } = capture();
    const ready = { status: "ready", data: [] } as const;
    await loadPluginApp(plugin, {
      core: [fakeInApp(Hosts, { observe: () => source(ready) as never })],
    });
    expect(ctx().hosts.observe().getSnapshot()).toBe(ready);
  });

  it("tells a view about each change once", async () => {
    const hosts = source<object>({ status: "loading", data: null });
    const ctx = await inApp({ hosts: { observe: () => hosts } });
    const followed = ctx.hosts.observe();
    expect(ctx.hosts.observe()).toBe(followed);
    const seen: unknown[] = [];
    const stop = followed.subscribe(() => seen.push(followed.getSnapshot()));
    hosts.set({ status: "error", data: null });
    hosts.set({ status: "ready", data: [] });
    stop();
    hosts.set({ status: "loading", data: null });
    expect(seen).toEqual([
      { status: "error", error: new Error("bb could not read this") },
      { status: "ready", data: [] },
    ]);
  });

  it("is what bb's hooks return", async () => {
    const environment = { id: "env_1", workspaceTag: "app/main" } as never;
    let seen: unknown[] = [];
    const Home = () => {
      seen = [
        Workspace.useEnvironment("env_1"),
        Workspace.useEnvironment("env_2"),
        ThreadsView.useStorageFiles("thr_1"),
        ThreadsView.useStorageFiles("thr_2"),
        useObserve(useService(Threads).observe("thr_1")),
      ];
      return <p>home</p>;
    };
    const plugin = await loadPluginApp(
      definePlugin({
        inject: [Shell, Threads, ThreadsView, Workspace],
        apply({ shell }) {
          shell.homepageSection.add({
            id: "home",
            title: "Home",
            component: Home,
          });
        },
      }),
    );
    const files = [{ path: "a.md", name: "a.md" }];
    const view = renderSlot(
      addedTo(plugin, Shell, "homepageSection")[0]!,
      { projectId: null },
      {
        environments: { env_1: { status: "ready", data: environment } },
        threadStorageFiles: {
          thr_1: { status: "ready", data: files },
          thr_2: { status: "error", error: new Error("no disk") },
        },
      },
    );
    expect(view.getByText("home")).toBeTruthy();
    expect(seen).toEqual([
      { status: "ready", data: environment },
      { status: "notFound" },
      { status: "ready", data: files },
      { status: "error", error: new Error("no disk") },
      { status: "notFound" },
    ]);
  });

  it("has the value's type once a view has checked it", () => {
    const check = (ctx: Context) => {
      const thread = ctx.threads.observe("thr_1").getSnapshot();
      if (thread.status === "ready")
        expectTypeOf(thread.data.projectId).toEqualTypeOf<string>();
      if (
        thread.status !== "loading" &&
        thread.status !== "notFound" &&
        thread.status !== "error"
      )
        expectTypeOf(thread.data.id).toEqualTypeOf<string>();
      const project = ctx.projects.observe("proj_1").getSnapshot();
      if (project.data) expectTypeOf(project.data.name).toEqualTypeOf<string>();
      const all = ctx.projects.observe().getSnapshot();
      if (all.data) expectTypeOf(all.data[0]!.name).toEqualTypeOf<string>();
      const tabs = ctx.workspace.thread("thr_1").tabs.observe().getSnapshot();
      if (tabs.status === "error")
        expectTypeOf(tabs.error).toEqualTypeOf<Error>();
      expectTypeOf<Snapshot<string>["status"]>().toEqualTypeOf<
        "loading" | "ready" | "notFound" | "error"
      >();
    };
    expect(check).toBeTypeOf("function");
  });
});
