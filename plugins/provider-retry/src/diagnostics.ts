import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { defineService, local, remote } from "@get-bb/plugin-sdk/next";
import type { RetryDecisions } from "./service-contract.js";
import * as v from "valibot";
import { retryAvailabilitySchema } from "./retry-contract.js";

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
export const decisions = defineService(
  "provider-retry:decisions",
  {
    getDecision: local<RetryDecisions["getDecision"]>(),
    read: remote({
      method: "decision.get",
      input: v.object({ threadId: v.pipe(v.string(), v.minLength(1)) }),
      output: v.nullable(retryDiagnosticSchema),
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
  return v.parse(
    v.nullable(retryDiagnosticSchema),
    (await bb.storage.kv.get(`decision:${threadId}`)) ?? null,
  );
}
