import { defineService, hook, method } from "@get-bb/plugin";
import { z } from "zod";

const id = z.string().min(1);

export const retryAvailabilitySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not-routed") }),
  z.object({ kind: z.literal("ready") }),
  z.object({
    kind: z.literal("blocked"),
    retryAt: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("unavailable"),
    reason: z.enum([
      "no-enabled-account",
      "authentication",
      "reset-unknown",
      "source-unavailable",
    ]),
  }),
]);
export type RetryAvailability = z.infer<typeof retryAvailabilitySchema>;

export const retryDiagnosticSchema = z.object({
  requestId: z.string(),
  observedAt: z.number(),
  availability: retryAvailabilitySchema,
  decision: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("decline"), reason: z.string() }),
    z.object({
      kind: z.literal("retry"),
      reason: z.string(),
      sendAt: z.number(),
    }),
  ]),
});
export type RetryDiagnostic = z.infer<typeof retryDiagnosticSchema>;

export const ProviderRetry = defineService(
  "provider-retry",
  {
    decision: method({
      id,
      output: retryDiagnosticSchema.nullable(),
      description:
        "The last automatic retry decision for a thread, recorded after a scheduled retry is queued. A plugin that re-runs failed work waits for the decision on its failed request before re-running it.",
      alias: { method: "decision.get", id: "threadId", discoverable: true },
    }),
    availability: hook({
      description:
        'A plugin that routes requests to several accounts says when another attempt can run. The first answer other than "not-routed" counts.',
      input: z.object({ threadId: id, requestId: id }),
      output: retryAvailabilitySchema,
    }),
  },
  {
    description:
      "Automatic retries of failed turns, and what was decided for each one.",
    version: "1.1",
    formerly: {
      "provider-retry:decisions": {
        getDecision: "decision",
        read: "decision.get",
      },
    },
  },
);
