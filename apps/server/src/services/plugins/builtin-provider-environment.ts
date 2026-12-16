import type { ServiceActivation, ServiceSource } from "@bb/plugin-runtime";
import {
  ProviderEnvironment,
  ProviderEnvironmentHealth,
} from "@get-bb/plugin/providers";
import { describeService, type Service } from "@get-bb/plugin";
import * as v from "valibot";
import { builtinSource } from "./builtin-service-sources.js";

type Resolver<Context, Result> = (input: Context) => Promise<Result>;
function providerHook<
  I extends v.GenericSchema,
  O extends v.GenericSchema,
  const Name extends string,
>(
  service: Service<string, Record<Name, { kind: "hook"; input: I; output: O }>>,
  name: Name,
) {
  let live: ServiceActivation | undefined;
  const { input, output } = service.members[name];
  const source: ServiceSource = {
    ...builtinSource(describeService(service), {}, (scope) => {
      live = scope;
      return () => {
        if (live === scope) live = undefined;
      };
    }),
    hookKey(id, member, args) {
      const key = args?.[0];
      if (
        id !== service.id ||
        name !== member ||
        !Array.isArray(args) ||
        args.length !== 1 ||
        typeof key !== "string" ||
        !key ||
        key.trim() !== key
      )
        throw Error("Expected a provider ID");
      return key;
    },
  };
  type Resolve = Resolver<Omit<v.InferInput<I>, "id">, v.InferOutput<O>>;
  function resolvers(providerId: string) {
    const result = new Map<
      string,
      { resolve: Resolve; detached: () => boolean }
    >();
    if (!live || live.signal.aborted) return result;
    for (const listener of live.listeners(
      service.id,
      name,
      "hook",
      providerId,
    )) {
      result.set(listener.pluginId, {
        detached: listener.detached,
        async resolve(context) {
          const value = v.parse(input, { ...context, id: providerId });
          return v.parse(output, await listener(value));
        },
      });
    }
    return result;
  }
  return { source, resolvers };
}
export function builtinProviderEnvironment() {
  const entries = providerHook(ProviderEnvironment, "entries");
  const health = providerHook(ProviderEnvironmentHealth, "check");
  return {
    sources: [entries.source, health.source],
    entries: entries.resolvers,
    health: health.resolvers,
  };
}
