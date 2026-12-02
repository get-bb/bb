import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import { getUiLocale } from "@/lib/ui-i18n";

export function pluginNeedsAttention(
  plugin: Pick<PluginListItem, "enabled" | "status">,
): boolean {
  return (
    plugin.enabled &&
    (plugin.status === "incompatible" ||
      plugin.status === "error" ||
      plugin.status === "missing")
  );
}

export function pluginsNeedingAttention(
  plugins: readonly PluginListItem[],
): PluginListItem[] {
  return plugins.filter(pluginNeedsAttention);
}

export function pluginAttentionLabel(
  plugins: readonly PluginListItem[],
): string {
  if (plugins.length !== 1) {
    return getUiLocale() === "ja"
      ? `${plugins.length}件のプラグインが実行されていません`
      : `${plugins.length} plugins are not running`;
  }
  const [plugin] = plugins;
  const name = plugin.name ?? plugin.id;
  const incompatible = plugin.status === "incompatible";
  const word = incompatible ? "incompatible" : "not running";
  const detail = plugin.statusDetail ?? "";
  if (getUiLocale() === "ja") {
    const jaWord = incompatible ? "非互換です" : "実行されていません";
    return detail.length > 0 && detail.length <= 80
      ? `${name}は${jaWord}: ${detail}`
      : `${name}は${jaWord}`;
  }
  return detail.length > 0 && detail.length <= 80
    ? `${name} is ${word}: ${detail}`
    : `${name} is ${word}`;
}
