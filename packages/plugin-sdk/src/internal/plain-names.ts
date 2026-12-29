import type { ComponentType } from "react";
import type {
  BbContext as V1BbContext,
  DiffProps as V1DiffProps,
  ExperimentalComposerContributions,
  ExperimentalComposerMenuEntryProps,
  ExperimentalComposerPlusMenuContribution,
  ExperimentalComposerSendMenuContribution,
  ExperimentalFilePreviewProps,
  ExperimentalFileLinkProps,
  ExperimentalLiveFileTarget,
  ExperimentalPluginFixedTabReference,
  ExperimentalTabTargetReference,
  ExperimentalThreadRowMetadataDataInput,
  ExperimentalThreadRowMetadataLineProps,
  ExperimentalThreadRowMetadataProps,
  ExperimentalThreadRowMetadataRegistration,
  JsonValue,
  MarkdownProps as V1MarkdownProps,
  PluginNavPanelProps,
  PluginProviderOptionDescriptor,
  PluginSdkApp,
  PluginSidebarThread,
  PluginSidebarThreadsState,
  PluginThreadActionsContextMenuProps,
  ThreadChatMessageReference as V1MessageReference,
  ThreadChatProps as V1ThreadChatProps,
} from "@get-bb/plugin-sdk";
import type { MessageActionRegistration } from "../slot-contracts.js";
import { nativeMessageAction } from "./action-slots.js";
import { withPreviewNames, type Plain } from "./preview-names.js";

export { withPlainNames, withPreviewNames } from "./preview-names.js";
export type { Plain } from "./preview-names.js";
export { snapshotOf, type Snapshot } from "./snapshot.js";

export type {
  ComposeOptions,
  FileOpenOptions,
  FilePreviewOptions,
} from "../surface.js";
export type FilePreviewProps = Omit<ExperimentalFilePreviewProps, "target"> & {
  /** The file as it is on the machine now. A wrong target shows nothing. */
  target: LiveFileTarget;
};

/** `MenuEntry` draws the item and runs it, so a composer only gets what to show. */
type ShownItem<T extends { item: object }> = Omit<T, "item"> & {
  item: Omit<T["item"], "run" | "disabled">;
};
export type ComposerPlusMenuContribution =
  ShownItem<ExperimentalComposerPlusMenuContribution>;
export type ComposerSendMenuContribution =
  ShownItem<ExperimentalComposerSendMenuContribution>;
type EntryProps<T> = T extends { kind: "plus" }
  ? Omit<T, "contribution"> & { contribution: ComposerPlusMenuContribution }
  : Omit<T, "contribution"> & { contribution: ComposerSendMenuContribution };
export type ComposerMenuEntryProps =
  EntryProps<ExperimentalComposerMenuEntryProps>;
/** What other plugins add to the composer. */
export type ComposerContributions = Omit<
  ExperimentalComposerContributions,
  "plusMenuItems" | "sendMenuItems" | "MenuEntry"
> & {
  /** Render each with `MenuEntry` and `kind: "plus"`. */
  readonly plusMenuItems: readonly ComposerPlusMenuContribution[];
  /** Render each with `MenuEntry` and `kind: "send"`. */
  readonly sendMenuItems: readonly ComposerSendMenuContribution[];
  /** Draw it in a `Content` of `@radix-ui/react-dropdown-menu`, which bb shares with plugins. */
  readonly MenuEntry: ComponentType<ComposerMenuEntryProps>;
};

type PlainTarget<T> = T extends { kind: "workspace" }
  ? Omit<T, "experimental_ref"> & { ref?: string }
  : T;
export type LiveFileTarget = PlainTarget<ExperimentalLiveFileTarget>;
export const nativeTarget = (target: LiveFileTarget) =>
  withPreviewNames(target, ["ref"]) as ExperimentalLiveFileTarget;

export interface SidebarThread extends Omit<
  Plain<PluginSidebarThread>,
  "host"
> {
  /** The machine that the thread runs on, or null when it has none yet. */
  host: Plain<NonNullable<PluginSidebarThread["host"]>> | null;
}
export interface SidebarThreadsState extends Omit<
  Plain<PluginSidebarThreadsState>,
  "threads"
> {
  threads: readonly SidebarThread[];
}
type V1SidebarOptions = NonNullable<
  Parameters<PluginSdkApp["experimental_useSidebarThreads"]>[0]
>;
export type SidebarThreadsOptions = Plain<V1SidebarOptions>;
export const nativeSidebarOptions = (options: SidebarThreadsOptions) =>
  withPreviewNames(options, [
    "lifecycles",
    "paginateActive",
    "enabled",
    "projectFilter",
  ]) as V1SidebarOptions;

