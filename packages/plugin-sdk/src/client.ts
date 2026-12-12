import type {
  PluginRpcCallArgs,
  PluginRpcMethodContract,
  PluginRpcResult,
} from "./rpc-contract.js";
import type { JsonValue } from "./json-value.js";

/** A framework-independent external store. Read again after every notification. */
export interface Observable<T> {
  readonly getSnapshot: () => T;
  readonly subscribe: (listener: () => void) => () => void;
}

/** Live streams deliver current state, not a lossless history of changes. */
export type StreamSnapshot<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly data: T }
  | { readonly status: "error"; readonly error: Error };

/** An app service identity shared by key across independently bundled plugins. */
export interface ClientService<T extends object> {
  readonly key: `${string}:${string}`;
  readonly model?: T;
}

export function defineClientService<T extends object>(
  key: ClientService<T>["key"],
): ClientService<T> {
  return Object.freeze({ key });
}

export interface StreamRead {
  pluginId: string;
  method: string;
  schema: PluginRpcMethodContract;
  input: JsonValue;
}

declare const endpoint: unique symbol;
export type StreamMethod<T extends PluginRpcMethodContract> = {
  readonly [endpoint]: T;
};

export interface ClientContext {
  /** Publish a model on successful activation. Withdrawal follows the generation signal. */
  provide<T extends object>(service: ClientService<T>, model: NoInfer<T>): void;
  /** Observe a client service, including late installation, replacement and withdrawal. */
  service<T extends object>(
    service: ClientService<T>,
  ): Observable<T | undefined>;
  /** Watch one declared stream while subscribed. Subscriptions need not be React components. */
  observe<T extends PluginRpcMethodContract>(
    method: StreamMethod<T>,
    ...args: PluginRpcCallArgs<T>
  ): Observable<StreamSnapshot<PluginRpcResult<T>>>;
}

export type ClientBinding = Pick<ClientContext, "service" | "provide"> & {
  observe(read: StreamRead): Observable<StreamSnapshot<unknown>>;
};
