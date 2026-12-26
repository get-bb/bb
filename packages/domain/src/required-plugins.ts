const REQUIRED_PLUGIN_PARTS: Readonly<Record<string, string>> = {
  "bb--composer": "composer",
  navigation: "sidebar navigation",
  "thread-list": "thread list",
};

export function requiredPluginReason(plugin: {
  id: string;
  provenance: string;
}): string | null {
  if (
    plugin.provenance !== "builtin" ||
    !Object.hasOwn(REQUIRED_PLUGIN_PARTS, plugin.id)
  )
    return null;
  return `bb needs its ${REQUIRED_PLUGIN_PARTS[plugin.id]}, so this plugin can't be turned off. To use a different one, install it and pick it in Settings → Appearance.`;
}
