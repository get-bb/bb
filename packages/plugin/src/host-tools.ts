import { defineService, local } from "./contract.js";

type Action = "install" | "update";
export interface ToolRequest {
  provider: string;
  actionKind: Action;
}
export type ToolEvent = { provider: string } & (
  | { type: "started"; command: string }
  | { type: "output"; stream: "stdout" | "stderr"; text: string }
  | {
      type: "completed";
      exitCode: number | null;
      signal: string | null;
      success: boolean;
    }
  | { type: "error"; message: string }
);
export type ToolJob = ToolRequest & {
  id: string;
  hostId: string;
  startedAt: number;
} & (
    | { state: "running" }
    | { state: "completed"; finishedAt: number; events: ToolEvent[] }
    | { state: "failed"; finishedAt: number; error: string }
  );
export interface ToolInfo {
  displayName: string;
  executableName: string;
  executablePath: string | null;
  installed: boolean;
  installSource: "notInstalled" | "npmGlobal" | "external";
  currentVersion: string | null;
  latestVersion: string | null;
  minimumSupportedVersion: string | null;
  npmPackageName: string | null;
  npmGlobalPackageVersion: string | null;
  installAction: {
    kind: Action;
    label: "Install" | "Update";
    command: string;
  } | null;
  needsUpdate: boolean;
  versionUnsupported: boolean;
}
export const ProviderTools = defineService("hosts/tools", {
  status:
    local<
      (
        hostId: string,
        input?: { refresh?: boolean },
        signal?: AbortSignal,
      ) => Promise<Record<string, ToolInfo>>
    >(),
});
export const ToolJobs = defineService("hosts/jobs", {
  list: local<(hostId: string, signal?: AbortSignal) => Promise<ToolJob[]>>(),
  get: local<
    (hostId: string, jobId: string, signal?: AbortSignal) => Promise<ToolJob>
  >(),
  wait: local<
    (
      hostId: string,
      jobId: string,
      input?: { onJob?: (job: ToolJob) => void },
      signal?: AbortSignal,
    ) => Promise<ToolJob>
  >(),
});
export const ToolInstaller = defineService("hosts/installer", {
  start:
    local<
      (
        hostId: string,
        input: ToolRequest,
        signal?: AbortSignal,
      ) => Promise<ToolJob>
    >(),
  install:
    local<
      (
        hostId: string,
        input: ToolRequest,
        signal?: AbortSignal,
      ) => Promise<ToolEvent[]>
    >(),
});
