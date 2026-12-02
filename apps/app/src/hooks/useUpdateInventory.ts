import { useEffect, useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Host } from "@bb/domain";
import type { ProviderCliStatusResponse } from "@bb/host-daemon-contract";
import type {
  PluginShellSummary,
  SystemAppUpdateStatus,
  SystemVersionResponse,
} from "@bb/server-contract";
import type { BbDesktopInfo } from "@bb/desktop-contract";
import { adoptProviderCliInstall } from "@/components/provider-cli/provider-cli-install-store";
import {
  buildProviderCliIssue,
  hasProviderCliAction,
  isProviderCliIssue,
  isProviderCliUpdateIssue,
  providerCliEntries,
  type ProviderCliIssue,
} from "@/components/provider-cli/provider-cli-install";
import { hasActionableReleaseUpdate } from "@/components/app-update/app-update-presentation";
import { useAppUpdateStatus } from "@/hooks/queries/app-update-queries";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { usePluginShellSummary } from "@/hooks/queries/plugin-shell-summary-queries";
import { pluginsNeedingAttention } from "@/hooks/usePluginAttention";
import { selectPrimaryHost, useHosts } from "@/hooks/queries/host-queries";
import {
  hostProviderCliInstallJobsQueryKey,
  hostProviderCliStatusQueryKey,
} from "@/hooks/queries/query-keys";
import { SESSION_STATIC_QUERY_POLICY } from "@/hooks/queries/query-policies";
import {
  useSystemConfig,
  useSystemVersion,
} from "@/hooks/queries/system-queries";
import { hostCanRetryUpdate } from "@/lib/host-update-status";
import { getNativeShell } from "@/lib/native-shell";
import {
  mobileAppInstall,
  type MobileAppInstall,
} from "@/lib/native-shell/mobile-app-update";
import { useTimeReached } from "@/hooks/useTimeReached";
import { sdk } from "@/lib/sdk";

export interface UpdateInventoryMachine {
  host: Host;
  isPrimary: boolean;
  providerStatus: ProviderCliStatusResponse | null;
  statusPending: boolean;
  statusError: boolean;
  statusFetching: boolean;
  issues: ProviderCliIssue[];
  canRetryDaemonUpdate: boolean;
}

export type UpdateInventoryPlugin =
  | { kind: "update"; plugin: PluginShellSummary; version: string }
  | {
      kind: "blocked";
      plugin: PluginShellSummary;
      version: string;
      reasons: string[];
    };

export interface UpdateInventoryPlugins {
  trackedCount: number;
  items: UpdateInventoryPlugin[];
}

export interface UpdateInventory {
  isLoading: boolean;
  systemVersion: SystemVersionResponse | undefined;
  desktopInfo: BbDesktopInfo | null;
  appUpdateAvailable: boolean;
  desktopUpdateReady: boolean;
  mobileApp: MobileAppInstall | null;
  machines: UpdateInventoryMachine[];
  plugins: UpdateInventoryPlugins | null;
  pluginsLoading: boolean;
  pluginAttentionCount: number;
  actionableCount: number;
  hasAttention: boolean;
  lastCheckedAt: number | null;
}

interface UseUpdateInventoryOptions {
  enabled?: boolean;
}

export function buildUpdateInventoryProviderIssues(
  providerStatus: ProviderCliStatusResponse,
): ProviderCliIssue[] {
  return providerCliEntries(providerStatus)
    .map(buildProviderCliIssue)
    .filter(isProviderCliIssue);
}

export function buildUpdateInventoryPlugins(
  plugins: readonly PluginShellSummary[],
): UpdateInventoryPlugins {
  const tracked = plugins.filter((plugin) => plugin.update.tracked);
  const items = tracked.flatMap((plugin): UpdateInventoryPlugin[] => {
    const { availableLabel, blockedLabel, blockedReasons } = plugin.update;
    if (availableLabel !== undefined) {
      return [{ kind: "update", plugin, version: availableLabel }];
    }
    if (blockedLabel !== undefined) {
      return [
        {
          kind: "blocked",
          plugin,
          version: blockedLabel,
          reasons: blockedReasons ?? [],
        },
      ];
    }
    return [];
  });
  items.sort((a, b) =>
    (a.plugin.name ?? a.plugin.id).localeCompare(b.plugin.name ?? b.plugin.id),
  );
  return { trackedCount: tracked.length, items };
}

