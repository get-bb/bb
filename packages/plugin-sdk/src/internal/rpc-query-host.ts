import type {
  ExperimentalRpcKeyedMethod,
  ExperimentalRpcKeyedValue,
} from "../rpc-contract.js";
import { experimental_PluginRpcCallError } from "../rpc-contract.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  failedSnapshot,
  type StreamRead,
  type StreamSnapshot,
} from "../client.js";
import type { PluginRpcError } from "../rpc-contract.js";
import { describeRpcError, validateRpcValue } from "./rpc-validation.js";
import {
  QueryObserver,
  type QueryObserverResult,
  notifyManager,
  type QueryClient,
} from "@tanstack/react-query";
import {
  invalidateTags,
  useTaggedQuery,
  pluginTagScope,
  runTaggedRead,
  taggedQueryOptions,
  optimisticQueryUpdate,
  optimisticKeyedUpdate,
  KeyedCollection,
  type OptimisticUpdate,
  createTaggedKeyedQueryOwner,
  useTaggedMutation,
  useQuerySelection,
} from "@bb/query-tags";
import {
  canonicalPluginReadInput,
  jsonValueSchema,
  type JsonValue,
} from "@bb/domain";
import { readTag, readTags, streamKeys } from "./read-tags.js";
import { rpcResponseTags } from "./rpc-tags.js";
import { z } from "zod";
import type {
  ExperimentalRpcKeyedQueryState,
  ExperimentalRpcMutationOptions,
  ExperimentalRpcOptimisticCache,
  PluginSdkApp,
} from "../app-contract.js";

export interface RpcQueryHost {
  pluginId: string | null;
  queryClient: QueryClient;
  call(
    pluginId: string,
    method: string,
    input: JsonValue,
    signal?: AbortSignal,
  ): Promise<unknown>;
  subscribe(pluginId: string): () => void;
  watch?(
    pluginId: string,
    method: string,
    read: { input: JsonValue } | { key: string },
  ): () => void;
}
interface RpcResponse {
  result: JsonValue;
  tags: string[];
  keyTags: Record<string, string[]>;
  invalidated: string[];
}
import type {
  PluginRpcContract,
  PluginRpcCallArgs,
  PluginRpcResult,
  StandardSchemaV1InferInput,
} from "../rpc-contract.js";
const rpcQueryKey = (pluginId: string, method: string, input: JsonValue) => [
  "plugin-rpc",
  pluginId,
  method,
  input,
];
const keyedQueryKey = (pluginId: string, method: string) =>
  rpcQueryKey(pluginId, method, { keyed: true });
const keyListSchema = z.array(z.string());
const jsonRecordSchema = z.record(z.string(), jsonValueSchema);
const keyedCollections = new Map<string, KeyedCollection<unknown>>();
function keyedCollection(pluginId: string, method: string) {
  const name = JSON.stringify([pluginId, method]);
  let collection = keyedCollections.get(name);
  if (!collection) {
    collection = new KeyedCollection(name);
    keyedCollections.set(name, collection);
  }
  return collection;
}
function parsedUpdate<Value>(update: (current: Value) => unknown) {
  return (current: unknown) => jsonValueSchema.parse(update(current as Value));
}
function optimisticCache<Contract extends PluginRpcContract>(
  pluginId: string,
  updates: OptimisticUpdate[],
): ExperimentalRpcOptimisticCache<Contract> {
  return {
    update(method, input, update) {
      updates.push(
        optimisticQueryUpdate(
          rpcQueryKey(pluginId, method, jsonValueSchema.parse(input ?? null)),
          parsedUpdate(update),
          ["result"],
        ),
      );
    },
    updateKey(method, key, update) {
      updates.push(
        optimisticKeyedUpdate(
          keyedCollection(pluginId, method),
          key,
          parsedUpdate(update),
        ),
      );
    },
  };
}
async function callRpc(
  host: RpcQueryHost,
  pluginId: string,
  contract: PluginRpcContract,
  method: string,
  input: JsonValue,
  signal?: AbortSignal,
): Promise<RpcResponse> {
  let raw: unknown;
  try {
    raw = await host.call(pluginId, method, input, signal);
  } catch (error) {
    throw experimental_PluginRpcCallError.from(error);
  }
  const result = jsonValueSchema.safeParse(raw);
  if (!result.success)
    throw new experimental_PluginRpcCallError({
      code: "invalid_response",
      message: `Invalid RPC response for ${method}`,
    });
  const methodContract = contract[method];
  if (methodContract === undefined)
    throw new experimental_PluginRpcCallError({
      code: "unknown_method",
      message: `rpc method "${method}" isn't in the contract`,
    });
  const parsedInput = await methodContract.input["~standard"].validate(input);
  if (parsedInput.issues !== undefined)
    throw new experimental_PluginRpcCallError({
      code: "invalid_input",
      message: `rpc input validation failed for ${method}`,
    });
  return {
    result: result.data,
    ...rpcResponseTags(methodContract, parsedInput.value, result.data),
  };
}

