import type {
  ExperimentalPluginRpcHandlerContext,
  PluginRpcCallArgs,
  PluginRpcContract,
  PluginRpcMethodContract,
  PluginRpcResult,
  StandardSchemaV1InferInput,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";
import type { JsonValue } from "./json-value.js";
import {
  describeRpcError,
  validateRpcValue,
} from "./internal/rpc-validation.js";
import { experimental_PluginRpcCallError as RpcError } from "./rpc-contract.js";

type Fn = (...args: never[]) => Promise<unknown>;
type Local<F extends Fn = Fn> = {
  readonly kind: "local";
  readonly signature?: F;
};
type Endpoint = Pick<PluginRpcMethodContract, "input" | "output"> & {
  readonly method?: string;
  readonly description?: string;
  readonly keyed?: boolean;
  readonly tagsForKey?: (key: string) => readonly string[];
};
export type LegacyGroup = { readonly name: string; readonly by: string };
type Projected = Endpoint & {
  readonly legacyGroup?: LegacyGroup;
  readonly kind: "remote";
  readonly state?: true;
  readonly live?: true;
  readonly legacyTag?: string;
};
type Members = Readonly<Record<string, Projected | Local>>;

/** A typed private method. Its arguments and result never cross the wire. */
export function local<F extends Fn>(): Local<F> {
  return Object.freeze({ kind: "local" });
}

/** Project this method over RPC. Use method to keep an existing wire name. */
export function remote<const T extends Endpoint>(
  endpoint: T,
): T & { readonly kind: "remote" } {
  return Object.freeze({ ...endpoint, kind: "remote" as const });
}

type GroupConstraint<T extends Endpoint> = T extends {
  legacyGroup: infer Group extends LegacyGroup;
}
  ? T extends { keyed: true } | { tagsForKey: unknown } | { legacyTag: unknown }
    ? never
    :
          | StandardSchemaV1InferInput<T["input"]>
          | StandardSchemaV1InferOutput<T["input"]> extends Record<
          Group["by"],
          string
        >
      ? unknown
      : never
  : unknown;

/** A live app snapshot; a one-shot method on the server. */
export function state<
  const T extends Endpoint & {
    readonly legacyTag?: string;
    readonly legacyGroup?: LegacyGroup;
  },
>(
  endpoint: T &
    GroupConstraint<T> &
    (T extends { keyed: true }
      ? { keys: string[] } extends StandardSchemaV1InferInput<T["input"]>
        ? StandardSchemaV1InferOutput<T["input"]> extends { keys: string[] }
          ? StandardSchemaV1InferOutput<T["output"]> extends Record<
              string,
              unknown
            >
            ? unknown
            : never
          : never
        : never
      : unknown),
) {
  return Object.freeze({
    ...remote(endpoint),
    live: true as const,
    state: true as const,
  });
}

export function observable<T>(
  initial: T,
): import("./client.js").Observable<T> & { set(next: T): void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      const notify = () => listener();
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    set(next) {
      if (Object.is(value, next)) return;
      value = next;
      for (const notify of [...listeners]) notify();
    },
  };
}
export type StreamKey<S extends ServiceDefinition> = {
  [K in keyof S["methods"]]: S["methods"][K] extends { live: true } ? K : never;
}[keyof S["methods"]] &
  string;

export function streamTag(key: string, name: string, member: Projected) {
  const tag = member.legacyTag;
  if (
    tag !== undefined &&
    (typeof tag !== "string" || !tag.trim() || /^(read|stream):/.test(tag))
  )
    throw new TypeError("Invalid legacy state tag");
  return tag ?? "stream:" + wireName(key, name, member);
}

type Schemas = Readonly<
  Record<string, import("@get-bb/plugin-sdk").StandardSchemaV1>
>;
type Options<E extends Schemas = Schemas> = {
  readonly events?: E;
  readonly channels?: Partial<Record<keyof E, string>>;
  readonly discoverable?: boolean;
  readonly description?: string;
};

export interface ServiceContract<M extends Members = Members> {
  readonly key: string;
  readonly methods: M;
}

export interface ServiceDefinition<
  M extends Members = Members,
  E extends Schemas = Schemas,
> extends ServiceContract<M> {
  readonly key: `${string}:${string}`;
  readonly options: Options<E>;
}

/** Share this declaration, not the implementation, with other entries. */
export function defineService<T extends object>(
  key: ServiceDefinition["key"],
): import("./client.js").ClientService<T>;
export function defineService<
  const M extends Members,
  const E extends Schemas = {},
  const K extends ServiceDefinition["key"] = ServiceDefinition["key"],
>(
  key: K,
  methods: M,
  options?: Options<E>,
): ServiceDefinition<M, E> & { readonly key: K };
/** A namespace without an owner describes discovery only. Its wire names default to namespace.method. */
export function defineService<
  const K extends string,
  const M extends Record<string, Projected>,
