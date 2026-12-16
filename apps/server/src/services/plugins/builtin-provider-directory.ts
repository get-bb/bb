import { z } from "zod";
import {
  systemProviderInfoSchema,
  systemExecutionOptionsResponseSchema,
  systemProviderCatalogEntrySchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ProviderDirectory,
  ProviderPicker,
  type ProviderInfo,
  type PickerOptions,
  type ProviderListing,
} from "@get-bb/plugin/providers";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const usage = z.literal("usage").optional();
const filter = z.union([
  z.strictObject({ hostId: id, capability: usage }),
  z.strictObject({ hostId: z.undefined().optional(), capability: usage }),
  z.strictObject({ environmentId: id, capability: usage }),
]);
const common = {
  selectedModel: id.optional(),
  preferCached: z.boolean().optional(),
};
const input = z.union([
  z.strictObject({ hostId: id, projectId: id.optional(), ...common }),
  z.strictObject({
    hostId: z.undefined().optional(),
    projectId: id.optional(),
    ...common,
  }),
  z.strictObject({ environmentId: id, ...common }),
]);

const providers: z.ZodType<ProviderInfo[]> = systemProviderInfoSchema.array();
const catalog: z.ZodType<ProviderListing[]> =
  systemProviderCatalogEntrySchema.array();
const picker: z.ZodType<PickerOptions> = systemExecutionOptionsResponseSchema;
type Providers = PluginBbSdk["providers"];
export function builtinProviderDirectory(
  api: (caller: ServiceCaller) => Providers,
) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ProviderDirectory), {
      list: read(
        z.tuple([filter.optional()]),
        (sdk, [input], signal) => sdk.list({ ...input, signal }),
        providers,
      ),
      catalog: read(z.tuple([]), (sdk) => sdk.catalog(), catalog),
    }),
    builtinSource(describeService(ProviderPicker), {
      models: read(
        z.tuple([id.optional(), input.optional()]),
        (sdk, [providerId, input], signal) =>
          sdk.models({ providerId, ...input, signal }),
        picker,
      ),
    }),
  ];
}
