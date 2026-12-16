import { defineService, method, hook } from "@get-bb/plugin";
import { z } from "zod";
import {
  usageListInputSchema,
  usageFetchInputSchema,
  usageResourceListSchema,
  usageMeasurementSchema,
} from "../../../plugins/provider-usage/usage-source-data.js";

const id = z.string().min(1);
export const UsageSources = defineService("usage/sources", {
  inventory: hook({
    input: usageListInputSchema,
    output: usageResourceListSchema,
  }),
  measurement: hook({
    input: usageFetchInputSchema,
    output: usageMeasurementSchema,
  }),
  list: method({
    output: z.array(
      z.object({
        pluginId: id,
        status: z.enum(["ready", "incomplete", "duplicate"]),
      }),
    ),
  }),
  resources: method({ id, output: usageResourceListSchema }),
  get: method({
    id,
    input: usageFetchInputSchema,
    output: usageMeasurementSchema,
  }),
});
