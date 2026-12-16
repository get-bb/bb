import { z } from "zod";
import { environmentSchema, hostSchema, hostTypeSchema } from "@bb/domain";
import {
  listEnvironmentsQuerySchema,
  threadWithIncludesResponseSchema,
  threadIncludeOptionSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  EnvironmentDirectory,
  HostDirectory,
  ThreadLocation,
  type MachineInfo,
  type MachineDetail,
  type EnvironmentInfo,
  type LocatedThread,
} from "@get-bb/plugin/locations";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";
const id = z.string().min(1);
const machines = z
  .strictObject({
    includeCreating: z.boolean().optional(),
    type: hostTypeSchema.optional(),
    ownerThreadId: id.optional(),
  })
  .optional();
const removed = z
  .strictObject({ includeRemoved: z.boolean().optional() })
  .optional();
const filters = listEnvironmentsQuerySchema.strict().extend({
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative().optional(),
});
const include = z.array(threadIncludeOptionSchema).min(1);
const machine: z.ZodType<MachineInfo> = hostSchema;
const detail: z.ZodType<MachineDetail> = hostSchema.extend({
  connectMachineId: z.string().nullable(),
  threadStorageRootPath: z.string().nullable(),
});
const environment: z.ZodType<EnvironmentInfo> = environmentSchema;
const thread: z.ZodType<LocatedThread> = threadWithIncludesResponseSchema;
type Operations = Pick<PluginBbSdk, "hosts" | "environments" | "threads">;
export function builtinLocations(api: (caller: ServiceCaller) => Operations) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(HostDirectory), {
      list: read(
        z.tuple([machines]),
        (sdk, [input], signal) => sdk.hosts.list({ ...input, signal }),
        machine.array(),
      ),
      get: read(
        z.tuple([id, removed]),
        (sdk, [hostId, input], signal) =>
          sdk.hosts.get({ hostId, ...input, signal }),
        detail,
      ),
    }),
    builtinSource(describeService(EnvironmentDirectory), {
      list: read(
        z.tuple([filters]),
        (sdk, [input], signal) => sdk.environments.list({ ...input, signal }),
        environment.array(),
      ),
      get: read(
        z.tuple([id]),
        (sdk, [environmentId], signal) =>
          sdk.environments.get({ environmentId, signal }),
        environment,
      ),
    }),
    builtinSource(describeService(ThreadLocation), {
      get: read(
        z.tuple([id, include]),
        (sdk, [threadId, include], signal) =>
          sdk.threads.get({ threadId, include: include.join(","), signal }),
        thread,
      ),
    }),
  ];
}
