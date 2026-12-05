// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserBbSdk } from "@bb/sdk/browser";
import type { SystemRealtimeEvent } from "@bb/sdk";
import { useMarketplacePageTitle } from "./page-title";
import { MarketplacePanel } from "./MarketplacePanel";
import type { PluginCatalogSearchEntry } from "./data";
import { makeInstalledPlugin } from "./test/plugin-fixture";
import { toast } from "sonner";

const subscriptions = new Set<(e: SystemRealtimeEvent) => void>();
const navigate = {
  experimental_toPluginManagement: vi.fn(),
  toPluginPanel: vi.fn(),
};
const sdk = {
  ...createBrowserBbSdk({ fetch: (url, init) => fetch(url, init) }),
  subscribe({
    event,
    callback,
  }: {
    event: string;
    callback: (e: SystemRealtimeEvent) => void;
  }) {
    if (event === "system:changed") subscriptions.add(callback);
    return () => subscriptions.delete(callback);
  },
};
let scopedSdk = sdk;
vi.mock("@get-bb/plugin-sdk/app", () => ({
  UrlLink: "a",
  useSdk: () => scopedSdk,
  useBbNavigate: () => navigate,
}));

const entry: PluginCatalogSearchEntry = {
  entryId: "test",
  pluginId: "test",
  displayName: "Example",
  description: "",
  icon: null,
  iconUrl: null,
  iconTinted: false,
  screenshots: [],
  collections: [],
  source: "npm:example",
  repositoryUrl: null,
  marketplace: "example",
  marketplaceDisplayName: "Example catalog",
  publisherKey: "example",
  publisherLabel: "Example catalog",
  official: false,
  listings: [],
  author: null,
  installed: false,
  installedByDefault: false,
  conflictingInstallSource: "path:/old",
  installs: 1,
  compatible: true,
  incompatibleReason: null,
};

afterEach(() => {
  cleanup();
  scopedSdk = { ...sdk };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
describe("Marketplace panel", () => {
  it("resolves a conflicting deep link to its listing, then opens Manage by installed id", async () => {
    const installed = {
      ...entry,
      installed: true,
      displayName: "Installed",
      marketplace: "official",
      conflictingInstallSource: null,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("install-jobs")
          ? Response.json({ jobs: [] })
          : url.includes("catalog/search")
            ? Response.json({ results: [installed, entry], collections: [] })
            : Response.json({
                plugins: [
                  makeInstalledPlugin({ id: "test", source: installed.source }),
                ],
              }),
      ),
    );
    const title = renderHook(
      ({ search }) =>
        useMarketplacePageTitle({
          subPath: "entry/test",
          experimental_search: search,
        }),
      { initialProps: { search: "?listing=example" } },
    );
    const view = render(
      <MarketplacePanel
        subPath="entry/test"
        experimental_search="?listing=example"
      />,
    );
    await screen.findByRole("heading", { name: "Example" });
    await waitFor(() =>
      expect(title.result.current?.windowTitle).toBe("Example · Marketplace"),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "View installed plugin" }),
    );
    expect(navigate.experimental_toPluginManagement).toHaveBeenCalledWith(
      "test",
    );
    view.rerender(<MarketplacePanel subPath="entry/test" />);
    await screen.findByRole("heading", { name: "Installed" });
    title.rerender({ search: "" });
    expect(title.result.current?.breadcrumbs?.at(-1)?.label).toBe("Installed");
    expect(
      screen.queryByRole("button", { name: /installed installed/i }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    expect(navigate.experimental_toPluginManagement).toHaveBeenCalledTimes(2);
  });
  it("refreshes external catalog changes and surfaces a failed install without replay on mount", async () => {
    const report = vi.spyOn(toast, "error").mockReturnValue("toast");
    let failed = false;
    const job = {
      id: "job",
      target: { kind: "catalog", entryId: "test", marketplace: "example" },
      displayName: "Example",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("install-jobs")
          ? Response.json({
              jobs: [
                {
                  ...job,
                  ...(failed
                    ? { state: "failed", error: "Source moved" }
                    : { state: "queued" }),
                },
              ],
            })
          : url.includes("catalog/search")
            ? Response.json({
                results: [
                  { ...entry, displayName: failed ? "Refreshed" : "Example" },
                ],
                collections: [],
              })
            : Response.json({ plugins: [] }),
      ),
    );
    const view = render(<MarketplacePanel subPath="entry/test" />);
    await screen.findByRole("button", { name: "Cancel installing Example" });
    failed = true;
    act(() => {
      for (const cb of subscriptions)
        cb({ type: "changed", entity: "system", changes: ["plugins-changed"] });
    });
    await screen.findByRole("heading", { name: "Refreshed" });
    await waitFor(() =>
      expect(report).toHaveBeenCalledWith(
        "Plugin installation failed",
        expect.objectContaining({ description: "Example — Source moved" }),
      ),
    );
    view.unmount();
    expect(subscriptions.size).toBe(0);
  });
});
