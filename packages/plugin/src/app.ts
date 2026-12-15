import {
  createElement,
  useMemo,
  useState,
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
};

type OnApp<S> = S extends Service<string, infer _M, "app"> ? S : never;
export interface AppPlugin extends PluginAppDefinition {
  readonly apiVersion: "plugin.1";
  readonly runtime: "app";
  readonly inject: readonly Service[];
  readonly provides: readonly Service[];
  apply(ctx: unknown): void;
}

/** Define this package's `bb.app` entry. `apply` is synchronous. */
export function definePlugin<
  const D extends readonly Service[] = readonly [],
  const P extends readonly Service[] = readonly [],
>(definition: {
  /**
   * Services this entry uses. An app entry never waits: a call to a service that
   * is missing fails, and a state that is missing reports an error.
   */
  inject?: D;
  /** Services with slots or local members that this entry owns. */
  provides?: P & { readonly [K in keyof P]: OnApp<P[K]> };
  apply(ctx: AppContext<D, P>): void;
}): AppPlugin {
  const { inject, provides } = checkEntry("app", definition);
  return Object.freeze({
    __bbPluginApp: true as const,
    apiVersion: "plugin.1",
    runtime: "app",
    inject,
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
function sourceKey(source: Observable<unknown> | undefined) {
  return source && "key" in source && typeof source.key === "string"
    ? source.key
    : undefined;
}

/**
 * Follow a `state`, or any observable. The component renders again on each
 * change. It is safe to write `useObserve(service.value(id))` inline.
 */
export function useObserve<T>(source: Observable<T>): T;
export function useObserve<T>(source: Observable<T> | undefined): T | undefined;
export function useObserve(source: Observable<unknown> | undefined): unknown {
  const next = { key: sourceKey(source), source: source ?? nothing };
  // Two calls with the same arguments describe the same value, so keep the first.
  const [kept, keep] = useState(next);
  const same = next.key !== undefined && next.key === kept.key;
  if (next.key !== undefined && !same) keep(next);
  const current = same ? kept.source : next.source;
  return useSyncExternalStore(current.subscribe, current.getSnapshot);
}

type SlotNames<S extends Service> = {
  [K in keyof S["members"]]: S["members"][K] extends { readonly kind: "slot" }
    ? K
    : never;
}[keyof S["members"]] &
  string;
type SlotProps<S extends Service, K extends keyof S["members"]> =
  S["members"][K] extends Slot<infer P> ? P : never;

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
