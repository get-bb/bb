import { defineService, method, event, state } from "@get-bb/plugin";
import { SettingsView } from "@get-bb/plugin/settings-view";
import { Threads } from "@get-bb/plugin/threads";
import { Hosts } from "@get-bb/plugin/hosts";
import { StorageKv } from "@get-bb/plugin/storage";
import { Background } from "@get-bb/plugin/background";
import { Cli } from "@get-bb/plugin/cli";
import { z } from "zod";
import {
  configurationSchema,
  hostConfigurationSchema,
} from "../../../plugins/concurrency-limit/schemas.js";
import { concurrencyLimitHostContract } from "../../../plugins/concurrency-limit/contract.js";

export const Capacity = defineService(
  "concurrency-limit/capacity",
  {
    getCapacity: state({
      output: concurrencyLimitHostContract.getCapacity.output,
    }),
  },
  { on: "host" },
);

export const Limits = defineService("concurrency-limit/limits", {
  configuration: state({ user: true, output: hostConfigurationSchema }),
  update: method({
    user: true,
    input: configurationSchema,
    output: hostConfigurationSchema,
  }),
  changed: event(z.object({}).strict()),
});
export const serverServices = {
  inject: [Threads, Hosts, Capacity, StorageKv, Cli, Background],
  provides: [Limits],
} as const;
export const hostServices = { provides: [Capacity] } as const;
export const appServices = { inject: [SettingsView, Limits] } as const;
