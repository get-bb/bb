import { useMemo } from "react";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import type { Host } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import { useHostListRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { keepNewerByUpdatedAt } from "@/hooks/cache-owners/cache-effect-utils";
import { resolveMachineHostId } from "@/lib/machine-host-ids";
import { hostCloneDefaultPathQueryKey, hostsQueryKey } from "./query-keys";
import type { QueryOptions } from "./query-helpers";

export function useHosts(
  options?: QueryOptions & { includeCreating?: boolean },
) {
  const enabled = options?.enabled ?? true;
  const includeCreating = options?.includeCreating ?? false;
  useHostListRealtimeSubscription({ enabled });

  return useQuery({
    ...hostsQueryOptions(includeCreating),
    enabled,
    staleTime: 60_000,
  });
}

export function hostsQueryOptions(includeCreating: boolean) {
  return queryOptions<Host[]>({
    queryKey: hostsQueryKey(includeCreating),
    queryFn: async ({ client, queryKey, signal }) => {
      const hosts = await sdk.hosts.list({ signal, includeCreating });
      const cached = new Map(
        client.getQueryData<Host[]>(queryKey)?.map((host) => [host.id, host]),
      );
      return hosts.map((host) =>
        keepNewerByUpdatedAt(cached.get(host.id), host),
      );
    },
  });
}

export type HostScope = "persistent" | "all";

export function selectHosts(
  hosts: readonly Host[] | undefined,
  scope: HostScope,
): Host[] {
  const everyHost = hosts ? [...hosts] : [];
  return scope === "all"
    ? everyHost
    : everyHost.filter((host) => host.type !== "ephemeral");
}

export function selectPrimaryHost(
  hosts: readonly Host[] | undefined,
  primaryHostId: string | null,
): Host | null {
  const availableHosts = selectHosts(hosts, "persistent");
  if (availableHosts.length === 0) return null;
  if (primaryHostId !== null) {
    return availableHosts.find((host) => host.id === primaryHostId) ?? null;
  }
  return (
    availableHosts.find((host) => host.status === "connected") ??
    availableHosts[0] ??
    null
  );
}

export function usePrimaryHost(options?: QueryOptions): Host | null {
  const { data: hosts } = useHosts(options);
  const primaryHostId = useSystemConfig(options).data?.primaryHostId ?? null;
  return useMemo(
    () => selectPrimaryHost(hosts, primaryHostId),
    [hosts, primaryHostId],
  );
}

export function useMachineHostId(machine: string): string | null {
  const { data: hosts } = useHosts();
  return useMemo(
    () => (hosts === undefined ? null : resolveMachineHostId(hosts, machine)),
    [hosts, machine],
  );
}

export function useHostCloneDefaultPath(
  hostId: string | null,
  projectId: string | null,
  options?: QueryOptions,
) {
  const enabled = options?.enabled ?? true;
  return useQuery<string>({
    queryKey: hostCloneDefaultPathQueryKey(hostId, projectId),
    queryFn:
      enabled && hostId !== null && projectId !== null
        ? async ({ signal }) =>
            (await sdk.hosts.cloneDefaultPath({ hostId, projectId, signal }))
              .path
        : skipToken,
    staleTime: 60_000,
  });
}
