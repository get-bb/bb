import type {
  PluginRangeUpgrade,
  PluginRuntimeStatus,
} from "@bb/server-contract";
import type { IconName } from "@bb/shared-ui/icon";
import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import { tr } from "@/lib/ui-i18n";

export interface PluginRuntimeStatusPresentation {
  icon: IconName;
  label: string;
  tone: "error" | "warning" | "muted";
  condition: string;
  recovery: string;
}

type PluginRuntimeStatusDefinition = Omit<
  PluginRuntimeStatusPresentation,
  "condition" | "recovery"
>;

const PLUGIN_RUNTIME_STATUS_DEFINITIONS: Record<
  PluginRuntimeStatus,
  PluginRuntimeStatusDefinition | null
> = {
  starting: { icon: "Clock", label: tr("Starting"), tone: "muted" },
  running: null,
  error: { icon: "CircleX", label: tr("Failed"), tone: "error" },
  incompatible: {
    icon: "AlertCircle",
    label: tr("Incompatible"),
    tone: "error",
  },
  missing: { icon: "FileQuestion", label: tr("Missing"), tone: "error" },
  disabled: null,
  "needs-configuration": {
    icon: "Settings",
    label: tr("Needs configuration"),
    tone: "warning",
  },
  degraded: { icon: "AlertTriangle", label: tr("Degraded"), tone: "warning" },
};

function configuredPathUnavailable(plugin: PluginListItem): boolean {
  return /\bconfigured\b.*\b(directory|folder|path)\b/iu.test(
    plugin.statusDetail ?? "",
  );
}

function pluginRuntimeRecovery(plugin: PluginListItem): string {
  switch (plugin.status) {
    case "error":
      if (configuredPathUnavailable(plugin))
        return tr("Check the path, then reload.");
      return plugin.source.startsWith("path:")
        ? tr("Fix the plugin, then reload.")
        : tr("Try reloading it.");
    case "incompatible":
      return plugin.provenance === "builtin"
        ? tr("Update bb.")
        : tr("Install a compatible version.");
    case "missing":
      if (plugin.source.startsWith("path:"))
        return tr("Restore the folder, then reload.");
      return plugin.provenance === "builtin"
        ? tr("Update or reinstall bb.")
        : tr("Reinstall from its source.");
    case "needs-configuration":
      return plugin.hasSettings ? "" : tr("Then reload.");
    case "degraded":
      return tr("Wait, then reload.");
    default:
      return "";
  }
}

function pluginRuntimeCondition(plugin: PluginListItem): string {
  switch (plugin.status) {
    case "starting":
      return tr("The plugin is starting.");
    case "error":
      return configuredPathUnavailable(plugin)
        ? tr("Configured folder unavailable.")
        : tr("The plugin couldn't start.");
    case "incompatible":
      return tr("This version is incompatible with bb.");
    case "missing":
      return tr("Plugin files are missing.");
    case "needs-configuration": {
      const detail = plugin.statusDetail?.trim();
      return detail && detail.length <= 60
        ? detail
        : tr("Complete the required settings.");
    }
    case "degraded":
      return tr("A service is still stopping.");
    default:
      return "";
  }
}

export function pluginRuntimeStatusPresentation(
  plugin: PluginListItem,
): PluginRuntimeStatusPresentation | null {
  const definition = PLUGIN_RUNTIME_STATUS_DEFINITIONS[plugin.status];
  if (definition === null) return null;
  return {
    ...definition,
    condition: pluginRuntimeCondition(plugin),
    recovery: pluginRuntimeRecovery(plugin),
  };
}

export type PluginRowSignal =
  | { kind: "update"; version: string }
  | {
      kind: "status";
      icon: IconName;
      label: string;
      tone: PluginRuntimeStatusPresentation["tone"];
      detail: string | null;
    };

export function reviewableRangeUpgrade(
  plugin: PluginListItem,
): PluginRangeUpgrade | null {
  const state = plugin.updateState;
  return state.availableLabel === null &&
    state.rangeUpgrade !== null &&
    state.rangeUpgrade.reasons.length === 0
    ? state.rangeUpgrade
    : null;
}

type PluginRowStatusSignal = Extract<PluginRowSignal, { kind: "status" }>;
type PluginRowUpdateSignal = Extract<PluginRowSignal, { kind: "update" }>;

function pluginRowStatusSignal(
  plugin: PluginListItem,
): PluginRowStatusSignal | null {
  const state = plugin.updateState;
  if (state.lastFailure !== null) {
    return {
      kind: "status",
      icon: "RotateCcw",
      label: "Update failed",
      tone: "error",
      detail:
        state.lastFailure.detail.length > 0
          ? state.lastFailure.detail
          : `Update to ${state.lastFailure.label} failed and was rolled back.`,
    };
  }
  const runtimeStatus = pluginRuntimeStatusPresentation(plugin);
  if (runtimeStatus !== null) {
    return {
      kind: "status",
      icon: runtimeStatus.icon,
      label: runtimeStatus.label,
      tone: runtimeStatus.tone,
      detail: plugin.statusDetail,
    };
  }
  if (state.outcome === "unavailable") {
    return {
      kind: "status",
      icon: "AlertTriangle",
      label: "Needs attention",
      tone: "warning",
      detail: state.detail,
    };
  }
  return null;
}

export function pluginRowSignals(plugin: PluginListItem): {
  status: PluginRowStatusSignal | null;
  update: PluginRowUpdateSignal | null;
} {
  const status = pluginRowStatusSignal(plugin);
  const state = plugin.updateState;
  if (status === null && state.availableLabel !== null) {
    return {
      status,
      update: { kind: "update", version: state.availableLabel },
    };
  }
  const rangeUpgrade = reviewableRangeUpgrade(plugin);
  if (
    rangeUpgrade !== null &&
    (status === null || state.lastFailure !== null)
  ) {
    return {
      status,
      update: { kind: "update", version: rangeUpgrade.candidate.label },
    };
  }
  return { status, update: null };
}

export function pluginHasUpdateSurfaces(plugin: PluginListItem): boolean {
  if (plugin.source.startsWith("builtin:") || plugin.source.startsWith("path:"))
    return false;
  return plugin.provenance === "direct" || plugin.provenance === "catalog";
}
