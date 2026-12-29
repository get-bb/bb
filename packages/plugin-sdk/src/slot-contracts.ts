import type { ComponentType, ReactNode } from "react";
import type {
  PluginMessageActionRegistration,
  ExperimentalMessageActionItemInput,
  ExperimentalMessageActionSelectionInput,
  ExperimentalMessageAction,
  PluginMessageActionContext,
  PluginNewThreadPanelActionContext,
  PluginComposerApi,
  ExperimentalSidebarFooterDisclosureRegistration,
  ExperimentalSidebarFooterDisclosureProps,
  ExperimentalSidebarFooterDisclosureController,
  ExperimentalSidebarFooterActionRegistration,
  ExperimentalSidebarFooterActionContext,
  ComposerCustomization as NativeCustomization,
  ComposerSubmitOptions as NativeSubmitOptions,
  ComposerPlusMenuItem,
  ExperimentalComposerActionContext,
  ExperimentalComposerCommandRegistration,
  PluginMessageDirectiveProps,
  ExperimentalCodeFenceRendererProps,
  PluginFileOpenerProps,
  PluginAppBuilder,
  PluginCommandRegistration,
  PluginCommandContext,
  PluginThreadActionRegistration,
  PluginThreadActionDataInput,
  PluginThreadActionItemInput,
  PluginThreadActionBulkItemInput,
  PluginThreadAction,
  ExperimentalThreadRowMetadataRegistration,
  ExperimentalThreadTabActionContext,
} from "@get-bb/plugin-sdk";
import type {
  ThreadChatMessageReference,
  PageEntry,
  Plain,
} from "./internal/plain-names.js";

export const browserToolbarAction = "@bb/browserToolbarAction";
export const composerRenderer = "@bb/composerRenderer";
export const diffRenderer = "@bb/diffRenderer";
export const environmentProviderInputs = "@bb/environmentProviderInputs";
export const icon = "@bb/icon";
export const machineProviderInputs = "@bb/machineProviderInputs";
export const messageAction = "@bb/messageAction";
export const messageMetadata = "@bb/messageMetadata";
export const newThreadPanelAction = "@bb/newThreadPanelAction";
export const providerIcon = "@bb/providerIcon";
export const sidebarNavigation = "@bb/sidebarNavigation";
export const sourceCodeRenderer = "@bb/sourceCodeRenderer";
export const terminalRenderer = "@bb/terminalRenderer";
export const threadContextCardRow = "@bb/threadContextCardRow";
export const threadContextCardSection = "@bb/threadContextCardSection";
export const threadContextSegment = "@bb/threadContextSegment";
export const threadHeaderRow = "@bb/threadHeaderRow";
export const threadHeaderTitle = "@bb/threadHeaderTitle";
export const threadList = "@bb/threadList";
export const threadRail = "@bb/threadRail";
export const threadRailOutline = "@bb/threadRailOutline";
export const timelineRenderer = "@bb/timelineRenderer";

export const sidebarFooter = "@bb/sidebarFooter";
export const sidebar = "@bb/sidebar";
export const dialogs = "@bb/dialogs";
export {
  defineInteraction,
  type Interaction,
  type Interactions,
  type InteractionOptions,
  type InteractionResult,
} from "./interactions.js";
export const interactions = "@bb/interactions";
export type {
  Mentions,
  MentionProvider,
  MentionSearch,
  MentionContext,
} from "./mentions.js";
export const mentions = "@bb/mentions";
export const composerCustomization = "@bb/composerCustomization";
export const composerCommand = "@bb/composerCommand";
export const composer = "@bb/composer";
export const navigate = "@bb/navigate";
export const messageDirective = "@bb/messageDirective";
export const codeFenceRenderer = "@bb/codeFenceRenderer";
export const fileOpener = "@bb/fileOpener";
export const navigation = "@bb/navigation";
export const settingsSection = "@bb/settingsSection";
export const homepageSection = "@bb/homepageSection";
export const tab = "@bb/tab";
export const appOverlay = "@bb/appOverlay";
export const threadInfoRow = "@bb/threadInfoRow";
export const threadInfoSection = "@bb/threadInfoSection";
export const threadContextItem = "@bb/threadContextItem";
export const command = "@bb/command";
export const threadAction = "@bb/threadAction";
export const threadRowMetadata = "@bb/threadRowMetadata";