>(
  namespace: K extends ServiceDefinition["key"] ? never : K,
  methods: M,
): ServiceContract<M>;
export function defineService(
  key: string,
  methods?: Members,
  options?: Options,
) {
  const owned = key.includes(":");
  if (
    owned
      ? !/^[a-z0-9-]*:[a-zA-Z0-9_.-]+$/.test(key) ||
        (!methods && key.startsWith(":"))
      : !methods || !/^[a-zA-Z0-9_.-]+$/.test(key) || options !== undefined
  )
    throw new TypeError("Invalid service key: " + key);
  if (methods === undefined) return Object.freeze({ key });
  const names = new Set<string>();
  if (
    !Object.keys(methods).length &&
    !Object.keys(options?.events ?? {}).length
  )
    throw new TypeError("Expected service methods: " + key);
  for (const [name, member] of Object.entries(methods)) {
    if (name === "$on" || name === "then" || name in Object.prototype)
      throw new TypeError("Reserved service method: " + name);
    if (member.kind === "local") {
      if (!owned)
        throw TypeError("Local method requires a service owner: " + name);
      continue;
    }
    if (member.kind !== "remote")
      throw new TypeError("Expected local() or remote(): " + name);
    const wire = wireName(key, name, member);
    if (names.has(wire))
      throw new TypeError("Duplicate service endpoint: " + wire);
    names.add(wire);
  }
  const contract = { key, methods: Object.freeze({ ...methods }) };
  return Object.freeze(
    owned ? { ...contract, options: Object.freeze({ ...options }) } : contract,
  );
}

export function ownedKey(service: ServiceDefinition, allowRelative = false) {
  if (
    !service.key.includes(":") ||
    (!allowRelative && service.key.startsWith(":"))
  )
    throw TypeError("A service owner is required: " + service.key);
  return service.key;
}

export function resolveOwners(
  services: Namespaces,
  pluginId: string,
): Namespaces {
  if (!Object.values(services).some((service) => service.key.startsWith(":")))
    return services;
  return Object.freeze(
    Object.fromEntries(
      Object.entries(services).map(([name, service]) => [
        name,
        service.key.startsWith(":")
          ? Object.freeze({
              ...service,
              key: `${pluginId}:${service.key.slice(1)}` as const,
            })
          : service,
      ]),
    ),
  );
}

export function wireName(key: string, name: string, member: Projected) {
  return member.method ?? key.slice(key.indexOf(":") + 1) + "." + name;
}

export type ServiceCall =
  | { readonly kind: "local"; readonly signal: AbortSignal }
  | {
      readonly kind: "remote";
      readonly signal: AbortSignal;
      readonly caller: ExperimentalPluginRpcHandlerContext["experimental_caller"];
      readonly user: ExperimentalPluginRpcHandlerContext["experimental_user"];
    };

type Handler<T extends Projected> = (
  input: StandardSchemaV1InferOutput<T["input"]>,
  call: ServiceCall,
) => Promise<StandardSchemaV1InferInput<T["output"]>>;

type StateSource<
  S extends ServiceDefinition,
  K extends StreamKey<S>,
  T extends Projected,
> =
  | {
      read: Handler<T>;
      watch?(read: import("./next.js").ObservedRead<S, K>): void | (() => void);
    }
  | (StandardSchemaV1InferInput<T["input"]> extends null
      ? import("./client.js").Observable<
          StandardSchemaV1InferInput<T["output"]>
        >
      : never);

export interface Published<S extends ServiceDefinition> {
  refresh<K extends StreamKey<S>>(
    method: K,
    input?: S["methods"][K] extends Projected
      ? StandardSchemaV1InferInput<S["methods"][K]["input"]>
      : never,
  ): void;
}

export type AppClients<R extends Namespaces> = {
  readonly [A in keyof R]: {
    readonly [
      K in keyof R[A]["methods"] as R[A]["methods"][K] extends Projected
        ? K
        : never
    ]: R[A]["methods"][K] extends infer T extends Projected
      ? T extends { state: true }
        ? (
            ...args: PluginRpcCallArgs<T>
          ) => import("./client.js").Observable<
            import("./client.js").StreamSnapshot<PluginRpcResult<T>>
          >
        : Method<T>
      : never;
  };
};
export type ServiceImplementation<S extends ServiceDefinition> = {
  [K in keyof S["methods"]]: S["methods"][K] extends Local<infer F>
    ? F
    : S["methods"][K] extends Projected
      ? S["methods"][K] extends { state: true }
        ? StateSource<S, K & StreamKey<S>, S["methods"][K]>
        : Handler<S["methods"][K]>
      : never;
};

type Method<T extends Projected> = (
  ...args: [...PluginRpcCallArgs<T>, options?: { signal?: AbortSignal }]
) => Promise<PluginRpcResult<T>>;

