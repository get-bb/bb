import { useCallback, useSyncExternalStore } from "react";
import {
  hashKey,
  partialMatchKey,
  queryOptions,
  useQueries,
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
  SystemCliCommandStatus,
  SystemCliSkillsStatusResponse,
  SystemExecutionOptionsResponse,
  SystemProviderCatalogEntry,
  SystemProvidersQuery,
  SystemProviderState,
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
  systemCliCommandQueryKey,
  systemCliSkillsQueryKey,
  systemAiServicesQueryKey,
  systemConfigQueryKey,
  systemExecutionOptionsQueryKey,
  systemProvidersQueryKey,
  systemProviderCatalogQueryKey,
  systemProviderStatesQueryKey,
  hostProviderStateQueryKey,
  systemThemeQueryKey,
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
}

type ModelCatalogRequest = ExecutionOptionsRouting & { providerId?: string };

export interface ModelPickerExecutionOptionsRouting extends ExecutionOptionsRouting {
  authErrorRequest?: ModelCatalogRequest;
}

interface SystemExecutionOptionsQueryArgs {
  selectedModel?: string;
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

type UseSystemProvidersArgs = QueryOptions &
  SystemProviderRoutingArgs &
  Pick<SystemProvidersQuery, "capability">;

type UseSystemProviderInfoArgs = UseSystemProvidersArgs & {
  providerId?: string;
};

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

export function findCachedProviderInfo(
  queryClient: import("@tanstack/react-query").QueryClient,
  providerId: string,
): ProviderInfo | null {
  const entries = queryClient.getQueriesData<SystemExecutionOptionsResponse>({
    queryKey: [SYSTEM_EXECUTION_OPTIONS_QUERY_KEY],
  });
  for (const [, data] of entries) {
    const match = data?.providers.find((info) => info.id === providerId);
    if (match !== undefined) {
      return match;
    }
  }
  return null;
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

export function resolveSystemProviderInfo({
  providers,
  providerId,
  queryClient,
}: {
  providers: readonly ProviderInfo[] | undefined;
  providerId: string | undefined;
  queryClient: QueryClient;
}): ProviderInfo | null {
  return (
    providers?.find((provider) => provider.id === providerId) ??
    (providerId === undefined
      ? null
      : findCachedProviderInfo(queryClient, providerId))
  );
}

export function useSystemProviderInfo({
  providerId,
  ...args
}: UseSystemProviderInfoArgs): ProviderInfo | null {
  const queryClient = useQueryClient();
  const providersQuery = useSystemProviders({
    ...args,
    enabled: (args.enabled ?? true) && providerId !== undefined,
  });
  return resolveSystemProviderInfo({
    providers: providersQuery.data,
    providerId,
    queryClient,
  });
}

async function requestOfferedProviderExecutionOptions({
  environmentId,
  hostId,
  providerId,
  projectId,
  selectedModel,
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
}: SystemExecutionOptionsQueryArgs) {
  const queryKey = systemExecutionOptionsQueryKey({
    environmentId,
    hostId,
    providerId,
    projectId,
    selectedModel,
  });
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
        if (response.modelLoadError === null) {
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

export function retryAuthRequiredExecutionOptions(
  queryClient: QueryClient,
  args: {
    request: ModelCatalogRequest;
    errorProviderId: string;
    writeLastKnown: boolean;
  },
): void {
  const options = systemExecutionOptionsQueryOptions({
    environmentId: args.request.environmentId ?? null,
    hostId: args.request.hostId ?? null,
    projectId: args.request.projectId ?? null,
    providerId: args.request.providerId ?? null,
    writeLastKnown: args.writeLastKnown,
  });
  const error = queryClient.getQueryData(options.queryKey)?.modelLoadError;
  if (
    error?.code === "auth_required" &&
    error.providerId === args.errorProviderId
  ) {
    void queryClient.prefetchQuery({ ...options, staleTime: 0 });
  }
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

export function systemAiServicesQueryOptions() {
  return queryOptions({
    queryKey: systemAiServicesQueryKey(),
    queryFn: ({ signal }) => sdk.system.aiServices({ signal }),
    staleTime: 10_000,
  });
}

export function useSystemAiServices(options?: QueryOptions) {
  const enabled = options?.enabled ?? true;
  useSystemRealtimeSubscription({ enabled });

  return useQuery({
    ...systemAiServicesQueryOptions(),
    enabled,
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

export function systemThemeQueryOptions(themeId: string) {
  return queryOptions({
    queryKey: systemThemeQueryKey(themeId),
    queryFn: ({ signal }) => sdk.theme.resolve({ signal, themeId }),
    staleTime: 60_000,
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

export function useCliSkillsStatus(options?: QueryOptions) {
  return useQuery<SystemCliSkillsStatusResponse>({
    queryKey: systemCliSkillsQueryKey(),
    queryFn: ({ signal }) => sdk.system.cliSkillsStatus({ signal }),
    enabled: options?.enabled ?? true,
    staleTime: 30_000,
  });
}

export function useCliCommandStatus(options?: QueryOptions) {
  return useQuery<SystemCliCommandStatus>({
    queryKey: systemCliCommandQueryKey(),
    queryFn: ({ signal }) => sdk.system.experimental_cliCommand({ signal }),
    enabled: options?.enabled ?? true,
    staleTime: 30_000,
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

function hostProviderStateQueryOptions(args: {
  hostId: string | null;
  providerId: string;
}) {
  const { hostId, providerId } = args;
  return queryOptions({
    queryKey: hostProviderStateQueryKey({ hostId: hostId ?? "", providerId }),
    queryFn: ({ signal }) =>
      sdk.system.providerStates({
        hostId: requireEnabledQueryArg({
          value: hostId,
          hookName: "useHostProviderStatesAsTheyLoad",
          argName: "hostId",
        }),
        providerId,
        signal,
      }),
    staleTime: Infinity,
    retry: false,
  });
}

export type HostProviderCheck =
  | { providerId: string; kind: "pending" }
  | { providerId: string; kind: "unchecked" }
  | {
      providerId: string;
      kind: "answered";
      state: SystemProviderState;
      settledAt: number;
    }
  | { providerId: string; kind: "absent"; settledAt: number }
  | { providerId: string; kind: "failed"; error: unknown; settledAt: number };

export function useHostProviderStatesAsTheyLoad(args: {
  hostId: string | null;
  providerIds: readonly string[];
  enabled: boolean;
}): HostProviderCheck[] {
  const { hostId } = args;
  return useQueries({
    queries: args.providerIds.map((providerId) => ({
      ...hostProviderStateQueryOptions({ hostId, providerId }),
      enabled: args.enabled && hostId !== null,
    })),
    combine: (results) =>
      results.map((result, index): HostProviderCheck => {
        const providerId = args.providerIds[index] ?? "";
        if (result.isFetching) return { providerId, kind: "pending" };
        if (result.isPending) return { providerId, kind: "unchecked" };
        if (result.isError) {
          return {
            providerId,
            kind: "failed",
            error: result.error,
            settledAt: result.errorUpdatedAt,
          };
        }
        const state = result.data.providers[0];
        return state === undefined
          ? { providerId, kind: "absent", settledAt: result.dataUpdatedAt }
          : {
              providerId,
              kind: "answered",
              state,
              settledAt: result.dataUpdatedAt,
            };
      }),
  });
}

export async function recheckHostProviderStates(args: {
  queryClient: QueryClient;
  hostId: string;
  providerIds: readonly string[];
}): Promise<void> {
  await Promise.all(
    args.providerIds.map((providerId) =>
      args.queryClient
        .fetchQuery({
          ...hostProviderStateQueryOptions({ hostId: args.hostId, providerId }),
          staleTime: 0,
        })
        .catch(() => undefined),
    ),
  );
}

async function fetchSystemProviderCatalog(): Promise<
  SystemProviderCatalogEntry[]
> {
  const catalog = await sdk.providers.catalog();
  writeCachedProviderCatalog(catalog);
  return catalog;
}

function systemProviderCatalogQueryOptions() {
  return queryOptions({
    queryKey: systemProviderCatalogQueryKey(),
    queryFn: fetchSystemProviderCatalog,
  });
}

export function useSystemProviderCatalog() {
  useSystemRealtimeSubscription({ enabled: true });
  return useQuery(systemProviderCatalogQueryOptions());
}

function selectProviderDirectory(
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
