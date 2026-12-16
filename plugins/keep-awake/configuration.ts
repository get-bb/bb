import { defineService } from "@get-bb/plugin-sdk/next";
import { configurationMethods } from "./configuration-methods.js";
export const keepAwake = defineService(
  "keep-awake:configuration",
  configurationMethods,
);
