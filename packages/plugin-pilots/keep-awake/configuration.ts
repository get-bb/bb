import { defineService } from "@get-bb/plugin-sdk/next";
import { configurationMethods } from "../../../plugins/keep-awake/configuration-methods.js";
export const keepAwake = defineService(
  "keep-awake-pilot:configuration",
  configurationMethods,
);
