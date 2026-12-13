import { declarations, type Contracts } from "../injection.js";
import { pluginEvents, type Listen, type Subscribe } from "../plugin-events.js";
import type {
  Namespaces,
  ServiceDefinition,
  ServiceInstance,
} from "../service.js";

export type OptionalImports = Namespaces | readonly ServiceDefinition[];
export type OptionalContext<T extends Namespaces> = {
  readonly signal: AbortSignal;
  on: Listen<T>;
  once: Listen<T>;
} & { readonly [K in keyof T]: ServiceInstance<T[K]> };

export type ObserveServices = (
  keys: readonly string[],
  run: (
    signal: AbortSignal,
    get: (key: string) => object | undefined,
    listen: Subscribe,
  ) => void,
) => () => void;

export function injectOptional(
  observe: ObserveServices | undefined,
  input: OptionalImports,
  setup: (
    ctx: OptionalContext<Contracts<OptionalImports>>,
  ) => void | (() => void),
) {
  if (!observe) throw Error("Requires bb Plugin SDK >=0.6.319");
  const { inject, services } = declarations(input);
  const keys = Object.values(inject);
  if (!keys.length || keys.length !== Object.keys(services).length)
    throw TypeError("Expected optional service definitions");
  for (const [name, service] of Object.entries(services)) {
    if (
      !name.trim() ||
      name in Object.prototype ||
      ["then", "local", "signal", "on", "once"].includes(name)
    )
      throw Error("Reserved optional alias: " + name);
    if (
      !service.methods ||
      !service.options ||
      !/^[a-z0-9-]+:[a-zA-Z0-9_.-]+$/.test(service.key)
    )
      throw TypeError("Expected optional service definition: " + name);
  }
  return observe(keys, (signal, get, listen) => {
    const { on, once } = pluginEvents(
      signal,
      services,
      (service, event, listener, options) =>
        listen(service, event, listener, {
          signal: options?.signal
            ? AbortSignal.any([signal, options.signal])
            : signal,
        }),
    );
    const grants = Object.fromEntries(
      Object.entries(services).map(([alias, service]) => {
        const instance = get(service.key);
        const methods = Object.keys(service.methods).map((name) => {
          const fn: unknown =
            instance && Object.hasOwn(instance, name)
              ? Reflect.get(instance, name)
              : undefined;
          if (typeof fn !== "function")
            throw Error(
              "Missing optional service method: " + alias + "." + name,
            );
          return [
            name,
            async (...args: unknown[]) => {
              signal.throwIfAborted();
              const value: unknown = await Reflect.apply(fn, instance, args);
              signal.throwIfAborted();
              return value;
            },
          ];
        });
        return [alias, Object.freeze(Object.fromEntries(methods))];
      }),
    );
    const cleanup: unknown = setup(
      Object.freeze({ ...grants, on, once, signal }) as OptionalContext<
        Contracts<OptionalImports>
      >,
    );
    if (cleanup instanceof Promise) {
      void cleanup.catch(() => {});
      throw TypeError("Optional setup must be synchronous");
    }
    if (typeof cleanup === "function") {
      const dispose = () => {
        try {
          void Promise.resolve(cleanup()).catch((error: unknown) =>
            console.error("Optional cleanup failed", error),
          );
        } catch (error) {
          console.error("Optional cleanup failed", error);
        }
      };
      if (signal.aborted) dispose();
      else signal.addEventListener("abort", dispose, { once: true });
    }
  });
}
