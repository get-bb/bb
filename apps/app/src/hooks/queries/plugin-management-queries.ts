import type {
  PluginApplyUpdateResult as SdkPluginApplyUpdateResult,
  PluginSettingDescriptor,
  PluginSettingsResponse,
  PluginMarketplace,
  PluginMarketplaceRefreshResult,
  PluginSourceDetail as SdkPluginSourceDetail,
  PluginUpdateCheckEntry,
} from "@bb/server-contract";
import { pluginSettingsUpdateRequestSchema } from "@bb/server-contract";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { invalidatePluginList } from "../cache-owners/plugin-cache-owner";
import { createPluginsClient } from "./plugin-client";
import { toEpochMs } from "./plugin-settings-queries";
import {
  pluginCatalogInstallPlanQueryKey,
  pluginMarketplacesQueryKey,
  pluginSettingsViewQueryKey,
  pluginSourceQueryKey,
  pluginUpdateCheckQueryKey,
} from "./query-keys";

type FetchLike = typeof fetch;

interface PluginSourceDetail {
  requested: string;
  resolved: string;
  integrity: string | null;
  registry: string | null;
  engines: { bb: string | null; bbPluginSdk: string | null };
  installedAt: number | null;
  history: { version: string; activatedAt: number | null }[];
}

function toPluginSourceDetail(
  source: SdkPluginSourceDetail,
): PluginSourceDetail {
  return {
    requested: source.requested,
    resolved: source.resolved,
    integrity: source.integrity ?? null,
    registry: source.registry ?? null,
    engines: {
      bb: source.engines.bb ?? null,
      bbPluginSdk: source.engines.bbPluginSdk ?? null,
    },
    installedAt: toEpochMs(source.installedAt),
    history: source.history.map((entry) => ({
      version: entry.version,
      activatedAt: toEpochMs(entry.activatedAt),
    })),
  };
}