// The same deadline the bb SDK and CLI give every request. Invalidations that
// arrive during a tagged read wait for it to settle, so a read whose response
// never arrives would otherwise keep its query stale until the page reloads.
export const RPC_READ_TIMEOUT_MS = 75_000;

async function readRpc(
  host: RpcQueryHost,
  pluginId: string,
  contract: PluginRpcContract,
  method: string,
  input: JsonValue,
  signal?: AbortSignal,
): Promise<RpcResponse> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new experimental_PluginRpcCallError({
        code: "transport_error",
        message: `rpc "${method}" got no response within ${RPC_READ_TIMEOUT_MS / 1000} seconds`,
      });
      deadline.abort(error);
      reject(error);
    }, RPC_READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      callRpc(
        host,
        pluginId,
        contract,
        method,
        input,
        signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
      ),
      timedOut,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

interface OneRead {
  pluginId: string;
  method: string;
  input: JsonValue;
  /** The method answers each key of the input by itself. */
  keyed?: boolean;
}
function isRead(value: unknown): value is OneRead {
  return (
    typeof value === "object" &&
    value !== null &&
    "pluginId" in value &&
    "method" in value &&
    "input" in value
  );
}
function resolvePluginId(
  host: RpcQueryHost,
  pluginId: string | undefined,
): string {
  const resolved = pluginId ?? host.pluginId;
  if (resolved === null) {
    throw new Error(
      "plugin RPC hooks outside a plugin slot component need an explicit pluginId",
    );
  }
  return resolved;
}

const tagsOf = (data: RpcResponse) => [
  ...data.tags,
  ...Object.values(data.keyTags).flat(),
];
function readOptions(
  host: RpcQueryHost,
  pluginId: string,
  contract: PluginRpcContract,
  method: string,
  input: JsonValue,
  keyed = false,
) {
  const inputTags = keyed
    ? streamKeys(input).map((key) => readTag(method, key))
    : [readTag(method, input)];
  const queryKey = rpcQueryKey(pluginId, method, input);
  return {
    queryKey,
    ...taggedQueryOptions(host.queryClient, queryKey, {
      scope: pluginTagScope(pluginId),
      inputTags,
      tagsOf,
    }),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      runTaggedRead(host.queryClient, queryKey, () => {
        signal.throwIfAborted();
        return readRpc(host, pluginId, contract, method, input, signal);
      }),
  };
}

