import type * as Core from "@get-bb/plugin-sdk/internal/graph-types";
import {
  slot as plainSlot,
  type DataSlot,
  type NativeEvent,
  type NativeSlot,
  type Service,
} from "./contract.js";
import { core, declare, type CoreService } from "./core.js";

// Services that work today but whose shape may still change in a minor release.

export type { DataSlot, DataSlotClient } from "./contract.js";
/**
 * Put `requiredProviderRouteSchema` data under this key in a thread's metadata,
 * and bb runs the thread only while your plugin supplies that provider route.
 */
export {
  experimental_REQUIRED_PROVIDER_ROUTE_METADATA_KEY as REQUIRED_PROVIDER_ROUTE_METADATA_KEY,
  experimental_requiredProviderRouteSchema as requiredProviderRouteSchema,
} from "@get-bb/plugin-sdk";
/**
 * A slot whose entries carry data, such as a label and an icon. Read them with
 * `useSlotEntries`, and draw one with `Outlet` and `only`, both from
 * `@get-bb/plugin/experimental-ui`.
 */
export function slot<Props extends object, Data extends object>(): DataSlot<
  Props,
  Data
> {
  return Object.freeze({ ...plainSlot<Props>(), carriesData: true });
}

export const EnvironmentProviders: CoreService<
  "environment-providers",
  Core.EnvironmentProviders
> = core("environment-providers", {});
export const MachineProviders: CoreService<
  "machine-providers",
  Core.MachineProviders
> = core("machine-providers", {});
/** Ways to reach this bb server from another device. */
export const ServerAccess: CoreService<"server-access", Core.ServerAccess> =
  core("server-access", {});
/** Helper models for titles, commit messages and voice input. */
export const AiServices: CoreService<
  "ai-services",
  Core.AiServices & Core.AiServiceCalls,
  {
    /** The user's choice, or what is ready, changed. */
    changed: NativeEvent<() => void | Promise<void>>;
  },
  Core.AiServices
> = core("ai-services", { changed: "event" });
/** The shells behind bb's terminals, for a plugin that provides `Terminals`. */
export const TerminalShells: CoreService<
  "terminal-shells",
  Core.TerminalShells
> = core("terminal-shells", {});
export const HostConnections: CoreService<
  "host-connections",
  Core.HostConnections
> = core("host-connections", {});
export const MachineEnvironment: CoreService<
  "machine-environment",
  Core.MachineEnvironment,
  {},
  Core.MachineEnvironment
> = core("machine-environment", {});
export const SystemSettings: CoreService<
  "system-settings",
  Core.SystemSettings,
  {},
  Core.SystemSettings
> = core("system-settings", {});
export const Platform: CoreService<
  "platform",
  Core.Platform,
  {},
  Core.Platform
> = core("platform", {});
export const Sidebar: CoreService<
  "sidebar",
  Core.Sidebar,
  {},
  Core.SidebarInApp
> = core("sidebar", {});
export const Dialogs: CoreService<
  "dialogs",
  Core.Dialogs,
  {},
  Core.AppDialogs
> = core("dialogs", {});
export const Lifecycle: CoreService<"lifecycle", Core.Lifecycle> = core(
  "lifecycle",
  {},
);
export const Plugins: CoreService<"plugins", Core.Plugins, {}, Core.Plugins> =
  core("plugins", {});
export const Skills: CoreService<"skills", Core.Skills, {}, Core.Skills> = core(
  "skills",
  {},
);
/** Which skills bb gives to an agent. The bundled Skills plugin provides it. */
export const AgentSkills: CoreService<"agent-skills", Core.AgentSkills> = core(
  "agent-skills",
  {},
);
/** Where bb finds skills to install. The bundled Skills marketplace plugin provides it from skills.sh. */
export const SkillRegistry: CoreService<"skill-registry", Core.SkillRegistry> =
  core("skill-registry", {});
export const Theme: CoreService<"theme", Core.Theme, {}, Core.Theme> = core(
  "theme",
  {},
);
export const ThreadSections: CoreService<
  "thread-sections",
  Core.ThreadSections,
  {},
  Core.ThreadSections