type Native = PluginAppBuilder["slots"];
export type MessageDirectiveProps = PluginMessageDirectiveProps;
export type CodeFenceRendererProps = ExperimentalCodeFenceRendererProps;
export type FileOpenerSource = Plain<PluginFileOpenerProps["source"]>;
export type FileOpenerProps = Omit<Plain<PluginFileOpenerProps>, "source"> & {
  source: FileOpenerSource;
};
export type FileOpenerRegistration = Omit<
  Plain<Parameters<Native["fileOpener"]>[0]>,
  "component"
> & { component: ComponentType<FileOpenerProps> };
/**
 * One composer: what is in it, and what a plugin can do with it. The same composer
 * gives the same object, and it always acts on the current draft.
 */
export type ComposerApi = Omit<
  Plain<PluginComposerApi>,
  | "submit"
  // Older ways to do what `replace` and `insert` do.
  | "setText"
  | "updateText"
  | "clear"
  | "addQuote"
  | "insertMention"
  | "removeMention"
> & {
  /**
   * Send the draft, as the Send button does. `mode` says what happens when the
   * thread is working, `data` goes to this plugin's `beforeDispatch`. Rejects
   * when the composer cannot send.
   */
  submit(options?: ComposerSubmitOptions): Promise<void>;
};
export type ComposerSubmitOptions = Plain<NativeSubmitOptions>;
export type CommandContext = Pick<
  PluginCommandContext,
  "threadId" | "projectId" | "panel"
>;
export type CommandRegistration = Omit<
  Plain<PluginCommandRegistration>,
  "run" | "isAvailable"
> & {
  run(context: CommandContext): void | Promise<void>;
  isAvailable?(context: CommandContext): boolean;
};
export type ThreadActionDataInput = Plain<PluginThreadActionDataInput>;
export type ThreadActionItemInput<Data> = Pick<
  PluginThreadActionItemInput<Data>,
  "data" | "thread" | "panel"
>;
export type ThreadActionBulkItemInput<Data> = Pick<
  PluginThreadActionBulkItemInput<Data>,
  "data" | "threads" | "panel"
>;
export type ThreadActionRegistration<Data = undefined> = Omit<
  PluginThreadActionRegistration<Data>,
  "useData" | "item" | "experimental_bulkItem"
> & {
  useData?(input: ThreadActionDataInput): Data;
  item(input: ThreadActionItemInput<Data>): PluginThreadAction | null;
  bulkItem?(input: ThreadActionBulkItemInput<Data>): PluginThreadAction | null;
};
export type ComposerActionContext = Pick<
  ExperimentalComposerActionContext,
  "panel"
> & { composer: ComposerApi };
export type ComposerMenuItem = Omit<
  ComposerPlusMenuItem,
  "disabled" | "run"
> & {
  disabled?: boolean | ((composer: ComposerApi) => boolean);
  run(input: ComposerActionContext): void | Promise<void>;
};
export type ComposerCustomization = Omit<
  Plain<NativeCustomization>,
  "plusMenu" | "sendMenu"
> & {
  plusMenu?: readonly ComposerMenuItem[];
  sendMenu?: readonly ComposerMenuItem[];
};
export type ComposerCommandRegistration = Omit<
  ExperimentalComposerCommandRegistration,
  "run" | "isAvailable"
> & {
  isAvailable?(input: ComposerActionContext): boolean;
  run(input: ComposerActionContext): void | Promise<void>;
};
export type SidebarFooterDisclosureProps =
  ExperimentalSidebarFooterDisclosureProps;
export type SidebarFooterController =
  ExperimentalSidebarFooterDisclosureController;
export type SidebarFooterActionContext = Pick<
  ExperimentalSidebarFooterActionContext,
  "panel" | "openPluginDetails"
>;
export type SidebarFooterAction = Omit<
  ExperimentalSidebarFooterActionRegistration,
  "onActivate"
> & {
  onActivate(input: SidebarFooterActionContext): void | Promise<void>;
};
type Registration<K extends keyof Native> = Parameters<Native[K]>[0];
type ComponentPropsOf<T> = T extends { component: ComponentType<infer Props> }
  ? Plain<Props>
  : never;
