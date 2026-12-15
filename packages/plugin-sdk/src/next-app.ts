import {
  bind,
  legacy,
  threads,
  slots as slotToken,
  declarations,
  type Grants,
  type Named,
  type Contracts,
  type Bound,
} from "./injection.js";
import {
  type ServiceDefinition,
  type AppClients,
  type Transport,
} from "./service.js";
import type { AppProducts, ClientBinding, ClientContext } from "./client.js";
import type { AppSlots } from "./slot-contracts.js";
export type { AppSlots, AppOutlet } from "./slot-contracts.js";
import type {
  PluginAppBuilder,
  PluginAppDefinition,
  PluginContentScriptContext,
  PluginContentScriptDisposer,
} from "@get-bb/plugin-sdk";

interface AppServices extends Omit<AppProducts, "@bb/realtime"> {
  readonly [legacy]: PluginAppBuilder;
  readonly [threads]: ClientBinding["threads"];
  readonly [slotToken]: AppSlots;
}
import type { ServiceEvents } from "./plugin-events.js";
export type AppInjection = keyof AppServices;
export type AppImports = Imports;
type Imports = Grants<keyof AppServices, ServiceDefinition>;
export type AppContext<I extends Imports = {}> = BaseAppContext &
  Bound<Named<I>, AppServices> &
  AppClients<Contracts<I>> &
  ServiceEvents<Contracts<I>>;
interface BaseAppContext extends ClientContext {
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
export function defineAppPlugin<const I extends Imports = {}>(options: {
  inject?: I;
  apply(ctx: AppContext<I>): void;
}): PluginAppDefinition & {
  readonly inject: Readonly<Record<string, string>>;
  readonly contextType?: AppContext<I>;
} {
  const { inject, services: contracts } = declarations(options.inject, "app");
  return Object.freeze({
    inject,
    __bbPluginApp: true as const,
    direct: true,
    apiVersion: "context-preview.1",
    setup(
      app: PluginAppBuilder,
      slots?: AppServices[typeof slotToken],
      transport?: Transport,
      client?: ClientBinding,
      capture?: (context: AppContext<I>) => void,
    ) {
      if (!slots) throw new Error("Requires bb Plugin SDK >=0.6.266");
      let collecting = true;
      const check = () => {
        if (!collecting) throw new Error("App registration closed");
      };

      function binding() {
        if (!client) throw new Error("Requires bb Plugin SDK >=0.6.271");
        return client;
      }
      try {
        const { "@bb/realtime": _legacy, ...visible } = client?.products ?? {};
        const services: Partial<AppServices> = {
          ...visible,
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
              return Reflect.apply(slots.register, slots, [
                target,
                registration,
              ]);
            },
          },
        };
        const projection = client?.bindPlugin?.(
          contracts,
          transport,
          () => !collecting,
        );
        if (!projection && (client || Object.keys(contracts).length))
          throw new Error("Requires bb Plugin SDK >=0.6.313");
        if (Object.hasOwn(inject, "remote"))
          throw Error("Reserved Context alias: remote");
        const ctx: BaseAppContext = {
          ...projection?.hooks,
          provide(service, model) {
            check();
            binding().provide(service, model);
          },
          service(service) {
            return binding().service(service);
          },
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
        const context = bind(
          ctx,
          inject,
          services,
          (_key, alias) => projection?.clients[alias],
        ) as AppContext<I>;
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
