// @vitest-environment jsdom
import {
  APP_SHELL_PLUGIN_LIST_ELEMENT_ID,
  PLUGIN_SHELL_SUMMARY_VERSION,
  toPluginShellSummary,
  type InstalledPlugin,
} from "@bb/server-contract";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAccessState,
  resetAccessStateForTest,
  watchSessionOnSocketLoss,
} from "@/lib/access-state";
import { seedPluginShellSummaryFromAppShell } from "@/lib/app-shell-plugin-list";
import { fetchFrontendCandidates } from "@/lib/plugin-frontend";
import { evictPluginShellOnAccessLoss } from "@/lib/plugin-shell-access";
import { getPluginAssetIcon } from "@bb/shared-ui/icon-registry";
import {
  getPluginDisplayName,
  getPluginLogoUrls,
  resetPluginLogoStoreForTest,
} from "@/lib/plugin-logos";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { pluginListQueryOptions } from "../queries/plugin-settings-queries";
import { pluginShellSummaryQueryOptions } from "../queries/plugin-shell-summary-queries";
import {
  pluginListQueryKey,
  pluginShellSummaryQueryKey,
} from "../queries/query-keys";
import { createRealtimeCacheEffects } from "../realtime-cache-effects";
import {
  applyInstalledPlugin,
  invalidatePluginList,
  markPluginShellSummaryStale,
} from "./plugin-cache-owner";

vi.mock(import("@/lib/plugin-frontend-lazy"), async (importOriginal) => ({
  ...(await importOriginal()),
  schedulePluginFrontendReconcile: () => {},
}));

const SUMMARY_PATH = "/api/v1/plugins/shell-summary";
const FULL_LIST_PATH = "/api/v1/plugins";

function bundle(hash: string) {
  return {
    jsUrl: `/api/v1/plugin-app-assets/${hash}/app.js`,
    cssUrl: null,
    jsBytes: 100,
    hash,
    sdkMajor: 0,
    sdkVersion: "0.4.27",
    compatible: true,
    runtimeSlots: [],
    staticChunkUrls: [],
    lazyChunkUrls: [],
    lazyRuntimeSlots: [],
  };
}

function composer(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return makeInstalledPlugin({
    id: "bb--composer",
    name: "Composer",
    app: { hasApp: true, bundle: bundle("composer-v1") },
    ...overrides,
  });
}

const retired = makeInstalledPlugin({
  id: "retired",
  name: "Retired",
  enabled: false,
  status: "disabled",
  icon: "Archive",
  iconUrl: "/api/v1/plugins/retired/assets/icon.svg?h=1",
  icons: { stamp: "/api/v1/plugins/retired/assets/icons/stamp.svg?h=1" },
});

function summaryResponse(plugins: readonly InstalledPlugin[]): Response {
  return Response.json({
    version: PLUGIN_SHELL_SUMMARY_VERSION,
    plugins: plugins.map(toPluginShellSummary),
  });
}

function shellDocument(plugins: readonly InstalledPlugin[]): Document {
  const doc = document.implementation.createHTMLDocument("bb");
  const script = doc.createElement("script");
  script.type = "application/json";
  script.id = APP_SHELL_PLUGIN_LIST_ELEMENT_ID;
  script.textContent = JSON.stringify({
    version: PLUGIN_SHELL_SUMMARY_VERSION,
    plugins: plugins.map(toPluginShellSummary),
  });
  doc.head.append(script);
  return doc;
}

interface Deferred {
  resolve: (response: Response) => void;
}

function deferredFetch(routes: Record<string, Array<() => Promise<Response>>>) {
  return vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    const next = routes[path]?.shift();
    if (next === undefined) throw new Error(`unexpected request ${path}`);
    return next();
  });
}

function pending(): [Deferred, () => Promise<Response>] {
  const deferred: Deferred = { resolve: () => {} };
  const promise = new Promise<Response>((resolve) => {
    deferred.resolve = resolve;
  });
  return [deferred, () => promise];
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
}

const FIXED_NOW = Date.UTC(2026, 11, 6, 12);

function freezeClock(): void {
  vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
}

function summaryHash(queryClient: QueryClient): string | undefined {
  return queryClient
    .getQueryData<ReturnType<typeof toPluginShellSummary>[]>(
      pluginShellSummaryQueryKey(),
    )
    ?.find((plugin) => plugin.id === "bb--composer")?.app.bundle?.hash;
}

