import * as v from "valibot";
export const retryAvailabilitySchema = v.variant("kind", [
  v.object({ kind: v.literal("not-routed") }),
  v.object({ kind: v.literal("ready") }),
  v.object({
    kind: v.literal("blocked"),
    retryAt: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
  }),
  v.object({
    kind: v.literal("unavailable"),
    reason: v.picklist([
      "no-enabled-account",
      "authentication",
      "reset-unknown",
      "source-unavailable",
    ]),
  }),
]);
export type RetryAvailability = v.InferOutput<typeof retryAvailabilitySchema>;
