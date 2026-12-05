export interface PluginDetailTarget {
  pluginId: string;
  listing: string | null;
}

export function pluginDetailKey({
  pluginId,
  listing,
}: PluginDetailTarget): string {
  return listing === null ? pluginId : `${listing}/${pluginId}`;
}

export function parsePluginDetailKey(detailKey: string): PluginDetailTarget {
  const separator = detailKey.indexOf("/");
  return separator < 0
    ? { pluginId: detailKey, listing: null }
    : {
        listing: detailKey.slice(0, separator),
        pluginId: detailKey.slice(separator + 1),
      };
}
