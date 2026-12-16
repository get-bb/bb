import type {
  EnvironmentComposition,
  EnvironmentProvider,
  EnvironmentRequirements,
} from "@get-bb/plugin/environment-providers";
import type { Schema } from "@get-bb/plugin";
import type {
  PluginEnvironmentProviderDeclaration,
  PluginEnvironments,
} from "@get-bb/plugin-sdk";
import type { ServiceCaller, ServiceMethods } from "@bb/plugin-runtime";

import { requestEnvironmentProviderRecheck } from "./plugin-environment-provider-registry.js";
import {
  lifecycleOperation,
  guardProviderCall,
  providerInputs,
} from "./service-operations.js";

type Creation = Parameters<PluginEnvironmentProviderDeclaration["create"]>[0];
function steps(context: Creation, signal: AbortSignal) {
  return {
    branchName: guardProviderCall(signal, context.branchName),
    setup: guardProviderCall(signal, context.setup),
    adopt: guardProviderCall(signal, context.adopt),
  };
}

export function builtinEnvironmentProviders(
  draft: (caller: ServiceCaller) => PluginEnvironments,
): ServiceMethods {
  return {
    register(caller, ...args) {
      const api = draft(caller);
      const { signal } = caller;
      const value = declaration(args);
      if (
        "machineProviderId" in value ||
        "environmentProviderId" in value ||
        "apiVersion" in value ||
        "experimental_existingPath" in value
      )
        throw Error("Expected a concrete environment provider");
      const provider = value as EnvironmentProvider<
        EnvironmentRequirements,
        Schema | undefined
      >;
      if (
        typeof provider.create !== "function" ||
        typeof provider.remove !== "function" ||
        (provider.restore !== undefined &&
          typeof provider.restore !== "function")
      )
        throw Error(
          "Expected create and remove callbacks and optional restore",
        );
      api.register({
        ...provider,
        apiVersion: 2,
        inputs: providerInputs(signal, provider.inputs),
        availability: guardProviderCall(signal, provider.availability),
        validate: guardProviderCall(signal, provider.validate),
        locate: guardProviderCall(signal, provider.locate),
        create: lifecycleOperation(signal, provider.create, steps),
        restore:
          provider.restore &&
          lifecycleOperation(signal, provider.restore, steps),
        remove: lifecycleOperation(signal, provider.remove),
      });
    },
    compose(caller, ...args) {
      const pair = declaration(args);
      if (
        !("machineProviderId" in pair) ||
        "create" in pair ||
        "remove" in pair
      )
        throw Error("Expected an environment composition");
      draft(caller).register(pair as EnvironmentComposition);
    },
    async recheck(caller, ...args) {
      if ("userId" in caller || !caller.committed || args.length)
        throw Error(
          "Expected an active environment provider without arguments",
        );
      caller.signal.throwIfAborted();
      requestEnvironmentProviderRecheck(caller.pluginId);
    },
  };
}
function declaration(args: unknown[]) {
  const [value] = args;
  if (
    args.length !== 1 ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  )
    throw Error("Expected one declaration");
  return { ...value };
}
