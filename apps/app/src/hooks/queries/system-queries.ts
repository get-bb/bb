import { useCallback, useSyncExternalStore } from "react";
import {
  hashKey,
  partialMatchKey,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  PermissionMode,
  ProviderInfo,
  ProviderModelCatalogScope,
} from "@bb/domain";
import { SYSTEM_EXECUTION_OPTIONS_QUERY_KEY } from "@/hooks/queries/query-keys";
import { permissionModeValues } from "@bb/domain";
import type {
  SystemExecutionOptionsResponse,
  SystemProviderCatalogEntry,
  SystemProvidersQuery,
  SystemProviderStatesResponse,
  SystemVersionResponse,
} from "@bb/server-contract";
import type { ProviderCliStatusResponse } from "@bb/host-daemon-contract";
import { BbHttpError, sdk } from "@/lib/sdk";
import { isAbortLikeError } from "@/lib/mutation-errors";
import {
  modelCatalogCacheKey,
  readCachedModelCatalog,
  writeCachedModelCatalog,
} from "@/lib/model-catalog-cache";
import {
  providerListCacheKey,
  readCachedProviderList,
  writeCachedProviderList,
} from "@/lib/provider-list-cache";
import {
  readCachedProviderCatalog,
  writeCachedProviderCatalog,
} from "@/lib/provider-catalog-cache";
import {
  useHostListRealtimeSubscription,
  useSystemRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import {
  allSystemExecutionOptionsQueryKeyPrefix,
  allSystemProvidersQueryKeyPrefix,
  hostProviderCliStatusQueryKey,
  systemConfigQueryKey,
  systemExecutionOptionsQueryKey,
  systemProvidersQueryKey,
  systemProviderCatalogQueryKey,
  systemProviderStatesQueryKey,
  systemVersionQueryKey,
  uiPreferencesQueryKey,
} from "./query-keys";
import { requireEnabledQueryArg, type QueryOptions } from "./query-helpers";
import type { ExecutionOptionsRouting } from "@/hooks/thread-creation-options/selection-state";
import {
  SERVER_SESSION_QUERY_POLICY,
  SESSION_STATIC_QUERY_POLICY,
} from "./query-policies";

interface UseSystemExecutionOptionsArgs {
  selectedModel?: string;
  enabled?: boolean;
  environmentId?: string;
  hostId?: string;
  providerId?: string;
  projectId?: string;
  threadId?: string;
  modelScope?: string;
}

interface SystemExecutionOptionsQueryArgs {
  selectedModel?: string;
  threadId?: string;
  modelScope?: string;
  environmentId: string | null;
  hostId: string | null;
  providerId: string | null;
  projectId: string | null;
  writeLastKnown: boolean;
}

interface UseSystemProviderStatesOptions extends QueryOptions {
  environmentId?: string;
  hostId?: string;
  poll?: boolean;
}

type SystemProviderRoutingArgs =
  | { environmentId: string; hostId?: never }
  | { environmentId?: never; hostId: string }
  | { environmentId?: never; hostId?: never };

export type UseSystemProvidersArgs = QueryOptions &
  SystemProviderRoutingArgs &
  Pick<SystemProvidersQuery, "capability">;

const SYSTEM_EXECUTION_OPTIONS_RETRY_DELAY_MS = 250;
const SYSTEM_EXECUTION_OPTIONS_RETRY_COUNT = 1;
const PLACEHOLDER_PERMISSION_CEILING: PermissionMode = permissionModeValues[0];

function isSameExecutionOptionsRoute(
  previousQueryKey: QueryKey | undefined,
  environmentId: string | null,
  hostId: string | null,
): boolean {
  return (
    previousQueryKey?.[0] === SYSTEM_EXECUTION_OPTIONS_QUERY_KEY &&
    previousQueryKey[1] === environmentId &&
    previousQueryKey[2] === hostId
  );
}

function resolveExecutionOptionsPlaceholder({
  previousData,
  previousQueryKey,
  environmentId,
  hostId,
  providerId,
  catalogCacheKey,
  machineCatalogCacheKey,
  providersCacheKey,
}: {
  previousData: SystemExecutionOptionsResponse | undefined;
  previousQueryKey: QueryKey | undefined;
  environmentId: string | null;
  hostId: string | null;
  providerId: string | null;
  catalogCacheKey: string;
  machineCatalogCacheKey: string;
  providersCacheKey: string;
}): SystemExecutionOptionsResponse | undefined {
  const previousProviders = isSameExecutionOptionsRoute(
    previousQueryKey,
    environmentId,
    hostId,
  )
    ? previousData?.providers
    : undefined;
  const cached =
    readCachedModelCatalog(catalogCacheKey) ??
    readCachedModelCatalog(machineCatalogCacheKey);
  const remembered = readCachedProviderList(providersCacheKey);
  const providers =
    previousProviders ??
    (remembered !== null && remembered.length > 0 ? remembered : null);
  if (
    providers === null ||
    (providerId !== null &&
      !providers.some((provider) => provider.id === providerId))
  ) {
    return undefined;
  }
  return {
    providers,
    models: cached?.models ?? [],
    selectedOnlyModels: cached?.selectedOnlyModels ?? [],
    permissionCeiling: PLACEHOLDER_PERMISSION_CEILING,
    modelLoadError: null,
  };
}

function shouldRetrySystemExecutionOptions(
  failureCount: number,
  error: unknown,
): boolean {
  if (failureCount >= SYSTEM_EXECUTION_OPTIONS_RETRY_COUNT) {
    return false;
  }

  if (isAbortLikeError(error)) {
    return false;
  }

  if (error instanceof BbHttpError) {
    return error.status === 408 || error.status === 429 || error.status >= 500;
  }

  return true;
}

export function findKnownProviderModelCatalogScope(
  queryClient: QueryClient,
  providerId: string,
): ProviderModelCatalogScope | undefined {
  if (providerId.length === 0) {
    return undefined;
  }
  const scopeIn = (
    providers: readonly ProviderInfo[] | undefined,
  ): ProviderModelCatalogScope | undefined =>
    providers?.find((provider) => provider.id === providerId)?.capabilities
      .modelCatalogScope;
  for (const [, options] of queryClient.getQueriesData<{
    providers: ProviderInfo[];
  }>({ queryKey: allSystemExecutionOptionsQueryKeyPrefix() })) {
    const scope = scopeIn(options?.providers);
    if (scope !== undefined) {
      return scope;
    }
  }
  const catalogQueryHash = hashKey(systemProviderCatalogQueryKey());
  for (const [, providers] of queryClient.getQueriesData<ProviderInfo[]>({
    queryKey: allSystemProvidersQueryKeyPrefix(),
    predicate: (query) => query.queryHash !== catalogQueryHash,
  })) {
    const scope = scopeIn(providers);
    if (scope !== undefined) {
      return scope;
    }
  }
  const catalog = queryClient.getQueryData<SystemProviderCatalogEntry[]>(
    systemProviderCatalogQueryKey(),
  );
  return scopeIn(
    catalog === undefined ? undefined : selectProviderDirectory(catalog),
  );
}

function subscribeToProviderCatalogQueries(
  queryClient: QueryClient,
  onChange: () => void,
): () => void {
  const executionOptionsPrefix = allSystemExecutionOptionsQueryKeyPrefix();
  const providersPrefix = allSystemProvidersQueryKeyPrefix();
  return queryClient.getQueryCache().subscribe((event) => {
    const { queryKey } = event.query;
    if (
      partialMatchKey(queryKey, executionOptionsPrefix) ||
      partialMatchKey(queryKey, providersPrefix)
    ) {
      onChange();
    }
  });
}

export function useKnownProviderModelCatalogScope(
  providerId: string,
): ProviderModelCatalogScope | undefined {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) =>
      subscribeToProviderCatalogQueries(queryClient, onChange),
    [queryClient],
  );
  return useSyncExternalStore(subscribe, () =>
    findKnownProviderModelCatalogScope(queryClient, providerId),
  );
}

