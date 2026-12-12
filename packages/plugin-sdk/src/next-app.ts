import { bind, legacy, slots as slotToken, type Bound } from "./injection.js";
import {
  mountServices,
  type Namespaces,
  type Clients,
  type Transport,
} from "./service.js";
import type { ClientBinding, ClientContext, StreamRead } from "./client.js";
import type { ComponentType, ReactNode } from "react";
import type {
  PluginAppBuilder,
  PluginAppDefinition,
  PluginContentScriptContext,
  PluginContentScriptDisposer,
} from "@get-bb/plugin-sdk";

/** A child outlet owned by this entry. Exclude contributors by plugin id before choosing a winner. */
export type AppOutlet<Props extends object> = (props: {
  input: Props;
  exclude?: readonly string[];
  children?: ReactNode;
}) => ReactNode;

export type AppSlots = AppServices[typeof slotToken];
interface AppServices {
  readonly [legacy]: PluginAppBuilder;
  readonly [slotToken]: {
    /** The host namespaces this local id under the owning plugin. */
    declare<Props extends object>(
      id: string,
      options?: { mode: "single" | "list" },
    ): AppOutlet<Props>;
    /** Contribute to plugin-id:slot-id. Dormant until that owner renders the outlet. */
    register<Props extends object>(
      target: `${string}:${string}`,
      registration: {
        id: string;
        order?: number;
        component: ComponentType<Props>;
      },
    ): void;
  };
}
type Imports = Readonly<Record<string, keyof AppServices>>;
export type AppContext<
  R extends Namespaces = {},
  I extends Imports = {},
> = BaseAppContext<R> & Bound<I, AppServices>;
interface BaseAppContext<R extends Namespaces> extends ClientContext {
  readonly remote: Clients<R>;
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
}): PluginAppDefinition & { readonly inject: Readonly<I> } {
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
    ) {
      if (!slots)
        throw new Error("App Context requires bb Plugin SDK 0.6.266 or newer");
      let collecting = true;
      const check = () => {
        if (!collecting) throw new Error("App Context registration is closed");
      };
      const streams = new WeakMap<object, (input: unknown) => StreamRead>();
      function binding() {
        if (!client)
          throw new Error(
            "Client services require bb Plugin SDK 0.6.271 or newer",
          );
        return client;
      }
      try {
        const services: AppServices = {
          [legacy]: app,
          [slotToken]: {
            declare(id, options) {
              check();
              return slots.declare(id, options);
            },
            register(target, registration) {
              check();
              slots.register(target, registration);
            },
          },
        };
        const ctx: BaseAppContext<R> = {
          remote: mountServices(
            options.remotes,
            transport,
            () => !collecting,
            streams,
          ),
          provide(service, model) {
            check();
            binding().provide(service, model);
          },
          service(service) {
            return binding().service(service);
          },
          observe: ((method: object, input?: unknown) => {
            const read = streams.get(method);
            if (!read)
              throw new Error(
                "Expected a stream from this app's remote namespace",
              );
            return binding().observe(read(input));
          }) as ClientContext["observe"],
          effect(id, mount) {
            check();
            if (typeof mount !== "function")
              throw new TypeError("effect requires a mount function");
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
        const result: unknown = options.apply(bind(ctx, inject, services));
        if (result instanceof Promise) {
          void result.catch(() => {});
          throw new TypeError(
            "App Context apply must be synchronous; use effect for async work",
          );
        }
      } finally {
        collecting = false;
      }
    },
  });
}
