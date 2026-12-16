import { defineService, remote } from "@get-bb/plugin-sdk/next";
import {
  usageListInputSchema,
  usageFetchInputSchema,
  usageResourceListSchema,
  usageMeasurementSchema,
} from "./usage-source-data.js";
export * from "./usage-source-data.js";
export const usageListMethod = "provider-usage.v1.listResources";
export const usageFetchMethod = "provider-usage.v1.getResource";
export const usageSource = defineService("provider-usage.v1", {
  listResources: remote({
    input: usageListInputSchema,
    output: usageResourceListSchema,
  }),
  getResource: remote({
    input: usageFetchInputSchema,
    output: usageMeasurementSchema,
  }),
});
