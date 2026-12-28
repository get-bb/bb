import type { StorageApi } from "@get-bb/plugin";
import { retryDiagnosticSchema, type RetryDiagnostic } from "../contract.js";

export async function readRetryDiagnostic(
  kv: StorageApi["kv"],
  threadId: string,
): Promise<RetryDiagnostic | null> {
  return retryDiagnosticSchema
    .nullable()
    .parse((await kv.get(`decision:${threadId}`)) ?? null);
}
