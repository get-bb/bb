import {
  type Declarations,
  type Settings,
  type Values,
  type Manifest,
  type Service,
  type Member,
} from "./contract.js";
import type {
  Caller,
  UserCaller,
  Implementation,
  Listeners,
  Provider,
} from "./surface.js";
import { parseRefresh } from "./refresh.js";
import { execute, validateArguments } from "./execute.js";

export type List = readonly Service[];
export type Alias<Name extends string> =
  Name extends `${infer First}/${infer Rest}`
    ? `${Alias<First>}${Capitalize<Alias<Rest>>}`
    : Name extends `${infer First}-${infer Rest}`
      ? `${First}${Capitalize<Alias<Rest>>}`
      : Name;
type Subscriptions<I extends List, App extends boolean> = {
  [S in I[number] as S["id"]]: Listeners<
    S,
    App extends true ? (S["runtime"] extends "app" ? true : false) : true
  >;
};
type Paths<I extends List, App extends boolean> = {
  [K in keyof Subscriptions<I, App>]: keyof Subscriptions<I, App>[K];
}[keyof Subscriptions<I, App>] &
  string;
type Handler<I extends List, Name extends string, App extends boolean> = {
  [K in keyof Subscriptions<I, App>]: Name extends keyof Subscriptions<
    I,
    App
  >[K]
    ? Subscriptions<I, App>[K][Name]
    : never;
}[keyof Subscriptions<I, App>];
type ResourcePaths<I extends List, Mode extends true | "required" = true> = {
  [S in I[number] as S["id"]]: {
    [K in keyof S["members"] & string]: S["members"][K] extends {
      resource: Mode;
    }
      ? `${S["id"]}/${K}`
      : never;
  }[keyof S["members"] & string];
}[I[number]["id"]];
type Level = "debug" | "info" | "warn" | "error";
export type Cleanup = () => void | Promise<void>;
type Effect = () => Cleanup | void;
export type ReadBase<I extends List, App extends boolean = false> = Caller & {
  readonly log: Readonly<Record<Level, (message: string) => void>>;
  on<Name extends Paths<I, App>>(
    name: Name,
    handler: Handler<I, Name, App>,
    ...options: Name extends ResourcePaths<I, "required">
      ? [options: { signal?: AbortSignal; id: string }]
      : [
          options?: {
            signal?: AbortSignal;
            id?: Name extends ResourcePaths<I> ? string : never;
          },
        ]
  ): () => void;
};
export type Base<P extends List, D extends Settings = {}> = {
  readonly settings: Values<D> & {
    onChange(fn: (next: Values<D>, previous: Values<D>) => void): () => void;
  };
  provide<S extends P[number]>(
    service: S,
    implementation: Implementation<NoInfer<S>>,
  ): Provider<S>;
  effect(start: Effect): void;
};

export interface Reader extends Caller {
  get(id: string, cancellation?: AbortSignal): object;
  log(level: Level, message: string): void;
  on(
    id: string,
    name: string,
    fn: (value: unknown) => unknown,
    args?: readonly unknown[],
  ): () => void;
}
export interface Activation extends Reader {
  setting(key: string): unknown;
  onSettingsChange(fn: (next: object, previous: object) => void): () => void;
  provide(
    id: string,
    methods: Record<
      string,
      (caller: Caller | UserCaller, ...args: unknown[]) => unknown
    >,
  ): void;
  produce?(
    id: string,
    name: string,
    handler: (args: readonly unknown[], signal: AbortSignal) => Promise<void>,
  ): void;
  listeners(
    id: string,
    name: string,
    kind: "event" | "hook" | "state",
  ): ReadonlyArray<
    ((input: unknown) => Promise<unknown>) & { readonly pluginId: string }
  >;
  effect(start: Effect): void;
  follow(ids: string[], start: (child: Reader) => Cleanup | void): void;
}

function contract(services: List, id: string) {
  const service = services.find((item) => item.id === id);
  if (!service) throw Error("Undeclared service: " + id);
  return service;
}

