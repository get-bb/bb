// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPluginDetailFixedPanelTab,
  createTerminalFixedPanelTab,
  createWorkspaceFilePreviewFixedPanelTab,
} from "@bb/client-core";
import {
  toPluginShellSummary,
  type InstalledPlugin,
  type PluginShellSummary,
} from "@bb/server-contract";
import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import { renderHookStatically } from "@/test/render-hook-statically";
import { NO_PLUGIN_TAB_PRESENTATIONS } from "@/components/plugin/PluginTabPresentations";
import { usePanelTabPresenter } from "./usePanelTabPresenter";

const queries = vi.hoisted(() => ({
  summary: undefined as PluginShellSummary[] | undefined,
  cachedPlugins: undefined as InstalledPlugin[] | undefined,
  cachedEntries: undefined as PluginCatalogSearchEntry[] | undefined,
  summaryEnabled: [] as boolean[],
  catalogEnabled: [] as boolean[],
}));

vi.mock("@/hooks/queries/plugin-shell-summary-queries", () => ({
  usePluginShellSummary: (options: { enabled: boolean }) => {
    queries.summaryEnabled.push(options.enabled);
    return { data: options.enabled ? queries.summary : undefined };
  },
}));
vi.mock("@/hooks/queries/plugin-catalog-queries", () => ({
  usePluginCatalogSearch: (_query: string, options: { enabled: boolean }) => {
    queries.catalogEnabled.push(options.enabled);
    return {
      data:
        queries.cachedEntries === undefined
          ? undefined
          : { entries: queries.cachedEntries },
    };
  },
}));
vi.mock(
  import("@/hooks/queries/plugin-settings-queries"),
  async (importOriginal) => {
    const original = await importOriginal();
    return {
      ...original,
      useCachedPluginList: () =>
        queries.cachedPlugins?.map(original.toPluginListItem),
    };
  },
);

beforeEach(() => {
  queries.summary = undefined;
  queries.cachedPlugins = undefined;
  queries.cachedEntries = undefined;
  queries.summaryEnabled = [];
  queries.catalogEnabled = [];
});

const TAGS = new Map([
  ["env_a", "bee:repo/feature-a"],
  ["env_b", "bee:repo/feature-b"],
]);

function fileTab(environmentId: string, ref: "working-tree" | "head") {
  return createWorkspaceFilePreviewFixedPanelTab({
    environmentId,
    projectId: null,
    tab: {
      lineRange: null,
      path: "src/a.ts",
      source: { kind: ref },
      statusLabel: null,
    },
  });
}

function present(workspaceTags: ReadonlyMap<string, string>) {
  const running = makeTerminalSession({
    id: "term_running",
    environmentId: "env_a",
    status: "running",
    title: "zsh",
  });
  const exited = makeTerminalSession({
    id: "term_exited",
    environmentId: "env_b",
    status: "exited",
    title: "zsh",
  });
  const elsewhere = makeTerminalSession({
    id: "term_elsewhere",
    environmentId: "env_untagged",
    status: "running",
    title: "zsh",
  });
  const tabs = [
    createTerminalFixedPanelTab({ terminalId: running.id }),
    createTerminalFixedPanelTab({ terminalId: exited.id }),
    createTerminalFixedPanelTab({ terminalId: elsewhere.id }),
    fileTab("env_a", "working-tree"),
    fileTab("env_b", "head"),
  ];
  const presentTab = renderHookStatically(() =>
    usePanelTabPresenter({
      tabs,
      terminalsById: new Map(
        [running, exited, elsewhere].map((session) => [session.id, session]),
      ),
      pluginActions: [],
      pluginPresentations: NO_PLUGIN_TAB_PRESENTATIONS,
      workspaceTags,
      onPluginDetailTitleResolved: () => {},
    }),
  );
  return tabs.map((tab) => {
    const { label, statusLabel } = presentTab(tab);
    return statusLabel === null ? label : `${label} (${statusLabel})`;
  });
}

describe("panel tab titles", () => {
  it("titles a terminal tab with its worktree and tags a file tab with it, next to their own status", () => {
    expect(present(TAGS)).toEqual([
      "bee:repo/feature-a",
      "bee:repo/feature-b (exited)",
      "zsh",
      "a.ts (bee:repo/feature-a)",
      "a.ts (bee:repo/feature-b · HEAD)",
    ]);
  });
});