export function systemProvidersQueryOptions(args: UseSystemProvidersArgs = {}) {
  const capability = args.capability ?? null;
  const environmentId = args.environmentId ?? null;
  const hostId = args.hostId ?? null;
  const providersCacheKey = providerListCacheKey({ environmentId, hostId });
  return queryOptions<ProviderInfo[]>({
    queryKey: systemProvidersQueryKey({ capability, environmentId, hostId }),
    queryFn: async ({ signal }) => {
      const capabilityFilter =
        args.capability === undefined ? {} : { capability: args.capability };
      const providers = await (args.environmentId !== undefined
        ? sdk.providers.list({
            ...capabilityFilter,
            environmentId: args.environmentId,
            signal,
          })
        : args.hostId !== undefined
          ? sdk.providers.list({
              ...capabilityFilter,
              hostId: args.hostId,
              signal,
            })
          : sdk.providers.list({ ...capabilityFilter, signal }));
      if (capability === null) {
        writeCachedProviderList(providersCacheKey, providers);
      }
      return providers;
    },
    enabled: args.enabled ?? true,
    staleTime: 60_000,
    placeholderData: () => {
      const remembered = readCachedProviderList(providersCacheKey);
      if (remembered === null) return undefined;
      const eligible =
        capability === null
          ? remembered
          : remembered.filter((provider) => provider.maintenance[capability]);
      return eligible.length > 0 ? eligible : undefined;
    },
  });
}

