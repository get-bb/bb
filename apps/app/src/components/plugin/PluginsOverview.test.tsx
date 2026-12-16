// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { SidebarHistoryNavigationControls } from "@/components/sidebar/SidebarHistoryNavigationControls";
import { resetAppRouteHistoryForTest } from "@/lib/app-route-history";
import { PluginsOverview } from "./PluginsOverview";

vi.mock("@/components/plugin/PluginNewThreadComposer", () => ({
  PluginNewThreadComposer: ({ initialPrompt }: { initialPrompt?: string }) => (
    <div data-testid="inline-composer">{initialPrompt}</div>
  ),
}));

function SwitchViewButton({ view }: { view: "browse" | "installed" }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() =>
        void navigate(
          view === "browse" ? "/plugins" : "/plugins?view=installed",
        )
      }
    >
      {`switch-to-${view}`}
    </button>
  );
}

function responseJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const AUTOMATIONS_PLUGIN = {
  id: "automations",
  source: "builtin:automations",
  rootDir: "/settings/plugins/automations",
  version: "0.1.0",
  enabled: true,
  status: "running",
  statusDetail: null,
  description: "Schedule recurring and one-shot agent or script work.",
  name: "Automations",
  icon: "Repeat",
  iconUrl: null,
  logoUrl: null,
  logoDarkUrl: null,
  hasSettings: false,
  provenance: "builtin",
  publisherKey: "bb-official",
  publisherLabel: "BB Official",
  isOrphanedBuiltin: false,
  sourceDisplay: "builtin · automations",
  updateState: {},
  handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
  services: [],
  schedules: [],
  cliCommand: null,
  app: { hasApp: true, bundle: null },
};

const GITHUB_CATALOG_ENTRY = {
  entryId: "github",
  pluginId: "github",
  displayName: "GitHub",
  description: "Browse GitHub issues and pull requests in BB.",
  icon: "Github",
  iconUrl: null,
  categoryId: "code-and-reviews",
  category: "Developer tools",
  source: "builtin:github",
  marketplace: "bb-official",
  marketplaceDisplayName: "BB Official",
  publisherKey: "bb-official",
  publisherLabel: "BB Official",
  official: true,
  author: null,
  installed: false,
  conflictingInstallSource: null,
  installedByDefault: false,
  compatible: true,
  incompatibleReason: null,
};

const AUTOMATIONS_CATALOG_ENTRY = {
  ...GITHUB_CATALOG_ENTRY,
  entryId: "automations",
  pluginId: "automations",
  displayName: "Automations",
  description: AUTOMATIONS_PLUGIN.description,
  icon: AUTOMATIONS_PLUGIN.icon,
  categoryId: "tasks-and-workflows",
  category: "Workflow management",
  source: AUTOMATIONS_PLUGIN.source,
  installed: true,
};

const DOCS_CATALOG_ENTRY = {
  ...GITHUB_CATALOG_ENTRY,
  entryId: "docs",
  pluginId: "simple-notes",
  displayName: "Docs",
  description: "Create and edit Markdown documents.",
  icon: "NotebookText",
  categoryId: "memory-and-context",
  category: "Context & knowledge",
  source: "builtin:docs",
  installed: true,
};

function installFetch(plugins: readonly unknown[] = [AUTOMATIONS_PLUGIN]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const url = new URL(rawUrl, "http://localhost");
      if (url.pathname === "/api/v1/system/config") {
        return responseJson(makeSystemConfig());
      }
      if (url.pathname === "/api/v1/plugins") {
        return responseJson({ plugins });
      }
      if (url.pathname === "/api/v1/plugins/services/call")
        return responseJson({ result: 42 });
      if (url.pathname === "/api/v1/plugins/services/provider")
        return responseJson({ contractId: "tasks", pluginId: "acme" });
      if (url.pathname === "/api/v1/plugins/updates/check") {
        return responseJson({ results: [] });
      }
      if (url.pathname === "/api/v1/plugin-catalog") {
        return responseJson({
          catalog: {
            pluginCount: 13,
            includedPluginCount: 8,
            optionalPluginCount: 5,
          },
        });
      }
      if (url.pathname === "/api/v1/plugin-catalog/search") {
        return responseJson({
          results: [
            AUTOMATIONS_CATALOG_ENTRY,
            DOCS_CATALOG_ENTRY,
            GITHUB_CATALOG_ENTRY,
          ],
          collections: [],
        });
      }
      if (url.pathname === "/api/v1/plugin-catalog/install") {
        return responseJson(
          {
            ok: true,
            job: {
              id: "job-github",
              target: {
                kind: "catalog",
                entryId: GITHUB_CATALOG_ENTRY.entryId,
                marketplace: GITHUB_CATALOG_ENTRY.marketplace,
              },
              displayName: GITHUB_CATALOG_ENTRY.displayName,
              state: "queued",
            },
          },
          202,
        );
      }
      return responseJson({ error: "not found" }, 404);
    }),
  );
}

