import { defineService, method } from "@get-bb/plugin";
import { ProviderRetry } from "bb-plugin-provider-retry/contract";

const { availability } = ProviderRetry.members;
export const retryAvailabilityMethod = "provider-retry.v1.availability";
export const PoolRetry = defineService(
  "account-pool/retry",
  {
    availability: method({
      input: availability.input,
      output: availability.output,
      description:
        "Availability for a failed request routed through this source. Ready means another attempt can run; blocked gives the earliest known usable account in epoch milliseconds. Unavailable overrides provider-local quota snapshots. Not-routed leaves provider retry policy unchanged.",
      alias: { method: retryAvailabilityMethod, discoverable: true },
    }),
  },
  { description: "Account Pooler retry availability for routed failed turns." },
);
