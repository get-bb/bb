const PLUGIN_PRINCIPAL_PREFIX = "plugin-";
const PLUGIN_ID = /^[A-Za-z0-9_-]+$/u;

export function pluginPrincipal(pluginId: string): string | null {
  return PLUGIN_ID.test(pluginId)
    ? `${PLUGIN_PRINCIPAL_PREFIX}${pluginId}`
    : null;
}

export function isPluginPrincipal(principal: string): boolean {
  return principal.startsWith(PLUGIN_PRINCIPAL_PREFIX);
}

export function pluginIdOf(principal: string): string | null {
  return isPluginPrincipal(principal)
    ? principal.slice(PLUGIN_PRINCIPAL_PREFIX.length)
    : null;
}
