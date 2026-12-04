import type { Models } from "@earendil-works/pi-ai/models";
import type { CompactionSettings } from "@earendil-works/pi-durable";

export const COMPACT_AT_TOKENS = 400_000;
export const LARGE_WINDOW = 1_000_000;

export function reserveFor(contextWindow: number): number | undefined {
  return contextWindow >= LARGE_WINDOW
    ? contextWindow - COMPACT_AT_TOKENS
    : undefined;
}

export function largeWindowOverrides(
  models: () => Models,
): NonNullable<CompactionSettings["modelOverrides"]> {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== "string") {
          return undefined;
        }
        const slash = key.indexOf("/");
        if (slash <= 0) {
          return undefined;
        }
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