function member(service: Service, key: string): Member {
  if (!Object.hasOwn(service.members, key))
    throw Error("Unknown service member: " + key);
  return service.members[key];
}

type ListenerOptions = { id?: string; signal?: AbortSignal };
function listenerOptions(
  descriptor: Member,
  options?: ListenerOptions,
): ListenerOptions {
  if (
    "resource" in descriptor &&
    descriptor.resource === "required" &&
    options?.id === undefined
  )
    throw Error("Expected a listener ID");
  if (options === undefined) return {};
  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    Object.keys(options).some((name) => name !== "id" && name !== "signal")
  )
    throw Error("Invalid listener options");
  const { id, signal } = options;
  if (
    id !== undefined &&
    (!("resource" in descriptor) ||
      (descriptor.resource !== true && descriptor.resource !== "required") ||
      typeof id !== "string" ||
      !id.trim() ||
      id !== id.trim())
  )
    throw Error("Invalid listener ID");
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw Error("Expected a listener signal");
  return { id, signal };
}
function listen(
  scope: Reader,
  service: Service,
  key: string,
  descriptor: Extract<Member, { kind: "event" | "hook" }>,
  handler: (value: unknown) => unknown,
  id?: string,
) {
  if (
    service.runtime === "host" &&
    descriptor.kind === "event" &&
    key !== "exited"
  ) {
    const ended = new AbortController();
    const signal = AbortSignal.any([scope.signal, ended.signal]);
    const remove = scope.on(service.id, key, async (envelope) => {
      if (
        !envelope ||
        typeof envelope !== "object" ||
        !("hostId" in envelope) ||
        typeof envelope.hostId !== "string" ||
        !envelope.hostId ||
        !("payload" in envelope)
      )
        throw Error("Invalid machine event");
      const hostId = envelope.hostId;
      await execute(
        descriptor,
        [envelope.payload],
        (payload) => handler({ hostId, payload }),
        signal,
      );
    });
    return () => {
      ended.abort();
      remove();
    };
  }

  if (id === undefined) return scope.on(service.id, key, handler);
  return scope.on(
    service.id,
    key,
    (value) => {
      if (
        value &&
        typeof value === "object" &&
        "id" in value &&
        value.id === id
      )
        return handler(value);
    },
    [id],
  );
}

function reader(scope: Reader, services: List, projection?: Projection) {
  const clients = Object.fromEntries(
    services.map((item) => [
      item.id.replace(/[-/]([a-z])/gu, (_, letter: string) =>
        letter.toUpperCase(),
      ),
      projection ? projection(scope, item) : scope.get(item.id),
    ]),
  );
  const log = (level: Level) => (message: string) => scope.log(level, message);
  return Object.freeze({
    ...clients,
    log: Object.freeze({
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
    }),
    pluginId: scope.pluginId,
    signal: scope.signal,
    on(
      path: string,
      handler: (value: unknown) => unknown,
      options?: ListenerOptions,
    ) {
      const index = path.lastIndexOf("/");
      const service = contract(services, path.slice(0, index));
      const key = path.slice(index + 1);
      const descriptor = member(service, key);
      const { kind } = descriptor;
      if (index <= 0 || (kind !== "event" && kind !== "hook"))
        throw Error("Not a listener: " + path);
      if (typeof handler !== "function") throw Error("Expected a listener");
      const { id, signal } = listenerOptions(descriptor, options);
      if (signal?.aborted) return () => {};
      const stop = listen(scope, service, key, descriptor, handler, id);
      if (!signal) return stop;
      const cancel = AbortSignal.any([signal, scope.signal]);
      const remove = () => {
        cancel.removeEventListener("abort", remove);
        stop();
      };
      if (cancel.aborted) remove();
      else cancel.addEventListener("abort", remove, { once: true });
      return remove;
    },
  });
}

