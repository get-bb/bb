import { describe, expect, it } from "vitest";
import {
  PLUGIN_SHELL_SUMMARY_VERSION,
  installedPluginSchema,
  pluginHasUpdateSurfaces,
  pluginShellSummaryResponseSchema,
  pluginShellSummarySchema,
  toPluginShellSummary,
  type InstalledPlugin,
} from "../src/index.js";

const BUNDLE = {
  jsUrl: "/api/v1/plugin-app-assets/0123456789abcdef/app.js",
  cssUrl: "/api/v1/plugin-app-assets/0123456789abcdef/app.css",
  jsBytes: 12_345,
  hash: "0123456789abcdef",
  sdkMajor: 0,
  sdkVersion: "0.4.27",
  compatible: true,
  runtimeSlots: ["zod"],
  staticChunkUrls: ["/api/v1/plugin-app-assets/0123456789abcdef/chunks/a.js"],
  lazyChunkUrls: ["/api/v1/plugin-app-assets/0123456789abcdef/chunks/b.js"],
  lazyRuntimeSlots: ["pierre-diffs"],
};

function installedPlugin(
  overrides: Partial<InstalledPlugin> = {},
): InstalledPlugin {
  return installedPluginSchema.parse({
    id: "linear",
    source: "npm:@acme/linear@^1.0.0",
    rootDir: "/plugins/linear",
    version: "1.0.0",
    provenance: "catalog",
    isOrphanedBuiltin: false,
    catalogEntryId: "linear",
    catalogMarketplaceName: "bb-official",
    offeredBy: { sourceId: "s", sourceName: "Team", installedBy: "source" },
    publisherLabel: "Acme",
    sourceDisplay: "npm · @acme/linear · tracks compatible",
    sourceNotice: null,
    updateState: {},
    enabled: true,
    description: "Linear issues in bb",
    name: "Linear",
    categoryId: "productivity",
    category: "Productivity",
    screenshots: ["/screens/1.png"],
    collections: [{ id: "featured", rank: 1 }],
    icon: "Zap",
    iconUrl: "/api/v1/plugins/linear/assets/icon.svg?h=1",
    status: "running",
    statusDetail: null,
    handlerStats: { count: 4, totalMs: 12, maxMs: 6, errorCount: 1 },
    services: [{ name: "sync", state: "running" }],
    schedules: [
      {
        name: "poll",
        cron: "*/5 * * * *",
        nextRunAt: 1,
        lastRunAt: null,
        lastStatus: null,
        lastError: null,
      },
    ],
    cliCommand: { name: "linear", summary: "Linear commands" },
    capabilities: [
      { kind: "agent-tool", id: "search", label: "search", detail: "Search" },
    ],
    hasSettings: true,
    app: { hasApp: true, bundle: BUNDLE },
    logoUrl: "/api/v1/plugins/linear/assets/logo.svg?h=1",
    logoDarkUrl: "/api/v1/plugins/linear/assets/logo-dark.svg?h=1",
    providerIds: ["linear-provider"],
    icons: { issue: "/api/v1/plugins/linear/assets/icons/issue.svg?h=1" },
    ...overrides,
  });
}

describe("pluginHasUpdateSurfaces", () => {
  it("hides update surfaces for bundled and path plugins regardless of provenance", () => {
    expect(
      pluginHasUpdateSurfaces({
        provenance: "catalog",
        source: "builtin:github",
      }),
    ).toBe(false);
    expect(
      pluginHasUpdateSurfaces({
        provenance: "builtin",
        source: "builtin:secrets",
      }),
    ).toBe(false);
    expect(
      pluginHasUpdateSurfaces({ provenance: "direct", source: "path:/p" }),
    ).toBe(false);
    expect(
      pluginHasUpdateSurfaces({ provenance: "direct", source: "npm:@a/b" }),
    ).toBe(true);
    expect(
      pluginHasUpdateSurfaces({ provenance: "catalog", source: "git:x" }),
    ).toBe(true);
  });
});

