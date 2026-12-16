import type { StorageApi } from "@get-bb/plugin";
import * as v from "valibot";
import { retryDiagnosticSchema, type RetryDiagnostic } from "../contract.js";

export async function readRetryDiagnostic(
  kv: StorageApi["kv"],
  threadId: string,
): Promise<RetryDiagnostic | null> {
  return v.parse(
    v.nullable(retryDiagnosticSchema),
    (await kv.get(`decision:${threadId}`)) ?? null,
  );
}
