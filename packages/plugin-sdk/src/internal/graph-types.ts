// Types that the core contracts in @get-bb/plugin share with bb's own code.
import type { ComponentType } from "react";
import type {
  BbPluginApi,
  PluginBbSdk,
  PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk";
import type { ChangeEvent, HostChange } from "../resources.js";
import type { Interaction } from "../interactions.js";
import type { InteractionProps } from "../slot-contracts.js";

export type { DecisionEvents } from "../decision-events.js";
export type { Http, Server } from "./server-services.js";
export type { Mentions } from "../mentions.js";
export type { Interactions } from "../interactions.js";
export type { Sidebar, Dialogs, AppSidebar, AppDialogs } from "../sidebar.js";
export type {
  AiServices as AiServiceDirectory,
  MachineEnvironment,
  Platform,
  SystemSettings,
} from "../next-system.js";
export type { Composer, Navigation } from "../surface.js";
export type {
  CommandContext,
  ComposerCommandRegistration,
  ComposerCustomization,
  MessageActionRegistration,
  SidebarFooterAction,
  SidebarFooterController,
  SlotRegistrations,
  ThreadActionRegistration,
} from "../slot-contracts.js";

export interface ChangeEvents {
  thread: ChangeEvent<"thread:changed">;
  environment: ChangeEvent<"environment:changed">;
  project: ChangeEvent<"project:changed">;
  host: HostChange;
  system: ChangeEvent<"system:changed">;
  config: ChangeEvent<"system:config-changed">;
}

export interface AppInteractions {
  /** Draw the questions a server entry asks with this contract. */
  render<D extends Interaction>(
    contract: D,
    registration: {
      component: ComponentType<InteractionProps<NoInfer<D>>>;
      /** Shown when the stored question no longer matches the contract. */
      invalid?: ComponentType<Pick<PluginPendingInteractionProps, "cancel">>;
    },
  ): void;
}

export interface EnvironmentProviders {
  register: BbPluginApi["experimental_environments"]["register"];
  /** Ask every waiting thread to try its environment again. */
  recheck: BbPluginApi["experimental_environments"]["recheck"];
}
export type MachineProviders = BbPluginApi["experimental_machines"];
export type ServerAccess = BbPluginApi["experimental_serverAccess"];

/** Host-local network plumbing that bb owns. */
export interface HostConnections {
  ensureSharedPortTunnel: BbPluginApi["hosts"]["ensureSharedPortTunnel"];
  declareSharedPorts: BbPluginApi["hosts"]["declareSharedPorts"];
  /** The header that marks requests arriving through bb's own tunnel. */
  tunnelMarker(): BbPluginApi["server"]["experimental_tunnelMarker"];
}

export interface Lifecycle {
  /** Run once, right after a user installs this plugin. Register it during `apply`. */
  onInstall: BbPluginApi["onInstall"];
  /** Whether a bb experiment is on. bb applies the plugin again when a value it read changes. */
  experiment: BbPluginApi["experimental_experiment"];
  /** Count one meaningful use of a first-party plugin. */
  recordUse(): void;
}

export type Plugins = PluginBbSdk["plugins"];
export type Skills = PluginBbSdk["skills"];
export type Theme = PluginBbSdk["theme"];
export type ThreadSections = PluginBbSdk["threadSections"];
export type Status = PluginBbSdk["status"];
export type PromptHistory = PluginBbSdk["experimental_promptHistory"];
export type DesktopBrowsers = PluginBbSdk["experimental_desktopBrowsers"];
export type Access = PluginBbSdk["experimental_access"];
export type ServerMove = PluginBbSdk["experimental_server"];
/** The register half: model providers offer transcription, titles and commit messages here. */
export type AiServiceRegistration = BbPluginApi["experimental_aiServices"];