export type BbContext = Plain<V1BbContext>;
export type ThreadChatMessageReference = Plain<V1MessageReference>;
export type NavPanelProps = Plain<PluginNavPanelProps>;
export type ProviderOptionDescriptor = Plain<PluginProviderOptionDescriptor>;

export type ThreadRowMetadataProps<Data = undefined> = Omit<
  ExperimentalThreadRowMetadataProps<Data>,
  "thread"
> & { thread: SidebarThread };
export type ThreadRowMetadataDataInput = Omit<
  ExperimentalThreadRowMetadataDataInput,
  "threads"
> & { threads: readonly SidebarThread[] };
export type ThreadRowMetadataLineProps = Omit<
  ExperimentalThreadRowMetadataLineProps,
  "thread"
> & { thread: SidebarThread };
export type ThreadRowMetadataRegistration<Data = undefined> = Omit<
  ExperimentalThreadRowMetadataRegistration<Data>,
  "useData" | "component"
> & {
  useData?(input: ThreadRowMetadataDataInput): Data;
  component: ComponentType<ThreadRowMetadataProps<Data>>;
};

type WithPage<Props> = "experimental_search" extends keyof Props
  ? Omit<Props, "experimental_search"> & { search?: string }
  : Props;
type Part =
  | "component"
  | "sidebar"
  | "headerContent"
  | "headerTitle"
  | "trailing";
type PageField<K, F> = K extends "launcher"
  ? F extends object
    ? { [P in keyof F]: PageField<P, F[P]> }
    : F
  : K extends Part
    ? F extends ComponentType<infer Props>
      ? ComponentType<WithPage<Props>>
      : F
    : F extends (input: infer Input) => infer Result
      ? (input: WithPage<Input>) => Result
      : F;
/** An entry whose parts get the props of a page. */
export type PageEntry<T> = T extends unknown
  ? { [K in keyof T]: PageField<K, T[K]> }
  : never;

export type DiffProps = Plain<V1DiffProps>;
export const nativeDiff = (props: DiffProps) =>
  withPreviewNames(props, ["fullFileContents"]) as V1DiffProps;

type V1Document = NonNullable<V1MarkdownProps["experimental_document"]>;
type PlainDocument<T> = T extends { target: ExperimentalLiveFileTarget }
  ? Omit<T, "target"> & { target: PlainTarget<T["target"]> }
  : never;
export type MarkdownProps = Omit<Plain<V1MarkdownProps>, "document"> & {
  /** Resolve local links from this file. Without it, they go where a message's links go. */
  document?: PlainDocument<V1Document>;
};
export const nativeMarkdown = ({ document, ...props }: MarkdownProps) =>
  withPreviewNames(
    document === undefined
      ? props
      : {
          ...props,
          document: { ...document, target: nativeTarget(document.target) },
        },
    ["document", "message"],
  ) as V1MarkdownProps;

export type FileLinkProps = Omit<ExperimentalFileLinkProps, "target"> & {
  target: LiveFileTarget;
};
export const nativeFileLink = (
  props: FileLinkProps,
): ExperimentalFileLinkProps => ({
  ...props,
  target: nativeTarget(props.target),
});

export type ThreadActionsContextMenuProps =
  Plain<PluginThreadActionsContextMenuProps>;
export const nativeContextMenu = (props: ThreadActionsContextMenuProps) =>
  withPreviewNames(props, [
    "bulkThreads",
  ]) as PluginThreadActionsContextMenuProps;

/** An action on the messages of one ThreadChat. */
export type ThreadChatMessageAction = Omit<
  MessageActionRegistration,
  "surfaces" | "useData" | "run"
>;
export type ThreadChatProps = Omit<
  V1ThreadChatProps,
  "experimental_messageActions"
> & {
  /** Actions on the messages of this chat only. They come after the ones that plugins add everywhere. */
  messageActions?: readonly ThreadChatMessageAction[];
};
export const nativeChatActions = (
  actions: readonly ThreadChatMessageAction[] | undefined,
) =>
  actions?.map((action) =>
    nativeMessageAction(action as MessageActionRegistration<unknown>),
  ) as V1ThreadChatProps["experimental_messageActions"];

export type TabTargetReference<Target extends JsonValue> = Omit<
  ExperimentalTabTargetReference<Target>,
  "experimental_target"
> & { target: ExperimentalTabTargetReference<Target>["experimental_target"] };
export type FixedTabReference<Target extends JsonValue = never> = Plain<
  ExperimentalPluginFixedTabReference<Target>
>;
export const nativeTab = (tab: object) =>
  withPreviewNames(tab, ["target"]) as never;
