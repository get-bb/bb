import type {
  MachineCreation,
  MachineExecutor,
  MachineProvider,
} from "@get-bb/plugin/machine-providers";
import type { Schema } from "@get-bb/plugin";
import type { PluginMachines } from "@get-bb/plugin-sdk";
import type { ServiceCaller, ServiceMethods } from "@bb/plugin-runtime";
import {
  lifecycleOperation,
  guardProviderCall,
  providerInputs,
} from "./service-operations.js";

type Launch = Pick<MachineCreation, "key" | "report" | "signal"> & {
  pluginId: string;
  api: Pick<PluginMachines, "bootstrap">;
};
function checkpoint(
  context: Pick<MachineCreation, "checkpoint">,
  signal: AbortSignal,
) {
  return { checkpoint: guardProviderCall(signal, context.checkpoint) };
}

export function builtinMachineProviders(
  draft: (caller: ServiceCaller) => PluginMachines,
) {
  const launches = new WeakMap<MachineCreation, Launch>();
  const registration: ServiceMethods = {
    register(caller, ...args) {
      const api = draft(caller);
      if ("userId" in caller) throw Error("Expected a plugin caller");
      const { signal, pluginId } = caller;
      const [value] = args;
      if (
        args.length !== 1 ||
        !value ||
        typeof value !== "object" ||
        Array.isArray(value)
      )
        throw Error("Expected one machine provider");
      const provider = { ...value } as MachineProvider<Schema | undefined>;
      const { create, remove, reconcileCleanup, suspend, resume } = provider;
      if (
        typeof create !== "function" ||
        typeof remove !== "function" ||
        typeof reconcileCleanup !== "function"
      )
        throw Error("Expected machine create, remove and reconcileCleanup");
      if (
        (suspend !== undefined && typeof suspend !== "function") ||
        (resume !== undefined && typeof resume !== "function")
      )
        throw Error("Invalid machine power callback");
      api.register({
        ...provider,
        inputs: providerInputs(signal, provider.inputs),
        validate: guardProviderCall(signal, provider.validate),
        availability: guardProviderCall(signal, provider.availability),
        create: lifecycleOperation(
          signal,
          async (context: MachineCreation) => {
            launches.set(context, {
              pluginId,
              api,
              key: context.key,
              report: { ...context.report },
              signal: context.signal,
            });
            try {
              return await create(context);
            } finally {
              launches.delete(context);
            }
          },
          checkpoint,
        ),
        suspend: suspend && lifecycleOperation(signal, suspend, checkpoint),
        resume: resume && lifecycleOperation(signal, resume, checkpoint),
        reconcileCleanup: lifecycleOperation(signal, reconcileCleanup),
        remove: lifecycleOperation(signal, remove),
      });
    },
  };
  const bootstrap: ServiceMethods = {
    async connect(caller, ...args) {
      if (!caller.committed || "userId" in caller || args.length !== 2)
        throw Error("Expected an active provider and a launch");
      const [creation, executor] = args as [MachineCreation, MachineExecutor];
      const launch = launches.get(creation);
      if (!launch || launch.pluginId !== caller.pluginId)
        throw Error("Expected an unused creation owned by this plugin");
      const signal = AbortSignal.any([caller.signal, launch.signal]);
      signal.throwIfAborted();
      launches.delete(creation);
      if (typeof executor?.exec !== "function")
        throw Error("Expected a machine executor");
      const result = await launch.api.bootstrap({
        key: launch.key,
        report: launch.report,
        signal,
        executor,
      });
      signal.throwIfAborted();
      return { hostId: result.hostId };
    },
  };
  return { registration, bootstrap };
}
