import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { defineService, local, remote } from "@get-bb/plugin-sdk/next";
import type { RetryDecisions } from "./service-contract.js";
import { z } from "zod";
import { retryAvailabilitySchema } from "./retry-contract.js";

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
export const decisions = defineService(
  "provider-retry:decisions",
  {
    getDecision: local<RetryDecisions["getDecision"]>(),
    read: remote({
      method: "decision.get",
      input: z.object({ threadId: z.string().min(1) }),
      output: retryDiagnosticSchema.nullable(),
    }),
  },
  {
    discoverable: true,
    description:
      "The last automatic retry decision for a thread, recorded after a scheduled retry is queued. A plugin that re-runs failed work waits for the decision on its failed request before re-running it.",
  },
);
export async function readRetryDiagnostic(
  bb: BbPluginApi,
  threadId: string,
): Promise<RetryDiagnostic | null> {
  return retryDiagnosticSchema
    .nullable()
    .parse((await bb.storage.kv.get(`decision:${threadId}`)) ?? null);
}
