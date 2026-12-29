// Types that the core contracts in @get-bb/plugin share with bb's own code.
import type { ComponentType } from "react";
import type {
  BbPluginApi,
  PluginBbSdk,
  PluginBrowserBbSdk,
  PluginDispatchInput,
  PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk";
import type { BoundCall, ChangeEvent, HostChange } from "../resources.js";
import type { Interaction } from "../interactions.js";
import type { InteractionProps } from "../slot-contracts.js";
import type { Plain } from "./preview-names.js";

export type {
  InternalDoNotUseSetupFailureDetail as SetupFailureDetail,
  InternalDoNotUseSetupFailureStage as SetupFailureStage,
  InternalDoNotUseSetupGuideSectionProps as SetupGuideSectionProps,
} from "../app-contract.js";
export type {
  ThreadActivityEntry,
  ThreadActivityPlan,
  ThreadActivityProps,
} from "../thread-activity.js";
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
export type {
  ClaimedMessage,
  DeliveryFailure,
  MessageDelivery,
  ChildThreadEnding,
  ChildThreadName,
  MessageQueue,
  NoticeRecipient,
  QueueChange,
  QueuedExecution,
  QueuedExecutionSources,
  QueuedMessageCounts,
  QueuedMessageDraft,
  QueuedMessageRef,
  QueueWake,
} from "../message-queue.js";
export type { Interaction, Interactions } from "../interactions.js";
export type {
  ProviderDeclaration,
  ProviderServerBridge,
  ProviderServerBridgeFactory,
  ProviderState,
  ProviderStates,
} from "../providers.js";
export type { AiServices } from "../system-services.js";
type WithoutEvents<T> = Omit<T, "onChange" | "onConfigChange">;
export type Threads = WithoutEvents<import("../threads.js").Threads>;
export type Projects = WithoutEvents<import("../resources.js").Projects>;
export type Environments = WithoutEvents<
  import("../resources.js").Environments
>;
export type Hosts = WithoutEvents<import("../resources.js").Hosts>;
export type System = WithoutEvents<import("../system.js").System>;
export type { Agents } from "../agents.js";
export type { Providers } from "../providers.js";
export type { Workspace } from "../workspace.js";
export type { Files } from "../files.js";
export type { Terminals } from "../terminals.js";
export type { Preferences } from "../preferences.js";
export type { Background } from "../background.js";
export type { AppThreads, Observable, ThreadSnapshot } from "../client.js";
export type { AppDialogs, AppSidebar } from "../sidebar.js";
export type { AppPreferences } from "../preferences.js";
export type { AppProviders } from "../providers.js";
export type { AppSystem } from "../system.js";
export type { AppTerminals } from "../terminals.js";
export type { WorkspaceSnapshot } from "../workspace.js";
export type {
  AppEnvironments,
  AppHosts,
  AppProjects,
  ResourceSnapshot,
} from "../resources.js";
export type { MoreOfSystem } from "./system.js";
export type {
  BrowserImport,
  BrowserImportOutcome,
  BrowserImportRecord,
  BrowserImportRecords,
  BrowserImportSource,
  CommandGroup,
  Commands,
  FooterItemChoice,
  LocalChoice,
  LocalOption,
  LocalSettings,
  LocalValue,
  OpenTarget,
  OpenTargetChoice,
  OpenTargets,
  PluginChoice,
} from "../local-settings.js";
export type { Snapshot } from "./snapshot.js";
export type { Composer, Navigation, ThreadRequests } from "../surface.js";
export type { DispatchContext } from "../decision-events.js";
export type { MentionSearch as MentionSearchContext } from "../mentions.js";
export type { HttpRouteOptions } from "./server-services.js";
export type {
  BbContext,
  DiffProps,
  FileLinkProps,
  FixedTabReference,
  LiveFileTarget,
  MarkdownProps,
  ThreadChatMessageReference,
  NavPanelProps,
  ProviderOptionDescriptor,
  SidebarThread,
  SidebarThreadsOptions,
  SidebarThreadsState,
  TabTargetReference,
  ThreadActionsContextMenuProps,
  ThreadChatMessageAction,
  ThreadChatProps,
  ThreadRowMetadataDataInput,
  ThreadRowMetadataLineProps,
  ThreadRowMetadataProps,
  ThreadRowMetadataRegistration,
} from "./plain-names.js";
export type {
  BrowserToolbarActionProps,
  CommandContext,
  ComposerActionContext,
  ComposerApi,
  ComposerCommandRegistration,
  ComposerCustomization,
  ComposerMenuItem,
  ComposerSubmitOptions,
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
  people: ChangeEvent<"people:changed">;
  connection: ChangeEvent<"realtime:connection">;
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
export type { People, PeopleInApp, Person, Place } from "../people.js";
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
}
export interface PluginUse {
  /** Count one meaningful use of this plugin. */
  record(): void;
}

type PluginApi = PluginBbSdk["plugins"];
type PluginCall<K extends keyof PluginApi> = BoundCall<
  PluginApi[K],
  "pluginId"
>;
type Catalog = PluginApi["catalog"];
type CatalogCall<K extends keyof Catalog> = BoundCall<Catalog[K], "entryId">;
type Markets = PluginApi["marketplaces"];
type MarketCall<K extends keyof Markets> = BoundCall<Markets[K], "name">;
type InstallJobs = PluginApi["installJobs"];
type InstallJobCall<K extends keyof InstallJobs> = BoundCall<
  InstallJobs[K],
  "jobId"
>;
type UpdateJobs = PluginApi["experimental_updateJobs"];
type V1PluginSettings = Awaited<ReturnType<PluginApi["getSettings"]>>;
/** The settings that a plugin declares, and their values. */
export type PluginSettings = Omit<V1PluginSettings, "schema"> & {
  schema: Record<string, PlainEach<V1PluginSettings["schema"][string]>>;
};
type PlainEach<T> = T extends unknown ? Plain<T> : never;
/** The plugins of this bb: install, update, set up and call them. */
export interface Plugins {
  list: PluginApi["list"];
  enable: PluginCall<"enable">;
  disable: PluginCall<"disable">;
  /** Load one plugin again, or all of them. */
  reload: PluginApi["reload"];
  remove: PluginCall<"remove">;
  getSettings(
    ...args: Parameters<PluginCall<"getSettings">>
  ): Promise<PluginSettings>;
  updateSettings(
    ...args: Parameters<PluginCall<"updateSettings">>
  ): Promise<PluginSettings>;
  /** Where a plugin was installed from. */
  getSource: PluginCall<"getSource">;
  /** The token for requests from outside, such as a webhook. */
  token: PluginCall<"token">;
  install: PluginApi["install"];
  /** Start an install and follow it with `installJobs`. */
  startInstall: PluginApi["startInstall"];
  readonly installJobs: {
    list: InstallJobs["list"];
    get: InstallJobCall<"get">;
    cancel: InstallJobCall<"cancel">;
  };
  checkUpdates: PluginApi["checkUpdates"];
  /** What the last check for updates found. */
  listUpdateResults: PluginApi["listUpdateResults"];
  applyUpdate: PluginCall<"applyUpdate">;
  /** Start an update and follow it with `updateJobs`. */
  startUpdate: PluginCall<"experimental_startUpdate">;
  readonly updateJobs: {
    list: UpdateJobs["list"];
    get: BoundCall<UpdateJobs["get"], "jobId">;
  };
  readonly catalog: {
    search(
      query: string,
      options?: { signal?: AbortSignal },
    ): ReturnType<Catalog["search"]>;
    status: Catalog["status"];
    /** What an install would add, to show before it happens. */
    installPlan: CatalogCall<"installPlan">;
    install: CatalogCall<"install">;
    startInstall: CatalogCall<"startInstall">;
  };
  readonly marketplaces: {
    list: Markets["list"];
    add: Markets["add"];
    refresh: Markets["refresh"];
    remove: MarketCall<"remove">;
    setEnabled: MarketCall<"setEnabled">;
  };
  listServices: PluginApi["listServices"];
  /** Say which plugin provides a service. Null lets bb choose. */
  chooseService: BoundCall<PluginApi["chooseService"], "service">;
  /** Call a service by name, for a tool that lists them. A plugin injects the contract instead. */
  callService: PluginApi["callService"];
  /** The calls that plugins publish, for a tool that lists them. */
  discoverRpc: PluginApi["experimental_discoverRpc"];
  /** Call another plugin by name. Use its contract when it has one. */
  callRpc<T>(
    pluginId: string,
    options: Omit<
      Parameters<PluginApi["callRpc"]>[0],
      "pluginId" | "outputSchema"
    > & { readonly outputSchema: { parse(value: unknown): T } },
  ): Promise<T>;
  getSafeMode: PluginApi["experimental_getSafeMode"];
  /** Start bb without plugins from elsewhere, or with them again. */
  setSafeMode: PluginApi["experimental_setSafeMode"];
  pruneCache: PluginApi["experimental_pruneCache"];
}
type SkillApi = PluginBbSdk["skills"];
type SkillCall<K extends keyof SkillApi> = BoundCall<SkillApi[K], "skillId">;
type RegistryApi = SkillApi["registry"];
type RegistryCall<F extends keyof RegistryApi, K extends string> = BoundCall<
  RegistryApi[F],
  K
>;
/** The skills of a project, and the ones that a person can install. */
export interface Skills {
  list: SkillApi["list"];
  listFiles: SkillCall<"listFiles">;
  getContent: SkillCall<"getContent">;
  update: SkillCall<"update">;
  remove: SkillCall<"remove">;
  readonly registry: {
    search: RegistryApi["search"];
    get: RegistryCall<"get", "registrySkillId">;
    /** Several at once. Leaves out the ones that are gone. */
    entries(
      registrySkillIds: readonly string[],
      options?: { signal?: AbortSignal },
    ): ReturnType<RegistryApi["entries"]>;
    detail: RegistryCall<"detail", "skillId">;
    repositoryStars: RegistryCall<"repositoryStars", "source">;
    install: RegistryCall<"install", "registrySkillId">;
  };
}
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
/** Says what to call a thread. */
export interface ThreadTitles {
  /**
   * A title for a thread, from what a person asked for in `input`. bb shortens it
   * and saves it. `later` has what followed, when a person wants a new title.
   */
  suggest(input: {
    readonly threadId: string;
    readonly input: PluginDispatchInput["blocks"];
    readonly later?: {
      readonly currentTitle: string | null;
      /** Oldest first, like the replies. */
      readonly followUps: readonly PluginDispatchInput["blocks"][];
      readonly agentReplies: readonly string[];
    };
  }): Promise<
    | { readonly ok: true; readonly title: string }
    | {
        readonly ok: false;
        readonly reason:
          | "no-text"
          | "too-short"
          | Extract<AiReply, { ok: false }>["reason"];
        /** Says what to do about it, for a person. */
        readonly message: string;
      }
  >;
}
/** Skills from elsewhere that a user can find and install. */
export interface SkillRegistry {
  search(input: {
    readonly query: string;
    readonly page: number;
    readonly perPage: number;
  }): ReturnType<RegistryApi["search"]>;
  get(input: {
    readonly registrySkillId: string;
  }): ReturnType<RegistryApi["get"]>;
  detail(input: {
    readonly source: string;
    readonly skillId: string;
  }): ReturnType<RegistryApi["detail"]>;
  repositoryStars(input: {
    readonly source: string;
  }): ReturnType<RegistryApi["repositoryStars"]>;
  /**
   * Put a skill in `directory`, an empty one that bb deletes afterwards, and say
   * which folder in it has SKILL.md. bb checks the files and installs them.
   */
  download(input: {
    readonly registrySkillId: string;
    readonly directory: string;
  }): Promise<{ readonly directory: string }>;
}
type ThemeApi = PluginBbSdk["theme"];
export interface Theme {
  get: ThemeApi["get"];
  catalog: ThemeApi["catalog"];
  resolve: BoundCall<ThemeApi["resolve"], "themeId">;
  set: ThemeApi["set"];
}
type SectionApi = PluginBbSdk["threadSections"];
/** The sections that a person made to group threads. */
export interface ThreadSections {
  list: SectionApi["list"];
  create: SectionApi["create"];
  update: BoundCall<SectionApi["update"], "id">;
  delete: BoundCall<SectionApi["delete"], "id">;
}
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
  /** The person who wrote it. Null when an agent or bb sent it. */
  readonly userId?: string | null;
  readonly input: PluginDispatchInput["blocks"];
  /** The machine that the thread runs on, or will run on when bb already knows it. */
  readonly hostId: string | null;
}
/** A thread asks its agent for a turn. */
export interface TurnRequested {
  readonly threadId: string;
  /** The first try, when this repeats a turn that failed. */
  readonly retryOf: string | null;
}
/** Someone edited a message, so bb is about to remove it and what followed. */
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
type AccessApi = PluginBbSdk["experimental_access"];
/** Who may reach this bb: sign-in, paired devices and their credentials. */
export interface Access extends Omit<AccessApi, "revokeCredential"> {
  revokeCredential: BoundCall<AccessApi["revokeCredential"], "id">;
}
/** People, roles and invites. */
export type Sharing = PluginBbSdk["experimental_people"];
export interface SharingOnServer extends Sharing {
  /** Whom bb connect may let in besides the owner. */
  tunnelAccounts: BbPluginApi["server"]["experimental_tunnelAccounts"];
}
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
