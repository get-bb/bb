import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { makeHost, makeEnvironment } from "@bb/test-helpers/domain-fixtures";
import { makeProjectResponse } from "@/test/fixtures/projects";
import {
  systemProviderCatalogQueryKey,
  systemExecutionOptionsQueryKey,
  systemProviderStatesQueryKey,
  hostsQueryKey,
  projectsQueryKey,
  environmentQueryKey,
} from "@/hooks/queries/query-keys";
import { createAppResources } from "./app-resources";
import { sdk } from "./sdk";
import { wsManager } from "./ws";

afterEach(() => vi.restoreAllMocks());
it("uses one host list watch, filters unrelated changes and releases on unload", async () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const host = makeHost({ id: "h", name: "Desktop" });
  const list = vi.spyOn(sdk.hosts, "list").mockResolvedValue([host]);
  const hosts = createAppResources(client, scope.signal)["@bb/hosts"];
  const oldHost = hosts.byId("h");
  const store = hosts.observe("h");
  expect(oldHost.observe().getSnapshot()).toEqual(store.getSnapshot());
  const other = hosts.observe("h");
  expect(store.getSnapshot().status).toBe("loading");
  expect(list).not.toHaveBeenCalled();
  const update = vi.fn();
  const release = store.subscribe(update);
  const releaseOther = other.subscribe(update);
  await vi.waitFor(() =>
    expect(store.getSnapshot().data?.name).toBe("Desktop"),
  );
  expect(store.getSnapshot()).toBe(other.getSnapshot());
  expect(list).toHaveBeenCalledOnce();
  expect(watch).toHaveBeenCalledExactlyOnceWith({ kind: "host-list" });
  release();
  expect(off).not.toHaveBeenCalled();
  update.mockClear();
  client.setQueryData(hostsQueryKey(false), [host, makeHost({ id: "other" })]);
  expect(update).not.toHaveBeenCalled();
  client.setQueryData(hostsQueryKey(false), []);
  expect(update).toHaveBeenCalledOnce();
  expect(other.getSnapshot().status).toBe("notFound");
  scope.abort();
  releaseOther();
  expect(off).toHaveBeenCalledExactlyOnceWith({ kind: "host-list" });
  expect(store.getSnapshot().status).toBe("loading");
  client.clear();
});

it("observes the existing environment detail and cancels an outstanding request on final release", async () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const get = vi
    .spyOn(sdk.environments, "get")
    .mockImplementation(() => new Promise(() => {}));
  const environments = createAppResources(client, scope.signal)[
    "@bb/environments"
  ];
  const id = "env";
  const key = environmentQueryKey(id);
  const store = environments.observe(id);
  const release = store.subscribe(vi.fn());
  expect(watch).toHaveBeenCalledExactlyOnceWith({
    kind: "environment-detail",
    environmentId: id,
  });
  const signal = get.mock.calls[0]?.[0].signal;
  expect(signal?.aborted).toBe(false);
  release();
  expect(signal?.aborted).toBe(true);
  client.setQueryData(key, makeEnvironment({ id, path: "/first" }));
  const update = vi.fn();
  const releaseAgain = store.subscribe(update);
  expect(store.getSnapshot().data?.path).toBe("/first");
  client.setQueryData(key, makeEnvironment({ id, path: "/next" }));
  expect(store.getSnapshot().data?.path).toBe("/next");
  expect(update).toHaveBeenCalledOnce();
  releaseAgain();
  expect(off).toHaveBeenCalledTimes(2);
  client.clear();
});

it("observes project-list changes including the personal project without a private cache", async () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const project = makeProjectResponse({
    id: "personal",
    kind: "personal",
    name: "Personal",
  });
  const list = vi.spyOn(sdk.projects, "list").mockResolvedValue([project]);
  const projects = createAppResources(client, scope.signal)["@bb/projects"];
  const all = projects.observe();
  const store = projects.observe(project.id);
  expect(list).not.toHaveBeenCalled();
  const release = store.subscribe(vi.fn());
  await vi.waitFor(() =>
    expect(store.getSnapshot().data?.name).toBe("Personal"),
  );
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({ includePersonal: true }),
  );
  expect(watch).toHaveBeenCalledExactlyOnceWith({ kind: "project-list" });
  client.setQueryData(projectsQueryKey(), [{ ...project, name: "Edited" }]);
  expect(all.getSnapshot().data?.map(({ name }) => name)).toEqual(["Edited"]);
  expect(store.getSnapshot().data?.name).toBe("Edited");
  client.setQueryData(projectsQueryKey(), []);
  expect(store.getSnapshot().status).toBe("notFound");
  release();
  expect(off).toHaveBeenCalledOnce();
  client.clear();
});