> = core("thread-sections", {});
export const Status: CoreService<"status", Core.Status, {}, Core.Status> = core(
  "status",
  {},
);
/** What a person sent before. The bundled Prompt history plugin provides it. */
export const PromptHistory: CoreService<
  "prompt-history",
  Core.PromptHistory,
  {},
  Core.PromptHistory
> = core("prompt-history", {});
export const DesktopBrowsers: CoreService<
  "desktop-browsers",
  Core.DesktopBrowsers,
  {},
  Core.DesktopBrowsers
> = core("desktop-browsers", {});
export const Access: CoreService<"access", Core.Access, {}, Core.Access> = core(
  "access",
  {},
);
/**
 * bb's whole SDK as one object, for bb's own agent, which calls a method by its name.
 *
 * @deprecated Inject the services you use, so that bb can show them. This goes away.
 */
export const Sdk: CoreService<"sdk", Core.Sdk, {}, Core.AppSdk> = core(
  "sdk",
  {},
);
/** Rows in bb's setup guide. bb's own plugins fill it, and it may change in any release. */
export const SetupGuide = declare(
  "setup-guide",
  { section: "slot" },
  "app",
) as unknown as Service<
  "setup-guide",
  {
    readonly section: NativeSlot<
      (entry: Core.SlotRegistrations["@bb/setupGuideSection"]) => void
    >;
  },
  "app"
>;
export type {
  SetupFailureDetail,
  SetupFailureStage,
  SetupGuideSectionProps,
} from "@get-bb/plugin-sdk/internal/graph-types";
export const ServerMove: CoreService<
  "server-move",
  Core.ServerMove,
  {},
  Core.ServerMove