/** Only the explicitly projected methods are available on a remote namespace. */
export type ServiceClient<S extends ServiceContract> = {
  readonly [
    K in keyof S["methods"] as S["methods"][K] extends Projected ? K : never
  ]: S["methods"][K] extends Projected ? Method<S["methods"][K]> : never;
};

export type ServiceInstance<S extends ServiceDefinition> = ServiceClient<S> & {
  readonly [
    K in keyof S["methods"] as S["methods"][K] extends Local ? K : never
  ]: S["methods"][K] extends Local<infer F> ? F : never;
};

export type Namespaces = Readonly<Record<string, ServiceDefinition>>;
export type Clients<R extends Namespaces> = {
  readonly [K in keyof R]: ServiceClient<R[K]>;
};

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

async function checkedOutput(
  schema: Endpoint,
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
  schema: Endpoint,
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

export function mountServices<R extends Namespaces>(
  remotes: R | undefined,
  transport?: Transport,
  ready?: () => boolean,

  client?: import("./client.js").ClientBinding,
): Clients<R> {
  const services = Object.entries(remotes ?? {}).map(([alias, service]) => {
    if (
      !alias.trim() ||
      alias in Object.prototype ||
      ["then", "connect", "discover", "host"].includes(alias)
    )
      throw new Error("Reserved remote namespace: " + alias);
    const pluginId = service.key.slice(0, service.key.indexOf(":"));
    const methods = [];
    for (const [name, member] of Object.entries(service.methods)) {
      if (member.kind === "remote") {
        const method = wireName(service.key, name, member);
        if (!transport) throw new Error("Requires bb Plugin SDK >=0.6.269");
        if (member.state && client) {
          const schema = {
            input: member.input,
            output: member.output,
            tags: () => [streamTag(service.key, name, member)],
          };
          methods.push([
            name,
            (input: unknown = null) =>
              client.observe({
                pluginId,
                method,
                input: wireInput(input, method),
                keyed: member.keyed,
                tagsForKey: member.tagsForKey,
                legacyGroup: member.legacyGroup,
                schema,
              }),
          ]);
        } else
          methods.push([
            name,
            remoteMethod(transport, pluginId, method, member, ready),
          ]);
      }
    }
    if (!methods.length && !(service.options.events && client?.events))
      throw new Error("Service has no remote methods: " + service.key);
    return [alias, Object.freeze(Object.fromEntries(methods))];
  });
  return Object.freeze(Object.fromEntries(services)) as Clients<R>;
}

export interface Publication {
  contract: PluginRpcContract;
  handlers: Record<
    string,
    (input: unknown, context: ExperimentalPluginRpcHandlerContext) => unknown
  >;
  options: {
    experimental_discoverable?: boolean;
    experimental_description?: string;
  };
}

export function projectService(
  service: ServiceDefinition,
  implementation: object,
  readers?: ReadonlyMap<string, (...args: never[]) => unknown>,
) {
  const contract: Record<string, PluginRpcMethodContract> = Object.create(null);
  const handlers: Publication["handlers"] = Object.create(null);
  const methods = Object.entries(service.methods).map(([name, member]) => {
    const fn: unknown = readers?.get(name) ?? Reflect.get(implementation, name);
    if (typeof fn !== "function")
      throw new TypeError("Missing service method: " + name);
    if (member.kind === "local")
      return [
        name,
        (_signal: AbortSignal, ...args: unknown[]) =>
          Reflect.apply(fn, implementation, args),
      ];
    const method = wireName(service.key, name, member);
    if (member.state) streamTag(service.key, name, member);
    contract[method] = {
      input: member.input,
      output: member.output,
      ...(member.description === undefined
        ? {}
        : { experimental_description: member.description }),
      ...(member.tagsForKey ? { keyTags: member.tagsForKey } : {}),
    };
    const run = (input: unknown, call: ServiceCall) =>
      Reflect.apply(fn, implementation, [input, call]);
    handlers[method] = (input, context) =>
      run(input, {
        kind: "remote",
        caller: context.experimental_caller,
        user: context.experimental_user,
        signal: context.experimental_signal,
      });
    return [
      name,
      async (
        lifetime: AbortSignal,
        input: unknown = null,
        options?: { signal?: AbortSignal },
      ) => {
        const signal = scoped(lifetime, options);
        const parsed = await validateRpcValue(
          member.input,
          input,
          "input",
          fail,
        );
        signal.throwIfAborted();
        const result: unknown = await run(parsed, { kind: "local", signal });
        return checkedOutput(member, result, signal);
      },
    ];
  });
  const { discoverable, description } = service.options;
  const publication: Publication = {
    contract,
    handlers,
    options: {
      ...(discoverable === undefined
        ? {}
        : { experimental_discoverable: discoverable }),
      ...(description === undefined
        ? {}
        : { experimental_description: description }),
    },
  };
  return { methods: Object.fromEntries(methods), publication };
}