function composerAt(hash: string): InstalledPlugin {
  return composer({ app: { hasApp: true, bundle: bundle(hash) } });
}

function denied(): Promise<Response> {
  return Promise.resolve(
    Response.json(
      { code: "unauthenticated", error: "Sign in" },
      { status: 401 },
    ),
  );
}

function expectNoPluginShellAccess(
  queryClient: QueryClient,
  { subscribed = false }: { subscribed?: boolean } = {},
): void {
  const summary = queryClient.getQueryState(pluginShellSummaryQueryKey());
  if (subscribed) {
    expect(summary?.data).toBeUndefined();
    expect(summary?.fetchStatus).toBe("idle");
  } else {
    expect(summary).toBeUndefined();
  }
  expect(getPluginLogoUrls().size).toBe(0);
  expect(getPluginAssetIcon("retired/stamp")).toBeUndefined();
}

const stopAccessLossEviction: Array<() => void> = [];

function watchAccessLoss(queryClient: QueryClient): void {
  stopAccessLossEviction.push(evictPluginShellOnAccessLoss(queryClient));
}

afterEach(() => {
  for (const stop of stopAccessLossEviction.splice(0)) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetPluginLogoStoreForTest();
  resetAccessStateForTest();
});

describe("shell summary cache", () => {
  it("never requests the full list from seeding through boot, connect and live reconcile", async () => {
    const queryClient = newQueryClient();
    const networkFetch = deferredFetch({
      [SUMMARY_PATH]: [
        async () => summaryResponse([composer(), retired]),
        async () => summaryResponse([composer(), retired]),
      ],
    });
    vi.stubGlobal("fetch", networkFetch);
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composer({ status: "starting" }), retired]),
      Date.now() - 1_000,
    );
    const sidebar = new QueryObserver(
      queryClient,
      pluginShellSummaryQueryOptions(),
    );
    const unsubscribe = sidebar.subscribe(() => {});
    const effects = createRealtimeCacheEffects({ queryClient });
    try {
      await expect(
        fetchFrontendCandidates(queryClient, "reuse-cached"),
      ).resolves.toEqual({
        candidates: [],
        startingPluginIds: ["bb--composer"],
      });
      expect(networkFetch).not.toHaveBeenCalled();

      effects.handleConnected({ reconnected: false });
      await vi.waitFor(() =>
        expect(sidebar.getCurrentResult().data?.[0]?.status).toBe("running"),
      );
      await markPluginShellSummaryStale({ queryClient });
      await expect(
        fetchFrontendCandidates(queryClient, "await-refresh"),
      ).resolves.toEqual({
        candidates: [
          { pluginId: "bb--composer", bundle: bundle("composer-v1") },
        ],
        startingPluginIds: [],
      });

      expect(networkFetch.mock.calls.map(([input]) => String(input))).toEqual([
        SUMMARY_PATH,
        SUMMARY_PATH,
      ]);
      expect(
        queryClient.getQueryData(pluginListQueryKey(true)),
      ).toBeUndefined();
    } finally {
      unsubscribe();
      effects.dispose();
    }
  });

  it("keeps a disabled plugin's branding and evicts the summary when access is lost", async () => {
    const queryClient = newQueryClient();
    watchAccessLoss(queryClient);
    const [olderFullList, olderFullListResponse] = pending();
    const networkFetch = deferredFetch({
      [SUMMARY_PATH]: [denied, denied],
      [FULL_LIST_PATH]: [olderFullListResponse],
    });
    vi.stubGlobal("fetch", networkFetch);
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composer(), retired]),
      Date.now(),
    );

    await fetchFrontendCandidates(queryClient, "reuse-cached");
    expect(getPluginDisplayName("retired")).toBe("Retired");
    expect(getPluginAssetIcon("retired/stamp")).toBe(
      "/api/v1/plugins/retired/assets/icons/stamp.svg?h=1",
    );

    const fullList = queryClient.fetchQuery(
      pluginListQueryOptions({ enabled: true }),
    );
    await markPluginShellSummaryStale({ queryClient });
    await expect(
      fetchFrontendCandidates(queryClient, "await-refresh"),
    ).resolves.toEqual({ candidates: [], startingPluginIds: [] });
    olderFullList.resolve(Response.json({ plugins: [composer(), retired] }));
    await fullList;

    expectNoPluginShellAccess(queryClient);

    await expect(
      fetchFrontendCandidates(queryClient, "reuse-cached"),
    ).resolves.toEqual({ candidates: [], startingPluginIds: [] });
    expectNoPluginShellAccess(queryClient);
    expect(networkFetch.mock.calls.map(([input]) => String(input))).toEqual([
      FULL_LIST_PATH,
      SUMMARY_PATH,
      SUMMARY_PATH,
    ]);
  });

  it("evicts the summary when a sidebar refetch is denied, even with a full list in flight", async () => {
    const queryClient = newQueryClient();
    watchAccessLoss(queryClient);
    const [olderFullList, olderFullListResponse] = pending();
    const networkFetch = deferredFetch({
      [SUMMARY_PATH]: [denied, denied],
      [FULL_LIST_PATH]: [olderFullListResponse],
    });
    vi.stubGlobal("fetch", networkFetch);
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composer(), retired]),
      Date.now(),
    );
    await fetchFrontendCandidates(queryClient, "reuse-cached");
    expect(getPluginAssetIcon("retired/stamp")).toBeDefined();
    const sidebar = new QueryObserver(
      queryClient,
      pluginShellSummaryQueryOptions(),
    );
    const unsubscribe = sidebar.subscribe(() => {});
    try {
      const fullList = queryClient.fetchQuery(
        pluginListQueryOptions({ enabled: true }),
      );
      await sidebar.refetch();
      expectNoPluginShellAccess(queryClient, { subscribed: true });
      expect(sidebar.getCurrentResult().data).toBeUndefined();

      olderFullList.resolve(Response.json({ plugins: [composer(), retired] }));
      await fullList;
      expectNoPluginShellAccess(queryClient, { subscribed: true });

      await expect(
        queryClient.ensureQueryData(pluginShellSummaryQueryOptions()),
      ).rejects.toMatchObject({ status: 401 });
      expectNoPluginShellAccess(queryClient, { subscribed: true });
      expect(networkFetch.mock.calls.map(([input]) => String(input))).toEqual([
        FULL_LIST_PATH,
        SUMMARY_PATH,
        SUMMARY_PATH,
      ]);
    } finally {
      unsubscribe();
    }
  });

  it("evicts the summary when the socket session reports this device signed out", async () => {
    const queryClient = newQueryClient();
    watchAccessLoss(queryClient);
    const [olderFullList, olderFullListResponse] = pending();
    vi.stubGlobal(
      "fetch",
      deferredFetch({ [FULL_LIST_PATH]: [olderFullListResponse] }),
    );
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composer(), retired]),
      Date.now(),
    );
    await fetchFrontendCandidates(queryClient, "reuse-cached");
    expect(getPluginAssetIcon("retired/stamp")).toBeDefined();
    const socketLost = new Set<() => void>();
    const stopWatchingSession = watchSessionOnSocketLoss({
      onSocketLost: (listener) => {
        socketLost.add(listener);
        return () => socketLost.delete(listener);
      },
      readSession: async () => ({
        authenticated: false,
        via: null,
        credentialId: null,
        problem: null,
        requireSignIn: true,
      }),
    });
    try {
      const fullList = queryClient.fetchQuery(
        pluginListQueryOptions({ enabled: true }),
      );
      for (const listener of socketLost) listener();
      await vi.waitFor(() => expect(getAccessState().signedIn).toBe(false));
      expectNoPluginShellAccess(queryClient);

      olderFullList.resolve(Response.json({ plugins: [composer(), retired] }));
      await fullList;
      expectNoPluginShellAccess(queryClient);
    } finally {
      stopWatchingSession();
    }
  });

  it("does not let a full list in flight during a plugins-changed event overwrite the summary", async () => {
    const queryClient = newQueryClient();
    const [olderFullList, olderFullListResponse] = pending();
    vi.stubGlobal(
      "fetch",
      deferredFetch({ [FULL_LIST_PATH]: [olderFullListResponse] }),
    );
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composerAt("seed")]),
      Date.now() - 1_000,
    );
    const effects = createRealtimeCacheEffects({ queryClient });
    try {
      const fullList = queryClient.fetchQuery(
        pluginListQueryOptions({ enabled: true }),
      );
      effects.handleChanged({
        type: "changed",
        entity: "system",
        changes: ["plugins-changed"],
      });
      olderFullList.resolve(
        Response.json({ plugins: [composerAt("before-change")] }),
      );
      await fullList;

      expect(summaryHash(queryClient)).toBe("seed");
      expect(
        queryClient.getQueryState(pluginShellSummaryQueryKey())?.isInvalidated,
      ).toBe(true);
    } finally {
      effects.dispose();
    }
  });

  it("lets a full management fetch refresh the summary, never the reverse", async () => {
    const queryClient = newQueryClient();
    const servedAt = Date.now() - 60_000;
    vi.stubGlobal(
      "fetch",
      deferredFetch({
        [FULL_LIST_PATH]: [
          async () =>
            Response.json({ plugins: [composer({ status: "degraded" })] }),
        ],
        [SUMMARY_PATH]: [async () => summaryResponse([composer()])],
      }),
    );
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composer()]),
      servedAt,
    );

    const requestedAt = Date.now();
    await queryClient.fetchQuery(pluginListQueryOptions({ enabled: true }));

    expect(queryClient.getQueryData(pluginShellSummaryQueryKey())).toEqual([
      toPluginShellSummary(composer({ status: "degraded" })),
    ]);
    const updatedAt = queryClient.getQueryState(
      pluginShellSummaryQueryKey(),
    )?.dataUpdatedAt;
    expect(updatedAt).toBeGreaterThanOrEqual(requestedAt);
    expect(updatedAt).toBeLessThanOrEqual(Date.now());

    const fullBefore = queryClient.getQueryState(pluginListQueryKey(true));
    await queryClient.fetchQuery({
      ...pluginShellSummaryQueryOptions(),
      staleTime: 0,
    });
    expect(queryClient.getQueryState(pluginListQueryKey(true))).toEqual(
      fullBefore,
    );
  });

  it("does not let a full list requested before a plugin change overwrite the summary", async () => {
    const queryClient = newQueryClient();
    const [olderFullList, olderFullListResponse] = pending();
    vi.stubGlobal(
      "fetch",
      deferredFetch({
        [FULL_LIST_PATH]: [olderFullListResponse],
        [SUMMARY_PATH]: [
          async () => summaryResponse([composer({ status: "running" })]),
        ],
      }),
    );
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composer({ status: "starting" })]),
      Date.now() - 1_000,
    );

    const fullList = queryClient.fetchQuery(
      pluginListQueryOptions({ enabled: true }),
    );
    await invalidatePluginList({ queryClient });
    olderFullList.resolve(
      Response.json({ plugins: [composer({ status: "starting" })] }),
    );
    await fullList;

    expect(
      queryClient.getQueryState(pluginShellSummaryQueryKey())?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryData(pluginShellSummaryQueryKey())).toEqual([
      toPluginShellSummary(composer({ status: "starting" })),
    ]);
    await expect(
      fetchFrontendCandidates(queryClient, "await-refresh"),
    ).resolves.toMatchObject({ startingPluginIds: [] });
    expect(queryClient.getQueryData(pluginShellSummaryQueryKey())).toEqual([
      toPluginShellSummary(composer({ status: "running" })),
    ]);
  });

  it("keeps a summary requested after a full list over that full list, in the same millisecond", async () => {
    freezeClock();
    const queryClient = newQueryClient();
    const [olderFullList, olderFullListResponse] = pending();
    vi.stubGlobal(
      "fetch",
      deferredFetch({
        [FULL_LIST_PATH]: [olderFullListResponse],
        [SUMMARY_PATH]: [async () => summaryResponse([composerAt("summary")])],
      }),
    );
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composerAt("seed")]),
      Date.now(),
    );

    const fullList = queryClient.fetchQuery(
      pluginListQueryOptions({ enabled: true }),
    );
    await queryClient.fetchQuery({
      ...pluginShellSummaryQueryOptions(),
      staleTime: 0,
    });
    olderFullList.resolve(Response.json({ plugins: [composerAt("full")] }));
    await fullList;

    expect(Date.now()).toBe(FIXED_NOW);
    expect(summaryHash(queryClient)).toBe("summary");
  });

  it("keeps a full list requested after a summary over that summary, in the same millisecond", async () => {
    freezeClock();
    const queryClient = newQueryClient();
    const [olderSummary, olderSummaryResponse] = pending();
    vi.stubGlobal(
      "fetch",
      deferredFetch({
        [SUMMARY_PATH]: [olderSummaryResponse],
        [FULL_LIST_PATH]: [
          async () => Response.json({ plugins: [composerAt("full")] }),
        ],
      }),
    );
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composerAt("seed")]),
      Date.now(),
    );
    const sidebar = new QueryObserver(
      queryClient,
      pluginShellSummaryQueryOptions(),
    );
    const unsubscribe = sidebar.subscribe(() => {});
    try {
      const summary = queryClient.fetchQuery({
        ...pluginShellSummaryQueryOptions(),
        staleTime: 0,
      });
      await queryClient.fetchQuery(pluginListQueryOptions({ enabled: true }));
      expect(summaryHash(queryClient)).toBe("full");

      olderSummary.resolve(summaryResponse([composerAt("summary")]));
      await expect(summary).resolves.toMatchObject([
        { app: { bundle: { hash: "full" } } },
      ]);

      expect(Date.now()).toBe(FIXED_NOW);
      expect(summaryHash(queryClient)).toBe("full");
      expect(sidebar.getCurrentResult().data?.[0]?.app.bundle?.hash).toBe(
        "full",
      );
    } finally {
      unsubscribe();
    }
  });

  it("refetches a summary that was in flight when a plugin changed instead of keeping its answer", async () => {
    const queryClient = newQueryClient();
    const [olderSummary, olderSummaryResponse] = pending();
    const networkFetch = deferredFetch({
      [SUMMARY_PATH]: [
        olderSummaryResponse,
        async () => summaryResponse([composerAt("after-change")]),
      ],
    });
    vi.stubGlobal("fetch", networkFetch);
    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument([composerAt("seed")]),
      Date.now() - 1_000,
    );

    const summary = queryClient.fetchQuery({
      ...pluginShellSummaryQueryOptions(),
      staleTime: 0,
    });
    await invalidatePluginList({ queryClient });
    olderSummary.resolve(summaryResponse([composerAt("before-change")]));

    await expect(summary).resolves.toMatchObject([
      { app: { bundle: { hash: "after-change" } } },
    ]);
    expect(summaryHash(queryClient)).toBe("after-change");
    expect(networkFetch).toHaveBeenCalledTimes(2);
  });

  it("adds an installed plugin to a loaded summary and leaves an unloaded one to the network", () => {
    const loaded = newQueryClient();
    const servedAt = Date.now() - 5_000;
    seedPluginShellSummaryFromAppShell(
      loaded,
      shellDocument([composer()]),
      servedAt,
    );
    const installed = makeInstalledPlugin({ id: "linear", name: "Linear" });

    applyInstalledPlugin({ queryClient: loaded, plugin: installed });
    applyInstalledPlugin({ queryClient: loaded, plugin: installed });

    expect(loaded.getQueryData(pluginShellSummaryQueryKey())).toEqual([
      toPluginShellSummary(composer()),
      toPluginShellSummary(installed),
    ]);
    expect(
      loaded.getQueryState(pluginShellSummaryQueryKey())?.dataUpdatedAt,
    ).toBe(servedAt);

    expect(loaded.getQueryState(pluginListQueryKey(true))).toBeUndefined();

    const unloaded = newQueryClient();
    applyInstalledPlugin({ queryClient: unloaded, plugin: installed });
    expect(unloaded.getQueryData(pluginShellSummaryQueryKey())).toBeUndefined();
    expect(unloaded.getQueryState(pluginListQueryKey(true))).toBeUndefined();
  });

  it("patches a loaded full list on install", () => {
    const queryClient = newQueryClient();
    const installed = makeInstalledPlugin({ id: "linear", name: "Linear" });
    queryClient.setQueryData(pluginListQueryKey(true), [composer()]);

    applyInstalledPlugin({ queryClient, plugin: installed });

    expect(queryClient.getQueryData(pluginListQueryKey(true))).toEqual([
      composer(),
      installed,
    ]);
  });
});
