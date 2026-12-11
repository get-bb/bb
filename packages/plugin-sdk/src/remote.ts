import type {
  BbPluginApi,
  ExperimentalHostCallOptions,
  ExperimentalHostClient,
  ExperimentalHostSignals,
  StandardSchemaV1InferInput,
  PluginRpcContract,
  PluginRpcCallArgs,
  PluginRpcResult,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { experimental_PluginRpcCallError as RpcError } from "./rpc-contract.js";
import { validateRpcValue } from "./internal/rpc-validation.js";

type Descriptor = Readonly<
  Record<
    string,
    { readonly contract: PluginRpcContract; readonly method: string }
  >
>;
type Methods<
  C extends PluginRpcContract,
  M extends Record<string, keyof C & string>,
> = {
  readonly [K in keyof M]: { readonly contract: C; readonly method: M[K] };
};

/** Name a subset of an existing RPC contract. Each descriptor can also be spread into a query hook. */
export function defineRemote<
  C extends PluginRpcContract,
  const M extends Record<string, keyof C & string>,
>(contract: C, methods: M): Methods<C, M> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(methods).map(([name, method]) => {
        if (name === "pluginId" || name === "displayName" || name === "then")
          throw new Error("Reserved remote method: " + name);
        if (!Object.hasOwn(contract, method))
          throw new Error("Unknown remote method: " + method);
        return [name, Object.freeze({ contract, method })];
      }),
    ),
  ) as Methods<C, M>;
}

type Options = { signal?: AbortSignal };
type Schema<
  D extends Descriptor,
  K extends keyof D,
> = D[K]["contract"][D[K]["method"]];
type Client<D extends Descriptor> = { readonly pluginId: string } & {
  readonly [K in keyof D]: (
    ...args: [...PluginRpcCallArgs<Schema<D, K>>, options?: Options]
  ) => Promise<PluginRpcResult<Schema<D, K>>>;
};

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
  /** Address a known plugin. A missing method fails on call, not at activation. */
  connect<D extends Descriptor>(pluginId: string, service: D): Client<D>;
  /** Find currently published implementations of one wire method. Other methods can still fail independently. */
  discover<D extends Descriptor>(
    service: D,
    by: keyof D & string,
    options?: Options,
  ): Promise<Array<Client<D> & { readonly displayName: string }>>;
}

function fail(error: ConstructorParameters<typeof RpcError>[0]): never {
  throw new RpcError(error);
}

const wire = z.json();
const rawOutput = z.unknown();

export function createRemote(bb: BbPluginApi, lifetime: AbortSignal): Remote {
  function scope(options?: Options) {
    const signal = options?.signal
      ? AbortSignal.any([lifetime, options.signal])
      : lifetime;
    signal.throwIfAborted();
    return signal;
  }
  function connect<D extends Descriptor>(
    pluginId: string,
    service: D,
  ): Client<D> {
    lifetime.throwIfAborted();
    const methods = Object.entries(service).map(
      ([name, { contract, method }]) => {
        const schema = contract[method];
        return [
          name,
          async (input: unknown = null, options?: Options) => {
            const signal = scope(options);
            const parsed = wire.safeParse(input);
            if (!parsed.success)
              fail({
                code: "invalid_input",
                message: "Expected JSON input for " + method,
              });
            await validateRpcValue(schema.input, parsed.data, "input", fail);
            signal.throwIfAborted();
            const result = await bb.sdk.plugins.callRpc({
              pluginId,
              method,
              input: parsed.data,
              signal,
              outputSchema: rawOutput,
            });
            signal.throwIfAborted();
            const output = await validateRpcValue(
              schema.output,
              result,
              "output",
              fail,
            );
            signal.throwIfAborted();
            return output;
          },
        ];
      },
    );
    return Object.freeze({
      ...Object.fromEntries(methods),
      pluginId,
    }) as Client<D>;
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
          const signal = scope(options);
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
    async discover(service, by, options) {
      const signal = scope(options);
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
