import type { PluginInstallJob, PluginUpdateJob } from "@bb/server-contract";
import { usePluginInstallJobs } from "@/hooks/queries/plugin-install-job-queries";
import { usePluginUpdateJobs } from "@/hooks/queries/plugin-update-job-queries";
import { defineSplit } from "@/lib/define-split";

const PluginInstallJobsHost = defineSplit<{
  jobs: readonly PluginInstallJob[];
}>({
  id: "plugin-install-jobs-host",
  load: () =>
    import("./PluginInstallJobsHost").then(
      (module) => module.PluginInstallJobsHost,
    ),
  loading: () => null,
  tier: "preload",
  mountWhen: ({ jobs }) => jobs.length > 0,
  keepMounted: true,
});

const PluginUpdateJobsHost = defineSplit<{
  jobs: readonly PluginUpdateJob[];
}>({
  id: "plugin-update-jobs-host",
  load: () =>
    import("./PluginUpdateJobsHost").then(
      (module) => module.PluginUpdateJobsHost,
    ),
  loading: () => null,
  tier: "preload",
  mountWhen: ({ jobs }) => jobs.length > 0,
  keepMounted: true,
});

const NO_INSTALL_JOBS: readonly PluginInstallJob[] = [];
const NO_UPDATE_JOBS: readonly PluginUpdateJob[] = [];

export function PluginJobsHost() {
  const installJobs = usePluginInstallJobs().data ?? NO_INSTALL_JOBS;
  const updateJobs = usePluginUpdateJobs().data ?? NO_UPDATE_JOBS;
  return (
    <>
      <PluginInstallJobsHost jobs={installJobs} />
      <PluginUpdateJobsHost jobs={updateJobs} />
    </>
  );
}
