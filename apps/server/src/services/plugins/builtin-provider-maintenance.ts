import { z } from "zod";
import { providerUsageWindowSchema } from "@bb/host-daemon-contract";
import { systemProviderStateSchema } from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ProviderReadiness,
  ProviderUsage,
  type Readiness,
  type Usage,
} from "@get-bb/plugin/providers";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const route = z.union([
  z.strictObject({ hostId: id.optional() }),
  z.strictObject({ environmentId: id }),
]);
const states = z.tuple([id.optional(), route.optional()]);
const limit = z.tuple([
  id.optional(),
  z
    .strictObject({ hostId: id.optional(), refresh: z.boolean().optional() })
    .optional(),
]);
const info = systemProviderStateSchema
  .pick({
    providerId: true,
    displayName: true,
    status: true,
    statusMessage: true,
    installedVersion: true,
    minimumSupportedVersion: true,
    canInstall: true,
    canUpdate: true,
  })
  .strip();
const readiness: z.ZodType<{ providers: Readiness[] }> = z.object({
  providers: info.array(),
});
const windows = providerUsageWindowSchema
  .pick({ label: true, usedPercent: true, resetsAt: true, cost: true })
  .strip();
const quotas: z.ZodType<Record<string, Usage>> = z.record(
  id,
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), windows: windows.array() }),
    z.object({
      status: z.enum(["not_installed", "unauthenticated", "expired", "error"]),
    }),
  ]),
);
type Api = PluginBbSdk["system"];
export function builtinProviderMaintenance(
  api: (caller: ServiceCaller) => Api,
) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ProviderReadiness), {
      states: read(
        states,
        (sdk, [providerId, input], signal) =>
          sdk.providerStates({ providerId, ...input, signal }),
        readiness,
      ),
    }),
    builtinSource(describeService(ProviderUsage), {
      limits: read(
        limit,
        (sdk, [providerId, input], signal) =>
          sdk.usageLimits({ providerId, ...input, signal }),
        quotas,
      ),
    }),
  ];
}
