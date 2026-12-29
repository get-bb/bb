import type { ComponentType, ReactNode } from "react";
import { z } from "zod";
import type { ExperimentKey, Host, PermissionMode } from "@bb/domain";
import type { SystemConfigResponse } from "@bb/server-contract";
import type { IconName } from "@bb/shared-ui/icon";
import { defineService, event, slot as plainSlot } from "@get-bb/plugin";
import { slot } from "@get-bb/plugin/bb-only";

const settingsChanges = [
  "config-changed",
  "plugins-changed",
  "provider-registrations-changed",
  "host-connected",
  "host-disconnected",
  "provider-cli-status-changed",
  "thread-deleted",
  "archived-changed",
  "parent-changed",
  "people-changed",
  "project-sources-changed",
  "server-move-changed",
] as const;
export type SettingsChange = (typeof settingsChanges)[number];
export const isSettingsChange = (change: string): change is SettingsChange =>
  settingsChanges.some((known) => known === change);

export const Settings = defineService("bb--settings", {
  changed: event(z.object({ changes: z.array(z.string()) }), {
    access: "everyone",
  }),
});

export type SettingsSectionData = {
  readonly label: string;
  readonly icon: IconName;
  readonly description?: string;
  readonly experiments?: readonly ExperimentKey[];
  readonly ownedByOwner?: "all" | "most";
  readonly layout?: "page" | "own-header" | "full-width";
  readonly search: {
    readonly keywords: readonly string[];
    readonly settings: readonly {
      readonly keywords: readonly string[];
      readonly title: string;
    }[];
  };
};

export type SettingsPageProps = {
  readonly Actions: ComponentType<{ readonly children: ReactNode }>;
};

export type SettingsDetailProps = SettingsPageProps & {
  readonly id: string;
  readonly onRemoved: () => void;
};

export type SettingsVisibilityProps = {
  readonly onHiddenChange: (titles: readonly string[]) => void;
};

export type SettingsPluginPageProps = {
  readonly page: "people" | "mobile";
  readonly pluginId?: string;
};

type ProjectOnMachine = {
  readonly projectId: string;
  readonly projectName: string;
  readonly hostId: string;
  readonly hostName: string;
};
export type ProjectFolderTask =
  | { readonly kind: "create" }
  | (ProjectOnMachine & {
      readonly kind: "set-up";
      readonly gitRemoteUrl: string | null;
    })
  | (ProjectOnMachine & {
      readonly kind: "update";
      readonly currentPath: string;
    })
  | (ProjectOnMachine & {
      readonly kind: "add-folder";
      readonly sourceId: string;
    })
  | (ProjectOnMachine & {
      readonly kind: "change-folder";
      readonly sourceId: string;
      readonly folderId: string;
      readonly currentPath: string;
    });

export type ProjectFolderDialogs = {
  readonly canCreate: boolean;
  readonly saving: boolean;
  readonly hostId: string | null;
  readonly open: (task: ProjectFolderTask) => void;
};

export type SettingsProjectFoldersProps = {
  readonly onReady: (dialogs: ProjectFolderDialogs) => void;
};

export type MachinePlatform = NonNullable<
  SystemConfigResponse["primaryHostPlatform"]
>;

export type MachineTools = {
  readonly localHostId: string | null;
  readonly localPlatform: MachinePlatform | null;
  readonly updateOf: (host: Host) => {
    readonly status: string | null;
    readonly canRetry: boolean;
  };
  readonly add: () => void;
  readonly reconnect: (hostId: string) => void;
  readonly setPermissionLimit: (
    hostId: string,
    maxPermissionMode: PermissionMode,
  ) => Promise<void>;
};

export type SettingsMachineToolsProps = {
  readonly onReady: (tools: MachineTools) => void;
};

export const SettingsView = defineService(
  "bb--settings/view",
  {
    section: slot<SettingsPageProps, SettingsSectionData>(),
    detail: plainSlot<SettingsDetailProps>(),
    searchVisibility: plainSlot<SettingsVisibilityProps>(),
    background: plainSlot(),
    pluginPage: plainSlot<SettingsPluginPageProps>(),
    projectFolders: plainSlot<SettingsProjectFoldersProps>(),
    machineTools: plainSlot<SettingsMachineToolsProps>(),
    machineAccess: plainSlot(),
  },
  { on: "app" },
);
