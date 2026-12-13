import type {
  BbPluginApi,
  ExperimentalHostCallOptions,
  ExperimentalHostClient,
  ExperimentalHostSignals,
  StandardSchemaV1InferInput,
  PluginRpcContract,
  PluginRpcResult,
} from "@get-bb/plugin-sdk";
import {
  ownedKey,
  remoteMethod,
  scoped,
  wireName,
  type ServiceContract,
  type ServiceDefinition,
  type ServiceClient,
  type Transport,
} from "./service.js";

type Descriptor = Readonly<
  Record<
    string,
    { readonly contract: PluginRpcContract; readonly method: string }
  >
>;
type Options = { signal?: AbortSignal };
type HostClient<
  C extends PluginRpcContract,
  S extends ExperimentalHostSignals,
> = {
  readonly [K in keyof C]: (
    input: StandardSchemaV1InferInput<C[K]["input"]>,
    options: ExperimentalHostCallOptions,
  ) => Promise<PluginRpcResult<C[K]>>;
} & {
  onWorkerExit: ExperimentalHostClient<C, S>["experimental_onWorkerExit"];
  onSignal: ExperimentalHostClient<C, S>["experimental_onSignal"];
};

export interface Remote {
  /** Bind this plugin's host contract. Each call selects a machine; binding doesn't start a worker. */
  host<C extends PluginRpcContract, S extends ExperimentalHostSignals = {}>(
    contract: C,
    signals?: S,
  ): HostClient<C, S>;
  /** Call the declared owner's projected methods over RPC, without a local dependency. */
  connect<S extends ServiceDefinition>(service: S): ServiceClient<S>;
}

type Source<S extends ServiceContract> = ServiceClient<S> & {
  readonly pluginId: string;
  readonly displayName: string;
};

type Discovery<K extends string> = {
  [P in K]: Exclude<K, P> extends never
    ? [options?: Options & { by?: K }]
    : [options: Options & { by: K }];
}[K];

export type Discover = <S extends ServiceContract>(
  service: S,
  ...args: Discovery<keyof ServiceClient<S> & string>
) => Promise<Source<S>[]>;

function describe(service: ServiceContract): Descriptor {
  const methods: Record<string, Descriptor[string]> = {};
  for (const [alias, member] of Object.entries(service.methods)) {
    if (member.kind !== "remote") continue;
    if (alias === "pluginId" || alias === "displayName" || alias === "then")
      throw new Error("Reserved remote method: " + alias);
    const method = wireName(service.key, alias, member);
    if (!method.trim()) throw new Error("Empty service endpoint: " + alias);
    methods[alias] = { contract: { [method]: member }, method };
  }
  if (!Object.keys(methods).length)
    throw new Error("Service has no remote methods: " + service.key);
  return methods;
}

export function serviceAccess(bridge: ReturnType<typeof createRemote>) {
  const remote: Remote = Object.freeze({
    host: bridge.host,
    connect<S extends ServiceDefinition>(service: S) {
      const key = ownedKey(service);
      const owner = key.slice(0, key.indexOf(":"));
      return bridge.connect(owner, describe(service)) as ServiceClient<S>;
    },
  });
  const discover: Discover = async <S extends ServiceContract>(
    service: S,
    ...args: Discovery<keyof ServiceClient<S> & string>
  ) => {
    const methods = describe(service);
    const options = args[0];
    const names = Object.keys(methods);
    const by = options?.by ?? (names.length === 1 ? names[0] : undefined);
    if (typeof by !== "string" || !Object.hasOwn(methods, by))
      throw new Error("Select a projected service method for discovery");
    return (await bridge.discover(methods, by, options)) as Source<S>[];
  };
  return { remote, discover };
}

const rawOutput = { parse: (value: unknown) => value };

export function serverTransport(
  bb: BbPluginApi,
  signal: AbortSignal,
): Transport {
  return {
    signal,
    call(pluginId, method, input, signal) {
      return bb.sdk.plugins.callRpc({
        pluginId,
        method,
        input,
        signal,
        outputSchema: rawOutput,
      });
    },
  };
}

export function createRemote(bb: BbPluginApi, lifetime: AbortSignal) {
  function connect(pluginId: string, service: Descriptor) {
    lifetime.throwIfAborted();
    const transport = serverTransport(bb, lifetime);
    const methods = Object.entries(service).map(
      ([name, { contract, method }]) => [
        name,
        remoteMethod(transport, pluginId, method, contract[method]),
      ],
    );
    return Object.freeze({
      ...Object.fromEntries(methods),
      pluginId,
    });
  }
  function host<
    C extends PluginRpcContract,
    S extends ExperimentalHostSignals = {},
  >(contract: C, signals?: S): HostClient<C, S> {
    lifetime.throwIfAborted();
    const client = bb.hosts.experimental_client<C, S>({
      contract,
      ...(signals === undefined ? {} : { experimental_signals: signals }),
    });
    const methods = Object.keys(contract).map((method) => {
      if (
        method === "onWorkerExit" ||
        method === "onSignal" ||
        method === "then"
      )
        throw new Error("Reserved host method: " + method);
      return [
        method,
        async (
          input: StandardSchemaV1InferInput<C[typeof method]["input"]>,
          options: ExperimentalHostCallOptions,
        ) => {
          const signal = scoped(lifetime, options);
          const output = await client.call(method, input, {
            ...options,
            signal,
          });
          signal.throwIfAborted();
          return output;
        },
      ];
    });
    return Object.freeze({
      ...Object.fromEntries(methods),
      onWorkerExit: client.experimental_onWorkerExit,
      onSignal: client.experimental_onSignal,
    }) as HostClient<C, S>;
  }
  return {
    host,
    connect,
    async discover(service: Descriptor, by: string, options?: Options) {
      const signal = scoped(lifetime, options);
      const sources = await bb.sdk.plugins.experimental_discoverRpc({
        method: service[by].method,
        signal,
      });
      signal.throwIfAborted();
      return sources.map(({ pluginId, displayName }) =>
        Object.freeze({ ...connect(pluginId, service), displayName }),
      );
    },
  };
}
