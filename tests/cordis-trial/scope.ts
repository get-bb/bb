import {
  definePlugin,
  defineService,
  observable,
  remote,
  state,
  type Context,
  type Observable,
  type ServerInjection,
  type ServiceDefinition,
} from "@get-bb/plugin-sdk/next";
import type {
  StandardSchemaV1,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";

type Schema = StandardSchemaV1;
type Wire = { readonly wire?: string };

const nothing: StandardSchemaV1<null, null> = {
  "~standard": {
    version: 1,
    vendor: "bb",
    validate: (value) =>
      value === null
        ? { value }
        : { issues: [{ message: "Expected no input" }] },
  },
};

export function cell<const O extends Schema>(output: O, options?: Wire) {
  return {
    kind: "cell" as const,
    member: state({ input: nothing, output, method: options?.wire }),
  };
}

export function call<const I extends Schema, const O extends Schema>(
  input: I,
  output: O,
  options?: Wire,
) {
  return {
    kind: "call" as const,
    member: remote({ input, output, method: options?.wire }),
  };
}

export function event<const S extends Schema>(schema: S, options?: Wire) {
  return { kind: "event" as const, member: schema, wire: options?.wire };
}

type Member =
  | { readonly kind: "cell" | "call"; readonly member: object }
  | { readonly kind: "event"; readonly member: Schema; readonly wire?: string };
type MethodsOf<M> = {
  readonly [
    K in keyof M as M[K] extends { kind: "event" } ? never : K
  ]: M[K] extends { member: infer T } ? T : never;
};
type EventsOf<M> = {
  readonly [
    K in keyof M as M[K] extends { kind: "event" } ? K : never
  ]: M[K] extends { member: infer T extends Schema } ? T : never;
};
type Defined<K extends ServiceDefinition["key"], M> =
  MethodsOf<M> extends infer Methods extends ServiceDefinition["methods"]
    ? EventsOf<M> extends infer Events extends Readonly<Record<string, Schema>>
      ? ServiceDefinition<Methods, Events> & { readonly key: K }
      : never
    : never;

export function service<
  const K extends ServiceDefinition["key"],
  const M extends Readonly<Record<string, Member>>,
>(key: K, members: M): Defined<K, M> {
  const methods: Record<string, object> = {};
  const events: Record<string, Schema> = {};
  const channels: Record<string, string> = {};
  for (const [name, value] of Object.entries(members)) {
    if (value.kind === "event") {
      events[name] = value.member;
      if (value.wire !== undefined) channels[name] = value.wire;
    } else methods[name] = value.member;
  }
  return defineService(key, methods as ServiceDefinition["methods"], {
    events,
    channels,
  }) as unknown as Defined<K, M>;
}

type CoreName = ServerInjection extends infer K
  ? K extends `@bb/${infer N}`
    ? N
    : never
  : never;
type Inject = readonly (CoreName | ServiceDefinition)[];
type Provides = readonly ServiceDefinition[];
type NameOf<S> = S extends { key: `${string}:${infer N}` } ? N : never;
type Published<P extends Provides> = {
  readonly [S in P[number] as NameOf<S>]: S;
};

type Dispose = () => Promise<void>;
type Cleanup = () => void | Promise<void>;
type Setup = () => Cleanup | Iterable<Cleanup> | void;

export interface Stored<T> extends Observable<T> {
  set(next: T): Promise<void>;
}
export interface Loop {
  wake(key?: string): void;
}
type Pass = (
  due: ReadonlySet<string> | "all",
  signal: AbortSignal,
) => Promise<boolean>;

interface Composable<I extends Inject, P extends Provides> {
  effect(setup: Setup): Dispose;
  use<CI extends Inject, CP extends Provides, C>(
    child: Component<CI, CP, C> &
      ([Exclude<Extract<CI[number], string>, I[number]>] extends [never]
        ? unknown
        : { missingGrant: Exclude<Extract<CI[number], string>, I[number]> }) &
      ([CP[number]["key"]] extends [P[number]["key"]] ? unknown : never),
    ...config: undefined extends C ? [config?: C] : [config: C]
  ): Dispose;
}
type Uses<I extends Inject, N extends CoreName, T> = [N] extends [I[number]]
  ? T
  : unknown;

export type Scope<
  I extends Inject = readonly [],
  P extends Provides = readonly [],
> = Omit<Context<I, Published<P>>, "effect" | "use" | "inject"> &
  Composable<I, P> &
  Uses<
    I,
    "storage",
    {
      stored<S extends Schema>(
        key: string,
        schema: S,
        initial: StandardSchemaV1InferOutput<S>,
      ): Promise<Stored<StandardSchemaV1InferOutput<S>>>;
    }
  > &
  Uses<
    I,
    "background" | "logger",
    {
      loop(
        name: string,
        setup: (ctx: Scope<I, P>, wake: Loop["wake"]) => Pass,
      ): Loop;
    }
  >;

export interface Component<I extends Inject, P extends Provides, C> {
  readonly inject?: I;
  readonly provides?: P;
  apply(ctx: Scope<I, P>, config: C): void | Promise<void>;
}

export function component<
  const I extends Inject = readonly [],
  const P extends Provides = readonly [],
  C = undefined,
>(options: Component<I, P, C>): Component<I, P, C> {
  return Object.freeze({ ...options });
}

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

type Listen = (
  name: string,
  handler: (...args: never[]) => unknown,
  options?: { signal?: AbortSignal },
) => () => void;
type Base = Context<readonly ["background", "logger", "storage"]> &
  Record<string, unknown>;
type AnyComponent = Component<Inject, Provides, unknown>;
interface Realm {
  readonly base: Base;
  readonly pending: Set<Promise<void>>;
  activating: boolean;
}

const nameOf = (item: string | ServiceDefinition) =>
  typeof item === "string" ? item : item.key.slice(item.key.indexOf(":") + 1);

function openScope(
  realm: Realm,
  parent: AbortSignal,
  grants: { inject: Inject; provides: Provides },
  values: Readonly<Record<string, unknown>>,
  listeners: Readonly<Record<string, { on: Listen; once: Listen }>>,
) {
  const { base } = realm;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([parent, lifetime.signal]);
  const owned = new Set<Dispose>();
  let closing: Promise<void> | undefined;

  async function drain(steps: Iterable<Cleanup>) {
    const errors: unknown[] = [];
    for (const step of [...steps].reverse()) {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Cleanup failed");
  }
  function dispose() {
    lifetime.abort();
    return (closing ??= drain(owned));
  }
  function effect(setup: Setup): Dispose {
    signal.throwIfAborted();
    const steps: Cleanup[] = [];
    try {
      const result = setup();
      if (typeof result === "function") steps.push(result);
      else if (result) for (const step of result) steps.push(step);
    } catch (error) {
      void drain(steps).catch((failure: unknown) => console.error(failure));
      throw error;
    }
    let done: Promise<void> | undefined;
    const undo = () => {
      owned.delete(undo);
      return (done ??= drain(steps));
    };
    owned.add(undo);
    return undo;
  }
  const listen =
    (kind: "on" | "once"): Listen =>
    (name, handler, options) => {
      const source = listeners[name.split("/")[0]!] ?? base;
      const scope = options?.signal
        ? AbortSignal.any([signal, options.signal])
        : signal;
      const undo = effect(() =>
        (source[kind] as Listen)(name, handler, { ...options, signal: scope }),
      );
      return () => void undo();
    };
  function publishes(name: string) {
    if (!grants.provides.some((item) => nameOf(item) === name))
      throw Error("Service is not provided by this scope: " + name);
  }

  function use(child: AnyComponent, config?: unknown): Dispose {
    const inject = child.inject ?? [];
    const provides = child.provides ?? [];
    const late: ServiceDefinition[] = [];
    for (const item of inject) {
      if (grants.inject.some((held) => sameGrant(held, item))) continue;
      if (typeof item === "string")
        throw Error("Entry does not grant this child: " + item);
      late.push(item);
    }
    for (const item of provides)
      if (!grants.provides.some((held) => held.key === item.key))
        throw Error("Entry does not provide: " + item.key);
    function start(
      until: AbortSignal,
      arrived: Readonly<Record<string, unknown>>,
      source?: { on: Listen; once: Listen },
    ) {
      const names = late.map(nameOf);
      const scope = openScope(
        realm,
        until,
        { inject, provides },
        { ...values, ...arrived },
        source
          ? {
              ...listeners,
              ...Object.fromEntries(names.map((name) => [name, source])),
            }
          : listeners,
      );
      try {
        const result = child.apply(scope.ctx as never, config);
        if (result) {
          const ready = result.catch(async (error: unknown) => {
            await scope.dispose();
            throw error;
          });
          if (realm.activating) realm.pending.add(ready);
          else void ready.catch((error: unknown) => console.error(error));
        }
      } catch (error) {
        void scope.dispose().catch((e: unknown) => console.error(e));
        throw error;
      }
      return scope.dispose;
    }
    if (!late.length) return effect(() => start(signal, {}));
    return effect(() =>
      base.inject(late, (arrived) =>
        start(arrived.signal, { ...arrived }, arrived as never),
      ),
    );
  }

  async function stored(key: string, schema: Schema, initial: unknown) {
    const saved = await base.storage.kv.get<unknown>(key);
    const parsed = await schema["~standard"].validate(saved);
    signal.throwIfAborted();
    const value = observable(parsed.issues ? initial : parsed.value);
    return {
      getSnapshot: value.getSnapshot,
      subscribe: value.subscribe,
      async set(next: unknown) {
        signal.throwIfAborted();
        await base.storage.kv.set(key, next);
        value.set(next);
      },
    };
  }

  function loop(
    name: string,
    setup: (ctx: object, wake: Loop["wake"]) => Pass,
  ): Loop {
    const keys = new Set<string>();
    let all = true;
    let notify: (() => void) | undefined;
    const wake = (key?: string) => {
      if (key === undefined) all = true;
      else keys.add(key);
      notify?.();
    };
    base.background.service(name, async (run) => {
      const attempt = openScope(realm, run.signal, grants, values, listeners);
      all = true;
      let delay = RETRY_MIN_MS;
      try {
        const pass = setup(attempt.ctx, wake);
        while (!run.signal.aborted) {
          const due = all ? "all" : new Set(keys);
          all = false;
          keys.clear();
          let settled = false;
          try {
            settled = await pass(due, run.signal);
          } catch (error) {
            if (!run.signal.aborted)
              base.logger.warn(
                `${name} failed; retrying: ${error instanceof Error ? error.message : String(error)}`,
              );
          }
          if (run.signal.aborted) break;
          if (settled) delay = RETRY_MIN_MS;
          const woken = all || keys.size > 0;
          if (!settled) all = true;
          if (woken) continue;
          const timedOut = await new Promise<boolean>((resolve) => {
            const timer = settled ? undefined : setTimeout(finish, delay, true);
            function finish(expired: unknown) {
              clearTimeout(timer);
              run.signal.removeEventListener("abort", finish);
              resolve(expired === true);
            }
            notify = () => finish(false);
            run.signal.addEventListener("abort", finish, { once: true });
          });
          notify = undefined;
          if (timedOut) delay = Math.min(delay * 2, RETRY_MAX_MS);
        }
      } finally {
        await attempt.dispose();
      }
    });
    return { wake };
  }

  const ctx: Record<string, unknown> = {
    pluginId: base.pluginId,
    remote: base.remote,
    discover: base.discover,
    get: base.get,
    parallel: base.parallel,
    serial: base.serial,
    bail: base.bail,
    waterfall: base.waterfall,
    signal,
    on: listen("on"),
    once: listen("once"),
    effect,
    use,
    provide(target: string | ServiceDefinition, implementation: never) {
      publishes(typeof target === "string" ? target : nameOf(target));
      return base.provide(target as never, implementation);
    },
    emit(name: string, ...args: unknown[]) {
      if (!name.startsWith("local/")) publishes(name.split("/")[0]!);
      return Reflect.apply(base.emit, base, [name, ...args]) as Promise<void>;
    },
  };
  for (const item of grants.inject) {
    const name = nameOf(item);
    if (name.includes("/")) continue;
    if (name in ctx) throw Error("Reserved Context alias: " + name);
    ctx[name] = values[name];
  }
  const holds = (name: string) => grants.inject.includes(name as CoreName);
  if (holds("storage")) ctx.stored = stored;
  if (holds("background") && holds("logger")) ctx.loop = loop;
  return { ctx, dispose };
}

function sameGrant(
  left: string | ServiceDefinition,
  right: string | ServiceDefinition,
) {
  return typeof left === "string" || typeof right === "string"
    ? left === right
    : left.key === right.key;
}

export function plugin<
  const I extends Inject = readonly [],
  const P extends Provides = readonly [],
>(root: Component<I, P, undefined>) {
  const inject: Inject = root.inject ?? [];
  const provides: Provides = root.provides ?? [];
  return definePlugin({
    inject,
    provides: Object.fromEntries(provides.map((item) => [nameOf(item), item])),
    async apply(context) {
      const base = context as unknown as Base;
      const realm: Realm = { base, pending: new Set(), activating: true };
      const values = Object.fromEntries(
        inject.map((item) => [nameOf(item), base[nameOf(item)]]),
      );
      const scope = openScope(
        realm,
        base.signal,
        { inject, provides },
        values,
        {},
      );
      base.effect(() => scope.dispose);
      await root.apply(scope.ctx as never, undefined);
      while (realm.pending.size) {
        const batch = [...realm.pending];
        await Promise.all(batch);
        for (const ready of batch) realm.pending.delete(ready);
      }
      realm.activating = false;
    },
  });
}
