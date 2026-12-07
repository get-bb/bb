// @vitest-environment jsdom
import {
  APP_SHELL_PLUGIN_LIST_ELEMENT_ID,
  PLUGIN_SHELL_SUMMARY_VERSION,
  toPluginShellSummary,
} from "@bb/server-contract";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginShellSummaryQueryOptions } from "@/hooks/queries/plugin-shell-summary-queries";
import {
  pluginListQueryKey,
  pluginShellSummaryQueryKey,
} from "@/hooks/queries/query-keys";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { seedPluginShellSummaryFromAppShell } from "./app-shell-plugin-list";
import { fetchFrontendCandidates } from "./plugin-frontend";

const composer = makeInstalledPlugin({
  id: "bb--composer",
  app: {
    hasApp: true,
    bundle: {
      jsUrl: "/api/v1/plugin-app-assets/0123456789abcdef/app.js",
      cssUrl: null,
      jsBytes: 1_000,
      hash: "0123456789abcdef",
      sdkMajor: 0,
      sdkVersion: "0.4.27",
      compatible: true,
      runtimeSlots: ["zod"],
      staticChunkUrls: [],
      lazyChunkUrls: [],
      lazyRuntimeSlots: [],
    },
  },
});

const summaryBody = {
  version: PLUGIN_SHELL_SUMMARY_VERSION,
  plugins: [toPluginShellSummary(composer)],
};

const composerCandidates = {
  candidates: [{ pluginId: "bb--composer", bundle: composer.app.bundle }],
  startingPluginIds: [],
};

function shellDocument(text: string | null): Document {
  const doc = document.implementation.createHTMLDocument("bb");
  if (text === null) return doc;
  const script = doc.createElement("script");
  script.type = "application/json";
  script.id = APP_SHELL_PLUGIN_LIST_ELEMENT_ID;
  script.textContent = text;
  doc.head.append(script);
  return doc;
}

function routedFetch(routes: Record<string, () => Response>) {
  return vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    const route = routes[path];
    if (route === undefined) throw new Error(`unexpected request ${path}`);
    return route();
  });
}

function requestedPaths(fetchMock: ReturnType<typeof routedFetch>): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input));
}

function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("seedPluginShellSummaryFromAppShell", () => {
  it("seeds only the summary, dated when the shell was served", () => {
    const queryClient = newQueryClient();
    const servedAt = Date.now() - 5_000;
    const doc = shellDocument(JSON.stringify(summaryBody));

    seedPluginShellSummaryFromAppShell(queryClient, doc, servedAt);

    expect(queryClient.getQueryData(pluginShellSummaryQueryKey())).toEqual(
      summaryBody.plugins,
    );
    expect(
      queryClient.getQueryState(pluginShellSummaryQueryKey())?.dataUpdatedAt,
    ).toBe(servedAt);
    expect(queryClient.getQueryData(pluginListQueryKey(true))).toBeUndefined();
    expect(doc.getElementById(APP_SHELL_PLUGIN_LIST_ELEMENT_ID)).toBeNull();
  });

  it("lets plugin boot start from the shell's summary while the connect refresh is still in flight", async () => {
    const queryClient = newQueryClient();
    const networkFetch = vi.fn<typeof fetch>(() => new Promise(() => {}));
    vi.stubGlobal("fetch", networkFetch);

    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument(JSON.stringify(summaryBody)),
      Date.now() - 1_000,
    );
    void queryClient.invalidateQueries({
      queryKey: pluginShellSummaryQueryKey(),
    });
    void queryClient.prefetchQuery({
      ...pluginShellSummaryQueryOptions(),
      staleTime: 0,
    });

    await expect(
      fetchFrontendCandidates(queryClient, "reuse-cached"),
    ).resolves.toEqual(composerCandidates);
    expect(networkFetch).toHaveBeenCalledTimes(1);
    expect(networkFetch.mock.calls[0]?.[0]).toBe(
      "/api/v1/plugins/shell-summary",
    );
  });

  it.each([
    ["a legacy full list", JSON.stringify({ plugins: [composer] })],
    ["a newer summary version", JSON.stringify({ ...summaryBody, version: 2 })],
    ["unreadable JSON", "{"],
  ])(
    "warns and fetches the summary once when the island holds %s",
    async (_label, text) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const queryClient = newQueryClient();
      const networkFetch = routedFetch({
        "/api/v1/plugins/shell-summary": () => Response.json(summaryBody),
      });
      vi.stubGlobal("fetch", networkFetch);

      seedPluginShellSummaryFromAppShell(
        queryClient,
        shellDocument(text),
        Date.now(),
      );

      expect(
        queryClient.getQueryData(pluginShellSummaryQueryKey()),
      ).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      await expect(
        fetchFrontendCandidates(queryClient, "reuse-cached"),
      ).resolves.toEqual(composerCandidates);
      expect(requestedPaths(networkFetch)).toEqual([
        "/api/v1/plugins/shell-summary",
      ]);
      expect(
        queryClient.getQueryData(pluginListQueryKey(true)),
      ).toBeUndefined();
    },
  );

  it("fetches the summary once without warning when the shell has no island", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const queryClient = newQueryClient();
    const networkFetch = routedFetch({
      "/api/v1/plugins/shell-summary": () => Response.json(summaryBody),
    });
    vi.stubGlobal("fetch", networkFetch);

    seedPluginShellSummaryFromAppShell(
      queryClient,
      shellDocument(null),
      Date.now(),
    );

    await expect(
      fetchFrontendCandidates(queryClient, "reuse-cached"),
    ).resolves.toEqual(composerCandidates);
    expect(warn).not.toHaveBeenCalled();
    expect(requestedPaths(networkFetch)).toEqual([
      "/api/v1/plugins/shell-summary",
    ]);
  });

  it("projects the full list once when the server has no summary endpoint", async () => {
    const queryClient = newQueryClient();
    const networkFetch = routedFetch({
      "/api/v1/plugins/shell-summary": () =>
        Response.json(
          { code: "not_found", error: "Not found" },
          { status: 404 },
        ),
      "/api/v1/plugins": () => Response.json({ plugins: [composer] }),
    });
    vi.stubGlobal("fetch", networkFetch);

    await expect(
      fetchFrontendCandidates(queryClient, "reuse-cached"),
    ).resolves.toEqual(composerCandidates);
    expect(requestedPaths(networkFetch)).toEqual([
      "/api/v1/plugins/shell-summary",
      "/api/v1/plugins",
    ]);
    expect(queryClient.getQueryData(pluginShellSummaryQueryKey())).toEqual(
      summaryBody.plugins,
    );
  });
});
