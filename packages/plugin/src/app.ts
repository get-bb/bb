import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import type {
  PluginAppDefinition,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";
import type {
  Cleanup,
  Client,
  Event,
  Implementation,
  Injected,
  Live,
  Observable,
  OnInApp,
  Service,
  Slot,
} from "./contract.js";
import { checkEntry } from "./entry.js";
import { drawOutlet, runtime, useScope } from "./scope.js";

export type AppContext<
  D extends readonly Service[] = readonly [],
  P extends readonly Service[] = readonly [],
  O extends readonly Service[] = readonly [],
> = Injected<D, "app"> & {
  readonly pluginId: string;
  /** Ends when this version of the app entry is replaced or removed. */
  readonly signal: AbortSignal;
  readonly log: Pick<Console, "debug" | "info" | "warn" | "error">;
  /** Listen to an event of a plugin. For a value of bb, use `useObserve`. */
  readonly on: OnInApp<D>;
  /** The same as `on`, but only for the first time. */
  readonly once: OnInApp<D>;
  /**
   * Provide a service with `local` members. A service with only slots needs no
   * call. The result is the service as others see it, so that this entry can add
   * to its own slots.
   */
  provide<T extends P[number]>(
    service: T,
    implementation: Implementation<NoInfer<T>>,
  ): Client<T, "app">;
  /** Start work once this version is live, and clean it up when it is replaced. */
  effect(start: () => Cleanup | void): void;
  /**
   * Use services from `optional`. The setup runs when all of them are available.
   * When one of them comes or goes, bb applies this entry again.
   */
  inject<const E extends readonly O[number][]>(
    services: E,
    setup: (child: AppChildContext<E>) => Cleanup | void,
  ): void;
};
export type AppChildContext<D extends readonly Service[]> = Injected<D, "app"> &
  Pick<AppContext<D>, "signal" | "on" | "once" | "effect">;

type OnApp<S> = S extends Service<string, infer _M, "app"> ? S : never;
export interface AppPlugin {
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
  /**
   * Services this entry needs. It waits until all of them are available, and
   * stops when one goes away. bb's own services are always there.
   */
  inject?: D;
  /** Services this entry uses when they are available. Read them with `ctx.inject`. */
  optional?: O;
  /** Services with slots or local members that this entry owns. */
  provides?: P & { readonly [K in keyof P]: OnApp<P[K]> };
  apply(ctx: AppContext<D, P, O>): void;
}): AppPlugin {
  const { inject, optional, provides } = checkEntry("app", definition);
  const entry = {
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
  } satisfies PluginAppDefinition & AppPlugin;
  return Object.freeze(entry);
}

interface Remote {
  readonly pluginId: string;
  readonly method: string;
  readonly contract: object;
  readonly input?: unknown;
  /** The input has `keys`, and each one is read and cached by itself. */
  readonly keyed?: boolean;
  pack(args: readonly unknown[]): unknown;
  unpack(packed: unknown): unknown[];
}
const remoteKey = Symbol.for("bb.plugin.remote");
// A refresh button passes its event to the handler.
const isRemote = (value: unknown) =>
  typeof value === "object" && value !== null && remoteKey in value;
function remoteOf(target: unknown): Remote {
  const remote: unknown = Reflect.get(target as object, remoteKey);
  if (!remote)
    throw new TypeError("Expected a method or a state of a plugin's service");
  return remote as Remote;
}
/**
 * The service inside a component. List it in this entry's `inject` or `provides`,
 * or in `optional` for a component that `ctx.inject` adds.
 */
export function useService<S extends Service>(service: S): Client<S, "app"> {
  const scope = useScope();
  return useMemo(() => {
    if (!scope.service)
      throw new Error("This plugin's app entry does not use @get-bb/plugin");
    return scope.service(service) as Client<S, "app">;
  }, [scope, service]);
}

/** A service from this entry's `optional` inside a component, or undefined while it is not available. */
export function useOptionalService<S extends Service>(
  service: S,
): Client<S, "app"> | undefined {
  const scope = useScope();
  return useMemo(() => {
    if (!scope.optionalService)
      throw new Error("This plugin needs a newer version of bb");
    return scope.optionalService(service) as Client<S, "app"> | undefined;
  }, [scope, service]);
}

type EventNames<S extends Service> = {
  [K in keyof S["members"]]: S["members"][K] extends { readonly kind: "event" }
    ? K
    : never;
}[keyof S["members"]] &
  string;
type EventPayload<M> =
  M extends Event<infer P> ? StandardSchemaV1InferOutput<P> : never;
/**
 * Run a function on each event of a plugin's service while the component is
 * shown. List the service in this entry's `inject`.
 */
export function useEvent<S extends Service, const K extends EventNames<S>>(
  service: S,
  event: K,
  handler: (payload: EventPayload<S["members"][K]>) => void,
): void {
  const { on } = useScope();
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  });
  const name = `${service.id}/${event}`;
  useEffect(() => {
    if (!on)
      throw new Error("This plugin's app entry does not use @get-bb/plugin");
    return on(name, (payload: never) => latest.current(payload));
  }, [on, name]);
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