export function useSystemProviders(args: UseSystemProvidersArgs = {}) {
  useSystemRealtimeSubscription({ enabled: args.enabled ?? true });
  return useQuery(systemProvidersQueryOptions(args));
}

async function requestOfferedProviderExecutionOptions({
  environmentId,
  hostId,
  providerId,
  projectId,
  selectedModel,
  threadId,
  modelScope,
  signal,
  authErrorProviderId,
}: Omit<SystemExecutionOptionsQueryArgs, "writeLastKnown"> & {
  signal: AbortSignal;
  authErrorProviderId: string | undefined;
}): Promise<{
  response: SystemExecutionOptionsResponse;
  loadedProviderId: string | null;
}> {
  const request = (requestedProviderId: string | null) =>
    sdk.system.executionOptions({
      environmentId: environmentId ?? undefined,
      hostId: hostId ?? undefined,
      providerId: requestedProviderId ?? undefined,
      projectId: projectId ?? undefined,
      selectedModel:
        requestedProviderId === providerId ? selectedModel : undefined,
      threadId,
      modelScope,
      preferCached:
        authErrorProviderId === undefined ||
        (requestedProviderId !== null &&
          requestedProviderId !== authErrorProviderId),
      signal,
    });
  const response = await request(providerId);
  const fallbackProviderId = response.providers[0]?.id;
  if (
    providerId === null ||
    fallbackProviderId === undefined ||
    response.providers.some((provider) => provider.id === providerId)
  ) {
    return { response, loadedProviderId: providerId };
  }
  return {
    response: await request(fallbackProviderId),
    loadedProviderId: fallbackProviderId,
  };
}

