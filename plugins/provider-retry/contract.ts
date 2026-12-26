import { defineService, hook, method } from "@get-bb/plugin";
import * as v from "valibot";

const id = v.pipe(v.string(), v.minLength(1));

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

export const retryDiagnosticSchema = v.object({
  requestId: v.string(),
  observedAt: v.number(),
  availability: retryAvailabilitySchema,
  decision: v.variant("kind", [
    v.object({ kind: v.literal("decline"), reason: v.string() }),
    v.object({
      kind: v.literal("retry"),
      reason: v.string(),
      sendAt: v.number(),
    }),
  ]),
});
export type RetryDiagnostic = v.InferOutput<typeof retryDiagnosticSchema>;

export const ProviderRetry = defineService(
  "provider-retry",
  {
    decision: method({
      id,
      output: v.nullable(retryDiagnosticSchema),
      description:
        "The last automatic retry decision for a thread, recorded after a scheduled retry is queued. A plugin that re-runs failed work waits for the decision on its failed request before re-running it.",
      alias: { method: "decision.get", id: "threadId", discoverable: true },
    }),
    availability: hook({
      description:
        'A plugin that routes requests to several accounts says when another attempt can run. The first answer other than "not-routed" counts.',
      input: v.object({ threadId: id, requestId: id }),
      output: retryAvailabilitySchema,
    }),
  },
  {
    description:
      "Automatic retries of failed turns, and what was decided for each one.",
    formerly: {
      "provider-retry:decisions": {
        getDecision: "decision",
        read: "decision.get",
      },
    },
  },
);
