import type { InstalledPlugin } from "@bb/server-contract";
type InstalledPluginOverrides = Omit<
  Partial<InstalledPlugin>,
  "app" | "handlerStats"
> & {
  app?: Partial<InstalledPlugin["app"]>;
  handlerStats?: Partial<InstalledPlugin["handlerStats"]>;
};

export function makeInstalledPlugin(
  overrides: InstalledPluginOverrides = {},
): InstalledPlugin {
  const plugin: InstalledPlugin = {
    id: "plugin-test",
    source: "path:/plugins/plugin-test",
    rootDir: "/plugins/plugin-test",
    version: "0.1.0",
    provenance: "direct",
    isOrphanedBuiltin: false,
    offeredBy: null,
    publisherLabel: null,
    sourceDisplay: "path · /plugins/plugin-test",
    sourceNotice: null,
    updateState: {},
    enabled: true,
    description: null,
    name: "Test plugin",
    screenshots: [],
    collections: [],
    icon: null,
    iconUrl: null,
    status: "running",
    statusDetail: null,
    handlerStats: { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
    services: [],
    schedules: [],
    cliCommand: null,
    capabilities: [],
    hasSettings: false,
    app: { hasApp: false, bundle: null },
    logoUrl: null,
    logoDarkUrl: null,
    providerIds: [],
    icons: {},
  };
  return {
    ...plugin,
    ...overrides,
    app: { ...plugin.app, ...overrides.app },
    handlerStats: { ...plugin.handlerStats, ...overrides.handlerStats },
  };
}
