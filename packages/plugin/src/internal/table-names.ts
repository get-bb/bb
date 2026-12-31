export const tablePrefix = (pluginId: string) =>
  pluginId.replaceAll("-", "_") + "__";