type View<K extends keyof Native> = Omit<Registration<K>, "component"> & {
  component: ComponentType<ComponentPropsOf<Registration<K>>>;
};
export type SidebarNavigationProps = ComponentPropsOf<
  Registration<"experimental_sidebarNavigation">
>;
export type BrowserToolbarActionProps = ComponentPropsOf<
  Registration<"experimental_browserToolbarAction">
>;
export type DiffRendererProps = ComponentPropsOf<
  Registration<"experimental_diffRenderer">
>;
export type ThreadListProps = ComponentPropsOf<
  Registration<"experimental_threadList">
>;
export type NewThreadPanelActionContext = Pick<
  PluginNewThreadPanelActionContext,
  "projectId" | "panel"
>;
export type NewThreadPanelActionRegistration = Omit<
  Registration<"experimental_newThreadPanelAction">,
  "run"
> & {
  run?(input: NewThreadPanelActionContext): void | Promise<void>;
};
export type MessageActionItemInput<Data> = Pick<
  ExperimentalMessageActionItemInput<Data>,
  "panel" | "data" | "requestEdit"
> & { composer: ComposerApi | null; message: ThreadChatMessageReference };
export type MessageActionSelectionInput<Data> = Pick<
  ExperimentalMessageActionSelectionInput<Data>,
  "panel" | "data" | "requestEdit" | "selection"
> & { composer: ComposerApi | null; message: ThreadChatMessageReference };
/** What a callback of V1 gets on top of its own input. Here, inject the service instead. */
type InjectedInstead = "sdk" | "navigate" | "threadRequests" | "composer";
type TabInput<Context> = Omit<Context, InjectedInstead>;
export type ThreadTabActionContext =
  TabInput<ExperimentalThreadTabActionContext>;
type WithTabRun<T> = T extends {
  run?(context: infer Context): void | Promise<void>;
  availability: "action";
}
  ? Omit<T, "run"> & {
      run?(input: TabInput<Context>): void | Promise<void>;
    }
  : T;
type TabRegistration = PageEntry<
  WithTabRun<Plain<Registration<"experimental_tab">>>
>;
export type MessageActionRegistration<Data = undefined> = Omit<
  Plain<PluginMessageActionRegistration<Data>>,
  "item" | "selectionItem" | "run"
> & {
  item?(input: MessageActionItemInput<Data>): ExperimentalMessageAction | null;
  selectionItem?(
    input: MessageActionSelectionInput<Data>,
  ): ExperimentalMessageAction | null;
  run?(
    input: Pick<
      PluginMessageActionContext,
      "panel" | "threadId" | "selectedText"
    > & { composer: ComposerApi | null; message: ThreadChatMessageReference },
  ): void | Promise<void>;
};

/** What each core slot accepts, by slot token. */
export interface SlotRegistrations {
  [browserToolbarAction]: View<"experimental_browserToolbarAction">;
  [composerRenderer]: Registration<"experimental_composer">;
  [diffRenderer]: View<"experimental_diffRenderer">;
  [environmentProviderInputs]: Registration<"experimental_environmentProviderInputs">;
  [icon]: Parameters<PluginAppBuilder["experimental_icons"]["register"]>[0];
  [machineProviderInputs]: Registration<"experimental_machineProviderInputs">;
  [messageMetadata]: Registration<"experimental_messageMetadata">;
  [newThreadPanelAction]: NewThreadPanelActionRegistration;
  [providerIcon]: Registration<"experimental_providerIcon">;
  [sidebarNavigation]: View<"experimental_sidebarNavigation">;
  [sourceCodeRenderer]: Registration<"experimental_sourceCodeRenderer">;
  [terminalRenderer]: Registration<"experimental_terminalRenderer">;
  [threadContextCardRow]: Registration<"experimental_threadContextCardRow">;
  [threadContextCardSection]: Registration<"experimental_threadContextCardSection">;
  [threadContextSegment]: Registration<"experimental_threadContextSegment">;
  [threadHeaderRow]: Registration<"experimental_threadHeaderRow">;
  [threadHeaderTitle]: Registration<"experimental_threadHeaderTitle">;
  [threadList]: View<"experimental_threadList">;
  [threadRail]: Registration<"experimental_threadRail">;
  [threadRailOutline]: Registration<"experimental_threadRailOutline">;
  [timelineRenderer]: Registration<"experimental_timelineRenderer">;

