import { defineService, remote, state } from "@get-bb/plugin-sdk/next";
import { z } from "zod";
import { configurationSchema, hostConfigurationSchema } from "./schemas.js";
export type { ConfigurationView } from "./schemas.js";
export { configurationSchema } from "./schemas.js";

export const limits = defineLimits("concurrency-limit");
export function defineLimits(owner: string) {
  return defineService(
    `${owner}:limits`,
    {
      configuration: state({
        method: "getConfiguration",
        input: z.null(),
        output: hostConfigurationSchema,
      }),
      update: remote({
        method: "setConfiguration",
        input: configurationSchema,
        output: hostConfigurationSchema,
      }),
    },
    {
      events: { changed: z.object({}).strict() },
      channels: { changed: "configuration-changed" },
    },
  );
}
