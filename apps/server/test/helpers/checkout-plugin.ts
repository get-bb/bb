import type { ServerPlugin } from "@get-bb/plugin/server";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const serverModuleSchema = z.object({
  default: z.custom<ServerPlugin>(
    (value) => typeof value === "object" && value !== null && "apply" in value,
  ),
});

export async function loadServerPlugin(directory: string) {
  const { default: plugin } = serverModuleSchema.parse(
    await import(
      new URL(`../../../../plugins/${directory}/server.ts`, import.meta.url)
        .href
    ),
  );
  return async (bb: BbPluginApi) => {
    await startPlugin(plugin, { bb });
  };
}

export const loadCheckoutPlugin = () =>
  loadServerPlugin("environment-project-checkout");
