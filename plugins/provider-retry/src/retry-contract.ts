import { defineRpcContract } from "@get-bb/plugin-sdk";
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
export const retryAvailabilityMethod = "provider-retry.v1.availability";
export const retryAvailabilityContract = defineRpcContract({
  [retryAvailabilityMethod]: {
    input: v.object({
      threadId: v.pipe(v.string(), v.minLength(1)),
      requestId: v.pipe(v.string(), v.minLength(1)),
    }),
    output: retryAvailabilitySchema,
    experimental_description:
      "Availability for a failed request routed through this source. Ready means another attempt can run; blocked gives the earliest known usable account in epoch milliseconds. Unavailable overrides provider-local quota snapshots. Not-routed leaves provider retry policy unchanged.",
  },
});
