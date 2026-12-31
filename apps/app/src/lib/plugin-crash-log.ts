import { z } from "zod";
import { withLocalStorage } from "@/lib/browser-storage";

export const PLUGIN_CRASH_LOG_STORAGE_KEY = "bb.plugin-crashes";
const MAX_CRASHES = 20;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const pluginCrashSchema = z.object({
  at: z.number(),
  pluginId: z.string(),
  slotKind: z.string(),
  slotId: z.string(),
  name: z.string(),
  message: z.string(),
  stack: z.string().nullable(),
  componentStack: z.string().nullable(),
});

export type PluginCrash = z.infer<typeof pluginCrashSchema>;

const listeners = new Set<() => void>();
let snapshot: readonly PluginCrash[] | null = null;

function readStoredCrashes(): readonly PluginCrash[] {
  return withLocalStorage((storage) => {
    const stored = storage.getItem(PLUGIN_CRASH_LOG_STORAGE_KEY);
    if (stored === null) return [];
    const parsed = z.array(pluginCrashSchema).safeParse(JSON.parse(stored));
    return parsed.success
      ? parsed.data.filter((crash) => crash.at > Date.now() - MAX_AGE_MS)
      : [];
  }, []);
}

export function removeSensitiveText(text: string): string {
  return text
    .replace(/(\w+:\/\/)[^\s/@]+@/gu, "$1")
    .replace(
      /(https?:\/\/[^\s?#)]+)\?([^\s#):]*)/gu,
      (_match, url: string, query: string) => {
        const hash = /(?:^|&)(h=[\w-]+)/u.exec(query)?.[1];
        return hash === undefined ? url : `${url}?${hash}`;
      },
    )
    .replace(/\bbearer\s+\S+/giu, "Bearer [removed]")
    .replace(
      /((?:token|secret|password|passwd|api[-_]?key|authorization|cookie)["']?\s*[:=]\s*)(?!Bearer)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/giu,
      "$1[removed]",
    )
    .replace(
      /\b(?:sk-|gh[opsur]_|github_pat_|xox[a-z]-|eyJ)[\w.-]{8,}/gu,
      "[removed]",
    )
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/gu, "[removed]")
    .replace(
      /((?:\/home|\/Users|[A-Za-z]:\\Users)[\\/])[^\\/\s:]+/gu,
      "$1[user]",
    );
}

export function recordPluginCrash(crash: PluginCrash): void {
  const others = readStoredCrashes().filter(
    (other) =>
      other.pluginId !== crash.pluginId ||
      other.slotKind !== crash.slotKind ||
      other.slotId !== crash.slotId ||
      other.message !== crash.message,
  );
  const crashes = [crash, ...others].slice(0, MAX_CRASHES);
  snapshot = crashes;
  withLocalStorage(
    (storage) =>
      storage.setItem(PLUGIN_CRASH_LOG_STORAGE_KEY, JSON.stringify(crashes)),
    undefined,
  );
  for (const listener of listeners) listener();
}

export function getPluginCrashes(): readonly PluginCrash[] {
  snapshot ??= readStoredCrashes();
  return snapshot;
}

export function subscribePluginCrashes(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== PLUGIN_CRASH_LOG_STORAGE_KEY && event.key !== null)
      return;
    snapshot = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function formatPluginCrash(crash: PluginCrash): string {
  return [
    `Plugin: ${crash.pluginId}`,
    `Slot: ${crash.slotKind}/${crash.slotId}`,
    `Time: ${new Date(crash.at).toISOString()}`,
    `${crash.name}: ${crash.message}`,
    ...(crash.stack === null ? [] : ["", "Stack:", crash.stack]),
    ...(crash.componentStack === null
      ? []
      : ["", "Components:", crash.componentStack.trim()]),
  ].join("\n");
}

export function forgetLoadedPluginCrashesForTest(): void {
  snapshot = null;
}