export async function watchRpcStream(
  host: RpcQueryHost,
  read: StreamRead,
  signal: AbortSignal,
  publish: (snapshot: StreamSnapshot<unknown>) => void,
) {
  const { pluginId, method, schema, input } = read;
  const fail = (error: PluginRpcError): never => {
    throw new experimental_PluginRpcCallError({
      ...error,
      message: describeRpcError(error),
    });
  };
  const parsed = await validateRpcValue(schema.input, input, "input", fail);
  if (signal.aborted) return;
  const scoped = {
    ...schema,
    tags: (i: unknown, o: unknown) => [
      ...(schema.tags?.(i, o) ?? []),
      ...readTags(method, read, read.legacyGroup ? parsed : input),
    ],
  };
  const observer = new QueryObserver(host.queryClient, {
    ...readOptions(
      host,
      pluginId,
      { [method]: scoped },
      method,
      input,
      read.keyed,
    ),
    refetchOnMount: "always",
  });
  let revision = 0;
  let previous: RpcResponse | undefined;
  let shown: StreamSnapshot<unknown> | undefined;
  const show = (next: StreamSnapshot<unknown>) => publish((shown = next));
  const consume = (result: QueryObserverResult<RpcResponse>) => {
    if (signal.aborted) return;
    if (result.isError) {
      revision++;
      previous = undefined;
      show(failedSnapshot(result.error, shown));
      return;
    }
    if (!result.isSuccess || previous === result.data) return;
    previous = result.data;
    const current = ++revision;
    void validateRpcValue(
      schema.output,
      result.data.result,
      "output",
      fail,
    ).then(
      (data) => {
        if (!signal.aborted && current === revision)
          show({ status: "ready", data });
      },
      (error: Error) => {
        if (!signal.aborted && current === revision)
          show(failedSnapshot(error, shown));
      },
    );
  };
  const release = host.subscribe(pluginId);
  const stops: (() => void)[] = [];
  let unsubscribe: (() => void) | undefined;
  function dispose() {
    unsubscribe?.();
    for (const stop of stops) stop();
    release();
  }
  try {
    if (host.watch) {
      if (read.keyed) {
        for (const key of streamKeys(input))
          stops.push(host.watch(pluginId, method, { key }));
      } else stops.push(host.watch(pluginId, method, { input }));
    }
    unsubscribe = observer.subscribe(consume);
    consume(observer.getCurrentResult());
    if (signal.aborted) dispose();
    else signal.addEventListener("abort", dispose, { once: true });
  } catch (error) {
    dispose();
    throw error;
  }
}

function useParsedRpcInput(input: unknown): JsonValue {
  const identity = JSON.stringify(input ?? null);
  const [parsed, setParsed] = useState(() => ({
    identity,
    value: jsonValueSchema.parse(input ?? null),
  }));
  if (parsed.identity === identity) return parsed.value;
  const next = { identity, value: jsonValueSchema.parse(input ?? null) };
  setParsed(next);
  return next.value;
}

const owners = new WeakMap<
  QueryClient,
  Map<string, ReturnType<typeof createTaggedKeyedQueryOwner<JsonValue>>>
