import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** Providers augment this interface in a type-only public module. Keys are plugin-id:name. */
export interface experimental_Services {}

type ServiceKey = keyof experimental_Services & `${string}:${string}`;
type Imports = Readonly<Record<string, ServiceKey>>;
type Cleanup = () => void | Promise<void>;

/** Local services are records of asynchronous methods, never the provider's bound API. */
type Methods<T> = { [K in keyof T]: (...args: never[]) => Promise<unknown> };

export interface experimental_Context {
  readonly signal: AbortSignal;
  readonly logger: BbPluginApi["log"];
  readonly settings: BbPluginApi["settings"];
  readonly storage: BbPluginApi["storage"];
  /** Entry-only escape hatch for APIs not yet migrated. */
  readonly legacy: BbPluginApi;
  readonly on: BbPluginApi["events"]["on"];
  /** Synchronous setup; return cleanup for failed activation, replacement, disable or shutdown. */
  effect(setup: () => Cleanup): void;
  provide<K extends ServiceKey>(
    key: K,
    methods: experimental_Services[K] & Methods<experimental_Services[K]>,
  ): void;
  /** Look up an optional service at point of use, not once at activation. */
  get<K extends ServiceKey>(key: K): experimental_Services[K] | undefined;
}

interface Binding {
  signal: AbortSignal;
  get(key: string): unknown;
  provide(key: string, methods: object): void;
}

interface Definition {
  readonly experimental_apiVersion: "context-preview.1";
  readonly inject: Imports;
  apply(bb: BbPluginApi, binding: Binding): void | Promise<void>;
}

type Injected<I extends Imports> = {
  readonly [K in keyof I]: experimental_Services[I[K]];
};

/** Opt a server entry into the context preview. Required services are bound by alias. */
export function experimental_definePlugin<
  const I extends Imports = {},
>(options: {
  inject?: I;
  apply(ctx: experimental_Context & Injected<I>): void | Promise<void>;
}): Definition {
  const inject = Object.freeze({ ...options.inject });
  return Object.freeze({
    experimental_apiVersion: "context-preview.1",
    inject,
    apply(bb: BbPluginApi, binding: Binding) {
      const { signal } = binding;
      function assertLive() {
        signal.throwIfAborted();
      }
      const ctx: experimental_Context = {
        signal,
        logger: bb.log,
        storage: bb.storage,
        settings: bb.settings,
        legacy: bb,
        on(event, handler) {
          assertLive();
          bb.events.on(event, handler);
        },
        effect(setup) {
          assertLive();
          const cleanup = setup();
          if (typeof cleanup !== "function")
            throw new TypeError("effect must return a cleanup function");
          bb.onDispose(cleanup);
        },
        provide(key, methods) {
          assertLive();
          binding.provide(key, methods);
        },
        get<K extends ServiceKey>(key: K) {
          assertLive();
          return binding.get(key) as experimental_Services[K] | undefined;
        },
      };
      for (const [alias, key] of Object.entries(inject)) {
        if (alias in ctx) throw new Error("Reserved Context alias: " + alias);
        const value = binding.get(key);
        if (value === undefined) throw new Error("Missing service: " + key);
        Object.defineProperty(ctx, alias, { value, enumerable: true });
      }
      return options.apply(ctx as experimental_Context & Injected<I>);
    },
  });
}

/** Run with createFakePluginHost; supply test doubles for required or optional services. */
export function experimental_testFactory(
  entry: Definition,
  services: Partial<experimental_Services> = {},
) {
  return async (bb: BbPluginApi) => {
    const controller = new AbortController();
    bb.onDispose(() => controller.abort());
    const provided = new Map<string, object>();
    await entry.apply(bb, {
      signal: controller.signal,
      get: (key) => provided.get(key) ?? services[key as ServiceKey],
      provide: (key, value) => {
        if (provided.has(key)) throw new Error("Duplicate service: " + key);
        provided.set(key, value);
      },
    });
  };
}
