import type { PluginShellSummary } from "@bb/server-contract";

type PluginAttentionSubject = Pick<
  PluginShellSummary,
  "id" | "name" | "enabled" | "status" | "statusDetail"
>;

export function pluginNeedsAttention(
  plugin: Pick<PluginAttentionSubject, "enabled" | "status">,
): boolean {
  return (
    plugin.enabled &&
    (plugin.status === "incompatible" ||
      plugin.status === "error" ||
      plugin.status === "missing")
  );
}

export function pluginsNeedingAttention<T extends PluginAttentionSubject>(
  plugins: readonly T[],
): T[] {
  return plugins.filter(pluginNeedsAttention);
}

export function pluginAttentionLabel(
  plugins: readonly PluginAttentionSubject[],
): string {
  if (plugins.length !== 1) return `${plugins.length} plugins are not running`;
  const [plugin] = plugins;
  const name = plugin.name ?? plugin.id;
  const word =
    plugin.status === "incompatible" ? "incompatible" : "not running";
  const detail = plugin.statusDetail ?? "";
  return detail.length > 0 && detail.length <= 80
    ? `${name} is ${word}: ${detail}`
    : `${name} is ${word}`;
}
