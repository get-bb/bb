import type {
  PluginProviderDeclaration,
  PluginProviderOptionDescriptor,
  PluginProviders,
} from "@get-bb/plugin-sdk";
import type { Providers, ProviderModelsOptions } from "../providers.js";
import type { ProviderOptionDescriptor } from "./plain-names.js";
import { withPreviewNames } from "./preview-names.js";
import { resourceId, scopedRequest, type ResolveSdk } from "./resources.js";
export function providerCalls(
  resolve: ResolveSdk,
  signal: AbortSignal,
): Omit<Providers, "register"> {
  const read = scopedRequest(signal);
  function sdk() {
    signal.throwIfAborted();
    return resolve();
  }
  return {
    async catalog() {
      return sdk().providers.catalog();
    },
    async list(options) {
      return sdk().providers.list(read(options));
    },
    async models(
      target?: string | Parameters<Providers["models"]>[0],
      options?: ProviderModelsOptions,
    ) {
      return sdk().providers.models(
        typeof target === "string"
          ? { ...read(options), providerId: resourceId(target) }
          : read(target),
      );
    },
    async states(options) {
      return sdk().system.providerStates(read(options));
    },
    async usage(
      target?: string | Parameters<Providers["usage"]>[0],
      options?: Parameters<Providers["usage"]>[0],
    ) {
      return sdk().system.usageLimits(
        typeof target === "string"
          ? { ...read(options), providerId: resourceId(target) }
          : read(target),
      );
    },
    async state(id, options) {
      const providerId = resourceId(id);
      const { providers } = await sdk().system.providerStates({
        ...read(options),
        providerId,
      });
      return providers.find((row) => row.providerId === providerId) ?? null;
    },
    async setEnabled(id, enabled) {
      return sdk().providers.setEnabled({
        providerId: resourceId(id),
        enabled,
      });
    },
  };
}

type V1ServerBridge = ReturnType<
  NonNullable<PluginProviderDeclaration["experimental_serverBridge"]>
>;
const nativeOption = (option: ProviderOptionDescriptor) =>
  withPreviewNames(option, ["icon"]) as PluginProviderOptionDescriptor;

export function providerService(
  registrar: PluginProviders,
  resolve: ResolveSdk,
  signal: AbortSignal,
  direct: boolean,
): Providers {
  const directory: Providers = {
    ...providerCalls(resolve, signal),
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
        guidedSignIn,
        serviceTiers,
        reasoningLevels,
        ...rest
      } = declaration;
      return registrar.register({
        ...rest,
        ...(serviceTiers && { serviceTiers: serviceTiers.map(nativeOption) }),
        ...(reasoningLevels && {
          reasoningLevels: reasoningLevels.map(nativeOption),
        }),
        ...(guidedSignIn === undefined
          ? {}
          : { internal_DO_NOT_USE_guidedSignIn: guidedSignIn }),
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
          : {
              experimental_serverBridge: (...args) =>
                withPreviewNames(serverBridge(...args), [
                  "backgroundScriptStop",
                ]) as V1ServerBridge,
            }),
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
  };
  if (direct) return directory;
  const compatible = {
    ...directory,
    byId(id: string) {
      const providerId = resourceId(id);
      return {
        id,
        models: (options?: ProviderModelsOptions) =>
          directory.models(id, options),
        state: (options?: Parameters<Providers["state"]>[1]) =>
          directory.state(id, options),
        usage: (options?: Parameters<Providers["usage"]>[0]) =>
          directory.usage(id, options),
        setEnabled: (enabled: boolean) => directory.setEnabled(id, enabled),
        contributeEnv(
          resolve: Parameters<PluginProviders["experimental_contributeEnv"]>[1],
        ) {
          signal.throwIfAborted();
          registrar.experimental_contributeEnv(providerId, resolve);
        },
        contributeEnvHealth(
          resolve: Parameters<
            PluginProviders["experimental_contributeEnvHealth"]
          >[1],
        ) {
          signal.throwIfAborted();
          registrar.experimental_contributeEnvHealth(providerId, resolve);
        },
      };
    },
  };
  return compatible;
}
