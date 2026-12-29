import { useMemo } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { Host, MachineKind } from "@bb/domain";
import type { SystemMachineProvider } from "@bb/server-contract";
import { Hosts, Projects, ServerMove, Threads } from "@get-bb/plugin";
import { useObserve, useService } from "@get-bb/plugin/app";
import { Sharing } from "@get-bb/plugin/bb-only";
import type { MachinePlatform, MachineTools } from "../contract";
import type { SystemConfig } from "./config-edits";
import { useMembership } from "./membership";
import { readAgainOn } from "./queries";

const MACHINES_KEY = ["machines"];
const SERVER_MOVE_KEY = ["server-move"];
const HOUR_MS = 60 * 60_000;
const NO_PROVIDERS: readonly SystemMachineProvider[] = [];
const THREAD_PREVIEW_LIMIT = 5;

export function useMachineList({ includeCreating = false } = {}) {
  const hosts = useService(Hosts);
  const known = useObserve(hosts.observe()).data;
  return useQuery<readonly Host[]>({
    queryKey: [...MACHINES_KEY, includeCreating],
    queryFn: ({ signal }) => hosts.list({ includeCreating, signal }),
    staleTime: 60_000,
    placeholderData: known ?? undefined,
    meta: readAgainOn("host-connected", "host-disconnected"),
  });
}

export function useMachineProviders() {
  const hosts = useService(Hosts);
  const { data, isError } = useQuery({
    queryKey: ["machine-providers"],
    queryFn: () => hosts.listProviders(),
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: HOUR_MS,
    meta: readAgainOn("plugins-changed"),
  });
  return isError ? NO_PROVIDERS : data;
}

export function useManagedMachineIds(hosts: readonly Host[] | undefined): {
  readonly known: boolean;
  readonly ids: ReadonlySet<string> | null;
} {
  const isMember = useMembership();
  const sharing = useService(Sharing);
  const { data } = useQuery({
    queryKey: ["managed-machines", (hosts ?? []).map(({ id }) => id)],
    queryFn: async ({ signal }) =>
      (await sharing.shared({ signal })).machines
        .filter(({ mayChange }) => mayChange)
        .map(({ id }) => id),
    enabled: isMember === true && hosts !== undefined,
    meta: readAgainOn("people-changed"),
  });
  return useMemo(
    () => ({
      known: isMember !== null,
      ids: isMember === true ? new Set(data) : null,
    }),
    [data, isMember],
  );
}

export function useServerMoveStatus() {
  const serverMove = useService(ServerMove);
  return useQuery({
    queryKey: SERVER_MOVE_KEY,
    queryFn: ({ signal }) => serverMove.moveStatus({ signal }),
    staleTime: 30_000,
    meta: readAgainOn("server-move-changed"),
  }).data;
}

export function useProviderCliStatus(host: Host | null) {
  const hosts = useService(Hosts);
  const enabled =
    host !== null && host.type !== "ephemeral" && host.status === "connected";
  const hostId = host?.id ?? "";
  const { data, isPending, isError } = useQuery({
    queryKey: ["provider-cli", hostId],
    queryFn: ({ signal }) => hosts.providerCli.status(hostId, { signal }),
    enabled,
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    meta: readAgainOn("provider-cli-status-changed"),
  });
  return {
    status: enabled ? data : undefined,
    checking: enabled && isPending,
    failed: enabled && isError,
  };
}

export function useMachineThreads(hostId: string) {
  const threads = useService(Threads);
  return useQuery({
    queryKey: ["machine-threads", hostId],
    queryFn: async ({ signal }) => {
      const [shown, { total }] = await Promise.all([
        threads.list({
          archived: false,
          hostId,
          limit: THREAD_PREVIEW_LIMIT,
          signal,
        }),
        threads.count({ hostId, signal }),
      ]);
      return { threads: shown, total };
    },
    staleTime: 10_000,
    meta: readAgainOn("archived-changed", "thread-deleted"),
  }).data;
}

export function useAllProjects() {
  return useObserve(useService(Projects).observe()).data ?? undefined;
}

function readMachinesAgain(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: MACHINES_KEY });
}

function showSavedMachine(client: QueryClient, saved: Host): void {
  client.setQueriesData<readonly Host[]>({ queryKey: MACHINES_KEY }, (hosts) =>
    hosts?.map((host) => (host.id === saved.id ? saved : host)),
  );
  readMachinesAgain(client);
}

export interface MachineChange {
  hostId: string;
  name?: string;
  kindOverride?: MachineKind | null;
  notifyWhenOffline?: boolean | null;
}

export function useUpdateMachine() {
  const hosts = useService(Hosts);
  const client = useQueryClient();
  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: ({ hostId, ...change }: MachineChange) =>
      hosts.update(hostId, change),
    onSuccess: (saved) => showSavedMachine(client, saved),
  });
}

export function useRemoveMachine() {
  const hosts = useService(Hosts);
  const client = useQueryClient();
  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: async ({
      hostId,
      force,
    }: {
      hostId: string;
      force: boolean;
    }) => {
      await hosts.delete(hostId, { force });
    },
    onSuccess: () => readMachinesAgain(client),
  });
}

export function useSetPermissionLimit(tools: MachineTools | null) {
  const client = useQueryClient();
  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: async ({
      hostId,
      maxPermissionMode,
    }: Pick<Host, "maxPermissionMode"> & { hostId: string }) => {
      await tools?.setPermissionLimit(hostId, maxPermissionMode);
    },
    onSuccess: () => readMachinesAgain(client),
  });
}

export function useRetryMachineUpdate() {
  const hosts = useService(Hosts);
  return useMutation({
    mutationFn: (hostId: string) => hosts.retryUpdate(hostId),
  });
}

function useLifecycleChange<Result>(change: (id: string) => Promise<Result>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => readMachinesAgain(client),
  });
}

export function useMachineLifecycle() {
  const hosts = useService(Hosts);
  return {
    suspend: useLifecycleChange((id) => hosts.suspend(id)),
    resume: useLifecycleChange((id) => hosts.resume(id)),
    retryCleanup: useLifecycleChange((id) => hosts.retryCleanup(id)),
  };
}

export function useDeleteOldServerCopy() {
  const serverMove = useService(ServerMove);
  const client = useQueryClient();
  return useMutation({
    meta: { showErrorToast: false },
    mutationFn: (hostId: string) => serverMove.deleteOldCopy(hostId),
    onSuccess: () =>
      void client.invalidateQueries({ queryKey: SERVER_MOVE_KEY }),
  });
}

const PLATFORM_LABELS: Record<MachinePlatform, string | null> = {
  darwin: "macOS",
  linux: "Linux",
  wsl: "WSL",
  win32: "Windows",
  unknown: null,
};

export function platformLabelOf(
  host: Host,
  tools: MachineTools | null,
  config: SystemConfig | null,
): string | null {
  if (host.id === tools?.localHostId && tools.localPlatform !== null)
    return PLATFORM_LABELS[tools.localPlatform];
  if (host.id === config?.primaryHostId && config.primaryHostPlatform !== null)
    return PLATFORM_LABELS[config.primaryHostPlatform];
  return null;
}
