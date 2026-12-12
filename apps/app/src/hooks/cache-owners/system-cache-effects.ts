import type { QueryKey } from "@tanstack/react-query";
import type { Environment, Host } from "@bb/domain";
import type {
  SystemConfigResponse,
  SystemExecutionOptionsResponse,
  SystemProviderCatalogEntry,
} from "@bb/server-contract";
import {
  allEnvironmentFilePreviewQueryKeyPrefix,
  allEnvironmentQueryKeyPrefix,
  allHostQueryKeyPrefix,
  allMachineEnvironmentQueryKeyPrefix,
  allPluginContributionsQueryKeyPrefix,
  allProjectPathsQueryKeyPrefix,
  allSystemExecutionOptionsQueryKeyPrefix,
  allSystemMachineProvidersQueryKeyPrefix,
  allSystemProvidersQueryKeyPrefix,
  allSystemThemesQueryKeyPrefix,
  allTerminalsQueryKeyPrefix,
  allThreadConversationOutlineQueryKeyPrefix,
  allThreadDetailBootstrapQueryKeyPrefix,
  allThreadHostFilePreviewQueryKeyPrefix,
  allThreadPendingInteractionsQueryKeyPrefix,
  allThreadQueuedMessagesQueryKeyPrefix,
  allThreadQueryKeyPrefix,
  allThreadStorageFilePreviewQueryKeyPrefix,
  allThreadStorageFilesQueryKeyPrefix,
  allThreadStorageLocationsQueryKeyPrefix,
  allThreadStoragePathsQueryKeyPrefix,
  allThreadTimelineQueryKeyPrefix,
  allThreadTimelineTurnSummaryDetailsQueryKeyPrefix,
  environmentQueryKey,
  hostPathExistenceQueryKeyPrefix,
  hostsQueryKey,
  pluginSafeModeQueryKey,
  projectsQueryKey,
  serverMoveStatusQueryKey,
  uiPreferencesQueryKey,
  sidebarNavigationQueryKey,
  systemConfigQueryKey,
  systemProviderCatalogQueryKey,
  systemProviderStatesQueryKey,
  threadPromptHistoryQueryKeyPrefix,
  threadSearchQueryKeyPrefix,
  threadsQueryKey,
} from "../queries/query-keys";
import { systemEnvironmentProvidersQueryKey } from "../queries/environment-provider-queries";
import { allThreadDefaultExecutionOptionsQueryKeyPrefix } from "../queries/thread-default-execution-options-query";
import { selectPrimaryHost } from "../queries/host-queries";
import type { QueryClientArg } from "../cache-effect-types";
import { clearCachedModelCatalogs } from "@/lib/model-catalog-cache";
import { invalidateAppUpdateStatus } from "./app-update-cache-owner";
import { invalidatePluginList } from "./plugin-cache-owner";
import { invalidateSystemVersion } from "./system-version-cache-owner";
import {
  invalidateQueryKeys,
  refetchFailedActiveQueryKeys,
} from "./cache-effect-utils";

interface SystemExecutionOptionsInvalidationArgs extends QueryClientArg {
  hostId: string;
}

interface ServerReconnectInvalidationArgs extends QueryClientArg {
  disconnectedAt: number;
}

export function invalidateRealtimeQueriesAfterServerReconnect({
  disconnectedAt,
  queryClient,
}: ServerReconnectInvalidationArgs): void {
  for (const queryKey of getServerReconnectInvalidationQueryKeys()) {
    void queryClient.invalidateQueries(
      {
        queryKey,
        predicate: (query) => query.state.dataUpdatedAt < disconnectedAt,
      },
      { cancelRefetch: false },
    );
  }
  invalidateSystemVersion({ queryClient });
  invalidateAppUpdateStatus({ queryClient });
}

export function refetchErroredRealtimeQueriesOnInitialConnect({
  queryClient,
}: QueryClientArg): void {
  refetchFailedActiveQueryKeys({
    queryClient,
    queryKeys: [
      ...getServerReconnectInvalidationQueryKeys(),
      systemConfigQueryKey(),
      allPluginContributionsQueryKeyPrefix(),
      pluginSafeModeQueryKey(),
      systemEnvironmentProvidersQueryKey(),
    ],
  });
}

interface InitialConnectInvalidationArgs extends QueryClientArg {
  connectedAt: number;
}

