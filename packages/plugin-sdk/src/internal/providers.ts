import type { PluginProviders } from "@get-bb/plugin-sdk";
import type { Providers, ProviderBindings } from "../providers.js";
import { resourceId, scopedRequest, type ResolveSdk } from "./resources.js";
export function providerService(
  registrar: PluginProviders,
  resolve: ResolveSdk,
  signal: AbortSignal,
): Providers {
  const read = scopedRequest(signal);
  function sdk() {
    signal.throwIfAborted();
    return resolve();
  }
  return {
    register(declaration) {
      signal.throwIfAborted();
      const {
        bridgeOptions,
        visibility,
        placement,
        serverBridge,
        activeTurnDisplay,
        nativeSkillRoots,
        nativeCommandRoots,
        resolvesNativeRoots,
        ...rest
      } = declaration;
      return registrar.register({
        ...rest,
        ...(bridgeOptions === undefined
          ? {}
          : { experimental_bridgeOptions: bridgeOptions }),
        ...(visibility === undefined
          ? {}
          : { experimental_visibility: visibility }),
        ...(placement === undefined
          ? {}
          : { experimental_placement: placement }),
        ...(serverBridge === undefined
          ? {}
          : { experimental_serverBridge: serverBridge }),
        ...(activeTurnDisplay === undefined
          ? {}
          : { experimental_activeTurnDisplay: activeTurnDisplay }),
        ...(nativeSkillRoots === undefined
          ? {}
          : { experimental_nativeSkillRoots: nativeSkillRoots }),
        ...(nativeCommandRoots === undefined
          ? {}
          : { experimental_nativeCommandRoots: nativeCommandRoots }),
        ...(resolvesNativeRoots === undefined
          ? {}
          : { experimental_resolvesNativeRoots: resolvesNativeRoots }),
      });
    },
    async catalog() {
      return sdk().providers.catalog();
    },
    async list(options) {
      return sdk().providers.list(read(options));
    },
    async models(options) {
      return sdk().providers.models(read(options));
    },
    async states(options) {
      return sdk().system.providerStates(read(options));
    },
    async usage(options) {
      return sdk().system.usageLimits(read(options));
    },
    byId(id): ProviderBindings {
      const providerId = resourceId(id);
      return {
        id,
        contributeEnv(resolve) {
          signal.throwIfAborted();
          registrar.experimental_contributeEnv(providerId, resolve);
        },
        contributeEnvHealth(resolve) {
          signal.throwIfAborted();
          registrar.experimental_contributeEnvHealth(providerId, resolve);
        },
        async models(options) {
          return sdk().providers.models({ ...read(options), providerId });
        },
        async state(options) {
          const { providers } = await sdk().system.providerStates({
            ...read(options),
            providerId,
          });
          return providers.find((row) => row.providerId === providerId) ?? null;
        },
        async usage(options) {
          return sdk().system.usageLimits({ ...read(options), providerId });
        },
        async setEnabled(enabled) {
          return sdk().providers.setEnabled({ providerId, enabled });
        },
      };
    },
  };
}
