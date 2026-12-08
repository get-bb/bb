import type {
  BundledPluginRegistration,
  RetiredBundledPlugin,
} from "./builtin-registry.js";
import { readPluginManifest } from "./manifest.js";
import type { PluginOffer, PluginOfferSource } from "./plugin-list-plan.js";

export const BUILTIN_PLUGIN_SOURCE_ID = "bb";
export const BUILTIN_PLUGIN_SOURCE_NAME = "bb";

export async function builtinPluginOfferSource(args: {
  bundledPlugins: readonly BundledPluginRegistration[];
  retiredPlugins: readonly RetiredBundledPlugin[];
}): Promise<PluginOfferSource> {
  const offers = await Promise.all(
    args.bundledPlugins.map(async (bundled): Promise<PluginOffer> => {
      const base = {
        install: bundled.autoInstall ? "automatic" : "manual",
        enabled: bundled.defaultEnabled,
      } as const;
      try {
        const manifest = await readPluginManifest(bundled.rootDir);
        return {
          ...base,
          pluginId: manifest.id,
          release: {
            kind: "bundled",
            name: bundled.name,
            rootDir: bundled.rootDir,
            version: manifest.version,
          },
        };
      } catch (error) {
        return {
          ...base,
          pluginId: bundled.pluginId,
          release: {
            kind: "unavailable",
            detail: `bundled plugin ${bundled.name} is unavailable: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        };
      }
    }),
  );
  return {
    id: BUILTIN_PLUGIN_SOURCE_ID,
    displayName: BUILTIN_PLUGIN_SOURCE_NAME,
    offers,
    retirements: args.retiredPlugins.map((retired) => ({
      pluginId: retired.pluginId,
      successorPluginId: retired.successorPluginId,
      carriedSettings: retired.carriedSettings,
    })),
  };
}
