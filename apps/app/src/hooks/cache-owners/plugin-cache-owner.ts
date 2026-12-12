import {
  toPluginShellSummary,
  type InstalledPlugin,
  type PluginInstallJob,
  type PluginShellSummary,
  type PluginUpdateJob,
} from "@bb/server-contract";
import { trackPluginUpdate } from "@/lib/plugin-update-tracking";
import type { QueryClient } from "@tanstack/react-query";
import {
  streamPluginMentionSearch,
  type PluginMentionSearchArgs,
  type PluginMentionSearchGroup,
} from "../queries/plugin-contribution-requests";
import type { PluginSettingsView } from "../queries/plugin-management-queries";
import { pluginShellSummaryQueryOptions } from "../queries/plugin-shell-summary-queries";
import {
  allPluginCatalogSearchQueryKeyPrefix,
  allPluginListQueryKeyPrefix,
  pluginInstallJobsQueryKey,
  pluginUpdateJobsQueryKey,
  pluginListQueryKey,
  pluginMarketplacesQueryKey,
  pluginMentionSearchQueryKey,
  pluginMentionSearchScopeQueryKeyPrefix,
  pluginSafeModeQueryKey,
  pluginSettingsViewQueryKey,
  pluginShellSummaryQueryKey,
} from "../queries/query-keys";
import { setQueryDataOverInFlightFetch } from "./cache-effect-utils";
import {
  beginPluginShellSummaryRead,
  isPluginShellSummaryReadCurrent,
  markPluginShellSummaryChanged,
  pluginShellSummaryTicket,
  stampPluginShellSummary,
} from "./plugin-shell-summary-order";

export function readPluginShellSummaryState(args: {
  queryClient: QueryClient;
}) {
  return args.queryClient.getQueryState<PluginShellSummary[]>(
    pluginShellSummaryQueryKey(),
  );
}

export function getPendingPluginShellSummaryFetch(args: {
  queryClient: QueryClient;
}): Promise<PluginShellSummary[]> | undefined {
  const query = args.queryClient.getQueryCache().find<PluginShellSummary[]>({
    exact: true,
    queryKey: pluginShellSummaryQueryKey(),
  });
  return query?.state.fetchStatus === "fetching" ? query.promise : undefined;
}

export function applyPluginSettingsView(args: {
  queryClient: QueryClient;
  pluginId: string;
  view: PluginSettingsView;
}): void {
  setQueryDataOverInFlightFetch<PluginSettingsView>(
    args.queryClient,
    pluginSettingsViewQueryKey(args.pluginId),
    args.view,
  );
}

function writePluginShellSummary(args: {
  queryClient: QueryClient;
  ticket: number;
  next: (
    current: PluginShellSummary[] | undefined,
  ) => PluginShellSummary[] | undefined;
  updatedAt?: number;
}): void {
  if (!isPluginShellSummaryReadCurrent(args.queryClient, args.ticket)) return;
  const queryKey = pluginShellSummaryQueryKey();
  args.queryClient.setQueryData<PluginShellSummary[]>(
    queryKey,
    (current) => {
      if (pluginShellSummaryTicket(current) > args.ticket) return undefined;
      const next = args.next(current);
      return next === undefined
        ? undefined
        : stampPluginShellSummary(next, args.ticket);
    },
    args.updatedAt === undefined ? undefined : { updatedAt: args.updatedAt },
  );
  const stored = args.queryClient.getQueryData<PluginShellSummary[]>(queryKey);
  if (stored !== undefined && pluginShellSummaryTicket(stored) < args.ticket) {
    stampPluginShellSummary(stored, args.ticket);
  }
}

export function applyAppShellPluginShellSummary(args: {
  queryClient: QueryClient;
  plugins: PluginShellSummary[];
  servedAt: number;
}): void {
  writePluginShellSummary({
    queryClient: args.queryClient,
    ticket: beginPluginShellSummaryRead(args.queryClient),
    next: () => args.plugins,
    updatedAt: args.servedAt,
  });
}

export function applyFullPluginListToShellSummary(args: {
  queryClient: QueryClient;
  plugins: readonly InstalledPlugin[];
  ticket: number;
}): void {
  writePluginShellSummary({
    queryClient: args.queryClient,
    ticket: args.ticket,
    next: () => args.plugins.map(toPluginShellSummary),
  });
}

export function evictPluginShellSummary(args: {
  queryClient: QueryClient;
}): void {
  markPluginShellSummaryChanged(args.queryClient);
  const queryCache = args.queryClient.getQueryCache();
  const query = queryCache.find({
    exact: true,
    queryKey: pluginShellSummaryQueryKey(),
  });
  if (query === undefined) return;
  query.reset();
  if (query.getObserversCount() === 0) queryCache.remove(query);
}

function upsertById<T extends { id: string }>(
  items: readonly T[],
  item: T,
): T[] {
  return items.some((candidate) => candidate.id === item.id)
    ? items.map((candidate) => (candidate.id === item.id ? item : candidate))
    : [...items, item];
}

