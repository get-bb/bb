import type * as Core from "@get-bb/plugin-sdk/internal/graph-types";
import type { NativeEvent } from "./contract.js";
import { core, type CoreService } from "./core.js";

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
/** Invite people, give them roles, and see who is here. */
export const Sharing: CoreService<"sharing", Core.Sharing, {}, Core.Sharing> =
  core("sharing", {});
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
  ExperimentalPluginWebSocket as ServerWebSocket,
  ExperimentalPluginWebSocketContext as WebSocketContext,
  ExperimentalPluginWebSocketHandler as WebSocketHandler,
  ExperimentalPluginWebSocketHandlers as WebSocketHandlers,
  experimental_PluginProviderPlacement as ProviderPlacement,
  experimental_PluginServerBridgeAttachment as ServerBridgeAttachment,
  experimental_PluginServerBridgeAttachmentRequest as ServerBridgeAttachmentRequest,
  experimental_PluginServerBridgeAttachmentWriteRequest as ServerBridgeAttachmentWriteRequest,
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
export type {
  ProviderServerBridge as ServerBridge,
  ProviderServerBridgeFactory as ServerBridgeFactory,
} from "@get-bb/plugin-sdk/internal/graph-types";