async function fetchPluginSource(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<PluginSourceDetail | null> {
  try {
    return toPluginSourceDetail(
      await createPluginsClient(fetchImpl).getSource({ pluginId }),
    );
  } catch {
    return null;
  }
}

export function usePluginSource(
  pluginId: string,
  options: { enabled: boolean },
) {
  return useQuery({
    queryKey: pluginSourceQueryKey(pluginId),
    queryFn: () => fetchPluginSource(fetch, pluginId),
    enabled: options.enabled,
    staleTime: 30_000,
  });
}

export function useCatalogInstallPlan(
  args: { entryId: string; marketplace?: string } | null,
) {
  const request = args ?? { entryId: "" };
  return useQuery({
    queryKey: pluginCatalogInstallPlanQueryKey(request),
    queryFn: () => createPluginsClient(fetch).catalog.installPlan(request),
    enabled: args !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

async function listPluginMarketplaces(
  fetchImpl: FetchLike,
): Promise<PluginMarketplace[]> {
  return createPluginsClient(fetchImpl).marketplaces.list();
}

export async function addPluginMarketplace(
  fetchImpl: FetchLike,
  args: { source: string; subdirectory: string | null },
): Promise<PluginMarketplace> {
  return createPluginsClient(fetchImpl).marketplaces.add({
    source: args.source,
    ...(args.subdirectory === null ? {} : { subdirectory: args.subdirectory }),
  });
}

export async function removePluginMarketplace(
  fetchImpl: FetchLike,
  name: string,
): Promise<{ convertedPluginIds: string[] }> {
  return createPluginsClient(fetchImpl).marketplaces.remove({ name });
}

export async function setPluginMarketplaceEnabled(
  fetchImpl: FetchLike,
  args: { name: string; enabled: boolean },
): Promise<PluginMarketplace> {
  return createPluginsClient(fetchImpl).marketplaces.setEnabled(args);
}

export async function refreshPluginMarketplaces(
  fetchImpl: FetchLike,
  name?: string,
): Promise<PluginMarketplaceRefreshResult[]> {
  return createPluginsClient(fetchImpl).marketplaces.refresh(
    name === undefined ? {} : { name },
  );
}

export function usePluginMarketplaces(options: { enabled: boolean }) {
  return useQuery({
    queryKey: pluginMarketplacesQueryKey(),
    queryFn: () => listPluginMarketplaces(fetch),
    enabled: options.enabled,
    staleTime: 30_000,
  });
}

interface PluginResolvedVersion {
  version: string;
  display: string;
}

type PluginUpdatesOutcome = PluginUpdateCheckEntry["outcome"];

export interface PluginUpdatesEntry {
  id: string;
  outcome: PluginUpdatesOutcome;
  devMode: boolean;
  installed: PluginResolvedVersion;
  candidate: PluginResolvedVersion | null;
  blocked: { version: string; reasons: string[] } | null;
  detail: string | null;
}

function toUpdatesEntry(data: PluginUpdateCheckEntry): PluginUpdatesEntry {
  return {
    id: data.id,
    outcome: data.outcome,
    devMode: data.devMode === true,
    installed: data.installed,
    candidate: data.candidate ?? null,
    blocked: data.blocked ?? null,
    detail: data.detail ?? null,
  };
}

export async function checkPluginUpdates(
  fetchImpl: FetchLike,
  args: { id?: string } = {},
): Promise<PluginUpdatesEntry[]> {
  const results = await createPluginsClient(fetchImpl).checkUpdates(
    args.id === undefined ? {} : { pluginId: args.id },
  );
  return results.map(toUpdatesEntry);
}

export function usePluginUpdateCheck(
  pluginId: string | null,
  options: { enabled: boolean },
) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: pluginUpdateCheckQueryKey(pluginId),
    queryFn: async () => {
      const results = await checkPluginUpdates(
        fetch,
        pluginId === null ? {} : { id: pluginId },
      );
      await invalidatePluginList({ queryClient });
      return results;
    },
    enabled: options.enabled,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

export interface PluginUpdateResult {
  applied: boolean;
  outcome: SdkPluginApplyUpdateResult["outcome"];
  from: PluginResolvedVersion;
  to: PluginResolvedVersion | null;
  detail: string | null;
}

export async function applyPluginUpdate(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<PluginUpdateResult> {
  const result = await createPluginsClient(fetchImpl).applyUpdate({ pluginId });
  return {
    applied: result.applied,
    outcome: result.outcome,
    from: result.from,
    to: result.to ?? null,
    detail: result.detail ?? null,
  };
}

export type PluginSettingFieldDescriptor = PluginSettingDescriptor;

export interface PluginSettingsView {
  schema: Record<string, PluginSettingFieldDescriptor>;
  values: PluginSettingsResponse["values"];
}

async function fetchPluginSettingsView(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<PluginSettingsView | null> {
  try {
    const result = await createPluginsClient(fetchImpl).getSettings({
      pluginId,
    });
    return { schema: result.schema, values: result.values };
  } catch {
    return null;
  }
}

export async function updatePluginSettings(
  fetchImpl: FetchLike,
  pluginId: string,
  values: Record<string, unknown>,
): Promise<PluginSettingsView> {
  const request = pluginSettingsUpdateRequestSchema.parse({ values });
  const result = await createPluginsClient(fetchImpl).updateSettings({
    pluginId,
    values: request.values,
  });
  return { schema: result.schema, values: result.values };
}

export async function reloadPlugin(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<void> {
  await createPluginsClient(fetchImpl).reload({ pluginId });
}

export async function removePlugin(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<void> {
  await createPluginsClient(fetchImpl).remove({ pluginId });
}

export function pluginSettingsViewQueryOptions(pluginId: string) {
  return queryOptions({
    queryKey: pluginSettingsViewQueryKey(pluginId),
    queryFn: () => fetchPluginSettingsView(fetch, pluginId),
    staleTime: 30_000,
  });
}

export function usePluginSettingsView(
  pluginId: string,
  options: { enabled: boolean },
) {
  return useQuery({
    ...pluginSettingsViewQueryOptions(pluginId),
    enabled: options.enabled,
  });
}