export function applyInstalledPlugin(args: {
  queryClient: QueryClient;
  plugin: InstalledPlugin;
}): void {
  args.queryClient.setQueryData<InstalledPlugin[]>(
    pluginListQueryKey(true),
    (current) =>
      current === undefined ? undefined : upsertById(current, args.plugin),
  );
  const summary = toPluginShellSummary(args.plugin);
  writePluginShellSummary({
    queryClient: args.queryClient,
    ticket: beginPluginShellSummaryRead(args.queryClient),
    next: (current) =>
      current === undefined ? undefined : upsertById(current, summary),
    updatedAt: args.queryClient.getQueryState(pluginShellSummaryQueryKey())
      ?.dataUpdatedAt,
  });
}

export function applyPluginInstallJob(args: {
  queryClient: QueryClient;
  job: PluginInstallJob;
}): void {
  setQueryDataOverInFlightFetch<PluginInstallJob[]>(
    args.queryClient,
    pluginInstallJobsQueryKey(),
    (current) => {
      const jobs = current ?? [];
      return jobs.some((candidate) => candidate.id === args.job.id)
        ? jobs.map((candidate) =>
            candidate.id === args.job.id ? args.job : candidate,
          )
        : [...jobs, args.job];
    },
  );
}

export function applyPluginSafeMode(args: {
  queryClient: QueryClient;
  enabled: boolean;
}): void {
  args.queryClient.setQueryData(pluginSafeModeQueryKey(), args.enabled);
}

export function invalidatePluginList(args: {
  queryClient: QueryClient;
}): Promise<void> {
  markPluginShellSummaryChanged(args.queryClient);
  return args.queryClient.invalidateQueries({
    queryKey: allPluginListQueryKeyPrefix(),
  });
}

export async function markPluginShellSummaryStale(args: {
  queryClient: QueryClient;
}): Promise<void> {
  const queryKey = pluginShellSummaryQueryKey();
  if (args.queryClient.getQueryState(queryKey)?.fetchStatus === "fetching") {
    try {
      await args.queryClient.fetchQuery(pluginShellSummaryQueryOptions());
    } catch {}
  }
  await args.queryClient.invalidateQueries({
    exact: true,
    queryKey,
    refetchType: "none",
  });
}

export function refreshPluginCatalogSearch(args: {
  queryClient: QueryClient;
}): Promise<void> {
  return args.queryClient.invalidateQueries({
    queryKey: allPluginCatalogSearchQueryKeyPrefix(),
  });
}

export function invalidatePluginCatalogSearch(args: {
  queryClient: QueryClient;
}): void {
  void refreshPluginCatalogSearch(args);
}

export function invalidatePluginMarketplaces(args: {
  queryClient: QueryClient;
}): void {
  void args.queryClient.invalidateQueries({
    queryKey: pluginMarketplacesQueryKey(),
  });
  invalidatePluginCatalogSearch(args);
}

export function applyPluginUpdateJob(args: {
  queryClient: QueryClient;
  job: PluginUpdateJob;
}): void {
  trackPluginUpdate(args.job.id, true);
  setQueryDataOverInFlightFetch<PluginUpdateJob[]>(
    args.queryClient,
    pluginUpdateJobsQueryKey(),
    (current) => {
      const jobs = current ?? [];
      return jobs.some((job) => job.id === args.job.id)
        ? jobs.map((job) => (job.id === args.job.id ? args.job : job))
        : [...jobs, args.job];
    },
  );
}

export interface PluginMentionSearchEntry {
  group: PluginMentionSearchGroup;
  current: boolean;
}

export async function streamPluginMentionSearchIntoCache(args: {
  queryClient: QueryClient;
  search: PluginMentionSearchArgs;
  signal: AbortSignal;
}): Promise<PluginMentionSearchEntry[]> {
  const queryKey = pluginMentionSearchQueryKey(args.search);
  let entries = latestPluginMentionSearchEntries(
    args.queryClient,
    args.search,
  ).map((entry) => ({ group: entry.group, current: false }));
  for await (const group of streamPluginMentionSearch(
    args.search,
    args.signal,
  )) {
    entries = withReportedMentionGroup(entries, group);
    args.queryClient.setQueryData<PluginMentionSearchEntry[]>(
      queryKey,
      entries,
    );
  }
  return entries.filter((entry) => entry.current);
}

function latestPluginMentionSearchEntries(
  queryClient: QueryClient,
  search: PluginMentionSearchArgs,
): PluginMentionSearchEntry[] {
  let latest: PluginMentionSearchEntry[] = [];
  let latestUpdatedAt = -1;
  for (const [key, data] of queryClient.getQueriesData<
    PluginMentionSearchEntry[]
  >({ queryKey: pluginMentionSearchScopeQueryKeyPrefix(search) })) {
    const updatedAt = queryClient.getQueryState(key)?.dataUpdatedAt ?? -1;
    if (data !== undefined && updatedAt > latestUpdatedAt) {
      latest = data;
      latestUpdatedAt = updatedAt;
    }
  }
  return latest;
}

function withReportedMentionGroup(
  entries: readonly PluginMentionSearchEntry[],
  group: PluginMentionSearchGroup,
): PluginMentionSearchEntry[] {
  const reported = { group, current: true };
  const index = entries.findIndex(
    (entry) =>
      entry.group.pluginId === group.pluginId &&
      entry.group.providerId === group.providerId,
  );
  return index === -1
    ? [...entries, reported]
    : entries.map((entry, i) => (i === index ? reported : entry));
}