export function bindImplementation(
  service: Service,
  implementation: Record<string, unknown>,
) {
  return Object.fromEntries(
    Object.entries(implementation).map(([key, fn]) => {
      const operation = member(service, key);
      if (
        typeof fn !== "function" ||
        (operation.kind !== "method" &&
          operation.kind !== "state" &&
          operation.kind !== "local")
      )
        throw Error("Invalid implementation: " + key);
      return [
        key,
        (caller: Caller | UserCaller, ...args: unknown[]) => {
          const receiver = Object.freeze(
            "userId" in caller
              ? { userId: caller.userId, signal: caller.signal }
              : { pluginId: caller.pluginId, signal: caller.signal },
          );
          const call = (...input: unknown[]): unknown =>
            Reflect.apply(fn, receiver, input);
          return operation.kind === "local"
            ? call(...args)
            : execute(operation, args, call, caller.signal);
        },
      ] as const;
    }),
  );
}

function publish(
  scope: Activation,
  service: Service,
  implementation: Record<string, unknown>,
) {
  const { id } = service;
  scope.provide(id, bindImplementation(service, implementation));
  return Object.freeze({
    whileObserved(key: string, start: (...args: unknown[]) => unknown) {
      const state = member(service, key);
      if (
        service.runtime !== "server" ||
        state.kind !== "state" ||
        typeof start !== "function"
      )
        throw Error("Expected a server state producer");
      if (!scope.produce)
        throw Error("The host does not support state producers");
      scope.produce(id, key, async (args, signal) => {
        signal.throwIfAborted();
        const input = await validateArguments(state, args);
        signal.throwIfAborted();
        await start(...input, signal);
      });
    },
    listeners(key: string) {
      const hook = member(service, key);
      if (hook.kind !== "hook") throw Error("Not a hook: " + key);
      return scope
        .listeners(id, key, "hook")
        .map((fn) =>
          Object.freeze(
            Object.assign(
              (input: unknown) => execute(hook, [input], fn, scope.signal),
              { pluginId: fn.pluginId },
            ),
          ),
        );
    },
    async emit(key: string, value: unknown) {
      const event = member(service, key);
      if (event.kind !== "event") throw Error("Not an event: " + key);
      const listeners = scope.listeners(id, key, "event");
      await execute(
        event,
        [value],
        async (input) => {
          for (const fn of listeners) await fn(input);
        },
        scope.signal,
      );
    },
    refresh(path: string) {
      const state = parseRefresh(service, path);
      for (const fn of scope.listeners(id, state.name, "state"))
        void fn(state.id).catch((error) => {
          if (!scope.signal.aborted) scope.log("warn", String(error));
        });
    },
  });
}

function liveSettings(scope: Activation, keys: readonly string[]) {
  const view = { onChange: scope.onSettingsChange };
  for (const key of keys)
    Object.defineProperty(view, key, {
      enumerable: true,
      get: () => scope.setting(key),
    });
  return Object.freeze(view);
}

export interface Definition {
  readonly services: Manifest;
}

type Projection = (scope: Reader, service: Service) => object;

export function snapshot(definition: Declarations) {
  return {
    settings: definition.settings
      ? structuredClone(definition.settings)
      : undefined,
    inject: [...(definition.inject ?? [])],
    optional: [...(definition.optional ?? [])],
    provides: [...(definition.provides ?? [])],
  };
}

export function context(
  scope: Activation,
  definition: Declarations,
  projection?: Projection,
) {
  const inject = [...(definition.inject ?? [])],
    optional = [...(definition.optional ?? [])],
    provides = [...(definition.provides ?? [])];
  const context = {
    ...reader(scope, inject, projection),
    settings: liveSettings(scope, Object.keys(definition.settings ?? {})),
    effect: scope.effect,
    provide(service: Service, implementation: Record<string, unknown>) {
      return publish(scope, contract(provides, service.id), implementation);
    },
    inject(requested: List, start: (child: object) => Cleanup | void) {
      const found = [...requested].map((service) =>
        contract(optional, service.id),
      );
      scope.follow(
        found.map((service) => service.id),
        (child) => start(reader(child, found, projection)),
      );
    },
  };
  return Object.freeze(context);
}
