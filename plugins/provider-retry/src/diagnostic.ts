import * as v from "valibot";
import { retryAvailabilitySchema } from "./availability.js";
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
export async function readRetryDiagnostic(
  kv: { get(key: string): Promise<unknown> },
  threadId: string,
): Promise<RetryDiagnostic | null> {
  return v.parse(
    v.nullable(retryDiagnosticSchema),
    (await kv.get(`decision:${threadId}`)) ?? null,
  );
}