it("observes provider metadata without loading provider settings and shares one catalog subscription", () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  vi.spyOn(sdk.providers, "catalog").mockImplementation(
    () => new Promise(() => {}),
  );
  const providers = createAppResources(client, scope.signal)["@bb/providers"];
  const store = providers.observe();
  expect(store.getSnapshot().status).toBe("loading");
  const changed = vi.fn();
  const stop = store.subscribe(changed);
  const other = providers.observe().subscribe(() => {});
  expect(watch).toHaveBeenCalledExactlyOnceWith({ kind: "system" });
  client.setQueryData(systemProviderCatalogQueryKey(), [
    { info: null },
    { info: { id: "pi" }, enabled: false },
  ]);
  expect(store.getSnapshot().data).toEqual([{ id: "pi" }]);
  expect(changed).toHaveBeenCalledOnce();
  expect(providers.observe().getSnapshot()).toBe(store.getSnapshot());
  stop();
  expect(off).not.toHaveBeenCalled();
  scope.abort();
  other();
  expect(off).toHaveBeenCalledOnce();
  expect(store.getSnapshot().status).toBe("loading");
  client.clear();
});
it("isolates selected models and health by route and releases usage reads", async () => {
  const client = new QueryClient();
  const scope = new AbortController();
  const provider = createAppResources(client, scope.signal)["@bb/providers"];
  const key = systemExecutionOptionsQueryKey({
    providerId: "pi",
    hostId: null,
    environmentId: "e",
    selectedModel: "old",
  });
  const models = provider.models("pi", {
    environmentId: "e",
    selectedModel: "old",
  });
  client.setQueryData(key, { models: [], selectedOnlyModels: [{ id: "old" }] });
  expect(models.getSnapshot().data?.selectedOnlyModels).toEqual([
    { id: "old" },
  ]);
  expect(
    provider.models("pi", { environmentId: "e" }).getSnapshot().status,
  ).toBe("loading");
  expect(
    provider.models("pi", { hostId: "e", selectedModel: "old" }).getSnapshot()
      .status,
  ).toBe("loading");
  const health = provider.state("pi", { hostId: "machine" });
  const stateKey = systemProviderStatesQueryKey({
    hostId: "machine",
    environmentId: null,
  });
  client.setQueryData(stateKey, { providers: [{ providerId: "other" }] });
  expect(health.getSnapshot().status).toBe("notFound");
  client.setQueryData(stateKey, { providers: [{ providerId: "pi" }] });
  expect(health.getSnapshot().data?.providerId).toBe("pi");
  const usage = vi
    .spyOn(sdk.system, "usageLimits")
    .mockImplementation(() => new Promise(() => {}));
  const stop = provider.usage("pi", { hostId: "machine" }).subscribe(() => {});
  await vi.waitFor(() => expect(usage).toHaveBeenCalledOnce());
  const request = usage.mock.calls[0]?.[0];
  expect(request).toMatchObject({ providerId: "pi", hostId: "machine" });
  expect(request?.signal?.aborted).toBe(false);
  stop();
  expect(request?.signal?.aborted).toBe(true);
  client.clear();
});

