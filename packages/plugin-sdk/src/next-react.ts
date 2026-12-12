import { useMemo, useSyncExternalStore } from "react";
import type { AppContext } from "./next-app.js";
import type {
  ClientService,
  Observable,
  StreamMethod,
  StreamSnapshot,
} from "./client.js";
import type {
  PluginRpcMethodContract,
  PluginRpcCallArgs,
  PluginRpcResult,
} from "./rpc-contract.js";
import { wireInput } from "./service.js";

interface Entry {
  readonly contextType?: AppContext;
}
type Scope<E extends Entry> = NonNullable<E["contextType"]>;

/** Resolve the owning slot's Context. Pass the type of the default app export, not its value. */
export function usePluginContext<E extends Entry = Entry>(): Scope<E> {
  const { __bbPluginRuntime: runtime } = globalThis as typeof globalThis & {
    __bbPluginRuntime?: { useAppContext?: () => object | undefined };
  };
  if (!runtime?.useAppContext)
    throw new Error(
      "React Context hooks require a bb Plugin SDK 0.6.273+ app runtime",
    );
  const context = runtime.useAppContext();
  if (!context) throw new Error("Expected a mounted Context app slot");
  return context as Scope<E>;
}

/** Bind the inferred entry type once; ownership is resolved anew at render time. */
export function createContextHook<E extends Entry>() {
  return usePluginContext<E>;
}

/** Resolve a published model, or undefined until its owner is active. */
export function useService<T extends object>(
  token: ClientService<T>,
): T | undefined {
  const ctx = usePluginContext();
  const store = useMemo(() => ctx.service(token), [ctx, token]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

const absent: Observable<undefined> = {
  subscribe: () => () => {},
  getSnapshot: () => undefined,
};

/** Observe a live remote method, or read a local store including an optional service. */
export function useObserve<M extends PluginRpcMethodContract>(
  source: StreamMethod<M>,
  ...args: PluginRpcCallArgs<M>
): StreamSnapshot<PluginRpcResult<M>>;
export function useObserve<T>(source: Observable<T>): T;
export function useObserve<T>(source: Observable<T> | undefined): T | undefined;
export function useObserve(
  source:
    | StreamMethod<PluginRpcMethodContract>
    | Observable<unknown>
    | undefined,
  input?: unknown,
): unknown {
  const ctx = usePluginContext();
  const key =
    typeof source === "function"
      ? JSON.stringify(wireInput(input === undefined ? null : input, "stream"))
      : null;
  const store = useMemo(() => {
    if (!source) return absent;
    if ("getSnapshot" in source) return source;
    return ctx.observe(source, JSON.parse(key ?? "null"));
  }, [ctx, source, key]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