>();
export function createRpcQueryHooks(useHost: () => RpcQueryHost) {
  function useSubscription(
    host: RpcQueryHost,
    pluginId: string,
    enabled: boolean,
  ) {
    useEffect(
      () => (enabled ? host.subscribe(pluginId) : undefined),
      [host, pluginId, enabled],
    );
  }
  const experimental_useRpcQuery: PluginSdkApp["experimental_useRpcQuery"] = (
    options,
  ) => {
    const host = useHost();
    const pluginId = resolvePluginId(host, options.pluginId);
    const input = useParsedRpcInput(options.input);
    useSubscription(host, pluginId, options.enabled ?? true);
    const watchIdentity = canonicalPluginReadInput(input);
    useEffect(() => {
      if (options.enabled === false) return;
      return host.watch?.(pluginId, options.method, {
        input: jsonValueSchema.parse(JSON.parse(watchIdentity)),
      });
    }, [host, pluginId, options.method, watchIdentity, options.enabled]);
    const query = useTaggedQuery(
      {
        ...readOptions(host, pluginId, options.contract, options.method, input),
        enabled: options.enabled,
      },
      host.queryClient,
    );
    const { refetch: refetchQuery, error: queryError } = query;
    const refetch = useCallback(async () => {
      await refetchQuery();
    }, [refetchQuery]);
    const error = useMemo(
      () =>
        queryError === null
          ? null
          : experimental_PluginRpcCallError.from(
              queryError,
              "invalid_response",
            ),
      [queryError],
    );
    const data = query.data?.result;
    const isLoading = (options.enabled ?? true) && query.isLoading;
    const isFetching = query.isFetching;
    return useMemo(
      () =>
        ({ data, error, isLoading, isFetching, refetch }) as ReturnType<
          PluginSdkApp["experimental_useRpcQuery"]
        >,
      [data, error, isFetching, isLoading, refetch],
    );
  };
  function experimental_useRpcKeyedQuery<
    Contract extends PluginRpcContract,
    Method extends ExperimentalRpcKeyedMethod<Contract>,
    Selection = Record<string, ExperimentalRpcKeyedValue<Contract[Method]>>,
  >(options: {
    contract: Contract;
    pluginId?: string;
    method: Method;
    keys: readonly string[];
    enabled?: boolean;
    select?(
      data: Record<string, ExperimentalRpcKeyedValue<Contract[Method]>>,
    ): Selection;
  }): ExperimentalRpcKeyedQueryState<
    ExperimentalRpcKeyedValue<Contract[Method]>,
    Selection
  > {
    type T = ExperimentalRpcKeyedValue<Contract[Method]>;
    const host = useHost();
    const pluginId = resolvePluginId(host, options.pluginId);
    const enabled = options.enabled ?? true;
    const identity = JSON.stringify([...new Set(options.keys)].sort());
    const keys = useMemo(
      () => keyListSchema.parse(JSON.parse(identity)),
      [identity],
    );
    let cache = owners.get(host.queryClient);
    if (!cache) {
      cache = new Map();
      owners.set(host.queryClient, cache);
    }
    const id = JSON.stringify([pluginId, options.method]);
    let owner = cache.get(id);
    if (!owner) {
      owner = createTaggedKeyedQueryOwner({
        client: host.queryClient,
        queryKey: keyedQueryKey(pluginId, options.method),
        scope: pluginTagScope(pluginId),
        collection: keyedCollection(pluginId, options.method),
        read: async (keys) => {
          const response = await readRpc(
            host,
            pluginId,
            options.contract,
            options.method,
            { keys: [...keys] },
          );
          return {
            ...response,
            result: jsonRecordSchema.parse(response.result),
            keyTags: Object.fromEntries(
              keys.map((key) => [
                key,
                [
                  ...(response.keyTags[key] ?? []),
                  readTag(options.method, key),
                ],
              ]),
            ),
          };
        },
      });
      cache.set(id, owner);
    }
    const current = owner;
    useSubscription(host, pluginId, enabled && keys.length > 0);
    const subscribe = useCallback(
      (listener: () => void) =>
        current.subscribe(enabled ? keys : [], listener),
      [current, keys, enabled],
    );
    const getSnapshot = useCallback(
      () => current.observer.getCurrentResult(),
      [current],
    );
    const { select: selectRows } = options;
    const select = useCallback(
      (query: ReturnType<typeof current.observer.getCurrentResult>) => {
        const rows = query.data?.result ?? {};
        const data = Object.fromEntries(
          keys
            .filter((key) => Object.hasOwn(rows, key))
            .map((key) => [key, rows[key]]),
        ) as Record<string, T>;
        return {
          data: selectRows ? selectRows(data) : data,
          error:
            query.error === null
              ? null
              : experimental_PluginRpcCallError.from(
                  query.error,
                  "invalid_response",
                ),
          isLoading:
            enabled &&
            keys.some((key) => !Object.hasOwn(rows, key)) &&
            query.isFetching,
          isFetching: query.isFetching,
        };
      },
      [keys, enabled, selectRows],
    );
    const query = useQuerySelection(subscribe, getSnapshot, select);
    const watches = useMemo(
      () => new Map<string, (() => void) | undefined>(),
      [host, pluginId, options.method],
    );
    useEffect(
      () => () => {
        for (const release of watches.values()) release?.();
        watches.clear();
      },
      [watches],
    );
    useEffect(() => {
      const wanted = new Set(enabled ? keys : []);
      for (const [key, release] of watches) {
        if (wanted.has(key)) continue;
        release?.();
        watches.delete(key);
      }
      for (const key of wanted) {
        if (!watches.has(key))
          watches.set(key, host.watch?.(pluginId, options.method, { key }));
      }
    }, [host, pluginId, options.method, keys, enabled, watches]);
    const heldKeys = useRef(keys);
    useEffect(() => {
      heldKeys.current = keys;
    }, [keys]);
    const refetch = useCallback(async () => {
      await current.refresh(heldKeys.current);
    }, [current]);
    const refetchKeys = useCallback(
      async (requested: readonly string[]) => {
        await current.refresh(requested.filter((key) => keys.includes(key)));
      },
      [current, keys],
    );
    return useMemo(
      () =>
        ({
          ...query,
          refetch,
          refetchKeys,
        }) as ExperimentalRpcKeyedQueryState<T, Selection>,
      [query, refetch, refetchKeys],
    );
  }
  function experimental_useRpcMutation<
    Contract extends PluginRpcContract = PluginRpcContract,
    Method extends keyof Contract & string = keyof Contract & string,
  >(options: ExperimentalRpcMutationOptions<Contract, Method>) {
    const host = useHost();
    const pluginId = resolvePluginId(host, options.pluginId);
    const mutation = useTaggedMutation<
      StandardSchemaV1InferInput<Contract[Method]["input"]>,
      PluginRpcResult<Contract[Method]>
    >({
      client: host.queryClient,
      meta: { showErrorToast: false },
      invalidate: (tags) =>
        invalidateTags(host.queryClient, pluginTagScope(pluginId), tags),
      call: async (input) => {
        const response = await callRpc(
          host,
          pluginId,
          options.contract,
          options.method,
          jsonValueSchema.parse(input),
        );
        return {
          ...response,
          result: response.result as PluginRpcResult<Contract[Method]>,
        };
      },
      optimistic: (input) => {
        const updates: OptimisticUpdate[] = [];
        options.optimistic?.(
          input,
          optimisticCache<Contract>(pluginId, updates),
        );
        return updates;
      },
    });
    const { mutate } = mutation;
    return {
      ...mutation,
      error:
        mutation.error === null
          ? null
          : experimental_PluginRpcCallError.from(
              mutation.error,
              "invalid_input",
            ),
      mutate: useCallback(
        async (...args: PluginRpcCallArgs<Contract[Method]>) => {
          try {
            return await mutate(
              (args[0] ?? null) as StandardSchemaV1InferInput<
                Contract[Method]["input"]
              >,
            );
          } catch (error) {
            throw experimental_PluginRpcCallError.from(error);
          }
        },
        [mutate],
      ),
    };
  }
  function useRpcRefresh(only?: object) {
    const host = useHost();
    const { queryClient } = host;
    const watched = isRead(only) ? only : null;
    const pluginId = resolvePluginId(host, watched?.pluginId);
    const cache = queryClient.getQueryCache();
    // Exact isFetching filters rehash the target for every cached query.
    // Resolve the client's hashes once per render, not on each notification.
    const hashFor = (queryKey: readonly unknown[]) =>
      queryClient.defaultQueryOptions({ queryKey }).queryHash;
    const readHash = watched
      ? hashFor(rpcQueryKey(pluginId, watched.method, watched.input))
      : undefined;
    const rowsHash = watched?.keyed
      ? hashFor(keyedQueryKey(pluginId, watched.method))
      : undefined;
    const subscribe = useCallback(
      (notify: () => void) =>
        cache.subscribe(({ query }) => {
          const matches =
            readHash === undefined
              ? query.queryKey[0] === "plugin-rpc" &&
                query.queryKey[1] === pluginId
              : query.queryHash === readHash || query.queryHash === rowsHash;
          if (matches) notifyManager.schedule(notify);
        }),
      [cache, pluginId, readHash, rowsHash],
    );
    function snapshot() {
      if (readHash === undefined) {
        return (
          queryClient.isFetching({ queryKey: ["plugin-rpc", pluginId] }) > 0
        );
      }
      return (
        cache.get(readHash)?.state.fetchStatus === "fetching" ||
        (rowsHash !== undefined &&
          cache.get(rowsHash)?.state.fetchStatus === "fetching")
      );
    }
    const isRefreshing = useSyncExternalStore(subscribe, snapshot, snapshot);
    // Plugins pass this as an event handler, so ignore anything but a read.
    const refresh = useCallback(
      (read?: unknown) => {
        const one = isRead(read) ? read : null;
        return invalidateTags(
          queryClient,
          pluginTagScope(one?.pluginId ?? pluginId),
          one &&
            (one.keyed ? streamKeys(one.input) : [one.input]).map((input) =>
              readTag(one.method, input),
            ),
        );
      },
      [queryClient, pluginId],
    );
    return { isRefreshing, refresh };
  }
  return {
    experimental_useRpcQuery,
    experimental_useRpcKeyedQuery,
    experimental_useRpcMutation,
    experimental_useRpcRefresh: useRpcRefresh,
  };
}
