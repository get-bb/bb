import { useEffect, useRef } from "react";
import {
  queryOptions,
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useSdk } from "@get-bb/plugin-sdk/app";
import type { PluginInstallJob } from "@bb/server-contract";
import { toast } from "sonner";
import {
  catalogEntryListings,
  invalidatePluginCatalogSearch,
  invalidatePluginList,
  pluginInstallJobsQueryKey,
  type PluginCatalogSearchEntry,
} from "./data";

export type ActivePluginInstallJob = Extract<
  PluginInstallJob,
  { state: "queued" | "running" | "cancelling" }
>;
export function isActivePluginInstallJob(
  job: PluginInstallJob,
): job is ActivePluginInstallJob {
  return (
    job.state === "queued" ||
    job.state === "running" ||
    job.state === "cancelling"
  );
}
function useJobOptions() {
  const { plugins } = useSdk();
  return queryOptions({
    queryKey: pluginInstallJobsQueryKey(),
    queryFn: ({ signal }) => plugins.installJobs.list({ signal }),
    staleTime: 500,
  });
}
export function useInstallJobMonitor() {
  const client = useQueryClient(),
    sdk = useSdk();
  useEffect(() => {
    const refresh = () =>
      void client.invalidateQueries({ queryKey: ["marketplace"] });
    const stopChanges = sdk.subscribe({
      event: "system:changed",
      callback: ({ changes }) => {
        if (changes.includes("plugins-changed")) refresh();
        else if (changes.includes("plugin-install-jobs-changed"))
          void client.invalidateQueries({
            queryKey: pluginInstallJobsQueryKey(),
          });
      },
    });
    const stopConnection = sdk.subscribe({
      event: "realtime:connection",
      callback: (event) => {
        if (event.reconnected) refresh();
      },
    });
    return () => {
      stopChanges();
      stopConnection();
    };
  }, [sdk, client]);
  const { data } = useQuery({
    ...useJobOptions(),
    refetchInterval: (q) =>
      q.state.data?.some(isActivePluginInstallJob) ? 1000 : false,
  });
  const previous = useRef<PluginInstallJob[]>([]);
  useEffect(() => {
    if (!data) return;
    for (const job of data) {
      if (
        isActivePluginInstallJob(job) ||
        !previous.current.some(
          (p) => p.id === job.id && isActivePluginInstallJob(p),
        )
      )
        continue;
      const id = "plugin-install:" + job.id;
      if (job.state === "succeeded") {
        void invalidatePluginCatalogSearch({ queryClient: client });
        void invalidatePluginList({ queryClient: client });
        if (job.plugin.sourceNotice)
          toast.warning(job.displayName + " installed", {
            id,
            description: job.plugin.sourceNotice,
          });
        else
          toast.success("Plugin installed", {
            id,
            description: job.displayName,
          });
      } else if (job.state === "failed")
        toast.error("Plugin installation failed", {
          id,
          description: job.displayName + " — " + job.error,
        });
      else
        toast.message("Plugin install cancelled", {
          id,
          description: job.displayName,
        });
    }
    previous.current = data;
  }, [client, data]);
}
export function applyPluginInstallJob({
  queryClient,
  job,
}: {
  queryClient: QueryClient;
  job: PluginInstallJob;
}) {
  const key = pluginInstallJobsQueryKey();
  void queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<PluginInstallJob[]>(key, (current) => [
    ...(current ?? []).filter((j) => j.id !== job.id),
    job,
  ]);
}
export function useCancelPluginInstallJob() {
  const { plugins } = useSdk(),
    queryClient = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) => plugins.installJobs.cancel({ jobId }),
    onSuccess: (job) => applyPluginInstallJob({ queryClient, job }),
    onError: (e) =>
      toast.error("Could not cancel install", { description: e.message }),
  });
}
export function usePluginInstallJob(jobId: string | null) {
  return (
    useQuery({
      ...useJobOptions(),
      enabled: jobId !== null,
      select: (jobs) => jobs.find((j) => j.id === jobId),
    }).data ?? null
  );
}
export function useCatalogEntryInstallJob(
  entry: Pick<PluginCatalogSearchEntry, "listings" | "marketplace" | "entryId">,
) {
  return (
    useQuery({
      ...useJobOptions(),
      select: (jobs) =>
        jobs
          .filter(isActivePluginInstallJob)
          .find(
            ({ target }) =>
              target.kind === "catalog" &&
              catalogEntryListings(entry).some(
                (l) =>
                  l.marketplace === target.marketplace &&
                  l.entryId === target.entryId,
              ),
          ),
    }).data ?? null
  );
}