describe("plugin detail tabs", () => {
  const linear = makeInstalledPlugin({
    id: "linear",
    name: "Linear",
    iconUrl: "/api/v1/plugins/linear/assets/icon.svg?h=1",
  });

  function detailTab(detailKey: string, title = detailKey) {
    return createPluginDetailFixedPanelTab({ detailKey, title });
  }

  function presentDetailTabs(
    detailKeys: readonly (string | ReturnType<typeof detailTab>)[],
  ) {
    const tabs = detailKeys.map((detailKey) =>
      typeof detailKey === "string" ? detailTab(detailKey) : detailKey,
    );
    const presentTab = renderHookStatically(() =>
      usePanelTabPresenter({
        tabs,
        terminalsById: new Map(),
        pluginActions: [],
        pluginPresentations: NO_PLUGIN_TAB_PRESENTATIONS,
        workspaceTags: TAGS,
        onPluginDetailTitleResolved: () => {},
      }),
    );
    return tabs.map((tab) => {
      const { label, leadingVisual } = presentTab(tab);
      return { label, icon: renderToStaticMarkup(leadingVisual) };
    });
  }

  it("names an installed plugin's tab from the shell summary without searching the catalog", () => {
    queries.summary = [toPluginShellSummary(linear)];

    const [presented] = presentDetailTabs(["linear"]);

    expect(presented?.label).toBe("Linear");
    expect(presented?.icon).toContain(
      "/api/v1/plugins/linear/assets/icon.svg?h=1",
    );
    expect(queries.summaryEnabled.at(-1)).toBe(true);
    expect(queries.catalogEnabled.at(-1)).toBe(false);
  });

  it("falls back to the saved title and searches the catalog only for a listing or uninstalled plugin", () => {
    queries.summary = [toPluginShellSummary(linear)];

    expect(
      presentDetailTabs(["acme/linear", "notes"]).map(({ label }) => label),
    ).toEqual(["acme/linear", "notes"]);
    expect(queries.catalogEnabled.at(-1)).toBe(true);
  });

  const listedLinear = makeInstalledPlugin({
    id: "linear",
    name: "Linear",
    source: "npm:linear",
  });
  const listedLinearEntry: PluginCatalogSearchEntry = {
    entryId: "linear",
    pluginId: "linear",
    displayName: "Linear for bb",
    description: "Linear issues in bb",
    icon: "Zap",
    iconUrl: null,
    iconTinted: false,
    screenshots: [],
    collections: [],
    source: "npm:linear",
    repositoryUrl: null,
    marketplace: "bb-community",
    marketplaceDisplayName: "BB Community",
    publisherKey: "bb-community",
    publisherLabel: "BB Community",
    official: false,
    listings: [],
    author: null,
    installed: true,
    conflictingInstallSource: null,
    installedByDefault: false,
    installs: null,
    compatible: true,
    incompatibleReason: null,
  };

  it("restores a listing's display name saved on the tab when it differs from the manifest name, without loading the full list", () => {
    queries.summary = [toPluginShellSummary(listedLinear)];

    const [presented] = presentDetailTabs([
      detailTab("linear", "Linear for bb"),
    ]);

    expect(presented?.label).toBe("Linear for bb");
    expect(queries.catalogEnabled.at(-1)).toBe(false);
  });

  it("restores the saved title of a nameless installed plugin", () => {
    queries.summary = [
      toPluginShellSummary(makeInstalledPlugin({ id: "nameless", name: null })),
    ];

    expect(
      presentDetailTabs([
        detailTab("nameless", "Nameless helper"),
        detailTab("nameless"),
      ]).map(({ label }) => label),
    ).toEqual(["Nameless helper", "nameless"]);
  });

  it("saves the listing's display name on the tab once the detail view has loaded the full list and catalog", () => {
    queries.cachedEntries = [listedLinearEntry];
    const tab = detailTab("linear");
    const renamed = vi.fn();
    const { result, rerender } = renderHook(() =>
      usePanelTabPresenter({
        tabs: [tab],
        terminalsById: new Map(),
        pluginActions: [],
        pluginPresentations: NO_PLUGIN_TAB_PRESENTATIONS,
        workspaceTags: TAGS,
        onPluginDetailTitleResolved: renamed,
      }),
    );
    expect(renamed).not.toHaveBeenCalled();

    queries.summary = [toPluginShellSummary(listedLinear)];
    queries.cachedEntries = undefined;
    rerender();
    expect(renamed).toHaveBeenCalledExactlyOnceWith({
      tabId: tab.id,
      title: "Linear",
    });

    queries.cachedPlugins = [listedLinear];
    queries.cachedEntries = [listedLinearEntry];
    rerender();

    expect(result.current(tab).label).toBe("Linear for bb");
    expect(renamed).toHaveBeenLastCalledWith({
      tabId: tab.id,
      title: "Linear for bb",
    });
    expect(renamed).toHaveBeenCalledTimes(2);
  });

  it("queries nothing when no plugin detail tab is open", () => {
    present(TAGS);

    expect(queries.summaryEnabled.at(-1)).toBe(false);
    expect(queries.catalogEnabled.at(-1)).toBe(false);
  });
});
