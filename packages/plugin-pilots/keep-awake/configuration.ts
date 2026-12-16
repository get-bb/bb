import { defineService } from "@get-bb/plugin-sdk/next";
import { configurationMethods } from "../../../plugins/keep-awake/configuration-methods.js";
export const configurationOwner = "keep-awake-pilot";
export const keepAwake = defineService(
  `${configurationOwner}:configuration`,
  configurationMethods,
);
