import { remote, state } from "@get-bb/plugin-sdk/next";
import * as v from "valibot";

import {
  keepAwakeConfigurationSchema,
  hostConfigurationSchema,
} from "./preferences.js";

export const configurationMethods = {
  getConfiguration: state({
    method: "getConfiguration",
    input: v.null(),
    output: hostConfigurationSchema,
  }),
  setConfiguration: remote({
    method: "setConfiguration",
    input: keepAwakeConfigurationSchema,
    output: hostConfigurationSchema,
  }),
};
