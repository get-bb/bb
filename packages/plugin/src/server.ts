import {
  describeServices,
  type Settings,
  type Values,
  type Manifest,
  type Service,
  type Member,
} from "./contract.js";
import type {
  Caller,
  Implementation,
  Listeners,
  Provider,
  ServiceClient,
} from "./surface.js";
import { parseRefresh } from "./refresh.js";
import { execute } from "./execute.js";

type List = readonly Service[];
type Alias<Name extends string> = Name extends `${infer First}/${infer Rest}`
  ? `${Alias<First>}${Capitalize<Alias<Rest>>}`
  : Name extends `${infer First}-${infer Rest}`
    ? `${First}${Capitalize<Alias<Rest>>}`
    : Name;
type Subscriptions<I extends List> = {
  [S in I[number] as S["id"]]: Listeners<S>;
};
type Paths<I extends List> = {
  [K in keyof Subscriptions<I>]: keyof Subscriptions<I>[K];
}[keyof Subscriptions<I>] &
  string;
type Handler<I extends List, Name extends string> = {
  [K in keyof Subscriptions<I>]: Name extends keyof Subscriptions<I>[K]
    ? Subscriptions<I>[K][Name]
    : never;
}[keyof Subscriptions<I>];
type Level = "debug" | "info" | "warn" | "error";
type Cleanup = () => void | Promise<void>;
type Effect = () => Cleanup | void;
type ReadContext<I extends List> = {
  readonly [S in I[number] as Alias<S["id"]>]: ServiceClient<S, "server">;
} & Caller & {
    readonly log: Readonly<Record<Level, (message: string) => void>>;
    on<Name extends Paths<I>>(
      name: Name,
      handler: Handler<I, Name>,
    ): () => void;
  };
export type Context<
  I extends List,
  O extends List,
  P extends List,
  D extends Settings = {},
> = ReadContext<I> & {
  readonly settings: Values<D> & {
    onChange(fn: (next: Values<D>, previous: Values<D>) => void): () => void;
  };
  provide<S extends P[number]>(
    service: S,
    implementation: Implementation<NoInfer<S>>,
  ): Provider<S>;
  inject<const T extends readonly O[number][]>(
    services: T,
    start: (child: ReadContext<T>) => void | Cleanup,
  ): void;
  effect(start: Effect): void;
};

interface Reader extends Caller {
  get(id: string): object;
  log(level: Level, message: string): void;
  on(id: string, name: string, fn: (value: unknown) => unknown): () => void;
}
interface Activation extends Reader {
  setting(key: string): unknown;
  onSettingsChange(fn: (next: object, previous: object) => void): () => void;
  provide(
    id: string,
    methods: Record<string, (caller: Caller, ...args: unknown[]) => unknown>,
  ): void;
  listeners(
    id: string,
    name: string,
    kind: "event" | "hook" | "state",
  ): ReadonlyArray<(input: unknown) => Promise<unknown>>;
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

function reader(scope: Reader, services: List) {
  const clients = Object.fromEntries(
    services.map(({ id }) => [
      id.replace(/[-/]([a-z])/gu, (_, letter: string) => letter.toUpperCase()),
      scope.get(id),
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
    on(path: string, handler: (value: unknown) => unknown) {
      const index = path.lastIndexOf("/");
      const service = contract(services, path.slice(0, index));
      const key = path.slice(index + 1);
      const { kind } = member(service, key);
      if (index <= 0 || (kind !== "event" && kind !== "hook"))
        throw Error("Not a listener: " + path);
      return scope.on(service.id, key, handler);
    },
  });
}

function publish(
  scope: Activation,
  service: Service,
  implementation: Record<string, unknown>,
) {
  const methods = Object.fromEntries(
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
        (caller: Caller, ...args: unknown[]) => {
          const receiver = Object.freeze({
            pluginId: caller.pluginId,
            signal: caller.signal,
          });
          const call = (...input: unknown[]): unknown =>
            Reflect.apply(fn, receiver, input);
          return operation.kind === "local"
            ? call(...args)
            : execute(operation, args, call, caller.signal);
        },
      ] as const;
    }),
  );
  const { id } = service;
  scope.provide(id, methods);
  return Object.freeze({
    listeners(key: string) {
      const hook = member(service, key);
      if (hook.kind !== "hook") throw Error("Not a hook: " + key);
      return scope
        .listeners(id, key, "hook")
        .map(
          (fn) => (input: unknown) => execute(hook, [input], fn, scope.signal),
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

export function definePlugin<
  const I extends List = readonly [],
  const O extends List = readonly [],
  const P extends List = readonly [],
  const D extends Settings = {},
>(definition: {
  readonly settings?: D;
  readonly inject?: I;
  readonly optional?: O;
  readonly provides?: P;
  apply(ctx: Context<I, O, P, D>): void | Promise<void>;
}): Definition {
  const inject = [...(definition.inject ?? [])],
    optional = [...(definition.optional ?? [])],
    provides = [...(definition.provides ?? [])];
  const { apply } = definition;
  return Object.freeze({
    services: describeServices({
      inject,
      optional,
      provides,
      settings: definition.settings,
    }),
    apply(scope: Activation) {
      const context = {
        ...reader(scope, inject),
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
            (child) => start(reader(child, found)),
          );
        },
      };
      return apply(Object.freeze(context) as unknown as Context<I, O, P, D>);
    },
  });
}
