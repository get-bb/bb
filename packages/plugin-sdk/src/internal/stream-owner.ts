import type { BbPluginApi, StandardSchemaV1 } from "@get-bb/plugin-sdk";
import { readTag } from "./read-tags.js";
export type Watch = (
  method: string,
  member: {
    input: StandardSchemaV1;
    keyed?: boolean;
    /** Read again once the watch runs, for a change that came before it. */
    initialRefresh?: () => boolean;
  },
  start: (
    read: { signal: AbortSignal; refresh: () => void } & (
      | { key: string }
      | { input: unknown }
    ),
  ) => void | (() => void),
) => void;
export function createWatch(
  rpc: BbPluginApi["rpc"],
  lifetime: AbortSignal,
): Watch {
  const pending = new Map<AbortSignal, string>();
  function flush() {
    const tags = new Set<string>();
    for (const [signal, tag] of pending) if (!signal.aborted) tags.add(tag);
    pending.clear();
    if (tags.size) rpc.experimental_invalidate([...tags]);
  }
  return (method, member, start) => {
    rpc.experimental_whileWatched(method, async (read, watch) => {
      const signal = AbortSignal.any([lifetime, watch]);
      if (signal.aborted) return;
      const keyed = "key" in read;
      if (keyed !== !!member.keyed) return;
      const raw = keyed ? { keys: [read.key] } : read.input;
      const tag = readTag(method, keyed ? read.key : read.input);
      const parsed = await member.input["~standard"].validate(raw);
      if (signal.aborted || parsed.issues) return;
      const refresh = () => {
        if (signal.aborted) return;
        if (!pending.size) queueMicrotask(flush);
        pending.set(signal, tag);
      };
      const cleanup = start(
        keyed
          ? { key: read.key, signal, refresh }
          : { input: parsed.value, signal, refresh },
      );
      if (member.initialRefresh?.() !== false) refresh();
      if (typeof cleanup !== "function") return;
      if (signal.aborted) cleanup();
      else signal.addEventListener("abort", cleanup, { once: true });
    });
  };
}
