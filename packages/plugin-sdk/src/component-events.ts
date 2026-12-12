import type {
  StandardSchemaV1InferInput,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";
import {
  scoped,
  type ServiceDefinition,
  type Namespaces,
  type ServiceClient,
} from "./service.js";

import { localEvents, type Handler } from "./local-events.js";
type EventsFor<S> = S extends ServiceDefinition
  ? NonNullable<S["options"]["events"]>
  : never;
type Signals<T> = {
  [K in keyof T & string]: `${K}/${keyof EventsFor<T[K]> & string}`;
}[keyof T & string];
type Schema<T, N> = N extends `${infer K extends keyof T & string}/${infer E}`
  ? EventsFor<T[K]>[E & keyof EventsFor<T[K]>]
  : never;
export type ListenerOptions = { signal?: AbortSignal };
export interface Listen<T> {
  <N extends Signals<T>>(
    name: N,
    handler: (
      value: StandardSchemaV1InferOutput<Schema<T, N>>,
    ) => void | Promise<void>,
    options?: ListenerOptions,
  ): () => void;
}
export interface Publish<T> {
  <N extends Signals<T>>(
    name: N,
    value: StandardSchemaV1InferInput<Schema<T, N>>,
  ): Promise<void>;
}
export type PrivateEvents = {
  [K in keyof import("./next.js").Events & `local/${string}`]: Extract<
    import("./next.js").Events[K],
    Handler
  >;
};
export type LocalEvents = ReturnType<typeof localEvents<PrivateEvents>>;

type Commands<S extends ServiceDefinition> = {
  [
    K in keyof ServiceClient<S> as S["methods"][K] extends { state: true }
      ? never
      : K
  ]: ServiceClient<S>[K];
};
export type Shared<I extends Namespaces, C> = {
  readonly runtime: "shared";
  readonly inject: I;
  apply(
    ctx: { readonly [K in keyof I]: Commands<I[K]> } & {
      on: Listen<I>;
      once: Listen<I>;
      readonly signal: AbortSignal;
    },
    config: C,
  ): void;
};
export type ServiceEvents<I, P = {}> = LocalEvents & {
  use<S extends Namespaces, C>(
    component: Shared<S, C> & (I extends S ? unknown : never),
    ...config: undefined extends C
      ? [config?: NoInfer<C>]
      : [config: NoInfer<C>]
  ): () => void;
  on: Listen<I & P>;
  once: Listen<I & P>;
  emit: Publish<P>;
};

type Listener = (...args: unknown[]) => unknown;
export type Subscribe = (
  service: ServiceDefinition,
  event: string,
  handler: Listener,
  options?: ListenerOptions,
) => () => void;
export function componentEvents(
  signal: AbortSignal,
  services: Namespaces,
  subscribe: Subscribe,
  lifecycle?: (
    name: string,
    fn: Listener,
    options?: ListenerOptions,
  ) => () => void,
  published?: Namespaces,
  publish?: (
    service: ServiceDefinition,
    name: string,
    value: unknown,
  ) => Promise<void>,
) {
  for (const alias of [
    ...Object.keys(services),
    ...Object.keys(published ?? {}),
  ]) {
    if (
      !alias.trim() ||
      alias.includes("/") ||
      alias === "local" ||
      (published &&
        Object.hasOwn(services, alias) &&
        Object.hasOwn(published, alias))
    )
      throw Error("Invalid event namespace: " + alias);
  }
  const local = localEvents<Record<string, Handler>>(signal);
  function listen(name: string, fn: Listener, options?: ListenerOptions) {
    signal.throwIfAborted();
    if (name.startsWith("local/")) return local.on(name, fn);
    const [alias, ...rest] = name.split("/");
    const service =
      services[alias!] ??
      (published && Object.hasOwn(published, alias!)
        ? published[alias!]
        : undefined);
    if (service && Object.hasOwn(service.options.events ?? {}, rest.join("/")))
      return subscribe(service, rest.join("/"), fn, options);
    if (!lifecycle || !rest.length) throw Error("Undeclared event: " + name);
    return lifecycle(name.replace("/", "."), fn, options);
  }
  return {
    ...local,
    use(
      this: Record<string, Record<string, unknown>>,
      component: Shared<Namespaces, unknown>,
      config: unknown,
    ) {
      signal.throwIfAborted();
      const controller = new AbortController();
      const lifetime = AbortSignal.any([signal, controller.signal]);
      const stop = () => controller.abort();
      if (component.runtime !== "shared")
        throw Error("Expected shared component");
      const names = Object.keys(component.inject);
      const listenTo =
        (once: boolean) =>
        (name: string, handler: Listener, options?: ListenerOptions) => {
          const [alias, event] = name.split(/\/(.*)/);
          if (
            !alias ||
            !event ||
            !names.includes(alias) ||
            !Object.hasOwn(services[alias]!.options.events ?? {}, event) ||
            !Object.hasOwn(component.inject[alias]!.options.events ?? {}, event)
          )
            throw Error("Undeclared component event: " + name);
          const child = scoped(lifetime, options);
          const off = listen(
            name,
            (...args) => {
              if (once) off();
              return handler(...args);
            },
            { signal: child },
          );
          return off;
        };
      const grants = Object.fromEntries(
        names.map((alias) => {
          const service = services[alias];
          if (!service || service.key !== component.inject[alias]!.key)
            throw Error("Missing component service: " + alias);
          const requested = component.inject[alias]!.methods;
          const commands = Object.entries(service.methods).filter(
            ([key, method]) => {
              const allowed = requested[key];
              return (
                method.kind === "remote" &&
                !method.state &&
                Object.hasOwn(requested, key) &&
                allowed?.kind === "remote" &&
                !allowed.state
              );
            },
          );
          return [
            alias,
            Object.freeze(
              Object.fromEntries(
                commands.map(([key]) => {
                  const call = this[alias]![key];
                  if (typeof call !== "function")
                    throw Error("Missing component command: " + key);
                  return [
                    key,
                    async (input?: unknown, options?: ListenerOptions) => {
                      const signal = scoped(lifetime, options);
                      const value: unknown = await Reflect.apply(
                        call,
                        undefined,
                        [input, { signal }],
                      );
                      signal.throwIfAborted();
                      return value;
                    },
                  ];
                }),
              ),
            ),
          ];
        }),
      );
      try {
        const result: unknown = component.apply(
          {
            ...grants,
            signal: lifetime,
            on: listenTo(false),
            once: listenTo(true),
          } as Parameters<typeof component.apply>[0],
          config,
        );
        if (result instanceof Promise) {
          void result.catch(() => {});
          throw Error("Shared apply must be synchronous");
        }
      } catch (error) {
        stop();
        throw error;
      }
      return stop;
    },
    on: listen,
    once(name: string, fn: Listener, options?: ListenerOptions) {
      let off: (() => void) | undefined;
      let called = false;
      off = listen(
        name,
        (...args) => {
          if (called) return;
          called = true;
          off?.();
          return fn(...args);
        },
        options,
      );
      if (called) off();
      return off;
    },
    async emit(name: string, ...args: unknown[]) {
      if (name.startsWith("local/"))
        return Reflect.apply(local.emit, local, [name, ...args]);
      const [alias, ...rest] = name.split("/");
      if (!published || !publish || !Object.hasOwn(published, alias!))
        throw Error("Expected an owned service");
      return publish(published[alias!]!, rest.join("/"), args[0]);
    },
  };
}
