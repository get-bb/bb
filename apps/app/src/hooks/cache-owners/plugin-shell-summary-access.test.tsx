// @vitest-environment jsdom
import {
  APP_SHELL_PLUGIN_LIST_ELEMENT_ID,
  PLUGIN_SHELL_SUMMARY_VERSION,
  toPluginShellSummary,
  type InstalledPlugin,
} from "@bb/server-contract";
import { getPluginAssetIcon } from "@bb/shared-ui/icon-registry";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { seedPluginShellSummaryFromAppShell } from "@/lib/app-shell-plugin-list";
import { fetchFrontendCandidates } from "@/lib/plugin-frontend";
import {
  getPluginLogoUrls,
  resetPluginLogoStoreForTest,
} from "@/lib/plugin-logos";
import { evictPluginShellOnAccessLoss } from "@/lib/plugin-shell-access";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { usePluginShellSummary } from "../queries/plugin-shell-summary-queries";
import { pluginShellSummaryQueryKey } from "../queries/query-keys";

const SUMMARY_PATH = "/api/v1/plugins/shell-summary";

const retired = makeInstalledPlugin({
  id: "retired",
  name: "Retired",
  enabled: false,
  status: "disabled",
  icons: { stamp: "/api/v1/plugins/retired/assets/icons/stamp.svg?h=1" },
});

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

function PluginNames() {
  const plugins = usePluginShellSummary().data;
  return (
    <ul>
      {(plugins ?? []).map((plugin) => (
        <li key={plugin.id}>{plugin.name}</li>
      ))}
    </ul>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetPluginLogoStoreForTest();
});

it("clears a mounted plugin label when a summary refetch is denied, without refetching in a loop", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const stopEvicting = evictPluginShellOnAccessLoss(queryClient);
  const networkFetch = vi.fn<typeof fetch>(async (input) => {
    if (String(input) !== SUMMARY_PATH) {
      throw new Error(`unexpected request ${String(input)}`);
    }
    return Response.json(
      { code: "forbidden", error: "Not allowed" },
      { status: 403 },
    );
  });
  vi.stubGlobal("fetch", networkFetch);
  seedPluginShellSummaryFromAppShell(
    queryClient,
    shellDocument([retired]),
    Date.now(),
  );
  await fetchFrontendCandidates(queryClient, "reuse-cached");
  expect(getPluginAssetIcon("retired/stamp")).toBeDefined();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <PluginNames />
    </QueryClientProvider>,
  );
  try {
    expect(screen.getByText("Retired")).toBeDefined();

    await act(() =>
      queryClient.invalidateQueries({
        exact: true,
        queryKey: pluginShellSummaryQueryKey(),
      }),
    );

    await waitFor(() => expect(screen.queryByText("Retired")).toBeNull());
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <PluginNames />
      </QueryClientProvider>,
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText("Retired")).toBeNull();
    expect(networkFetch).toHaveBeenCalledTimes(1);
    const summary = queryClient.getQueryState(pluginShellSummaryQueryKey());
    expect(summary?.data).toBeUndefined();
    expect(summary?.fetchStatus).toBe("idle");
    expect(getPluginLogoUrls().size).toBe(0);
    expect(getPluginAssetIcon("retired/stamp")).toBeUndefined();

    view.unmount();
    expect(
      queryClient.getQueryData(pluginShellSummaryQueryKey()),
    ).toBeUndefined();
  } finally {
    stopEvicting();
  }
});
