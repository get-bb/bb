// Types that the core contracts in @get-bb/plugin share with bb's own code.
import type { ComponentType } from "react";
import type {
  BbPluginApi,
  PluginBbSdk,
  PluginBrowserBbSdk,
  PluginDispatchInput,
  PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk";
import type { ChangeEvent, HostChange } from "../resources.js";
import type { Interaction } from "../interactions.js";
import type { InteractionProps } from "../slot-contracts.js";

export type {
  InternalDoNotUseSetupFailureDetail as SetupFailureDetail,
  InternalDoNotUseSetupFailureStage as SetupFailureStage,
  InternalDoNotUseSetupGuideSectionProps as SetupGuideSectionProps,
} from "../app-contract.js";
export type { DecisionEvents } from "../decision-events.js";
export type {
  EnvironmentsInApp,
  FilesInApp,
  HostsInApp,
  PreferencesInApp,
  ProjectsInApp,
  ProvidersInApp,
  SystemInApp,
  TerminalsInApp,
  ThreadsInApp,
  WorkspaceInApp,
} from "./app-calls.js";
export type { Http, Server } from "./server-services.js";
export type { Mentions } from "../mentions.js";
export type {
  TerminalEnd,
  TerminalKeeper,
  TerminalPlace,
  TerminalRecord,
  TerminalScope,
  TerminalShells,
  TerminalSize,
  TerminalStarted,
} from "../terminals.js";
export type { Interaction, Interactions } from "../interactions.js";
export type { ProviderDeclaration } from "../providers.js";
export type { AiServices } from "../next-system.js";
export type { MoreOfSystem } from "./system.js";
export type { Composer, Navigation, ThreadRequests } from "../surface.js";
export type {
  BrowserToolbarActionProps,
  CommandContext,
  ComposerActionContext,
  ComposerApi,
  ComposerCommandRegistration,
  ComposerCustomization,
  ComposerMenuItem,
  DiffRendererProps,
  FileOpenerProps,
  FileOpenerSource,
  InteractionProps,
  MessageActionItemInput,
  MessageActionRegistration,
  MessageActionSelectionInput,
  NewThreadPanelActionContext,
  SidebarFooterAction,
  SidebarFooterActionContext,
  SidebarFooterController,
  SidebarNavigationProps,
  SlotRegistrations,
  ThreadActionBulkItemInput,
  ThreadActionDataInput,
  ThreadActionItemInput,
  ThreadActionRegistration,
  ThreadListProps,
  ThreadTabActionContext,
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

type FolderPicker = PluginBbSdk["hosts"]["pickFolder"];
export interface MoreOfHosts {
  /** Open the machine's own folder dialog, for the machine that the person sits at. */
  pickFolder(
    hostId: string,
    options: Omit<Parameters<FolderPicker>[0], "hostId">,
  ): ReturnType<FolderPicker>;
  /** Open a tunnel to a machine, to reach the ports that it shares. */
  ensureSharedPortTunnel: BbPluginApi["hosts"]["ensureSharedPortTunnel"];
  /** Say which ports of a machine this plugin shares. Replaces the last list. */
  declareSharedPorts: BbPluginApi["hosts"]["declareSharedPorts"];
}
export interface MoreOfServer {
  /** The header that bb's own tunnel puts on a request. */
  readonly tunnelMarker: BbPluginApi["server"]["experimental_tunnelMarker"];
}
export interface MoreOfProjects {
  /** What the sidebar shows first: projects, sections and threads. */
  sidebarBootstrap: PluginBbSdk["projects"]["sidebarBootstrap"];
}
export interface MoreOfThreads {
  /** The next page of the threads in the sidebar. */
  sidebarPage: PluginBbSdk["threads"]["sidebarPage"];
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
type SkillEntry = Awaited<ReturnType<Skills["list"]>>["skills"][number];
/** Decides which skills bb gives to an agent. */
export interface AgentSkills {
  /**
   * Answer with the IDs of the skills this agent gets. bb asks before a turn, for
   * the skills a user can type, and for lists of skills. `candidates` has every
   * skill bb found; when several have the same name, the one that is closest to
   * the project comes first. An agent gets one skill of a name.
   */
  choose(input: {
    /** Null for a new thread, or a list that is not about one. */
    readonly threadId: string | null;
    readonly projectId: string | null;
    readonly providerId: string | null;
    readonly candidates: readonly {
      /** Stands for this skill in this call only. */
      readonly id: string;
      readonly name: string;
      readonly description: string;
      readonly scope: SkillEntry["scope"];
      readonly pluginId: string | null;
    }[];
  }): Promise<readonly string[]>;
}
type Registry = Skills["registry"];
/** Skills from elsewhere that a user can find and install. */
export interface SkillRegistry {
  search(input: {
    readonly query: string;
    readonly page: number;
    readonly perPage: number;
  }): ReturnType<Registry["search"]>;
  get(input: { readonly registrySkillId: string }): ReturnType<Registry["get"]>;
  detail(input: {
    readonly source: string;
    readonly skillId: string;
  }): ReturnType<Registry["detail"]>;
  repositoryStars(input: {
    readonly source: string;
  }): ReturnType<Registry["repositoryStars"]>;
  /**
   * Put a skill in `directory`, an empty one that bb deletes afterwards, and say
   * which folder in it has SKILL.md. bb checks the files and installs them.
   */
  download(input: {
    readonly registrySkillId: string;
    readonly directory: string;
  }): Promise<{ readonly directory: string }>;
}
export type Theme = PluginBbSdk["theme"];
export type ThreadSections = PluginBbSdk["threadSections"];
/** A message that bb is saving to a thread. */
export interface MessageSent {
  readonly threadId: string;
  readonly projectId: string;
  readonly parentThreadId: string | null;
  /** The place of the message in the thread's history. A later message has a higher number. */
  readonly sequence: number;
  /** Whether this message starts the thread. */
  readonly opening: boolean;
  readonly initiator: "user" | "agent" | "system";
  readonly input: PluginDispatchInput["blocks"];
  /** The machine that the thread runs on, or will run on when bb already knows it. */
  readonly hostId: string | null;
}
/** Someone edited a message, so bb is removing it and what followed. */
export interface ThreadRewound {
  readonly threadId: string;
  /** The first and the last place in the thread's history that go. */
  readonly from: number;
  readonly to: number;
}
type Recalled = Awaited<ReturnType<PluginBbSdk["threads"]["promptHistory"]>>;
/** The messages that a person sent, to send again. */
export interface PromptHistory {
  /** Every project and thread, newest first, one page at a time. */
  list: PluginBbSdk["experimental_promptHistory"]["list"];
  /** What the threads of a project started with, newest first. At most 50. */
  ofProject(
    projectId: string,
    options?: { readonly limit?: number },
  ): Promise<Recalled>;
  /** What was sent to a thread after its start, newest first, with the messages that still wait. At most 50. */
  ofThread(
    threadId: string,
    options?: { readonly limit?: number },
  ): Promise<Recalled>;
}
export type DesktopBrowsers = PluginBbSdk["experimental_desktopBrowsers"];
export type Access = PluginBbSdk["experimental_access"];
export type ServerMove = PluginBbSdk["experimental_server"] & {
  /** Delete the old server's data on a machine that the server moved away from. */
  deleteOldCopy(
    hostId: string,
  ): ReturnType<PluginBbSdk["hosts"]["experimental_deleteOldServerCopy"]>;
};
export type AiTextTask = "thread-title" | "commit-message";
export type AiReply =
  | {
      readonly ok: true;
      readonly text: string;
      readonly service: {
        readonly pluginId: string;
        readonly serviceId: string;
        readonly displayName: string;
      };
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "off"
        | "unavailable"
        | "timeout"
        | "failed"
        | "cancelled";
      /** Says what to do about it, for a person. */
      readonly message: string;
      readonly durationMs: number;
    };
export interface AiServiceCalls {
  /** Offer an AI service. bb removes it when the plugin stops. */
  register: BbPluginApi["experimental_aiServices"]["register"];
  /** Whether a service is ready for a task right now. */
  available(task: AiTextTask | "voice"): boolean;
  /** Ask the service that the user picked for a task for one line of text. */
  complete(
    input: {
      readonly task: AiTextTask;
      readonly prompt: string;
      /** Names the work in the log, such as "Thread title generation". */
      readonly label?: string;
      /** More fields for the log. */
      readonly log?: Readonly<Record<string, string>>;
    },
    options?: { readonly signal?: AbortSignal },
  ): Promise<AiReply>;
}

/** The SDK as a plugin sees it. */
export type Sdk = PluginBbSdk;
export type AppSdk = PluginBrowserBbSdk;
