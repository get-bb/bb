import type { PluginRpcMethodContract } from "@get-bb/plugin-sdk";
import type { JsonValue } from "./json-value.js";
import {
  describeRpcError,
  validateRpcValue,
} from "./internal/rpc-validation.js";
import { experimental_PluginRpcCallError as RpcError } from "./rpc-contract.js";

export function wireInput(value: unknown, method: string): JsonValue {
  const ancestors = new Set<object>();
  const invalid = () =>
    fail({
      code: "invalid_input",
      message: "Expected JSON input for " + method,
    });
  function copy(item: unknown): JsonValue {
    if (item === null || typeof item === "boolean" || typeof item === "string")
      return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (typeof item !== "object" || ancestors.has(item)) return invalid();
    ancestors.add(item);
    try {
      if (Array.isArray(item)) return Array.from(item, copy);
      const prototype: unknown = Object.getPrototypeOf(item);
      if (prototype !== null && prototype !== Object.prototype)
        return invalid();
      if (Object.getOwnPropertySymbols(item).length) return invalid();
      return Object.fromEntries(
        Object.entries(item).map(([key, child]) => [key, copy(child)]),
      );
    } finally {
      ancestors.delete(item);
    }
  }
  return copy(value);
}

export type Transport = {
  signal: AbortSignal;
  call(
    pluginId: string,
    method: string,
    input: JsonValue,
    signal: AbortSignal,
  ): Promise<unknown>;
};

function fail(error: ConstructorParameters<typeof RpcError>[0]): never {
  throw new RpcError({ ...error, message: describeRpcError(error) });
}

export function scoped(
  signal: AbortSignal,
  options?: { signal?: AbortSignal },
) {
  const scope = options?.signal
    ? AbortSignal.any([signal, options.signal])
    : signal;
  scope.throwIfAborted();
  return scope;
}

type Schemas = Pick<PluginRpcMethodContract, "input" | "output">;
async function checkedOutput(
  schema: Schemas,
  result: unknown,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const output = await validateRpcValue(schema.output, result, "output", fail);
  signal.throwIfAborted();
  return output;
}
export function remoteMethod(
  transport: Transport,
  pluginId: string,
  method: string,
  schema: Schemas,
  ready?: () => boolean,
) {
  return async (input: unknown = null, options?: { signal?: AbortSignal }) => {
    if (ready && !ready()) throw new Error("Remote call during app collection");
    const signal = scoped(transport.signal, options);
    const parsed = wireInput(input, method);
    await validateRpcValue(schema.input, parsed, "input", fail);
    signal.throwIfAborted();
    const result = await transport.call(pluginId, method, parsed, signal);
    return checkedOutput(schema, result, signal);
  };
}