describe("toPluginShellSummary", () => {
  it("keeps every identity, branding and frontend field of the full record verbatim", () => {
    const plugin = installedPlugin();
    const summary = toPluginShellSummary(plugin);

    expect(pluginShellSummarySchema.parse(summary)).toEqual(summary);
    expect(summary).toEqual({
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      provenance: plugin.provenance,
      catalogMarketplaceName: plugin.catalogMarketplaceName,
      enabled: plugin.enabled,
      status: plugin.status,
      statusDetail: plugin.statusDetail,
      icon: plugin.icon,
      iconUrl: plugin.iconUrl,
      logoUrl: plugin.logoUrl,
      logoDarkUrl: plugin.logoDarkUrl,
      icons: plugin.icons,
      hasSettings: plugin.hasSettings,
      app: plugin.app,
      update: { tracked: true },
      published: true,
    });
  });

  it("drops management detail so the shell never carries it", () => {
    const serialized = JSON.stringify(toPluginShellSummary(installedPlugin()));

    for (const field of [
      "source",
      "rootDir",
      "description",
      "handlerStats",
      "services",
      "schedules",
      "capabilities",
      "screenshots",
      "collections",
      "cliCommand",
      "providerIds",
      "offeredBy",
      "sourceDisplay",
      "updateState",
    ]) {
      expect(serialized).not.toContain(`"${field}"`);
    }
  });

  it("keeps a disabled plugin's historical glyphs and logos", () => {
    const summary = toPluginShellSummary(
      installedPlugin({
        enabled: false,
        status: "disabled",
        app: { hasApp: false, bundle: null },
      }),
    );

    expect(summary).toMatchObject({
      enabled: false,
      status: "disabled",
      icon: "Zap",
      iconUrl: "/api/v1/plugins/linear/assets/icon.svg?h=1",
      logoUrl: "/api/v1/plugins/linear/assets/logo.svg?h=1",
      icons: { issue: "/api/v1/plugins/linear/assets/icons/issue.svg?h=1" },
    });
  });

  it("projects only the update facts the sidebar and Updates rows act on", () => {
    const lastFailure = {
      version: "1.2.0",
      label: "1.2.0",
      at: 5,
      detail: "activation failed",
    };
    expect(
      toPluginShellSummary(
        installedPlugin({
          updateState: {
            outcome: "update-available",
            availableVersion: "1.2.0",
            availableLabel: "1.2.0",
            blockedVersion: "2.0.0",
            blockedLabel: "2.0.0",
            blockedReasons: ["engines.bb requires >=9"],
            rangeUpgrade: {
              currentRange: "^1",
              range: "^2",
              basis: "release",
              candidate: { version: "2.0.0", label: "2.0.0", display: "2.0.0" },
              breaking: true,
              reasons: ["major"],
            },
            lastCheckAt: 10,
            lastFailure,
          },
        }),
      ).update,
    ).toEqual({
      tracked: true,
      availableLabel: "1.2.0",
      blockedLabel: "2.0.0",
      blockedReasons: ["engines.bb requires >=9"],
      lastFailure,
    });
    expect(
      toPluginShellSummary(
        installedPlugin({
          updateState: { outcome: "incompatible", blockedLabel: "2.0.0" },
        }),
      ).update,
    ).toEqual({ tracked: true, blockedLabel: "2.0.0", blockedReasons: [] });
  });

  it("marks pinned, bundled and path plugins untracked and drops their candidates", () => {
    const candidate = { availableVersion: "9.0.0", availableLabel: "9.0.0" };
    expect(
      toPluginShellSummary(
        installedPlugin({
          updateState: { outcome: "pinned", ...candidate },
        }),
      ).update,
    ).toEqual({ tracked: false });
    expect(
      toPluginShellSummary(
        installedPlugin({
          provenance: "builtin",
          source: "builtin:git",
          updateState: candidate,
        }),
      ).update,
    ).toEqual({ tracked: false });
    expect(
      toPluginShellSummary(
        installedPlugin({
          provenance: "direct",
          source: "path:/plugins/local",
          updateState: candidate,
        }),
      ).update,
    ).toEqual({ tracked: false });
  });
});

describe("pluginShellSummaryResponseSchema", () => {
  it("accepts only the versioned summary, not the legacy full list", () => {
    const plugin = installedPlugin();
    expect(
      pluginShellSummaryResponseSchema.safeParse({
        version: PLUGIN_SHELL_SUMMARY_VERSION,
        plugins: [toPluginShellSummary(plugin)],
      }).success,
    ).toBe(true);
    expect(
      pluginShellSummaryResponseSchema.safeParse({ plugins: [plugin] }).success,
    ).toBe(false);
    expect(
      pluginShellSummaryResponseSchema.safeParse({
        version: PLUGIN_SHELL_SUMMARY_VERSION + 1,
        plugins: [toPluginShellSummary(plugin)],
      }).success,
    ).toBe(false);
  });
});