it("observes split layout changes and one revision-aware thread tabs subscription", async () => {
  const { createAppWorkspace } = await import("./app-resources");
  const { createStore } = await import("jotai");
  const { splitLayoutAtom } = await import("./split-layout/atoms");
  const { threadTabsQueryKey } = await import("@/hooks/queries/query-keys");
  const store = createStore(),
    client = new QueryClient(),
    scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const release = vi
    .spyOn(wsManager, "unsubscribe")
    .mockImplementation(() => {});
  const workspace = createAppWorkspace(client, scope.signal, store);
  const view = workspace.observe(),
    update = vi.fn();
  view.subscribe(update);
  store.set(splitLayoutAtom, {
    focusedPaneId: "p",
    root: {
      type: "pane",
      paneId: "p",
      content: { kind: "thread", threadId: "t", projectId: "project" },
    },
  });
  expect(update).toHaveBeenCalled();
  expect(view.getSnapshot()).toMatchObject({
    focusedPaneId: "p",
    panes: [{ id: "p", threadId: "t" }],
  });
  expect(view.getSnapshot()).toBe(view.getSnapshot());
  const fetch = vi
    .spyOn(sdk.threads.tabs, "get")
    .mockResolvedValue({ revision: 1, tabs: [] });
  client.setQueryData(threadTabsQueryKey("t"), { revision: 4, tabs: [] });
  const tabs = workspace.tabs("t").observe();
  tabs.subscribe(() => {});
  workspace
    .tabs("t")
    .observe()
    .subscribe(() => {});
  await vi.waitFor(() => expect(tabs.getSnapshot().data?.revision).toBe(4));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(watch).toHaveBeenCalledExactlyOnceWith({
    kind: "thread-detail",
    threadId: "t",
  });
  scope.abort();
  update.mockClear();
  store.set(splitLayoutAtom, null);
  expect(update).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledExactlyOnceWith({
    kind: "thread-detail",
    threadId: "t",
  });
  client.clear();
});