function recordedTelemetryEvents(): unknown[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input]) =>
      String(input).endsWith("/api/v1/system/telemetry/events"),
    )
    .map(([, init]) => JSON.parse(String(init?.body)));
}

function LocationPath() {
  return <span data-testid="location-path">{useLocation().pathname}</span>;
}

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
  resetAppRouteHistoryForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PluginsOverview", () => {
  it("invokes only the selected user operation and pins the displayed provider", async () => {
    installFetch([
      {
        ...AUTOMATIONS_PLUGIN,
        id: "acme",
        context: {
          state: "active",
          requires: [],
          missing: [],
          provides: ["tasks"],
          offers: [
            {
              id: "tasks",
              version: "2.0.0",
              selected: true,
              calls: [{ name: "list", kind: "state", input: true, id: true }],
            },
          ],
        },
      },
    ]);
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <Wrapper>
          <PluginsOverview />
        </Wrapper>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText("Service operations"));
    fireEvent.click(screen.getByText("tasks / list"));
    fireEvent.change(screen.getByLabelText("Resource ID"), {
      target: { value: "p1" },
    });
    fireEvent.change(screen.getByLabelText("JSON input"), {
      target: { value: '{"page":1}' },
    });
    fireEvent.click(screen.getByRole("button", { name: "Read list" }));
    expect(await screen.findByText("42")).toBeDefined();
    const calls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) =>
        String(url).endsWith("/plugins/services/call"),
      );
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0][1]?.body))).toEqual({
      contractId: "tasks",
      member: "list",
      providerId: "acme",
      id: "p1",
      input: { page: 1 },
    });
  });
  it("uses the full installed list, not filtered cards, to switch an offered service", async () => {
    const provider = (id: string, selected: boolean) => ({
      ...AUTOMATIONS_PLUGIN,
      id,
      name: id,
      context: {
        state: selected ? "active" : "waiting",
        provides: selected ? ["tasks"] : [],
        requires: [],
        missing: [],
        offers: [{ id: "tasks", version: "2.0.0", selected }],
      },
    });
    installFetch([provider("original", true), provider("acme", false)]);
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed&query=acme"]}>
        <Wrapper>
          <PluginsOverview />
        </Wrapper>
      </MemoryRouter>,
    );
    const select = await screen.findByRole("button", {
      name: "Choose a provider for tasks",
    });
    expect(select.textContent).toContain("original");
    expect(screen.queryByTestId("plugin-row-original")).toBeNull();
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /acme/ }));
    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        expect.stringContaining("/api/v1/plugins/services/provider"),
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ contractId: "tasks", pluginId: "acme" }),
        }),
      ),
    );
  });
  it("explains a failed plugin even when search hides its card and opens its recovery details", async () => {
    installFetch([
      {
        ...AUTOMATIONS_PLUGIN,
        status: "incompatible",
        statusDetail:
          "Incompatible plugin at /Users/example/plugins/automations.",
      },
    ]);
    const { wrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <PluginsOverview />
        <LocationPath />
      </MemoryRouter>,
      { wrapper },
    );
    const banner = await screen.findByRole("region", {
      name: "1 plugin isn’t running",
    });
    expect(
      within(banner).getByText("This version is incompatible with bb."),
    ).toBeTruthy();

    expect(banner.textContent).not.toContain(
      "/Users/example/plugins/automations",
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search installed plugins" }),
      { target: { value: "nomatch" } },
    );
    await waitFor(() =>
      expect(screen.queryByTestId("plugin-row-automations")).toBeNull(),
    );
    fireEvent.click(
      within(banner).getByRole("button", {
        name: "View details for Automations",
      }),
    );
    expect(screen.getByTestId("location-path").textContent).toContain(
      "automations",
    );
  });

  it("checks updates on entering Installed, without rechecking on filters or focus", async () => {
    installFetch();
    const requestCount = (path: string) =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) => String(input).endsWith(path)).length;
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    await screen.findByRole("textbox", { name: "Search plugins" });
    expect(requestCount("/plugins/updates/check")).toBe(0);
    fireEvent.click(
      screen.getByRole("button", { name: "switch-to-installed" }),
    );
    await screen.findByTestId("plugin-row-automations");
    await waitFor(() => {
      expect(requestCount("/plugins/updates/check")).toBe(1);
      expect(requestCount("/api/v1/plugins")).toBeGreaterThan(1);
    });
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search installed plugins" }),
      { target: { value: "Automations" } },
    );
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(requestCount("/plugins/updates/check")).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "switch-to-browse" }));
    fireEvent.click(
      screen.getByRole("button", { name: "switch-to-installed" }),
    );
    await waitFor(() => expect(requestCount("/plugins/updates/check")).toBe(2));
  });

  it("clears only Source while retaining search, category, and sort", async () => {
    installFetch();
    function LocationSearch() {
      return <span data-testid="location-search">{useLocation().search}</span>;
    }
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter
        initialEntries={[
          "/plugins?view=installed&source=publisher%3ABB%20Official&query=Automations&category=tasks-and-workflows&sort=name&direction=desc",
        ]}
      >
        <QueryClientWrapper>
          <PluginsOverview />
          <LocationSearch />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Source: 1 selected" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear filter" }));
    const params = new URLSearchParams(
      screen.getByTestId("location-search").textContent ?? "",
    );
    expect([...params]).toEqual([
      ["view", "installed"],
      ["query", "Automations"],
      ["category", "tasks-and-workflows"],
      ["sort", "name"],
      ["direction", "desc"],
    ]);
    expect(
      screen
        .getByRole("menuitem", { name: "Clear filter" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("opens on Browse and renders it before Installed", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("GitHub")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Browse" })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Installed/ })).toBeNull();
    expect(screen.getByRole("button", { name: "New plugin" })).toBeTruthy();
    const comboTrigger = screen.getByRole("button", {
      name: "New plugin options",
    });
    fireEvent.pointerDown(comboTrigger);
    expect(
      screen.getByRole("menuitem", { name: "Install from source" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Install from source" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(recordedTelemetryEvents()).toEqual([]);

    const catalogRequests = () =>
      vi.mocked(fetch).mock.calls.filter(([input]) => {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        return (
          new URL(rawUrl, "http://localhost").pathname ===
          "/api/v1/plugin-catalog/search"
        );
      });
    expect(catalogRequests()).toHaveLength(1);

    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(catalogRequests()).toHaveLength(1));
  });

  it("uses the existing sidebar history control to return from creation", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <SidebarHistoryNavigationControls />
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    await screen.findByText("GitHub");
    const createPlugin = screen.getByRole("button", {
      name: "New plugin",
    });

    fireEvent.click(createPlugin);
    expect(await screen.findByTestId("inline-composer")).toBeTruthy();
    expect(screen.queryByText("Back to browse plugins")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Close the composer" }),
    ).toBeNull();

    fireEvent.click(createPlugin);
    expect(screen.getByTestId("inline-composer")).toBeTruthy();

    const goBack = screen.getByRole("button", { name: "Go back" });
    await waitFor(() =>
      expect(goBack.getAttribute("aria-disabled")).toBeNull(),
    );
    fireEvent.click(goBack);
    await waitFor(() =>
      expect(screen.queryByTestId("inline-composer")).toBeNull(),
    );
  });

  it("filters Browse by category", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "simple-notes",
        source: "builtin:docs",
        name: "Docs",
        description: DOCS_CATALOG_ENTRY.description,
        icon: DOCS_CATALOG_ENTRY.icon,
        provenance: "catalog",
        publisherKey: "bb-official",
        publisherLabel: "BB Official",
        catalogEntryId: "docs",
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("GitHub")).toBeTruthy();
    const categoryTrigger = screen.getByRole("button", {
      name: "Filter plugins by category: All categories",
    });
    expect(screen.queryByRole("button", { name: "Type" })).toBeNull();
    fireEvent.click(categoryTrigger);
    fireEvent.click(
      screen.getByRole("option", { name: /Context & knowledge/u }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByText("Docs")).toBeTruthy();
    expect(screen.queryByText("GitHub")).toBeNull();
  });

  it("sends Installed's New plugin to the new-thread page with the seed", async () => {
    installFetch([AUTOMATIONS_PLUGIN]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <LocationPath />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Automations")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New plugin" }));

    expect(screen.getByTestId("location-path").textContent).toBe("/");
    await waitFor(() =>
      expect(recordedTelemetryEvents()).toEqual([
        { name: "plugin_creation_started", properties: {} },
      ]),
    );
  });

  it("retains Direct install source filtering when sorting Installed", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "local-notes",
        name: "Local notes",
        source: "path:/plugins/local-notes",
        provenance: "direct",
        publisherKey: null,
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed&source=user"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Local notes")).toBeTruthy();
    expect(screen.queryByText("Automations")).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Sort: Default" }),
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Automations")).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Source: 1 selected" }),
    );
    fireEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Direct install" }),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(await screen.findByText("Automations")).toBeTruthy();
  });

  it("opens installed resources on the canonical Settings detail route", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/settings/plugins"]}>
        <QueryClientWrapper>
          <Routes>
            <Route
              path="/settings/plugins"
              element={<PluginsOverview mode="installed" />}
            />
            <Route path="*" element={<LocationPath />} />
          </Routes>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Automations plugin details",
      }),
    );
    expect(screen.getByTestId("location-path").textContent).toBe(
      "/settings/plugins/automations",
    );
  });

  it("keeps Browse and its filters open after installation", async () => {
    installFetch();
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter
        initialEntries={["/plugins?view=browse&query=GitHub&sort=name"]}
      >
        <QueryClientWrapper>
          <LocationPath />
          <Routes>
            <Route path="/plugins" element={<PluginsOverview />} />
            <Route path="*" element={<LocationPath />} />
          </Routes>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Install GitHub" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Install GitHub?" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Install GitHub" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: "Install GitHub?" }),
      ).toBeNull();
    });
    expect(screen.getByTestId("location-path").textContent).toBe("/plugins");
    expect(
      screen.getByRole("textbox", { name: "Search plugins" }),
    ).toHaveProperty("value", "GitHub");
  });

  it("loads more installed plugins as the scroll sentinel is reached", async () => {
    const plugins = Array.from({ length: 14 }, (_, index) => {
      const ordinal = String(index + 1).padStart(2, "0");
      return {
        ...AUTOMATIONS_PLUGIN,
        id: `plugin-${ordinal}`,
        source: `builtin:plugin-${ordinal}`,
        name: `Plugin ${ordinal}`,
      };
    });
    const intersectionCallbacks = new Set<IntersectionObserverCallback>();
    vi.stubGlobal(
      "IntersectionObserver",
      class IntersectionObserverMock {
        constructor(private readonly callback: IntersectionObserverCallback) {
          intersectionCallbacks.add(this.callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {
          intersectionCallbacks.delete(this.callback);
        }
      },
    );
    const reachSentinel = () =>
      act(() => {
        for (const callback of intersectionCallbacks) {
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
        }
      });
    installFetch(plugins);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Plugin 01")).toBeTruthy();
    expect(screen.getByText("Plugin 12")).toBeTruthy();
    expect(screen.queryByText("Plugin 13")).toBeNull();
    expect(
      document.querySelector("[data-resource-infinite-sentinel]"),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();

    reachSentinel();
    expect(screen.getByText("Plugin 01")).toBeTruthy();
    expect(screen.getByText("Plugin 14")).toBeTruthy();
    expect(
      document.querySelector("[data-resource-infinite-sentinel]"),
    ).toBeNull();

    fireEvent.change(
      screen.getByRole("textbox", { name: "Search installed plugins" }),
      { target: { value: "Plugin 01" } },
    );
    await waitFor(() => expect(screen.queryByText("Plugin 14")).toBeNull());
    expect(screen.getByText("Plugin 01")).toBeTruthy();
  });

  it("keeps loading in Settings while the sentinel stays visible so disabled plugins are reachable", async () => {
    const plugins = Array.from({ length: 40 }, (_, index) => ({
      ...AUTOMATIONS_PLUGIN,
      id: `plugin-${String(index).padStart(2, "0")}`,
      name: `Plugin ${String(index).padStart(2, "0")}`,
      enabled: index < 36,
      status: index < 36 ? "running" : "disabled",
    }));
    let atBottom = false;
    const observers = new Set<IntersectionObserverMock>();
    class IntersectionObserverMock {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe() {
        observers.add(this);
        queueMicrotask(() => {
          if (observers.has(this)) this.check();
        });
      }
      check() {
        this.callback(
          [
            {
              isIntersecting:
                atBottom ||
                document.querySelectorAll('[data-testid^="plugin-row-"]')
                  .length <= 24,
            } as IntersectionObserverEntry,
          ],
          this as unknown as IntersectionObserver,
        );
      }
      unobserve() {}
      disconnect() {
        observers.delete(this);
      }
    }
    vi.stubGlobal("IntersectionObserver", IntersectionObserverMock);
    installFetch(plugins);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/settings/plugins"]}>
        <QueryClientWrapper>
          <PluginsOverview mode="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Plugin 35")).toBeTruthy();
    expect(screen.queryByText("Plugin 36")).toBeNull();
    await act(async () => {
      atBottom = true;
      for (const observer of observers) observer.check();
    });
    expect(
      screen.getByRole("switch", { name: "Enable plugin-39" }),
    ).toBeTruthy();
    expect(
      document.querySelector("[data-resource-infinite-sentinel]"),
    ).toBeNull();
  });

  it("keeps disabled plugins in place, sorting published plugins first", async () => {
    installFetch([
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-official",
        name: "Inactive Official",
        enabled: false,
        status: "disabled",
        provenance: "catalog",
        publisherKey: "bb-community",
        publisherLabel: "BB Community",
        catalogEntryId: "inactive-official",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "enabled-local-alpha",
        name: "Enabled Local",
        provenance: "direct",
        publisherLabel: null,
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "enabled-official-zulu",
        name: "Enabled Official Zulu",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "enabled-official-alpha",
        name: "Enabled Official Alpha",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-local",
        name: "Inactive Local",
        enabled: false,
        status: "disabled",
        provenance: "direct",
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    await screen.findByText("Enabled Official Alpha");
    const rows = [...document.querySelectorAll('[data-testid^="plugin-row-"]')];
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-official-zulu",
      "plugin-row-inactive-official",
      "plugin-row-enabled-local-alpha",
      "plugin-row-inactive-local",
    ]);
    const officialPills = screen.getAllByText("BB Official");
    expect(officialPills).toHaveLength(2);
    expect(screen.getAllByText("BB Community")).toHaveLength(1);

    const sortTrigger = screen.getByRole("button", { name: "Sort: Default" });
    fireEvent.pointerDown(sortTrigger);
    expect(
      screen.getByRole("menuitemradio", { name: "Published" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("menuitemradio", { name: "Installs" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    const rowIds = () =>
      [...document.querySelectorAll('[data-testid^="plugin-row-"]')].map(
        (row) => row.getAttribute("data-testid"),
      );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(rowIds()).toEqual([
      "plugin-row-enabled-local-alpha",
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-official-zulu",
      "plugin-row-inactive-local",
      "plugin-row-inactive-official",
    ]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Name" }));
    expect(rowIds()).toEqual([
      "plugin-row-inactive-official",
      "plugin-row-inactive-local",
      "plugin-row-enabled-official-zulu",
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-local-alpha",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear sort" }));
    expect(rowIds()).toEqual([
      "plugin-row-enabled-official-alpha",
      "plugin-row-enabled-official-zulu",
      "plugin-row-inactive-official",
      "plugin-row-enabled-local-alpha",
      "plugin-row-inactive-local",
    ]);
    expect(
      screen
        .getByRole("menuitem", { name: "Clear sort" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("groups path installs as Local while preserving marketplace categories", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "local-notes",
        source: "path:/workspace/notes",
        name: "Local Notes",
        provenance: "direct",
        publisherLabel: null,
        categoryId: "memory-and-context",
        category: "Memory & Context",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "local-other",
        source: "path:/workspace/other",
        name: "Other Plugin",
        provenance: "direct",
        publisherLabel: null,
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "uncategorized",
        source: "git:https://github.com/example/uncategorized.git",
        name: "Marketplace Plugin",
        provenance: "direct",
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
        </QueryClientWrapper>
      </MemoryRouter>,
    );
    await screen.findByText("Local Notes");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Filter plugins by category: All categories",
      }),
    );
    fireEvent.click(
      await screen.findByRole("option", { name: /Local, 2 plugins/ }),
    );
    expect(screen.queryByRole("option", { name: /Uncategorized/ })).toBeNull();
    expect(screen.getByText("Local Notes")).toBeTruthy();
    expect(screen.getByText("Other Plugin")).toBeTruthy();
    expect(screen.queryByText("Marketplace Plugin")).toBeNull();
    expect(
      screen.queryByRole("option", { name: /Memory & Context/ }),
    ).toBeNull();
    expect(screen.queryByText("Automations")).toBeNull();
    fireEvent.click(
      screen.getByRole("option", { name: /Workflow management, 1 plugin/ }),
    );
    expect(screen.getByText("Automations")).toBeTruthy();
    expect(screen.queryByText("Marketplace Plugin")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(screen.getByText("Other Plugin")).toBeTruthy();
    expect(screen.getByText("Marketplace Plugin")).toBeTruthy();
  });

  it("keeps disabled plugins installed regardless of provenance", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-builtin",
        name: "Inactive Builtin",
        enabled: false,
        status: "disabled",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-catalog",
        name: "Inactive Catalog Plugin",
        enabled: false,
        status: "disabled",
        provenance: "catalog",
        publisherKey: "bb-community",
        publisherLabel: "BB Community",
        catalogEntryId: "inactive-catalog",
      },
      {
        ...AUTOMATIONS_PLUGIN,
        id: "inactive-local",
        name: "Inactive Local Plugin",
        enabled: false,
        status: "disabled",
        provenance: "direct",
        publisherLabel: null,
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Automations")).toBeTruthy();
    expect(screen.getByText("Inactive Builtin")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Enable inactive-builtin" }),
    ).toBeTruthy();
    expect(screen.getByText("Inactive Catalog Plugin")).toBeTruthy();
    expect(screen.getByText("Inactive Local Plugin")).toBeTruthy();
  });

  it("keeps the recorded publisher when the catalog entry belongs to another marketplace", async () => {
    installFetch([
      AUTOMATIONS_PLUGIN,
      {
        ...AUTOMATIONS_PLUGIN,
        id: "github",
        name: "GitHub",
        source: GITHUB_CATALOG_ENTRY.source,
        provenance: "catalog",
        publisherKey: "bb-community",
        publisherLabel: "BB Community",
        catalogEntryId: GITHUB_CATALOG_ENTRY.entryId,
        catalogMarketplaceName: "bb-community",
        sourceDisplay: "BB Official · GitHub",
      },
    ]);
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();
    render(
      <MemoryRouter initialEntries={["/plugins?view=installed"]}>
        <QueryClientWrapper>
          <PluginsOverview />
          <SwitchViewButton view="browse" />
          <SwitchViewButton view="installed" />
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    const official = await screen.findAllByText("BB Official");
    expect(official).toHaveLength(1);
    const community = screen.getAllByText("BB Community");
    expect(community).toHaveLength(1);
    expect(official[0]?.parentElement?.className).toBe(
      community[0]?.parentElement?.className,
    );
  });
});
