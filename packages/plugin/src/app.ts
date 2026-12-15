import {
  createElement,
  useMemo,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import type { PluginAppDefinition } from "@get-bb/plugin-sdk";
import type {
  Cleanup,
  Client,
  Implementation,
  Injected,
  Observable,
  On,
  Service,
  Slot,
} from "./contract.js";
import { checkEntry } from "./entry.js";

export type AppContext<
  D extends readonly Service[] = readonly [],
  P extends readonly Service[] = readonly [],
  O extends readonly Service[] = readonly [],
> = Injected<D, "app"> & {
  readonly pluginId: string;
  /** Ends when this version of the app entry is replaced or removed. */
  readonly signal: AbortSignal;
  readonly log: Pick<Console, "debug" | "info" | "warn" | "error">;
  readonly on: On<D>;
  /** Provide a service with `local` members. A service with only slots needs no call. */
  provide<T extends P[number]>(
    service: T,
    implementation: Implementation<NoInfer<T>>,
  ): void;
  /** Start work once this version is live, and clean it up when it is replaced. */
  effect(start: () => Cleanup | void): void;
  /** Follow services from `optional`. The setup runs each time all of them are available. */
  inject<const E extends readonly O[number][]>(
    services: E,
    setup: (
      child: Injected<E, "app"> & {
        readonly signal: AbortSignal;
        readonly on: On<E>;
      },
    ) => void | (() => void),
  ): () => void;
};

type OnApp<S> = S extends Service<string, infer _M, "app"> ? S : never;
export interface AppPlugin extends PluginAppDefinition {
  readonly apiVersion: "plugin.1";
  readonly runtime: "app";
  readonly inject: readonly Service[];
  readonly optional: readonly Service[];
  readonly provides: readonly Service[];
  apply(ctx: unknown): void;
}

/** Define this package's `bb.app` entry. `apply` is synchronous. */
export function definePlugin<
  const D extends readonly Service[] = readonly [],
  const P extends readonly Service[] = readonly [],
  const O extends readonly Service[] = readonly [],
>(definition: {
  inject?: D;
  optional?: O;
  provides?: P & { readonly [K in keyof P]: OnApp<P[K]> };
  apply(ctx: AppContext<D, P, O>): void;
}): AppPlugin {
  const { inject, optional, provides } = checkEntry("app", definition);
  return Object.freeze({
    __bbPluginApp: true as const,
    apiVersion: "plugin.1",
    runtime: "app",
    inject,
    optional,
    provides,
    apply: definition.apply as unknown as AppPlugin["apply"],
    setup() {
      throw new Error("This plugin needs a newer version of bb");
    },
  });
}

interface Runtime {
  useAppContext?: () => object | undefined;
}
interface ViewScope {
  service?(service: Service): unknown;
  Outlet?: (props: {
    service: Service;
    slot: string;
    props: object;
    children?: ReactNode;
  }) => ReactElement | null;
}
function useScope(): ViewScope {
  const { __bbPluginRuntime: runtime } = globalThis as {
    __bbPluginRuntime?: Runtime;
  };
  const scope = runtime?.useAppContext?.();
  if (!scope)
    throw new Error("Use plugin hooks inside a component that bb renders");
  return scope;
}

/** The service inside a component. List it in this entry's `inject` or `provides`. */
export function useService<S extends Service>(service: S): Client<S, "app"> {
  const scope = useScope();
  return useMemo(() => {
    if (!scope.service)
      throw new Error("This plugin's app entry does not use @get-bb/plugin");
    return scope.service(service) as Client<S, "app">;
  }, [scope, service]);
}

const nothing: Observable<undefined> = {
  subscribe: () => () => {},
  getSnapshot: () => undefined,
};
interface Shared {
  source: Observable<unknown>;
}
function sourceKey(source: Observable<unknown> | undefined): unknown {
  return source && "key" in source && typeof source.key === "string"
    ? source.key
    : source;
}

/**
 * Follow a `state`, or any observable. The component renders again on each
 * change. It is safe to write `useObserve(service.value(id))` inline.
 */
export function useObserve<T>(source: Observable<T>): T;
export function useObserve<T>(source: Observable<T> | undefined): T | undefined;
export function useObserve(source: Observable<unknown> | undefined): unknown {
  const key = sourceKey(source);
  // Two calls with the same arguments describe the same value, so keep the first.
  const shared = useMemo<Shared>(
    () => ({ source: source ?? nothing }),
    // oxlint-disable-next-line react/exhaustive-deps
    [key],
  );
  return useSyncExternalStore(
    shared.source.subscribe,
    shared.source.getSnapshot,
  );
}

type SlotNames<S extends Service> = {
  [K in keyof S["members"]]: S["members"][K] extends { readonly kind: "slot" }
    ? K
    : never;
}[keyof S["members"]] &
  string;
type SlotProps<S extends Service, K extends keyof S["members"]> =
  S["members"][K] extends Slot<infer P, infer _E> ? P : never;

/** Draw what other plugins added to one of this plugin's slots. */
export function Outlet<S extends Service, const K extends SlotNames<S>>(
  props: {
    of: S;
    slot: K;
    /** Shown when no plugin adds anything. */
    children?: ReactNode;
  } & (object extends SlotProps<S, K>
    ? { props?: SlotProps<S, K> }
    : { props: SlotProps<S, K> }),
): ReactElement | null {
  const scope = useScope();
  if (!scope.Outlet)
    throw new Error("This plugin's app entry does not use @get-bb/plugin");
  return createElement(scope.Outlet, {
    service: props.of,
    slot: props.slot,
    props: props.props ?? {},
    children: props.children,
  });
}