export function resolveAppUpdateAvailable(args: {
  appUpdate: SystemAppUpdateStatus | undefined;
  isDesktop: boolean;
  systemVersion: SystemVersionResponse | undefined;
}): boolean {
  if (hasActionableReleaseUpdate(args.appUpdate)) return true;
  return (
    !args.isDesktop &&
    args.systemVersion !== undefined &&
    !args.systemVersion.isDevelopment &&
    args.systemVersion.updateAvailable
  );
}

const SOURCE_UPDATE_BADGE_COMMIT_COUNT = 30;
const SOURCE_UPDATE_BADGE_AGE_MS = 6 * 60 * 60 * 1000;

export function sourceUpdateBadgeDueAt(
  appUpdate: SystemAppUpdateStatus | undefined,
): number | null {
  if (
    appUpdate?.support.kind !== "supported" ||
    appUpdate.support.mode !== "source" ||
    appUpdate.available?.behindSince == null ||
    appUpdate.blocked !== null
  ) {
    return null;
  }
  if (
    (appUpdate.available.commitCount ?? 0) > SOURCE_UPDATE_BADGE_COMMIT_COUNT
  ) {
    return 0;
  }
  return (
    Date.parse(appUpdate.available.behindSince) + SOURCE_UPDATE_BADGE_AGE_MS
  );
}

export function updateInventoryHosts(hosts: readonly Host[]): Host[] {
  return hosts.filter((host) => host.type !== "ephemeral");
}