export function invalidateRealtimeQueriesFetchedBeforeInitialConnect({
  connectedAt,
  queryClient,
}: InitialConnectInvalidationArgs): void {
  const primaryHostId =
    queryClient.getQueryData<SystemConfigResponse>(systemConfigQueryKey())
      ?.primaryHostId ?? null;
  const hostListsNeedingRefresh: QueryKey[] = [
    hostsQueryKey(),
    hostsQueryKey(true),
  ].filter((queryKey) => {
    const state = queryClient.getQueryState<Host[]>(queryKey);
    return (
      state?.status === "success" &&
      state.dataUpdatedAt !== 0 &&
      state.dataUpdatedAt < connectedAt &&
      selectPrimaryHost(state.data, primaryHostId)?.status !== "connected"
    );
  });
  const queryKeys = [
    threadsQueryKey(),
    sidebarNavigationQueryKey(),
    allThreadQueryKeyPrefix(),
    allThreadDetailBootstrapQueryKeyPrefix(),
    allThreadTimelineQueryKeyPrefix(),
    ...(hostListsNeedingRefresh.length > 0
      ? [
          ...hostListsNeedingRefresh,
          allSystemProvidersQueryKeyPrefix(),
          allSystemExecutionOptionsQueryKeyPrefix(),
        ]
      : []),
  ];
  for (const queryKey of queryKeys) {
    void queryClient.invalidateQueries(
      {
        queryKey,
        exact: hostListsNeedingRefresh.includes(queryKey),
        predicate: (query) =>
          query.state.status === "success" &&
          query.state.dataUpdatedAt !== 0 &&
          query.state.dataUpdatedAt < connectedAt,
      },
      { cancelRefetch: false },
    );
  }
}

export function createResumeRealtimeQueryRefetch({
  queryClient,
}: QueryClientArg): (wakeEpisode: number) => void {
  let currentEpisode: number | null = null;
  let caughtUpQueryHashes = new Set<string>();
  return (wakeEpisode) => {
    if (wakeEpisode !== currentEpisode) {
      currentEpisode = wakeEpisode;
      caughtUpQueryHashes = new Set();
    }
    const caughtUp = caughtUpQueryHashes;
    for (const queryKey of [
      allThreadTimelineQueryKeyPrefix(),
      allThreadQueryKeyPrefix(),
      sidebarNavigationQueryKey(),
    ]) {
      for (const query of queryClient
        .getQueryCache()
        .findAll({ queryKey, type: "active" })) {
        if (
          caughtUp.has(query.queryHash) ||
          query.isDisabled() ||
          query.isStatic()
        ) {
          continue;
        }
        query.fetch(undefined, { cancelRefetch: false }).then(
          () => {
            caughtUp.add(query.queryHash);
          },
          () => {},
        );
      }
    }
  };
}

export function invalidateSystemConfig({ queryClient }: QueryClientArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [systemConfigQueryKey(), allSystemThemesQueryKeyPrefix()],
  });
}

export function invalidateUiPreferences({ queryClient }: QueryClientArg): void {
  invalidateQueryKeys({ queryClient, queryKeys: [uiPreferencesQueryKey()] });
}

export function invalidateMachineEnvironment({
  queryClient,
}: QueryClientArg): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [allMachineEnvironmentQueryKeyPrefix()],
  });
}

export async function applyProviderAvailabilityChange({
  queryClient,
  catalog,
}: QueryClientArg & { catalog: SystemProviderCatalogEntry[] }): Promise<void> {
  queryClient.setQueryData(systemProviderCatalogQueryKey(), catalog);
  await Promise.all([
    invalidateSystemProviders({ queryClient }),
    queryClient.invalidateQueries({
      queryKey: allSystemExecutionOptionsQueryKeyPrefix(),
    }),
    queryClient.invalidateQueries({ queryKey: systemConfigQueryKey() }),
    invalidatePluginList({ queryClient }),
  ]);
}

export function invalidateSystemProviders({
  queryClient,
}: QueryClientArg): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: allSystemProvidersQueryKeyPrefix(),
  });
}

export function restartSystemProviderStatesLoad({
  queryClient,
  hostId,
}: QueryClientArg & { hostId: string | null }): Promise<void> {
  return queryClient.resetQueries({
    queryKey: systemProviderStatesQueryKey({ environmentId: null, hostId }),
  });
}

