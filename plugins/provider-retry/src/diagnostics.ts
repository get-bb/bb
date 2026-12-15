import type { PluginKvStorage } from "@get-bb/plugin-sdk";
import * as v from "valibot";
import { retryDiagnosticSchema, type RetryDiagnostic } from "../contract.js";

export async function readRetryDiagnostic(
  kv: PluginKvStorage,
  threadId: string,
): Promise<RetryDiagnostic | null> {
  return v.parse(
    v.nullable(retryDiagnosticSchema),
    (await kv.get(`decision:${threadId}`)) ?? null,
  );
}
