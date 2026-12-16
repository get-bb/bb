import { defineService } from "@get-bb/plugin-sdk/next";
import { configurationMethods } from "./configuration-methods.js";
export const configurationOwner = "keep-awake";
export const keepAwake = defineService(
  `${configurationOwner}:configuration`,
  configurationMethods,
);
