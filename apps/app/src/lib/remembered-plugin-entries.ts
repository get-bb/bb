import { useEffect, useMemo } from "react";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import { usePluginFrontendBootComplete } from "@/lib/plugin-frontend-boot-state";
import { useIsPluginFrontendBooted } from "@/lib/plugin-slots";

export interface RememberedPluginEntry {
  pluginId: string;
  key: string;
}

export interface MergedPluginEntries<Entry extends RememberedPluginEntry> {
  entries: readonly Entry[];
  pendingKeys: ReadonlySet<string>;
}

const NO_PENDING_KEYS: ReadonlySet<string> = new Set();

export function mergeRememberedPluginEntries<
  Entry extends RememberedPluginEntry,
>(
  remembered: readonly Entry[],
  live: readonly Entry[],
  isPluginSettled: (pluginId: string) => boolean,
): MergedPluginEntries<Entry> {
  if (remembered.length === 0) {
    return { entries: live, pendingKeys: NO_PENDING_KEYS };
  }
  const liveByKey = new Map(live.map((entry) => [entry.key, entry]));
  const pendingKeys = new Set<string>();
  const entries = remembered.flatMap((entry): Entry[] => {
    const liveEntry = liveByKey.get(entry.key);
    if (liveEntry !== undefined) return [liveEntry];
    if (isPluginSettled(entry.pluginId)) return [];
    pendingKeys.add(entry.key);
    return [entry];
  });
  const rememberedKeys = new Set(remembered.map((entry) => entry.key));
  for (const entry of live) {
    if (!rememberedKeys.has(entry.key)) entries.push(entry);
  }
  return { entries, pendingKeys };
}

export interface RememberedPluginEntries<Entry extends RememberedPluginEntry> {
  read(): Entry[];
  write(entries: readonly Entry[]): void;
  useEntries(live: readonly Entry[]): MergedPluginEntries<Entry>;
}

export function createRememberedPluginEntries<
  Entry extends RememberedPluginEntry,
>(name: string, schema: z.ZodType<Entry>): RememberedPluginEntries<Entry> {
  const listSchema = z.array(schema);
  const cache = createLastKnownCache({
    prefix: `bb.remembered-plugin-entries.${name}`,
    version: "1",
    schema: listSchema,
  });
  const cacheKey = cache.key("all");
  const read = (): Entry[] => cache.read(cacheKey) ?? [];
  const write = (entries: readonly Entry[]): void => {
    const stored = cache.read(cacheKey);
    if (
      stored !== null &&
      JSON.stringify(stored) === JSON.stringify(listSchema.parse(entries))
    ) {
      return;
    }
    cache.write(cacheKey, [...entries]);
  };
  return {
    read,
    write,
    useEntries(live) {
      const bootComplete = usePluginFrontendBootComplete();
      const isPluginBooted = useIsPluginFrontendBooted();
      const remembered = useMemo(
        () => (bootComplete ? [] : read()),
        [bootComplete],
      );
      const merged = useMemo(
        () => mergeRememberedPluginEntries(remembered, live, isPluginBooted),
        [isPluginBooted, live, remembered],
      );
      useEffect(() => {
        write(
          bootComplete
            ? merged.entries
            : mergeRememberedPluginEntries(read(), merged.entries, () => false)
                .entries,
        );
      }, [bootComplete, merged]);
      return merged;
    },
  };
}
