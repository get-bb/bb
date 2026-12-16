import { z } from "zod";
import { hostSchema } from "@bb/domain";
import {
  systemMachineProviderSchema,
  createMachineRequestSchema,
  hostRemovalResponseSchema,
  hostRetryUpdateResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  MachineOptions,
  MachineProvisioning,
  MachinePower,
  MachineUpdates,
  MachineRemoval,
  MachineForceRemoval,
  type MachineChoice,
} from "@get-bb/plugin/machines";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const target = z.tuple([id]);
const choices: z.ZodType<MachineChoice[]> = systemMachineProviderSchema.array();
const launch = z.tuple([
  id,
  createMachineRequestSchema
    .omit({ machineProviderId: true, ownerThreadId: true })
    .extend({ ownerThreadId: id.nullish(), wait: z.boolean().optional() }),
]);
type Hosts = PluginBbSdk["hosts"];
export function builtinMachines(api: (caller: ServiceCaller) => Hosts) {
  const read = builtinRead(api);
  function action<R>(
    send: (sdk: Hosts, hostId: string) => Promise<R>,
    result: z.ZodType<R>,
  ) {
    return async (caller: ServiceCaller, ...args: unknown[]) => {
      const [hostId] = target.parse(args);
      return result.parse(await send(api(caller), hostId));
    };
  }
  return [
    builtinSource(describeService(MachineOptions), {
      providers: read(
        z.tuple([]),
        (sdk, _, signal) => sdk.experimental_listProviders({ signal }),
        choices,
      ),
    }),
    builtinSource(describeService(MachineProvisioning), {
      create: read(
        launch,
        (sdk, [machineProviderId, input], signal) =>
          sdk.experimental_create({ machineProviderId, ...input, signal }),
        hostSchema,
      ),
    }),
    builtinSource(describeService(MachinePower), {
      suspend: action(
        (sdk, hostId) => sdk.experimental_suspend({ hostId }),
        hostSchema,
      ),
      resume: action(
        (sdk, hostId) => sdk.experimental_resume({ hostId }),
        hostSchema,
      ),
      reconcile: action(
        (sdk, hostId) => sdk.experimental_reconcile({ hostId }),
        hostSchema,
      ),
    }),
    builtinSource(describeService(MachineUpdates), {
      retry: action(
        (sdk, hostId) => sdk.retryUpdate({ hostId }),
        hostRetryUpdateResponseSchema,
      ),
    }),
    builtinSource(describeService(MachineRemoval), {
      delete: action(
        (sdk, hostId) => sdk.delete({ hostId }),
        hostRemovalResponseSchema,
      ),
      retryCleanup: action(
        (sdk, hostId) => sdk.experimental_retryCleanup({ hostId }),
        hostRemovalResponseSchema,
      ),
    }),
    builtinSource(describeService(MachineForceRemoval), {
      forceRemove: action(
        (sdk, hostId) => sdk.delete({ hostId, force: true }),
        hostRemovalResponseSchema,
      ),
    }),
  ];
}
