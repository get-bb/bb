import { defineService, method } from "@get-bb/plugin";
import * as v from "valibot";

const id = v.pipe(v.string(), v.nonEmpty());
export const RetryDecisions = defineService("provider-retry/decisions", {
  get: method({
    id,
    output: v.nullable(
      v.object({
        requestId: id,
        decision: v.object({
          kind: v.picklist(["retry", "decline"]),
          reason: v.string(),
        }),
      }),
    ),
  }),
});