export function useUpdateInventory(
  options?: UseUpdateInventoryOptions,
): UpdateInventory {
  const enabled = options?.enabled ?? true;
  const systemVersionQuery = useSystemVersion({ enabled });
  const appUpdateStatusQuery = useAppUpdateStatus({ enabled });
  const systemConfigQuery = useSystemConfig({ enabled });
  const hostsQuery = useHosts({ enabled });
  const { desktopInfo, isDesktop } = useDesktopUpdateInfo();
  const pluginListQuery = usePluginShellSummary({ enabled });
  const installedPlugins = pluginListQuery.data;
  const pluginAttentionCount = pluginsNeedingAttention(
    installedPlugins ?? [],
  ).length;
  const pluginUpdatesEnabled =
    systemConfigQuery.data?.experiments.pluginUpdates === true;
  const plugins = useMemo(
    () =>
      pluginUpdatesEnabled
        ? buildUpdateInventoryPlugins(installedPlugins ?? [])
        : null,
    [installedPlugins, pluginUpdatesEnabled],
  );

  const hosts = useMemo(() => hostsQuery.data ?? [], [hostsQuery.data]);
  const updateHosts = updateInventoryHosts(hosts);
  const connectedHosts = updateHosts.filter(
    (host) => host.status === "connected",
  );
  const primaryHostId =
    selectPrimaryHost(hosts, systemConfigQuery.data?.primaryHostId ?? null)
      ?.id ?? null;

  const providerStatusQueries = useQueries({
    queries: connectedHosts.map((host) => ({
      queryKey: hostProviderCliStatusQueryKey(host.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        sdk.hosts.providerCliStatus({ hostId: host.id, signal }),
      enabled,
      ...SESSION_STATIC_QUERY_POLICY,
    })),
  });
  const providerStatusByHostId = new Map<
    string,
    (typeof providerStatusQueries)[number]
  >();
  connectedHosts.forEach((host, index) => {
    const query = providerStatusQueries[index];
    if (query !== undefined) {
      providerStatusByHostId.set(host.id, query);
    }
  });

  const installJobQueries = useQueries({
    queries: connectedHosts.map((host) => ({
      queryKey: hostProviderCliInstallJobsQueryKey(host.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        sdk.hosts.experimental_providerCliInstallJobs.list({
          hostId: host.id,
          signal,
        }),
      enabled,
      ...SESSION_STATIC_QUERY_POLICY,
    })),
  });
  const runningInstalls = connectedHosts.flatMap((host, index) => {
    const providerStatus = providerStatusByHostId.get(host.id)?.data;
    const jobs = installJobQueries[index]?.data ?? [];
    if (providerStatus === undefined) return [];
    return jobs.flatMap((job) => {
      const status = providerStatus[job.provider];
      if (job.state !== "running" || status === undefined) return [];
      const issue = buildProviderCliIssue({ provider: job.provider, status });
      return issue !== null && hasProviderCliAction(issue)
        ? [{ hostId: host.id, issue, serverJobId: job.id }]
        : [];
    });
  });
  useEffect(() => {
    for (const install of runningInstalls) adoptProviderCliInstall(install);
  }, [runningInstalls]);

  const machines: UpdateInventoryMachine[] = updateHosts.map((host) => {
    const statusQuery = providerStatusByHostId.get(host.id);
    const providerStatus = statusQuery?.data ?? null;
    const issues =
      providerStatus === null
        ? []
        : buildUpdateInventoryProviderIssues(providerStatus);
    return {
      host,
      isPrimary: host.id === primaryHostId,
      providerStatus,
      statusPending: statusQuery?.isPending ?? false,
      statusError: statusQuery?.isError ?? false,
      statusFetching: statusQuery?.isFetching ?? false,
      issues,
      canRetryDaemonUpdate: hostCanRetryUpdate(host),
    };
  });

  const systemVersion = systemVersionQuery.data;
  const sourceUpdateDue = useTimeReached(
    sourceUpdateBadgeDueAt(appUpdateStatusQuery.data),
  );
  const appUpdateAvailable =
    sourceUpdateDue ||
    resolveAppUpdateAvailable({
      appUpdate: appUpdateStatusQuery.data,
      isDesktop,
      systemVersion,
    });
  const desktopUpdateReady = desktopInfo?.updateDownloaded === true;
  const mobileApp = mobileAppInstall(
    getNativeShell()?.handshake ?? null,
    systemConfigQuery.data?.experiments.serverRoutes === true,
  );
  const actionableCount =
    machines.reduce(
      (count, machine) =>
        count +
        machine.issues.filter(isProviderCliUpdateIssue).length +
        (machine.canRetryDaemonUpdate ? 1 : 0),
      0,
    ) +
    (appUpdateAvailable ? 1 : 0) +
    (desktopUpdateReady ? 1 : 0) +
    (mobileApp?.updateNeeded === true ? 1 : 0) +
    (plugins?.items.filter((item) => item.kind === "update").length ?? 0) +
    pluginAttentionCount;

  const desktopLastCheckedAt =
    desktopInfo?.lastCheckedAt === null ||
    desktopInfo?.lastCheckedAt === undefined
      ? 0
      : Date.parse(desktopInfo.lastCheckedAt);
  const checkTimestamps = [
    isDesktop ? desktopLastCheckedAt : systemVersionQuery.dataUpdatedAt,
    ...providerStatusQueries.map((query) => query.dataUpdatedAt),
  ];
  const hasCompleteCheck =
    checkTimestamps.length > 0 &&
    checkTimestamps.every(
      (timestamp) => Number.isFinite(timestamp) && timestamp > 0,
    );
  const lastCheckedAt = hasCompleteCheck ? Math.min(...checkTimestamps) : null;

  return {
    isLoading: systemVersionQuery.isPending || hostsQuery.isPending,
    systemVersion,
    desktopInfo,
    appUpdateAvailable,
    desktopUpdateReady,
    mobileApp,
    machines,
    plugins,
    pluginsLoading:
      systemConfigQuery.isPending ||
      (pluginUpdatesEnabled && pluginListQuery.isPending),
    pluginAttentionCount,
    actionableCount,
    hasAttention: actionableCount > 0,
    lastCheckedAt,
  };
}
