import { defineService, hook, method } from "@get-bb/plugin";
import { z } from "zod";
import { usageSnapshotSchema } from "./usage-schema.js";
import {
  usageFetchInputSchema,
  usageListInputSchema,
  usageMeasurementSchema,
  usageResourceListSchema,
} from "./usage-source-schema.js";

export {
  usageMeasurementSchema,
  usagePlanSchema,
  usageWindowKindSchema,
  type UsageMeasurement,
  type UsageResourceList,
} from "./usage-source-schema.js";

export const UsageSources = defineService(
  "bb--provider-usage",
  {
    list: hook({
      input: usageListInputSchema,
      output: usageResourceListSchema,
      description:
        "Which accounts can your plugin report on? Answer from what you know already: do not contact a provider here. An id stays the same for one account. Give a label to show your accounts as a group of their own.",
    }),
    read: hook({
      input: usageFetchInputSchema,
      output: usageMeasurementSchema,
      description:
        "How much of one listed account is used? Without refresh, a recent answer will do. When an account is signed out or can't be read, say so in the status. Throw when the account is gone.",
    }),
  },
  {
    description: "Asks other plugins how much of each account is used.",
  },
);

const usageRequestSchema = z.strictObject({
  force: z.boolean(),
  machineIds: z.nullable(z.array(z.string().check(z.minLength(1)))),
  providerIds: z.array(z.string().check(z.minLength(1))),
  maxAgeMs: z.number().check(z.int(), z.nonnegative()),
});
export type UsageRequest = z.infer<typeof usageRequestSchema>;

export const UsageReports = defineService(
  "bb--provider-usage/usage",
  {
    getUsage: method({
      input: usageRequestSchema,
      output: usageSnapshotSchema,
      alias: "getUsage",
    }),
  },
  { formerly: { "bb--provider-usage:usage": { getUsage: "getUsage" } } },
);