  [composerCustomization]: ComposerCustomization;
  [composerCommand]: ComposerCommandRegistration;
  [sidebarFooter]: SidebarFooterAction;
  [command]: CommandRegistration;
  [messageDirective]: Parameters<Native["messageDirective"]>[0];
  [codeFenceRenderer]: Parameters<Native["experimental_codeFenceRenderer"]>[0];
  [fileOpener]: FileOpenerRegistration;
  [navigation]: PageEntry<Plain<Parameters<Native["navPanel"]>[0]>>;
  [settingsSection]: Plain<Parameters<Native["settingsSection"]>[0]>;
  [homepageSection]: Plain<Parameters<Native["homepageSection"]>[0]>;
  [tab]: TabRegistration;
  [appOverlay]: Plain<Parameters<Native["experimental_appOverlay"]>[0]>;
  "@bb/setupGuideSection": Plain<
    Parameters<Native["internal_DO_NOT_USE_setupGuideSection"]>[0]
  >;
  [threadInfoRow]: Plain<Parameters<Native["experimental_threadInfoRow"]>[0]>;
  [threadInfoSection]: Plain<
    Parameters<Native["experimental_threadInfoSection"]>[0]
  >;
  [threadContextItem]: Plain<
    Parameters<Native["experimental_threadContextItem"]>[0]
  >;
}

type Target = `${string}:${string}`;
/** A child outlet contract shared by owner and contributors, independent of bundle identity. */
export interface Slot<Props extends object> {
  readonly key: Target;
  readonly props?: Props;
}

export function defineSlot<Props extends object>(key: Target): Slot<Props> {
  if (!/^[a-z0-9-]+:[a-zA-Z0-9_-]+$/.test(key))
    throw new Error("Expected plugin-id:slot-id");
  return Object.freeze({ key });
}

/** A child outlet owned by this entry. Exclude contributors by plugin id before choosing a winner. */
export type AppOutlet<Props extends object> = (props: {
  input: Props;
  exclude?: readonly string[];
  children?: ReactNode;
}) => ReactNode;

type Contribution<Props extends object> = {
  id: string;
  order?: number;
  component: ComponentType<Props>;
};

import type { Interaction } from "./interactions.js";
import type {
  PluginPendingInteractionProps,
  StandardSchemaV1InferInput,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";
export type InteractionProps<D extends Interaction> = Pick<
  PluginPendingInteractionProps,
  "cancel"
> & {
  interaction: Omit<PluginPendingInteractionProps["interaction"], "payload"> & {
    payload: StandardSchemaV1InferOutput<D["input"]>;
  };
  submit(value: StandardSchemaV1InferInput<D["output"]>): Promise<void>;
};
export interface AppSlots {
  register(
    target: typeof sidebarFooter,
    registration: ExperimentalSidebarFooterDisclosureRegistration,
  ): SidebarFooterController;
  register<D extends Interaction>(
    target: D,
    registration: {
      component: ComponentType<InteractionProps<NoInfer<D>>>;
      invalid?: ComponentType<Pick<PluginPendingInteractionProps, "cancel">>;
    },
  ): void;
  declare<Props extends object>(
    name: string | Slot<Props>,
    options?: { mode: "single" | "list" },
  ): AppOutlet<Props>;
  register<K extends keyof SlotRegistrations>(
    target: K,
    registration: SlotRegistrations[NoInfer<K>],
  ): void;
  register<Data = undefined>(
    target: typeof messageAction,
    registration: MessageActionRegistration<Data>,
  ): void;
  register<Data = undefined>(
    target: typeof threadAction,
    registration: ThreadActionRegistration<Data>,
  ): void;
  register<Data = undefined>(
    target: typeof threadRowMetadata,
    registration: ExperimentalThreadRowMetadataRegistration<Data>,
  ): void;
  register<Props extends object>(
    target: Slot<Props>,
    registration: Contribution<NoInfer<Props>>,
  ): void;
  register<Props extends object>(
    target: Target,
    registration: Contribution<Props>,
  ): void;
}
