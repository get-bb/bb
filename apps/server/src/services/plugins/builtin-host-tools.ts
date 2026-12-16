import { z } from "zod";
import { providerCliStatusResponseSchema } from "@bb/host-daemon-contract";
import {
  hostProviderCliInstallRequestSchema,
  hostProviderCliInstallEventSchema,
  hostProviderCliInstallJobSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ProviderTools,
  ToolJobs,
  ToolInstaller,
  type ToolJob,
  type ToolInfo,
  type ToolEvent,
} from "@get-bb/plugin/host-tools";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const catalog: z.ZodType<Record<string, ToolInfo>> =
  providerCliStatusResponseSchema;
const events: z.ZodType<ToolEvent[]> =
  hostProviderCliInstallEventSchema.array();
const job: z.ZodType<ToolJob> = hostProviderCliInstallJobSchema;
const request = z.tuple([id, hostProviderCliInstallRequestSchema.strict()]);
const options = z.tuple([
  id,
  z.strictObject({ refresh: z.boolean().optional() }).optional(),
]);
const notify = z.custom<(job: ToolJob) => void>(
  (value) => typeof value === "function",
);
const wait = z.tuple([
  id,
  id,
  z.strictObject({ onJob: notify.optional() }).optional(),
]);
type Hosts = PluginBbSdk["hosts"];
export function builtinHostTools(api: (caller: ServiceCaller) => Hosts) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ProviderTools), {
      status: read(
        options,
        (sdk, [hostId, input], signal) =>
          sdk.providerCliStatus({ hostId, ...input, signal }),
        catalog,
      ),
    }),
    builtinSource(describeService(ToolJobs), {
      list: read(
        z.tuple([id]),
        (sdk, [hostId], signal) =>
          sdk.experimental_providerCliInstallJobs.list({ hostId, signal }),
        job.array(),
      ),
      get: read(
        z.tuple([id, id]),
        (sdk, [hostId, jobId], signal) =>
          sdk.experimental_providerCliInstallJobs.get({
            hostId,
            jobId,
            signal,
          }),
        job,
      ),
      wait: read(
        wait,
        (sdk, [hostId, jobId, input], signal) =>
          sdk.experimental_providerCliInstallJobs.wait({
            hostId,
            jobId,
            signal,
            onJob: (current) => input?.onJob?.(job.parse(current)),
          }),
        job,
      ),
    }),
    builtinSource(describeService(ToolInstaller), {
      start: read(
        request,
        (sdk, [hostId, input], signal) =>
          sdk.experimental_startProviderCliInstall({
            hostId,
            ...input,
            signal,
          }),
        job,
      ),
      install: read(
        request,
        (sdk, [hostId, input], signal) =>
          sdk.installProviderCli({ hostId, ...input, signal }),
        events,
      ),
    }),
  ];
}
