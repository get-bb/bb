import { defineService, hook } from "@get-bb/plugin";
import * as v from "valibot";
import { retryAvailabilitySchema } from "../../../plugins/provider-retry/src/availability.js";

const id = v.pipe(v.string(), v.nonEmpty());
export const RetryRouting = defineService("provider-retry/routing", {
  availability: hook({
    input: v.object({ threadId: id, requestId: id }),
    output: retryAvailabilitySchema,
  }),
});
