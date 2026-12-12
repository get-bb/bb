import type { BbPluginApi, StandardSchemaV1 } from "@get-bb/plugin-sdk";
export type Watch = (
  method: string,
  member: { input: StandardSchemaV1; keyed?: boolean },
  start: (
    read: { signal: AbortSignal } & ({ key: string } | { input: unknown }),
  ) => void | (() => void),
) => void;
export function createWatch(
  rpc: BbPluginApi["rpc"],
  lifetime: AbortSignal,
): Watch {
  return (method, member, start) => {
    rpc.experimental_whileWatched(method, async (read, watch) => {
      const signal = AbortSignal.any([lifetime, watch]);
      if (signal.aborted) return;
      const keyed = "key" in read;
      if (keyed !== !!member.keyed) return;
      const parsed = await member.input["~standard"].validate(
        keyed ? { keys: [read.key] } : read.input,
      );
      if (signal.aborted || parsed.issues) return;
      const cleanup = start(
        keyed ? { key: read.key, signal } : { input: parsed.value, signal },
      );
      if (typeof cleanup !== "function") return;
      if (signal.aborted) cleanup();
      else signal.addEventListener("abort", cleanup, { once: true });
    });
  };
}
