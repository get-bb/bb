import type {
  HostProvider,
  ProviderOptionsContext,
} from "@get-bb/plugin/providers";
import type { ServerBridgeFactory } from "@get-bb/plugin/server-providers";
import { stageServerBridge } from "./service-server-bridge.js";
import type { PluginProviders } from "@get-bb/plugin-sdk";
import type { ServiceCaller } from "@bb/plugin-runtime";

function options(value: HostProvider["serviceTiers"]) {
  return value?.map(({ icon, id, label, description }) => ({
    id,
    label,
    description,
    experimental_icon: icon,
  }));
}

export function providerClaims(
  settings: (id: string) => ProviderOptionsContext["settings"],
  report: (pluginId: string, error: unknown) => void,
) {
  const claims = new Map<string, { pluginId: string; count: number }>();
  function register(
    registry: PluginProviders,
    caller: ServiceCaller,
    args: unknown[],
    placement: "host" | "server",
  ) {
    if ("userId" in caller) throw Error("Expected a plugin caller");
    if (
      args.length !== 1 ||
      !args[0] ||
      typeof args[0] !== "object" ||
      Array.isArray(args[0])
    )
      throw Error("Expected one " + placement + " provider");
    const declaration = { ...args[0] } as HostProvider & {
      bridge?: ServerBridgeFactory;
    };
    const hosting = placement === "host";
    const forbidden = hosting
      ? ["bridge"]
      : [
          "env",
          "nativeSkillRoots",
          "nativeCommandRoots",
          "resolvesNativeRoots",
          "bridgeOptions",
        ];
    for (const name of Object.keys(declaration)) {
      if (
        name.startsWith("experimental_") ||
        name.startsWith("internal_") ||
        forbidden.includes(name) ||
        name === "placement" ||
        name === "serverBridge"
      )
        throw Error("Unexpected " + placement + " provider field: " + name);
    }
    const { id, deriveProviderOptions } = declaration;
    if (
      deriveProviderOptions !== undefined &&
      typeof deriveProviderOptions !== "function"
    )
      throw Error("Expected a provider options callback");
    const { signal, pluginId } = caller;
    signal.throwIfAborted();
    const claim = claims.get(id) ?? { pluginId, count: 0 };
    if (claim.pluginId !== pluginId)
      throw Error("Provider already claimed: " + id);
    const withdrawn = new AbortController();
    const owner = AbortSignal.any([signal, withdrawn.signal]);
    const { bridge } = declaration;
    if (!hosting && typeof bridge !== "function")
      throw Error("Expected a server bridge factory");
    const staged = hosting
      ? undefined
      : stageServerBridge(owner, (error) => report(pluginId, error));
    const entry = registry.register({
      id,
      experimental_placement: placement,
      experimental_serverBridge: staged?.bind,
      displayName: declaration.displayName,
      family: declaration.family,
      icon: declaration.icon,
      experimental_bridgeOptions: declaration.bridgeOptions,
      experimental_visibility: declaration.visibility,
      maintenance: declaration.maintenance,
      capabilities: declaration.capabilities,
      composerActions: declaration.composerActions,
      completedTurnDisplay: declaration.completedTurnDisplay,
      experimental_activeTurnDisplay: declaration.activeTurnDisplay,
      strings: declaration.strings,
      serviceTiers: options(declaration.serviceTiers),
      reasoningLevels: options(declaration.reasoningLevels),
      extensionKinds: declaration.extensionKinds,
      models: declaration.models,
      env: declaration.env,
      experimental_nativeSkillRoots: declaration.nativeSkillRoots,
      experimental_nativeCommandRoots: declaration.nativeCommandRoots,
      experimental_resolvesNativeRoots: declaration.resolvesNativeRoots,
      deriveProviderOptions(context) {
        owner.throwIfAborted();
        const result = deriveProviderOptions
          ? deriveProviderOptions({ ...context, settings: settings(pluginId) })
          : {};
        owner.throwIfAborted();
        return result;
      },
    });
    claim.count++;
    claims.set(id, claim);
    function dispose() {
      if (withdrawn.signal.aborted) return;
      signal.removeEventListener("abort", dispose);
      withdrawn.abort();
      if (--claim.count === 0) claims.delete(id);
      entry.dispose();
    }
    signal.addEventListener("abort", dispose, { once: true });
    try {
      if (staged && bridge) staged.prepare(bridge);
      owner.throwIfAborted();
    } catch (error) {
      dispose();
      throw error;
    }
    return { dispose };
  }
  return { register };
}