it("shares full navigation and releases all four realtime lists", async () => {
  const { sidebarNavigationQueryKey } =
    await import("@/hooks/queries/query-keys");
  const scope = new AbortController(),
    client = new QueryClient();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  client.setQueryData(sidebarNavigationQueryKey(), { projects: [] });
  const sidebar = createAppResources(client, scope.signal)["@bb/sidebar"];
  const view = sidebar.observe();
  expect(view.getSnapshot().data?.projects).toEqual([]);
  const release = view.subscribe(() => {});
  sidebar.observe().subscribe(() => {});
  expect(watch).toHaveBeenCalledTimes(4);
  release();
  expect(off).not.toHaveBeenCalled();
  scope.abort();
  expect(off.mock.calls).toEqual(watch.mock.calls);
  client.clear();
});
it("routes native folder selection only through the supported local host", async () => {
  const { dialogService } = await import("./app-resources");
  const { createStore } = await import("jotai");
  const store = createStore(),
    scope = new AbortController();
  const pick = vi
    .spyOn(sdk.hosts, "pickFolder")
    .mockResolvedValue({ path: null });
  vi.spyOn(store, "get").mockResolvedValue({
    hostId: "here",
    supportsNativeFolderPicker: true,
  });
  const dialogs = dialogService(scope.signal, store);
  await expect(dialogs.pickFolder({ hostId: "away" })).rejects.toThrow(
    /unavailable/,
  );
  await expect(dialogs.pickFolder({ hostId: "here" })).resolves.toEqual({
    path: null,
  });
  expect(pick).toHaveBeenCalledWith({
    hostId: "here",
    clientHostId: "here",
    signal: scope.signal,
  });
  scope.abort();
  await expect(dialogs.pickFolder({ hostId: "here" })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(pick).toHaveBeenCalledOnce();
});

it("merges terminal metadata with core changes, ignores stale results and never streams output implicitly", async () => {
  const { makeTerminalSession } =
    await import("@/test/fixtures/terminal-sessions");
  const { terminalSessionQueryKey } =
    await import("@/hooks/queries/query-keys");
  const { applyTerminalSessionUpsert, applyTerminalSessionClose } =
    await import("@/hooks/cache-owners/terminal-cache-owner");
  const queryClient = new QueryClient(),
    scope = new AbortController();
  const old = makeTerminalSession(),
    key = terminalSessionQueryKey(old.id);
  let release: (session: typeof old) => void = () => {};
  const get = vi.spyOn(sdk.terminals, "get").mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const output = vi.spyOn(sdk.terminals, "output").mockResolvedValue({
    chunks: [],
    nextSeq: 8,
    status: "running",
    exitCode: null,
    closeReason: null,
    truncated: false,
  });
  const sessions = createAppResources(queryClient, scope.signal)[
    "@bb/terminals"
  ];
  const view = sessions.observe(old.id);
  expect(get).not.toHaveBeenCalled();
  const stop = view.subscribe(() => {});
  const other = sessions.observe(old.id);
  const second = other.subscribe(() => {});
  expect(get).toHaveBeenCalledOnce();
  applyTerminalSessionUpsert({
    queryClient,
    session: { ...old, title: "Latest", updatedAt: 4 },
  });
  release(old);
  await vi.waitFor(() =>
    expect(queryClient.isFetching({ queryKey: key })).toBe(0),
  );
  expect(view.getSnapshot().data?.title).toBe("Latest");
  expect(other.getSnapshot()).toBe(view.getSnapshot());
  expect(output).not.toHaveBeenCalled();
  expect(sessions).not.toHaveProperty("input");
  const opts = { terminalId: "other", sinceSeq: 6 };
  expect((await sessions.output(old.id, opts)).nextSeq).toBe(8);
  expect(output).toHaveBeenCalledWith({
    terminalId: old.id,
    sinceSeq: 6,
    signal: scope.signal,
  });
  stop();
  applyTerminalSessionClose({
    queryClient,
    terminalId: old.id,
    session: { ...old, updatedAt: 5, status: "exited" },
  });
  expect(other.getSnapshot().data?.status).toBe("exited");
  scope.abort();
  second();
  expect(
    queryClient.getQueryCache().find({ queryKey: key })?.getObserversCount(),
  ).toBe(0);
  await expect(sessions.output(old.id)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(view.getSnapshot().status).toBe("loading");
  queryClient.clear();
});

it("observes core system and host directory changes until disposal", async () => {
  const { makeSystemConfig } = await import("@/test/fixtures/system-config");
  const { systemConfigQueryKey } = await import("@/hooks/queries/query-keys");
  const client = new QueryClient(),
    scope = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const config = vi
    .spyOn(sdk.system, "config")
    .mockResolvedValue(makeSystemConfig({ primaryHostId: null }));
  const resources = createAppResources(client, scope.signal),
    state = resources["@bb/system"].observe();
  const hosts = resources["@bb/hosts"].observe();
  client.setQueryData(hostsQueryKey(false), [makeHost({ id: "h" })]);
  expect(hosts.getSnapshot().data?.[0]?.id).toBe("h");
  expect(config).not.toHaveBeenCalled();
  const stop = state.subscribe(() => {}),
    second = resources["@bb/system"].observe().subscribe(() => {});
  await vi.waitFor(() =>
    expect(state.getSnapshot().data?.primaryHostId).toBeNull(),
  );
  expect(config).toHaveBeenCalledOnce();
  expect(watch).toHaveBeenCalledExactlyOnceWith({ kind: "system" });
  stop();
  expect(off).not.toHaveBeenCalled();
  client.setQueryData(
    systemConfigQueryKey(),
    makeSystemConfig({ primaryHostId: "h" }),
  );
  expect(state.getSnapshot().data?.primaryHostId).toBe("h");
  scope.abort();
  second();
  expect(state.getSnapshot().status).toBe("loading");
  expect(off).toHaveBeenCalledExactlyOnceWith({ kind: "system" });
  client.clear();
});

it("shares the saved UI preference cache without allowing app writes", async () => {
  const { uiPreferencesQueryKey } = await import("@/hooks/queries/query-keys");
  const client = new QueryClient(),
    owner = new AbortController();
  const watch = vi.spyOn(wsManager, "subscribe").mockImplementation(() => {});
  const off = vi.spyOn(wsManager, "unsubscribe").mockImplementation(() => {});
  const state = createAppResources(client, owner.signal)["@bb/preferences"];
  expect(state).not.toHaveProperty("set");
  const key = uiPreferencesQueryKey();
  client.setQueryData(key, { preferences: {} });
  const view = state.observe(),
    notify = vi.fn();
  const release = view.subscribe(notify);
  expect(watch).toHaveBeenCalledExactlyOnceWith({ kind: "system" });
  const data = {
    preferences: { "sidebar.sectionOrder": { revision: 2, value: ["p"] } },
  };
  client.setQueryData(key, data);
  expect(view.getSnapshot().data).toEqual(data);
  expect(notify).toHaveBeenCalledOnce();
  release();
  expect(off).toHaveBeenCalledExactlyOnceWith({ kind: "system" });
  client.clear();
});
