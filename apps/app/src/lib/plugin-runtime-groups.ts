import type { BbPluginRuntime } from "./plugin-frontend";
import { createRetryingModuleLoader } from "./plugin-frontend-lazy";

interface PluginRuntimeGroup {
  slots: (keyof BbPluginRuntime)[];
  shimsLoadOnDemand: boolean;
  load: () => Promise<Partial<BbPluginRuntime>>;
}

interface PluginBundleRuntimeSlots {
  runtimeSlots: readonly string[];
  lazyRuntimeSlots: readonly string[];
}

const lazyPluginRuntimeGroups: PluginRuntimeGroup[] = [
  {
    slots: ["pierreDiffs", "pierreDiffsReact"],
    shimsLoadOnDemand: true,
    load: createRetryingModuleLoader(async () => {
      const { pierreRuntimeSlots } = await import("./plugin-pierre-runtime");
      return pierreRuntimeSlots;
    }),
  },
  {
    slots: ["zod"],
    shimsLoadOnDemand: true,
    load: createRetryingModuleLoader(async () => {
      const { zodRuntimeSlots } = await import("./plugin-zod-runtime");
      return zodRuntimeSlots;
    }),
  },
  {
    slots: ["radixAlertDialog"],
    shimsLoadOnDemand: false,
    load: createRetryingModuleLoader(async () => ({
      radixAlertDialog: await import("@radix-ui/react-alert-dialog"),
    })),
  },
  {
    slots: ["radixMenubar"],
    shimsLoadOnDemand: false,
    load: createRetryingModuleLoader(async () => ({
      radixMenubar: await import("@radix-ui/react-menubar"),
    })),
  },
  {
    slots: ["radixNavigationMenu"],
    shimsLoadOnDemand: false,
    load: createRetryingModuleLoader(async () => ({
      radixNavigationMenu: await import("@radix-ui/react-navigation-menu"),
    })),
  },
  {
    slots: ["vaul"],
    shimsLoadOnDemand: false,
    load: createRetryingModuleLoader(async () => ({
      vaul: await import("vaul"),
    })),
  },
];

export function pluginRuntimeGroupsFor(
  runtimeSlots: readonly string[],
): PluginRuntimeGroup[] {
  return lazyPluginRuntimeGroups.filter((group) =>
    group.slots.some((slot) => runtimeSlots.includes(slot)),
  );
}

export function pluginRuntimeGroupsBeforeEvaluation(
  bundle: PluginBundleRuntimeSlots,
): PluginRuntimeGroup[] {
  return lazyPluginRuntimeGroups.filter((group) =>
    group.slots.some(
      (slot) =>
        bundle.runtimeSlots.includes(slot) ||
        (!group.shimsLoadOnDemand && bundle.lazyRuntimeSlots.includes(slot)),
    ),
  );
}

export function warmPluginRuntimeGroups(
  groups: readonly PluginRuntimeGroup[],
): void {
  for (const group of groups) {
    void group.load().catch(() => {});
  }
}
