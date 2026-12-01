import { useEffect, useMemo } from "react";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import {
  usePluginFrontendBootComplete,
  usePluginFrontendsSettled,
} from "@/lib/plugin-frontend-boot-state";
import { useIsPluginFrontendSettled } from "@/lib/plugin-slots";

export interface RememberedPluginEntry {
  pluginId: string;
  key: string;
}

export function mergeRememberedPluginEntries<
  Entry extends RememberedPluginEntry,
>(
  remembered: readonly Entry[],
  live: readonly Entry[],
  isPluginSettled: (pluginId: string) => boolean,
): readonly Entry[] {
  if (remembered.length === 0) return live;
  const liveByKey = new Map(live.map((entry) => [entry.key, entry]));
  const merged = remembered.flatMap((entry): Entry[] => {
    const liveEntry = liveByKey.get(entry.key);
    if (liveEntry !== undefined) return [liveEntry];
    return isPluginSettled(entry.pluginId) ? [] : [entry];
  });
  const rememberedKeys = new Set(remembered.map((entry) => entry.key));
  for (const entry of live) {
    if (!rememberedKeys.has(entry.key)) merged.push(entry);
  }
  return merged;
}

export interface RememberedPluginEntries<Entry extends RememberedPluginEntry> {
  read(): Entry[];
  write(entries: readonly Entry[]): void;
  useEntries(live: readonly Entry[]): readonly Entry[];
}

export function createRememberedPluginEntries<
  Entry extends RememberedPluginEntry,
>(name: string, schema: z.ZodType<Entry>): RememberedPluginEntries<Entry> {
  const cache = createLastKnownCache({
    prefix: `bb.remembered-plugin-entries.${name}`,
    version: "1",
    schema: z.array(schema),
  });
  const cacheKey = cache.key("all");
  const read = (): Entry[] => cache.read(cacheKey) ?? [];
  const write = (entries: readonly Entry[]): void => {
    cache.write(cacheKey, [...entries]);
  };
  return {
    read,
    write,
    useEntries(live) {
      const settled = usePluginFrontendsSettled();
      const bootComplete = usePluginFrontendBootComplete();
      const isPluginSettled = useIsPluginFrontendSettled();
      const remembered = useMemo(() => (settled ? [] : read()), [settled]);
      useEffect(() => {
        if (bootComplete) write(live);
      }, [bootComplete, live]);
      return useMemo(
        () => mergeRememberedPluginEntries(remembered, live, isPluginSettled),
        [isPluginSettled, live, remembered],
      );
    },
  };
}
