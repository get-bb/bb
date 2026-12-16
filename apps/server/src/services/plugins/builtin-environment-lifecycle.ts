import { z } from "zod";
import { environmentSchema } from "@bb/domain";
import {
  operationResponseSchema,
  environmentArchiveThreadsResponseSchema,
  createEnvironmentRequestSchema,
  systemEnvironmentProviderSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  EnvironmentOptions,
  EnvironmentProvisioning,
  EnvironmentArchive,
  EnvironmentRemoval,
  type ProviderChoice,
} from "@get-bb/plugin/environments";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import {
  builtinRead,
  builtinSource,
  takeReadSignal,
} from "./builtin-service-sources.js";

const id = z.string().min(1);
const target = z.tuple([id]);
const cleanup = z.tuple([
  id,
  z.strictObject({ recover: z.boolean().optional() }).optional(),
]);
const options = z.tuple([
  z
    .strictObject({ projectId: id.optional(), hostId: id.optional() })
    .optional(),
]);
const choices: z.ZodType<ProviderChoice[]> =
  systemEnvironmentProviderSchema.array();
const provision = z.tuple([
  id,
  createEnvironmentRequestSchema
    .omit({ projectId: true, heldBy: true })
    .extend({ hold: z.enum(["user", "plugin"]), wait: z.boolean().optional() }),
]);
type Environments = PluginBbSdk["environments"];
export function builtinEnvironmentLifecycle(
  api: (caller: ServiceCaller) => Environments,
) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(EnvironmentOptions), {
      providers: read(
        options,
        (sdk, [input], signal) => sdk.listProviders({ ...input, signal }),
        choices,
      ),
    }),
    builtinSource(describeService(EnvironmentProvisioning), {
      async create(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [projectId, input] = provision.parse(args);
        const result = await api(caller).experimental_create({
          projectId,
          ...input,
          signal,
        });
        signal.throwIfAborted();
        return environmentSchema.parse(result);
      },
    }),
    builtinSource(describeService(EnvironmentArchive), {
      async archiveThreads(caller, ...args) {
        const [environmentId] = target.parse(args);
        return environmentArchiveThreadsResponseSchema.parse(
          await api(caller).archiveThreads({ environmentId }),
        );
      },
    }),
    builtinSource(describeService(EnvironmentRemoval), {
      async delete(caller, ...args) {
        const [environmentId] = target.parse(args);
        return operationResponseSchema.parse(
          await api(caller).delete({ environmentId }),
        );
      },
      async cleanup(caller, ...args) {
        const [environmentId, input] = cleanup.parse(args);
        return operationResponseSchema.parse(
          await api(caller).experimental_cleanup({ environmentId, ...input }),
        );
      },
    }),
  ];
}
