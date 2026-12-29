import type * as Core from "@get-bb/plugin-sdk/internal/graph-types";
import {
  slot as plainSlot,
  type AppView,
  type DataSlot,
  type NativeSlot,
  type Service,
} from "../contract.js";
import { core, declare, type CoreService } from "../core.js";

// Parts for the plugins that ship with bb. They can change in any release, so bb
// refuses them in a plugin installed from elsewhere. A plugin in a folder of your
// own may use them.

export type { DataSlot, DataSlotClient } from "../contract.js";
/**
 * A slot whose entries carry data, such as a label and an icon. Read them with
 * `useSlotEntries`, and draw one with `Outlet` and `only`, both from
 * `@get-bb/plugin/bb-only/app`.
 */
export function slot<Props extends object, Data extends object>(): DataSlot<
  Props,
  Data
> {
  return Object.freeze({ ...plainSlot<Props>(), carriesData: true });
}

/**
 * bb's whole SDK as one object, for bb's own agent, which calls a method by its name.
 */
export const Sdk: CoreService<"sdk", Core.Sdk, {}, Core.AppSdk> = core(
  "sdk",
  {},
);
/** Invite people, give them roles, and see who is here. `People` says who is asking. */
export const Sharing: CoreService<
  "sharing",
  Core.SharingOnServer,
  {},
  Core.Sharing
> = core("sharing", {});
/** The shells behind bb's terminals, for a plugin that provides `Terminals`. */
export const TerminalShells: CoreService<
  "terminal-shells",
  Core.TerminalShells
> = core("terminal-shells", {});
/** Which skills bb gives to an agent. The bundled Skills plugin provides it. */
export const AgentSkills: CoreService<"agent-skills", Core.AgentSkills> = core(
  "agent-skills",
  {},
);
/** What to call a thread. The bundled Threads plugin provides it. */
export const ThreadTitles: CoreService<"thread-titles", Core.ThreadTitles> =
  core("thread-titles", {});
/** The messages that wait for a thread. The bundled Threads plugin provides it. */
export const MessageQueue: CoreService<"message-queue", Core.MessageQueue> =
  core("message-queue", {});
/** Sends the messages that a plugin's `MessageQueue` hands over. */
export const MessageDelivery: CoreService<
  "message-delivery",
  Core.MessageDelivery
> = core("message-delivery", {});
/** Where bb finds skills to install. The bundled Skills marketplace plugin provides it from skills.sh. */
export const SkillRegistry: CoreService<"skill-registry", Core.SkillRegistry> =
  core("skill-registry", {});
/** How often people use a plugin that ships with bb. List it in `optional`: a copy of the plugin runs without it. */
export const PluginUse: CoreService<"plugin-use", Core.PluginUse> = core(
  "plugin-use",
  {},
);
/** What a person chose for this browser or this device. Follow and change it from an app entry. */
export const LocalSettings = declare(
  "local-settings",
  {},
  "app",
) as unknown as Service<"local-settings", {}, "app"> &
  AppView<Core.LocalSettings>;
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
/**
 * The places of the thread page that the bundled Thread page plugin fills. They go
 * away when the whole page is in that plugin.
 */
export const ThreadPage = declare(
  "thread-page",
  { activity: "slot" },
  "app",
) as unknown as Service<
  "thread-page",
  {
    /** Cards above the composer that show what the thread is doing now. */
    readonly activity: NativeSlot<(entry: Core.ThreadActivityEntry) => void>;
  },
  "app"
>;
export type {
  ThreadActivityEntry,
  ThreadActivityPlan,
  ThreadActivityProps,
} from "@get-bb/plugin-sdk/internal/graph-types";
export type {
  BrowserImport,
  BrowserImportOutcome,
  BrowserImportRecord,
  BrowserImportRecords,
  BrowserImportSource,
  CommandGroup,
  Commands,
  FooterItemChoice,
  LocalOption,
  OpenTarget,
  OpenTargetChoice,
  OpenTargets,
  PluginChoice,
} from "@get-bb/plugin-sdk/internal/graph-types";
export type {
  SetupFailureDetail,
  SetupFailureStage,
  SetupGuideSectionProps,
} from "@get-bb/plugin-sdk/internal/graph-types";
export type {
  ClaimedMessage,
  DeliveryFailure,
  QueueChange,
  ChildThreadEnding,
  ChildThreadName,
  NoticeRecipient,
  QueuedExecution,
  QueuedExecutionSources,
  QueuedMessageCounts,
  QueuedMessageDraft,
  QueuedMessageRef,
  QueueWake,
} from "@get-bb/plugin-sdk/internal/graph-types";
export type {
  TerminalEnd,
  TerminalKeeper,
  TerminalPlace,
  TerminalRecord,
  TerminalScope,
  TerminalSize,
  TerminalStarted,
} from "@get-bb/plugin-sdk/internal/graph-types";
