import type { ComponentType, ReactNode } from "react";
import type { ExperimentKey, Host, PermissionMode } from "@bb/domain";
import type { HostPlatform } from "@bb/host-daemon-contract";
import type { IconName } from "@bb/shared-ui/icon";
import type { ProjectPathDialogTarget } from "@/components/dialogs/ProjectPathDialog";
import type { ProjectMachineSetupDialogTarget } from "@/components/dialogs/ProjectMachineSetupDialog";

export interface SettingsSectionData {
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
}

export interface SettingsPageProps {
  readonly Actions: ComponentType<{ readonly children: ReactNode }>;
}

export interface SettingsDetailProps extends SettingsPageProps {
  readonly id: string;
  readonly onRemoved: () => void;
}

export type ProjectFolderTask =
  | Exclude<ProjectPathDialogTarget, { kind: "add-source" }>
  | (ProjectMachineSetupDialogTarget & { readonly kind: "set-up" });

export interface SettingsProjectFoldersProps {
  readonly onReady: (dialogs: {
    readonly canCreate: boolean;
    readonly saving: boolean;
    readonly hostId: string | null;
    readonly open: (task: ProjectFolderTask) => void;
  }) => void;
}

export interface SettingsMachineToolsProps {
  readonly onReady: (tools: {
    readonly localHostId: string | null;
    readonly localPlatform: HostPlatform | null;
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
  }) => void;
}

export interface SettingsVisibilityProps {
  readonly onHiddenChange: (titles: readonly string[]) => void;
}

export interface SettingsPluginPageProps {
  readonly page: "people" | "mobile";
  readonly pluginId?: string;
}

export const SETTINGS_PLUGIN_ID = "bb--settings";

export const SETTINGS_SLOTS = {
  section: "bb--settings:view_section",
  detail: "bb--settings:view_detail",
  searchVisibility: "bb--settings:view_searchVisibility",
  background: "bb--settings:view_background",
  pluginPage: "bb--settings:view_pluginPage",
  projectFolders: "bb--settings:view_projectFolders",
  machineTools: "bb--settings:view_machineTools",
  machineAccess: "bb--settings:view_machineAccess",
} as const;