export function invalidateMachineProviders({
  queryClient,
}: QueryClientArg): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: allSystemMachineProvidersQueryKeyPrefix(),
  });
}

export function invalidateSystemExecutionOptions({
  hostId,
  queryClient,
}: SystemExecutionOptionsInvalidationArgs): Promise<void> {
  const primaryHostId =
    queryClient.getQueryData<SystemConfigResponse>(systemConfigQueryKey())
      ?.primaryHostId ?? null;
  return queryClient.invalidateQueries({
    queryKey: allSystemExecutionOptionsQueryKeyPrefix(),
    predicate: (query) => {
      const [, environmentId, routedHostId] = query.queryKey;
      if (typeof routedHostId === "string") return routedHostId === hostId;
      if (typeof environmentId === "string") {
        const environment = queryClient.getQueryData<Environment>(
          environmentQueryKey(environmentId),
        );
        return environment === undefined || environment.hostId === hostId;
      }
      return primaryHostId === null || primaryHostId === hostId;
    },
  });
}

export function retryAuthRequiredExecutionOptions({
  providerId,
  queryClient,
}: QueryClientArg & { providerId: string }): void {
  const entries = queryClient.getQueriesData<SystemExecutionOptionsResponse>({
    queryKey: allSystemExecutionOptionsQueryKeyPrefix(),
    type: "active",
  });
  for (const [queryKey, data] of entries) {
    const error = data?.modelLoadError;
    if (error?.code === "auth_required" && error.providerId === providerId) {
      void queryClient.refetchQueries(
        { queryKey, exact: true },
        { cancelRefetch: false },
      );
    }
  }
}

export function invalidateGeneralSettingsDependencies({
  includeSystemConfig,
  queryClient,
}: QueryClientArg & { includeSystemConfig: boolean }): void {
  invalidateQueryKeys({
    queryClient,
    queryKeys: [
      ...(includeSystemConfig ? [systemConfigQueryKey()] : []),
      allThreadTimelineQueryKeyPrefix(),
      allThreadTimelineTurnSummaryDetailsQueryKeyPrefix(),
    ],
  });
}

export function resetModelCatalogsAfterStreamerModeChange({
  queryClient,
}: QueryClientArg): Promise<void> {
  clearCachedModelCatalogs();
  return queryClient.resetQueries({
    queryKey: allSystemExecutionOptionsQueryKeyPrefix(),
  });
}

function getServerReconnectInvalidationQueryKeys(): QueryKey[] {
  return [
    hostsQueryKey(),
    allHostQueryKeyPrefix(),
    projectsQueryKey(),
    sidebarNavigationQueryKey(),
    allProjectPathsQueryKeyPrefix(),
    threadsQueryKey(),
    threadSearchQueryKeyPrefix(),
    allThreadQueryKeyPrefix(),
    allThreadDetailBootstrapQueryKeyPrefix(),
    allThreadTimelineQueryKeyPrefix(),
    allThreadConversationOutlineQueryKeyPrefix(),
    allThreadTimelineTurnSummaryDetailsQueryKeyPrefix(),
    allThreadQueuedMessagesQueryKeyPrefix(),
    threadPromptHistoryQueryKeyPrefix(),
    allThreadPendingInteractionsQueryKeyPrefix(),
    allThreadDefaultExecutionOptionsQueryKeyPrefix(),
    allThreadStorageFilesQueryKeyPrefix(),
    allThreadStorageLocationsQueryKeyPrefix(),
    allThreadStoragePathsQueryKeyPrefix(),
    allThreadStorageFilePreviewQueryKeyPrefix(),
    allThreadHostFilePreviewQueryKeyPrefix(),
    allTerminalsQueryKeyPrefix(),
    allEnvironmentQueryKeyPrefix(),
    allEnvironmentFilePreviewQueryKeyPrefix(),
    hostPathExistenceQueryKeyPrefix(),
    allSystemProvidersQueryKeyPrefix(),
    allSystemExecutionOptionsQueryKeyPrefix(),
    serverMoveStatusQueryKey(),
  ];
}

export function applyHostRenameResult({
  host,
  queryClient,
}: QueryClientArg & { host: Host }): void {
  queryClient.setQueryData<Host[]>(hostsQueryKey(), (hosts) =>
    hosts?.map((current) => (current.id === host.id ? host : current)),
  );
}