> = core("server-move", {});
export type {
  TerminalEnd,
  TerminalKeeper,
  TerminalPlace,
  TerminalRecord,
  TerminalScope,
  TerminalSize,
  TerminalStarted,
} from "@get-bb/plugin-sdk/internal/graph-types";
export type {
  PluginAiCompleteOptions as AiCompleteOptions,
  PluginAiServiceDeclaration as AiServiceDeclaration,
  PluginAiServiceStatus as AiServiceStatus,
  PluginAiTranscribeOptions as AiTranscribeOptions,
  PluginEnvironmentProviderDeclaration as EnvironmentProviderDeclaration,
  PluginEnvironmentProviderRequirements as EnvironmentProviderRequirements,
  PluginEnvironmentValidateDecision as EnvironmentValidateDecision,
  PluginMachineProviderDeclaration as MachineProviderDeclaration,
  PluginMachineValidateDecision as MachineValidateDecision,
  PluginSharedPortTunnelIdentity as SharedPortTunnelIdentity,
  MachineBootstrapApi,
  MachineBootstrapRequest,
  MachineExecutor,
  MachineExecutorRequest,
  ServerAccessGrant,
  ServerAccessListening,
  ServerAccessProviderDeclaration,
  ServerAccessRouteKind,
  ExperimentalDesktopBrowserAcquireInput as DesktopBrowserAcquireInput,
  ExperimentalDesktopBrowserCreateInput as DesktopBrowserCreateInput,
  ExperimentalDesktopBrowserLease as DesktopBrowserLease,
  ExperimentalDesktopBrowserScope as DesktopBrowserScope,
  ExperimentalHostCallOptions as HostCallOptions,
  ExperimentalPluginHttpCaller as HttpCaller,
  ExperimentalPluginMcpServer as McpServer,
  ExperimentalPluginMentionImage as MentionImage,
  ExperimentalPluginProviderEnvContext as ProviderEnvContext,
  ExperimentalPluginProviderEnvEntry as ProviderEnvEntry,
  ExperimentalPluginProviderEnvHealth as ProviderEnvHealth,
  ExperimentalPluginProviderEnvHealthContext as ProviderEnvHealthContext,
  ExperimentalPluginSourceTool as SourceTool,
  ExperimentalPluginSourceToolNamespace as SourceToolNamespace,
  ExperimentalPluginToolSource as ToolSource,
  ExperimentalPluginToolSourceListing as ToolSourceListing,
  ExperimentalPluginWebSocket as WebSocket,
  ExperimentalPluginWebSocketContext as WebSocketContext,
  ExperimentalPluginWebSocketHandler as WebSocketHandler,
  ExperimentalPluginWebSocketHandlers as WebSocketHandlers,
  experimental_PluginProviderPlacement as ProviderPlacement,
  experimental_PluginServerBridge as ServerBridge,
  experimental_PluginServerBridgeAttachment as ServerBridgeAttachment,
  experimental_PluginServerBridgeAttachmentRequest as ServerBridgeAttachmentRequest,
  experimental_PluginServerBridgeAttachmentWriteRequest as ServerBridgeAttachmentWriteRequest,
  experimental_PluginServerBridgeFactory as ServerBridgeFactory,
  experimental_PluginServerBridgeHost as ServerBridgeHost,
  experimental_PluginServerBridgeInteractionRequest as ServerBridgeInteractionRequest,
  experimental_PluginServerBridgeModel as ServerBridgeModel,
  experimental_PluginServerBridgeModelList as ServerBridgeModelList,
  experimental_PluginServerBridgeRecoverThreadsParams as ServerBridgeRecoverThreadsParams,
  experimental_PluginServerBridgeRecoverThreadsResult as ServerBridgeRecoverThreadsResult,
  experimental_PluginServerBridgeRecoverableThread as ServerBridgeRecoverableThread,
  experimental_PluginServerBridgeThreadIdentity as ServerBridgeThreadIdentity,
  experimental_PluginServerBridgeThreadResumeParams as ServerBridgeThreadResumeParams,
  experimental_PluginServerBridgeThreadStartParams as ServerBridgeThreadStartParams,
  experimental_PluginServerBridgeThreadStopParams as ServerBridgeThreadStopParams,
  experimental_PluginServerBridgeToolCallRequest as ServerBridgeToolCallRequest,
  experimental_PluginServerBridgeTurnStartParams as ServerBridgeTurnStartParams,
  experimental_PluginServerBridgeTurnSteerParams as ServerBridgeTurnSteerParams,
  experimental_PluginServerBridgeWrittenAttachment as ServerBridgeWrittenAttachment,
} from "@get-bb/plugin-sdk";
export type {
  PluginEnvironmentProviderAvailability as EnvironmentProviderAvailability,
  PluginEnvironmentProviderAvailabilityContext as EnvironmentProviderAvailabilityContext,
  PluginEnvironmentProviderCreateContext as EnvironmentProviderCreateContext,
  PluginEnvironmentProviderCreateResult as EnvironmentProviderCreateResult,
  PluginEnvironmentProviderDefinition as EnvironmentProviderDefinition,
  PluginEnvironmentProviderEnvironment as EnvironmentProviderEnvironment,
  PluginEnvironmentProviderInputsSchema as EnvironmentProviderInputsSchema,
  PluginEnvironmentProviderLocateContext as EnvironmentProviderLocateContext,
  PluginEnvironmentProviderLocation as EnvironmentProviderLocation,
  PluginEnvironmentProviderPolicy as EnvironmentProviderPolicy,
  PluginEnvironmentProviderProgress as EnvironmentProviderProgress,
  PluginEnvironmentProviderRemoveContext as EnvironmentProviderRemoveContext,
  PluginEnvironmentProviderRemoveResult as EnvironmentProviderRemoveResult,
  PluginEnvironmentProviderRestoreContext as EnvironmentProviderRestoreContext,
  PluginEnvironmentProviderSteps as EnvironmentProviderSteps,
  PluginEnvironmentProviderValidateContext as EnvironmentProviderValidateContext,
} from "@get-bb/plugin-sdk/environment-provider";
export type {
  PluginMachineProviderAvailability as MachineProviderAvailability,
  PluginMachineProviderCreateContext as MachineProviderCreateContext,
  PluginMachineProviderCreateResult as MachineProviderCreateResult,
  PluginMachineProviderDefinition as MachineProviderDefinition,
  PluginMachineProviderInputsSchema as MachineProviderInputsSchema,
  PluginMachineProviderLifecycleContext as MachineProviderLifecycleContext,
  PluginMachineProviderProgress as MachineProviderProgress,
  PluginMachineProviderRemoveResult as MachineProviderRemoveResult,
  PluginMachineProviderResource as MachineProviderResource,
  PluginMachineProviderResourceResult as MachineProviderResourceResult,
  PluginMachineProviderValidateContext as MachineProviderValidateContext,
} from "@get-bb/plugin-sdk/machine-provider";