function systemExecutionOptionsQueryOptions({
  environmentId,
  hostId,
  providerId,
  projectId,
  writeLastKnown,
  selectedModel,
  threadId,
  modelScope,
}: SystemExecutionOptionsQueryArgs) {
  const queryKey = systemExecutionOptionsQueryKey({
    environmentId,
    hostId,
    providerId,
    projectId,
    selectedModel,
    threadId,
    modelScope,
  });
  const sharedCatalog = threadId === undefined && modelScope === undefined;
  return queryOptions<SystemExecutionOptionsResponse>({
    queryKey,
    queryFn: async ({ signal, client }) => {
      const cachedError =
        client.getQueryData<SystemExecutionOptionsResponse>(
          queryKey,
        )?.modelLoadError;
      const { response, loadedProviderId } =
        await requestOfferedProviderExecutionOptions({
          environmentId,
          hostId,
          providerId,
          projectId,
          signal,
          selectedModel,
          threadId,
          modelScope,
          authErrorProviderId:
            cachedError?.code === "auth_required"
              ? cachedError.providerId
              : undefined,
        });
      const modelsProviderId =
        loadedProviderId ?? response.providers[0]?.id ?? null;
      if (writeLastKnown) {
        writeCachedProviderList(
          providerListCacheKey({ environmentId, hostId }),
          response.providers,
        );
        if (sharedCatalog && response.modelLoadError === null) {
          const catalog = {
            models: response.models,
            selectedOnlyModels: response.selectedOnlyModels,
          };
          writeCachedModelCatalog(
            modelCatalogCacheKey({
              environmentId,
              hostId,
              providerId: loadedProviderId,
              projectId,
            }),
            catalog,
          );
          if (loadedProviderId === null && modelsProviderId !== null) {
            writeCachedModelCatalog(
              modelCatalogCacheKey({
                environmentId,
                hostId,
                providerId: modelsProviderId,
                projectId,
              }),
              catalog,
            );
          }
        }
      }
      if (
        writeLastKnown &&
        sharedCatalog &&
        response.modelLoadError?.providerId === modelsProviderId &&
        response.models.length === 0 &&
        response.selectedOnlyModels.length === 0 &&
        (response.modelLoadError?.code === "failed" ||
          response.modelLoadError?.code === "timeout")
      ) {
        const cached = readCachedModelCatalog(
          modelCatalogCacheKey({
            environmentId,
            hostId,
            providerId: modelsProviderId,
            projectId,
          }),
        );
        if (
          cached !== null &&
          (cached.models.length > 0 || cached.selectedOnlyModels.length > 0)
        ) {
          return { ...response, ...cached, modelLoadError: null };
        }
      }
      return response;
    },
    staleTime: 60_000,
    retry: shouldRetrySystemExecutionOptions,
    retryDelay: SYSTEM_EXECUTION_OPTIONS_RETRY_DELAY_MS,
  });
}

export function prefetchSystemExecutionOptions(
  queryClient: QueryClient,
  args: { routing: ExecutionOptionsRouting; providerId: string },
): void {
  void queryClient.prefetchQuery(
    systemExecutionOptionsQueryOptions({
      environmentId: args.routing.environmentId ?? null,
      hostId: args.routing.hostId ?? null,
      providerId: args.providerId,
      projectId: args.routing.projectId ?? null,
      threadId: args.routing.threadId,
      modelScope: args.routing.modelScope,
      writeLastKnown: false,
    }),
  );
}

export function liveSystemExecutionOptionsQueryOptions(
  args: UseSystemExecutionOptionsArgs = {},
) {
  return executionOptionsWithPlaceholderQueryOptions(args, true);
}

function executionOptionsWithPlaceholderQueryOptions(
  args: UseSystemExecutionOptionsArgs,
  writeLastKnown: boolean,
) {
  const environmentId = args.environmentId ?? null;
  const hostId = args.hostId ?? null;
  const providerId = args.providerId ?? null;
  const projectId = args.projectId ?? null;
  const providersCacheKey = providerListCacheKey({ environmentId, hostId });
  const machineCatalogCacheKey = modelCatalogCacheKey({
    environmentId,
    hostId,
    providerId,
  });
  const catalogCacheKey = modelCatalogCacheKey({
    environmentId,
    hostId,
    providerId,
    projectId,
  });
  return queryOptions({
    ...systemExecutionOptionsQueryOptions({
      environmentId,
      hostId,
      providerId,
      projectId,
      writeLastKnown,
      selectedModel: args.selectedModel,
      threadId: args.threadId,
      modelScope: args.modelScope,
    }),
    enabled: args.enabled ?? true,
    placeholderData: (previousData, previousQuery) =>
      resolveExecutionOptionsPlaceholder({
        previousData,
        previousQueryKey: previousQuery?.queryKey,
        environmentId,
        hostId,
        providerId,
        catalogCacheKey,
        machineCatalogCacheKey,
        providersCacheKey,
      }),
  });
}

export function useSystemExecutionOptions(
  args: UseSystemExecutionOptionsArgs = {},
) {
  const enabled = args.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });
  useHostListRealtimeSubscription({ enabled });
  return useQuery(liveSystemExecutionOptionsQueryOptions(args));
}