type ServiceCall = (...args: never[]) => Promise<unknown>;
/** Show what a `state` will be until the server confirms it. */
export type Predict = <T>(value: Live<T>, next: (current: T) => T) => void;
export interface MutationState<F extends ServiceCall> {
  run(...args: Parameters<F>): ReturnType<F>;
  /** The arguments of each call that the server has not answered yet. */
  readonly pending: readonly Parameters<F>[];
  /** Why the last call failed, until the next `run` or `reset`. */
  readonly error: Error | null;
  reset(): void;
}

/**
 * Call a `method` and know what is pending. With `optimistic`, the values you
 * predict show at once, and go back if the call fails.
 */
export function useMutation<F extends ServiceCall>(
  call: F,
  options: {
    optimistic?(predict: Predict, ...args: Parameters<F>): void;
  } = {},
): MutationState<F> {
  const { pluginId, method, contract, pack, unpack } = remoteOf(call);
  const mutation = runtime()!.pluginSdkApp!.experimental_useRpcMutation({
    pluginId,
    contract,
    method,
    optimistic: (packed, cache) =>
      options.optimistic?.(
        (value, next) => {
          const read = remoteOf(value);
          if (read.pluginId !== pluginId)
            throw new Error("Predict only values of the service that you call");
          if (read.keyed) {
            for (const key of (read.input as { keys: readonly string[] }).keys)
              cache.updateKey(
                read.method,
                key,
                (current) =>
                  (
                    next({ [key]: current } as never) as Record<string, unknown>
                  )[key],
              );
            return;
          }
          cache.update(
            read.method,
            read.input,
            next as (current: unknown) => unknown,
          );
        },
        ...(unpack(packed) as Parameters<F>),
      ),
  });
  const { mutate, pendingInputs, error, reset } = mutation;
  const run = useCallback(
    (...args: Parameters<F>) => mutate(pack(args)) as ReturnType<F>,
    [mutate, pack],
  );
  const pending = useMemo(
    () => pendingInputs.map((packed) => unpack(packed) as Parameters<F>),
    [pendingInputs, unpack],
  );
  return { run, pending, error, reset };
}

const noState = { pluginId: "bb", method: "none", contract: {} };
const noKeys: readonly string[] = [];
/**
 * Follow a state with `keyTags`, one key at a time. When `keys` changes, bb reads
 * only the new ones, and the others keep their values.
 */
export function useObserveKeys<T, Selected = Readonly<Record<string, T>>>(
  /** Without one, there are no entries. */
  state:
    | ((input: { keys: string[] }) => Live<Readonly<Record<string, T>>>)
    | undefined,
  keys: readonly string[],
  options: {
    /** Take what you show from the entries. The component renders again only when that changes. */
    select?(entries: Readonly<Record<string, T>>): Selected;
  } = {},
): {
  /** The entries that have arrived, or what `select` made of them. */
  readonly data: Selected;
  readonly error: Error | null;
  /** Some keys have no entry yet. */
  readonly loading: boolean;
  /** A read of this state is under way, for these keys or for others. */
  readonly refreshing: boolean;
} {
  const { pluginId, method, contract } = state ? remoteOf(state) : noState;
  const { data, error, isLoading, isFetching } =
    runtime()!.pluginSdkApp!.experimental_useRpcKeyedQuery({
      pluginId,
      contract,
      method,
      keys: state ? keys : noKeys,
      ...(options.select && {
        select: options.select as (entries: object) => unknown,
      }),
    });
  return {
    data: data as Selected,
    error,
    loading: isLoading,
    refreshing: isFetching,
  };
}

/**
 * Read again on request, such as from a refresh or a retry button. Pass a
 * `state` to follow and refresh only that one, and nothing for everything that
 * this plugin reads.
 */
export function useRefresh(only?: Live<unknown>): {
  /** Ends when the new value is there, or when the read has failed. */
  refresh(value?: Live<unknown>): Promise<void>;
  /** A read is under way, whether or not `refresh` started it. */
  readonly refreshing: boolean;
} {
  const { refresh, isRefreshing } =
    runtime()!.pluginSdkApp!.experimental_useRpcRefresh(only && remoteOf(only));
  const latest = useRef(only);
  useEffect(() => {
    latest.current = only;
  });
  return {
    refresh: useCallback(
      (value) => {
        const target = isRemote(value) ? value : latest.current;
        return refresh(target && remoteOf(target));
      },
      [refresh],
    ),
    refreshing: isRefreshing,
  };
}

export type SlotNames<S extends Service> = {
  [K in keyof S["members"]]: S["members"][K] extends { readonly kind: "slot" }
    ? K
    : never;
}[keyof S["members"]] &
  string;
export type SlotProps<S extends Service, K extends keyof S["members"]> =
  S["members"][K] extends Slot<infer P> ? P : never;

/**
 * Draw what other plugins added to one of this plugin's slots. For a replaceable
 * slot, the children are your own part.
 */
export function Outlet<S extends Service, const K extends SlotNames<S>>(
  props: {
    of: S;
    slot: K;
    /** Shown when no plugin adds anything, or when none replaces it. */
    children?: ReactNode;
  } & (object extends SlotProps<S, K>
    ? { props?: SlotProps<S, K> }
    : { props: SlotProps<S, K> }),
): ReactElement | null {
  return drawOutlet(props);
}

export { experimental_PluginRpcCallError as CallError } from "@get-bb/plugin-sdk/app";
