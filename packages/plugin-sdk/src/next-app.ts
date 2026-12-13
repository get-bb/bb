import {
  bind,
  legacy,
  threads,
  slots as slotToken,
  type Bound,
} from "./injection.js";
import {
  mountServices,
  type Namespaces,
  type AppClients,
  type Transport,
} from "./service.js";
import type {
  AppProducts,
  ClientBinding,
  ClientContext,
  StreamRead,
} from "./client.js";
import type { AppSlots } from "./slot-contracts.js";
export type { AppSlots, AppOutlet } from "./slot-contracts.js";
import type {
  PluginAppBuilder,
  PluginAppDefinition,
  PluginContentScriptContext,
  PluginContentScriptDisposer,
} from "@get-bb/plugin-sdk";

interface AppServices extends AppProducts {
  readonly [legacy]: PluginAppBuilder;
  readonly [threads]: ClientBinding["threads"];
  readonly [slotToken]: AppSlots;
}
type Imports = Readonly<Record<string, keyof AppServices>>;
export type AppContext<
  R extends Namespaces = {},
  I extends Imports = {},
> = BaseAppContext<R> & Bound<I, AppServices>;
interface BaseAppContext<R extends Namespaces> extends ClientContext {
  readonly remote: {
    readonly [K in keyof R]: AppClients<R>[K] &
      (R[K]["options"] extends { events?: infer E }
        ? keyof E extends never
          ? {}
          : {
              $on<N extends keyof E & string>(
                name: N,
                handler: (
                  value: E[N] extends import("@get-bb/plugin-sdk").StandardSchemaV1
                    ? import("@get-bb/plugin-sdk").StandardSchemaV1InferOutput<
                        E[N]
                      >
                    : never,
                ) => void,
                options?: { signal?: AbortSignal },
              ): () => void;
            }
        : {});
  };
  /** Run at activation, not collection. The entry signal aborts before reverse-order cleanup. */
  effect(
    id: string,
    mount: (
      scope: Pick<
        PluginContentScriptContext,
        "pluginId" | "generation" | "signal"
      >,
    ) => PluginContentScriptDisposer | Promise<PluginContentScriptDisposer>,
  ): void;
}

/** Opt one bb.app entry into Context without changing its bundle ABI. */
export function defineAppPlugin<
  const R extends Namespaces = {},
  const I extends Imports = {},
>(options: {
  inject?: I;
  remotes?: R;
  apply(ctx: AppContext<R, I>): void;
}): PluginAppDefinition & {
  readonly inject: Readonly<I>;
  readonly contextType?: AppContext<R, I>;
} {
  const inject = Object.freeze({ ...options.inject }) as Readonly<I>;
  return Object.freeze({
    inject,
    __bbPluginApp: true as const,
    apiVersion: "context-preview.1",
    setup(
      app: PluginAppBuilder,
      slots?: AppServices[typeof slotToken],
      transport?: Transport,
      client?: ClientBinding,
      capture?: (context: AppContext<R, I>) => void,
    ) {
      if (!slots) throw new Error("Requires bb Plugin SDK >=0.6.266");
      let collecting = true;
      const check = () => {
        if (!collecting) throw new Error("App registration closed");
      };
      const streams = new WeakMap<object, (input: unknown) => StreamRead>();
      function binding() {
        if (!client) throw new Error("Requires bb Plugin SDK >=0.6.271");
        return client;
      }
      try {
        const services: Partial<AppServices> = {
          ...client?.products,
          [legacy]: app,
          get [threads]() {
            return binding().threads;
          },
          [slotToken]: {
            declare(id, options) {
              check();
              return slots.declare(id, options);
            },
            register(target: unknown, registration: object) {
              check();
              Reflect.apply(slots.register, slots, [target, registration]);
            },
          },
        };
        const ctx: BaseAppContext<R> = {
          remote: mountServices(
            options.remotes,
            transport,
            () => !collecting,
            streams,
            client,
          ) as unknown as AppContext<R>["remote"],
          provide(service, model) {
            check();
            binding().provide(service, model);
          },
          service(service) {
            return binding().service(service);
          },
          observe: ((method: object, input?: unknown) => {
            const read = streams.get(method);
            if (!read) throw new Error("Expected an owned stream");
            return binding().observe(read(input));
          }) as ClientContext["observe"],
          effect(id, mount) {
            check();
            if (typeof mount !== "function")
              throw new TypeError("Expected effect callback");
            app.contentScripts.register({
              id,
              async mount({ pluginId, generation, signal }) {
                const cleanup = await mount({ pluginId, generation, signal });
                if (typeof cleanup !== "function")
                  throw new TypeError("effect must return a cleanup function");
                return cleanup;
              },
            });
          },
        };
        const context = bind<BaseAppContext<R>, I, AppServices>(
          ctx,
          inject,
          services,
        );
        const result: unknown = options.apply(context);
        if (result instanceof Promise) {
          void result.catch(() => {});
          throw new TypeError("App apply must be synchronous");
        }
        capture?.(context);
      } finally {
        collecting = false;
      }
    },
  });
}
