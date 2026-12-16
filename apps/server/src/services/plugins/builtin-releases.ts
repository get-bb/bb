import { z } from "zod";
import {
  androidAppArtifactSchema,
  systemVersionResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  Releases,
  type VersionInfo,
  type MobileVersions,
} from "@get-bb/plugin/releases";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const request = z.tuple([
  z.strictObject({ force: z.boolean().optional() }).optional(),
]);
const empty = z.tuple([]);
const version: z.ZodType<VersionInfo> = systemVersionResponseSchema;
const mobile: z.ZodType<MobileVersions> = z.object({
  android: androidAppArtifactSchema
    .extend({ updatedAt: z.string().min(1) })
    .nullable(),
});
type Api = PluginBbSdk["system"];
export function builtinReleases(api: (caller: ServiceCaller) => Api) {
  const read = builtinRead(api);
  return builtinSource(describeService(Releases), {
    version: read(
      request,
      (sdk, [input], signal) => sdk.version({ ...input, signal }),
      version,
    ),
    mobileDownloads(caller, ...args) {
      empty.parse(args);
      return api(caller).mobileAppDownloads();
    },
    mobileReleases: read(empty, (sdk) => sdk.mobileAppReleases(), mobile),
  });
}
