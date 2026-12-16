import type { MachineInfo } from "./locations.js";
import * as v from "valibot";
import { defineService, event, local, state } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
export const Hosts = defineService(
  "hosts",
  {
    list: state({
      output: v.array(
        v.object({
          id,
          name: v.string(),
          status: v.picklist(["connected", "disconnected"]),
        }),
      ),
    }),
    lifecycle: state({
      output: v.array(
        v.object({
          id,
          status: v.picklist(["connected", "disconnected"]),
          lifecycle: v.object({ phase: v.pipe(v.string(), v.nonEmpty()) }),
        }),
      ),
    }),
    changed: event(
      v.strictObject({
        hostId: id,
        type: v.picklist(["connected", "disconnected", "updated"]),
      }),
    ),
  },
  { version: "1.1.0" },
);

export const workerExited = event(v.strictObject({ hostId: id }));

export interface DirectoryListing {
  directory: string;
  parent: string | null;
  entries: { kind: "file" | "directory"; name: string; path: string }[];
  roots: string[];
}
export interface RecentRepo {
  path: string;
  name: string;
  lastActivityAt: string;
  originUrl: string | null;
  projectId: string | null;
}
export interface MachineLabels {
  name?: string;
  kindOverride?: MachineInfo["kindOverride"];
  notifyWhenOffline?: boolean | null;
}
export const HostWorkspace = defineService("hosts/workspace", {
  directory:
    local<
      (
        hostId: string,
        input?: { path?: string },
        signal?: AbortSignal,
      ) => Promise<DirectoryListing>
    >(),
  pathsExist:
    local<
      (
        hostId: string,
        paths: readonly string[],
        signal?: AbortSignal,
      ) => Promise<{ existence: Record<string, boolean> }>
    >(),
  cloneDefaultPath:
    local<
      (
        hostId: string,
        projectId: string,
        signal?: AbortSignal,
      ) => Promise<{ path: string }>
    >(),
  discoverRepos: local<
    (
      hostId: string,
      signal?: AbortSignal,
    ) => Promise<{
      repos: RecentRepo[];
      truncated: boolean;
      unreadableCount: number;
    }>
  >(),
});
export const HostPicker = defineService("hosts/picker", {
  pickFolder:
    local<
      (
        hostId: string,
        input: { clientHostId: string },
        signal?: AbortSignal,
      ) => Promise<{ path: string | null }>
    >(),
});
export const HostLabels = defineService("hosts/labels", {
  update:
    local<(hostId: string, input: MachineLabels) => Promise<MachineInfo>>(),
});
