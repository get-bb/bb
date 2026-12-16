import * as v from "valibot";
import { defineService, state, method } from "@get-bb/plugin";
import { workerExited, Hosts } from "@get-bb/plugin/hosts";
import { SettingsView } from "@get-bb/plugin/settings-view";
import { Background } from "@get-bb/plugin/background";
import { Cli } from "@get-bb/plugin/cli";
import { StorageKv } from "@get-bb/plugin/storage";
import {
  keepAwakeConfigurationSchema,
  hostConfigurationSchema,
} from "../../../plugins/keep-awake/preferences.js";

const support = { enabled: v.boolean(), supported: v.boolean() };
export const Awake = defineService(
  "keep-awake/machine",
  {
    inspect: state({
      output: v.strictObject({ ...support, requested: v.boolean() }),
    }),
    setEnabled: method({
      input: v.strictObject({ enabled: v.boolean() }),
      output: v.strictObject(support),
    }),
    exited: workerExited,
  },
  { on: "host" },
);

export const Configuration = defineService("keep-awake/configuration", {
  getConfiguration: state({ user: true, output: hostConfigurationSchema }),
  setConfiguration: method({
    user: true,
    input: keepAwakeConfigurationSchema,
    output: hostConfigurationSchema,
  }),
});
export const serverServices = {
  inject: [Hosts, StorageKv, Awake, Cli, Background],
  provides: [Configuration],
} as const;
export const hostServices = { provides: [Awake] } as const;
export const appServices = { inject: [SettingsView, Configuration] } as const;
