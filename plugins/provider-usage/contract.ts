import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";
import { usageSnapshotSchema } from "./usage-schema.js";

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
