import { defineService, event, method } from "@get-bb/plugin";
import { z } from "zod";
import { usageSnapshotSchema } from "./usage-schema.js";

const usageRequestSchema = z.strictObject({
  force: z.boolean(),
  machineIds: z.nullable(z.array(z.string().check(z.minLength(1)))),
  providerIds: z.array(z.string().check(z.minLength(1))),
  maxAgeMs: z.number().check(z.int(), z.nonnegative()),
});
export type UsageRequest = z.infer<typeof usageRequestSchema>;
export type { UsageSnapshot } from "./usage-schema.js";

export const UsageReports = defineService(
  "bb--provider-usage/usage",
  {
    getUsage: method({
      input: usageRequestSchema,
      output: usageSnapshotSchema,
      alias: "getUsage",
    }),
    renameAccount: method({
      input: z.strictObject({
        id: z.string().check(z.minLength(1)),
        name: z
          .string()
          .check(
            z.trim(),
            z.minLength(1, "Enter a name."),
            z.maxLength(80, "Use 80 characters or fewer."),
          ),
      }),
      output: z.strictObject({ name: z.string() }),
      alias: "renameAccount",
    }),
    accountRenamed: event(z.object({})),
  },
  {
    version: "1.1",
    formerly: { "bb--provider-usage:usage": { getUsage: "getUsage" } },
  },
);
