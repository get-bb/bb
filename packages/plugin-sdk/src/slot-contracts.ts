import type { ComponentType, ReactNode } from "react";
import type {
  PluginComposerApi,
  ExperimentalSidebarFooterDisclosureRegistration,
  ExperimentalSidebarFooterDisclosureProps,
  ExperimentalSidebarFooterDisclosureController,
  ExperimentalSidebarFooterActionRegistration,
  ExperimentalSidebarFooterActionContext,
  ComposerCustomization as NativeCustomization,
  ComposerPlusMenuItem,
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
} from "@get-bb/plugin-sdk";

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

type Plain<T> = T extends object
  ? {
      [K in keyof T as K extends `experimental_${infer Name}` ? Name : K]: T[K];
    }
  : never;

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
export type ThreadActionRegistration<Data = undefined> = Omit<
  PluginThreadActionRegistration<Data>,
  "useData" | "item" | "experimental_bulkItem"
> & {
  useData?(input: ThreadActionDataInput): Data;
  item(
    input: Pick<PluginThreadActionItemInput<Data>, "data" | "thread" | "panel">,
  ): PluginThreadAction | null;
  bulkItem?(
    input: Pick<
      PluginThreadActionBulkItemInput<Data>,
      "data" | "threads" | "panel"
    >,
  ): PluginThreadAction | null;
};
export type ComposerTarget = Pick<
  PluginComposerApi,
  "key" | "scope" | "draft" | "isEmpty" | "replace" | "insert" | "focus"
> &
  Pick<Plain<PluginComposerApi>, "openPopup" | "closePopup">;
type ComposerInput = { composer: ComposerTarget };
type ComposerMenuItem = Omit<ComposerPlusMenuItem, "disabled" | "run"> & {
  disabled?: boolean | ((composer: ComposerTarget) => boolean);
  run(input: ComposerInput): void | Promise<void>;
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
  isAvailable?(input: ComposerInput): boolean;
  run(input: ComposerInput): void | Promise<void>;
};
export type SidebarFooterDisclosureProps =
  ExperimentalSidebarFooterDisclosureProps;
export type SidebarFooterController =
  ExperimentalSidebarFooterDisclosureController;
export type SidebarFooterAction = Omit<
  ExperimentalSidebarFooterActionRegistration,
  "onActivate"
> & {
  onActivate(
    input: Pick<
      ExperimentalSidebarFooterActionContext,
      "panel" | "openPluginDetails"
    >,
  ): void | Promise<void>;
};
interface Builtins {
  [composerCustomization]: ComposerCustomization;
  [composerCommand]: ComposerCommandRegistration;
  [sidebarFooter]: SidebarFooterAction;
  [command]: CommandRegistration;
  [messageDirective]: Parameters<Native["messageDirective"]>[0];
  [codeFenceRenderer]: Parameters<Native["experimental_codeFenceRenderer"]>[0];
  [fileOpener]: FileOpenerRegistration;
  [navigation]: Plain<Parameters<Native["navPanel"]>[0]>;
  [settingsSection]: Plain<Parameters<Native["settingsSection"]>[0]>;
  [homepageSection]: Plain<Parameters<Native["homepageSection"]>[0]>;
  [tab]: Plain<Parameters<Native["experimental_tab"]>[0]>;
  [appOverlay]: Plain<Parameters<Native["experimental_appOverlay"]>[0]>;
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
  register<K extends keyof Builtins>(
    target: K,
    registration: Builtins[NoInfer<K>],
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
