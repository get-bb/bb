import { defineRpcContract } from "@get-bb/plugin-sdk";
import * as v from "valibot";

import { retryAvailabilitySchema } from "./availability.js";
export {
  retryAvailabilitySchema,
  type RetryAvailability,
} from "./availability.js";
export const retryAvailabilityMethod = "provider-retry.v1.availability";
export const retryAvailabilityContract = defineRpcContract({
  [retryAvailabilityMethod]: {
    input: v.object({
      threadId: v.pipe(v.string(), v.minLength(1)),
      requestId: v.pipe(v.string(), v.minLength(1)),
    }),
    output: retryAvailabilitySchema,
    experimental_description:
      "Availability for a failed request routed through this source. Ready means another attempt can run; blocked gives the earliest known usable account in epoch milliseconds. Unavailable overrides provider-local quota snapshots. Not-routed leaves provider retry policy unchanged.",
  },
});