export function useProviderPreviewExecutionOptions(
  args: UseSystemExecutionOptionsArgs,
) {
  const enabled = args.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });
  useHostListRealtimeSubscription({ enabled });
  return useQuery(executionOptionsWithPlaceholderQueryOptions(args, false));
}

export function systemConfigQueryOptions() {
  return queryOptions({
    queryKey: systemConfigQueryKey(),
    queryFn: ({ signal }) => sdk.system.config({ signal }),
    staleTime: 60_000,
  });
}

export function uiPreferencesQueryOptions() {
  return queryOptions({
    queryKey: uiPreferencesQueryKey(),
    queryFn: ({ signal }) => sdk.system.uiPreferences.list({ signal }),
    staleTime: 60_000,
  });
}

export function useUiPreferences(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });

  return useQuery({
    ...uiPreferencesQueryOptions(),
    enabled,
  });
}

export function useSystemConfig(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });

  return useQuery({
    ...systemConfigQueryOptions(),
    enabled,
  });
}

export function useSystemVersion(options?: QueryOptions) {
  return useQuery<SystemVersionResponse>({
    queryKey: systemVersionQueryKey(),
    queryFn: ({ signal }) => sdk.system.version({ signal }),
    enabled: options?.enabled ?? true,
    ...SERVER_SESSION_QUERY_POLICY,
  });
}

interface UseHostProviderCliStatusArgs {
  hostId: string | null;
  enabled?: boolean;
}

export function hostProviderCliStatusQueryOptions({
  hostId,
  enabled,
}: UseHostProviderCliStatusArgs) {
  return queryOptions<ProviderCliStatusResponse>({
    queryKey: hostProviderCliStatusQueryKey(hostId),
    queryFn: ({ signal }) =>
      sdk.hosts.providerCliStatus({
        hostId: requireEnabledQueryArg({
          value: hostId,
          hookName: "useHostProviderCliStatus",
          argName: "hostId",
        }),
        signal,
      }),
    enabled: (enabled ?? true) && hostId !== null,
    ...SESSION_STATIC_QUERY_POLICY,
  });
}

export function useHostProviderCliStatus(args: UseHostProviderCliStatusArgs) {
  return useQuery(hostProviderCliStatusQueryOptions(args));
}

export function systemProviderStatesQueryOptions(
  options: UseSystemProviderStatesOptions = {},
) {
  const environmentId = options.environmentId ?? null;
  const hostId = options.hostId ?? null;
  return queryOptions<SystemProviderStatesResponse>({
    queryKey: systemProviderStatesQueryKey({ environmentId, hostId }),
    queryFn: ({ signal }) =>
      sdk.system.providerStates({
        environmentId: options.environmentId,
        hostId: options.hostId,
        signal,
      }),
    enabled: options.enabled ?? true,
    ...(options.poll === false
      ? { staleTime: 60_000 }
      : { refetchInterval: 15_000 }),
  });
}

export function useSystemProviderStates(
  options: UseSystemProviderStatesOptions = {},
) {
  return useQuery(systemProviderStatesQueryOptions(options));
}

async function fetchSystemProviderCatalog(): Promise<
  SystemProviderCatalogEntry[]
> {
  const catalog = await sdk.providers.catalog();
  writeCachedProviderCatalog(catalog);
  return catalog;
}

export function systemProviderCatalogQueryOptions() {
  return queryOptions({
    queryKey: systemProviderCatalogQueryKey(),
    queryFn: fetchSystemProviderCatalog,
  });
}

export function selectProviderDirectory(
  catalog: SystemProviderCatalogEntry[],
): ProviderInfo[] {
  return catalog.flatMap((entry) => (entry.info === null ? [] : [entry.info]));
}

export function providerDirectoryQueryOptions() {
  return queryOptions({
    ...systemProviderCatalogQueryOptions(),
    placeholderData: () => readCachedProviderCatalog() ?? undefined,
    select: selectProviderDirectory,
  });
}

export function useProviderDirectory() {
  useSystemRealtimeSubscription({ enabled: true });
  return useQuery(providerDirectoryQueryOptions());
}
