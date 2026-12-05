import type { Models } from "@earendil-works/pi-ai/models";
import type { CompactionSettings } from "@earendil-works/pi-durable";

/**
 * Where a thread on a model with a 1M window is compacted while it works, as Claude Code does
 * since 2.1.334: once a request would carry 400,000 tokens, instead of near the whole window.
 * Every request of a thread carries all of it, so a thread let grow to 950,000 tokens pays for
 * each one of them again on every call it makes.
 */
export const COMPACT_AT_TOKENS = 400_000;
/** The smallest window that is compacted at `COMPACT_AT_TOKENS` rather than near its end. */
export const LARGE_WINDOW = 1_000_000;

/**
 * The `reserveTokens` pi-durable is given for a model, where its window is large: pi-durable
 * compacts, waiting for it, once a request would come above `contextWindow - reserveTokens`, and
 * starts doing so in the background `backgroundTokens` (32,768) before that. Undefined for any
 * other model, which keeps pi-durable's own threshold, near its window.
 */
export function reserveFor(contextWindow: number): number | undefined {
  return contextWindow >= LARGE_WINDOW
    ? contextWindow - COMPACT_AT_TOKENS
    : undefined;
}

/**
 * pi-durable's per-model compaction overrides for the models a thread can run on. pi-durable
 * looks a model up in them by `provider/modelId` when it prepares a request; the models come from
 * the deployment and from whoever is signed in, and change while the harness is open, so the
 * entry is worked out from the model's window when it is looked up instead of listed beforehand.
 */
export function largeWindowOverrides(
  models: () => Models,
): NonNullable<CompactionSettings["modelOverrides"]> {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== "string") return undefined;
        const slash = key.indexOf("/");
        if (slash <= 0) return undefined;
        const model = models().getModel(
          key.slice(0, slash),
          key.slice(slash + 1),
        );
        const reserveTokens =
          model === undefined ? undefined : reserveFor(model.contextWindow);
        return reserveTokens === undefined ? undefined : { reserveTokens };
      },
    },
  );
}
