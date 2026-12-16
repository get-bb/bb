import * as v from "valibot";
import { defineService, local, remote } from "@get-bb/plugin-sdk/next";
import type { RetryDecisions } from "./service-contract.js";
import { retryDiagnosticSchema } from "./diagnostic.js";

export function defineDecisions(owner: string) {
  return defineService(
    `${owner}:decisions`,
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
}
