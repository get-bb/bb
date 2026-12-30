import { experimental_PluginRpcCallError } from "../rpc-contract.js";
import { invalidateTags, pluginTagScope } from "@bb/query-tags";
import { QueryClient } from "@tanstack/react-query";
import {
  createRpcQueryHooks,
  watchRpcStream,
  type RpcQueryHost,
} from "../internal/rpc-query-host.js";
import * as React from "react";
import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { act, render, type RenderResult } from "@testing-library/react";
import {
  type ExperimentalLazyComponent,
  type ExperimentalPageTitle,
  type ExperimentalThreadRequests,
  type BbContext,
  type ExperimentalPluginPanelPage,
  type BbNavigate,
  type BranchesState,
  type ComposerCustomization,
  type ComposerAttachment,
  type ComposerDraftSnapshot,
  type ComposerMention,
  type ComposerSelection,
  type ComposerSubmitOptions,
  type ComposerView,
  type ExperimentalTabRegistration,
  type ExperimentalAppOverlayRegistration,
  type InternalDoNotUseSetupGuideSectionRegistration,
  type ExperimentalSidebarNavigationActions,
  type ExperimentalSidebarNavigationTarget,
  type ExperimentalSidebarNavigationIconProps,
  type ExperimentalSidebarNavigationItem,
  type ExperimentalSidebarNavigationRegistration,
  type ExperimentalSidebarNavigationSplit,
  type ExperimentalSidebarNavigationState,
  type ExperimentalQuestionFormHost,
  type PluginAppDefinition,
  type PluginAppSetup,
  type ExperimentalClipboardContent,
  type ExperimentalSaveFileOutcome,
  type PluginCodeThemeState,
  type PluginContentScriptDisposer,
  type PluginContentScriptRegistration,
  type PluginComposerApi,
  type PluginComposerMention,
  type PluginComposerScope,
  type PluginComposerTextEffect,
  type PluginComposerThreadRowStatus,
  type PluginHomepageSectionRegistration,
  type PluginCommandRegistration,
  type ExperimentalComposerCommandRegistration,
  type PluginMessageActionRegistration,
  type ExperimentalMessageMetadataRegistration,
  type PluginMessageDirectiveRegistration,
  type ExperimentalCodeFenceRendererRegistration,
  type PluginDiffRendererRegistration,
  type ExperimentalComposerRegistration,
  type ExperimentalComposerRendererApi,
  type ExperimentalComposerCommandSearch,
  type ExperimentalComposerContributions,
  type ExperimentalComposerMentionSearch,
  type ExperimentalComposerRootProps,
  type ExperimentalComposerPopupProps,
  type ExperimentalComposerMenuEntryProps,
  type ExperimentalVoiceInputButtonProps,
  type ExperimentalVoiceRecordingBarProps,
  type ExperimentalFailedVoiceRecordingsProps,
  type ExperimentalShortcutHintProps,
  type ExperimentalShortcutPresentation,
  type ExperimentalImageLightboxProps,
  type ExperimentalPromptMentionIconProps,
  type ExperimentalPromptMentionClipboardPill,
  type ExperimentalPromptMentionPresentation,
  type ExperimentalComposerMentionTarget,
  type ExperimentalWideBlockProps,
  type ExperimentalPluginIconProps,
  type ExperimentalThreadTitleTextProps,
  type PluginNewThreadPanelActionRegistration,
  type PluginPendingInteractionRegistration,
  type ExperimentalIconRegistration,
  type PluginTimelineRendererRegistration,
  type PluginRealtimeConnectionState,
  type PluginRpcClient,
  type PluginSdkApp,
  type PluginSettingsSectionRegistration,
  type PluginSettingsState,
  type PluginSidebarFooterActionRegistration,
  type PluginSidebarThreadActions,
  type PluginBrowserBbSdk,
  type PluginEnvironmentProvidersState,
  type PluginSidebarSplitLayout,
  type PluginSidebarThreadDraftState,
  type PluginSidebarThreadRowStatus,
  type PluginSidebarThreadShortcut,
  type PluginSidebarThreadSplit,
  type PluginProvidersState,
  type ExperimentalThreadState,
  type ExperimentalEnvironmentState,
  type ExperimentalThreadStorageFilesState,
  type PluginSidebarThreadsState,
  type PluginSourceCodeRendererRegistration,
  type ExperimentalTerminalRendererRegistration,
  type ExperimentalThreadContextSegmentRegistration,
  type ExperimentalCollapsibleStackCardProps,
  type ExperimentalThreadInfoRowRegistration,
  type ExperimentalThreadInfoSectionRegistration,
  type ExperimentalThreadHeaderRowRegistration,
  type ExperimentalThreadRailRegistration,
  type ExperimentalThreadRailOutlineRegistration,
  type ExperimentalConversationOutline,
  type ExperimentalConversationOutlineItem,
  type ExperimentalTimelineViewport,
  type ExperimentalThreadHeaderTitleRegistration,
  type ExperimentalThreadContextCardRowRegistration,
  type ExperimentalThreadContextCardRowProps,
  type ExperimentalPanelTabIconProps,
  type ExperimentalPanelTabs,
  type ExperimentalInfoSectionProps,
  type ExperimentalThreadTabProps,
  type ExperimentalThreadInfoEnvironmentRowsProps,
  type ExperimentalSearchPickerOptionsArgs,
  type ExperimentalDetailRowProps,
  type ExperimentalInfoListProps,
  type ExperimentalInfoListRowProps,
  type PluginThreadActionEntry,
  type PluginThreadActionRegistration,
  type PluginThreadActionRegistrationInfo,
  type PluginThreadActionsContextMenuProps,
  type PluginThreadActionsMenuProps,
  type PluginThreadStatusGlyphProps,
  type ExperimentalThreadRowMetadataLineProps,
  type ExperimentalThreadRowMetadataRegistration,
  type PluginThreadActionsOptions,
  type ExperimentalPluginBrowserToolbarActionRegistration,
  type PluginThreadListRegistration,
  type PluginRpcContract,
  type StandardSchemaV1,
  type PluginRpcResult,
  type StandardSchemaV1InferInput,
  type MarkdownProps,
  type UrlLinkProps,
  type ExperimentalFileLinkProps,
  type ExperimentalFileOpenOptions,
  type ExperimentalSettingsTarget,
  type ExperimentalFilePreviewFile,
  type ExperimentalFilePreviewOptions,
  type ExperimentalFilePreviewProps,
  type ExperimentalLiveFileTarget,
  type ExperimentalServers,
  type ExperimentalFixedTabTargetState,
  type ExperimentalOpenTabOptions,
  type ExperimentalPanelController,
  type ExperimentalPluginFixedTabReference,
  type NewThreadComposerProps,
  type FollowUpComposerProps,
  type BranchPickerProps,
  type CheckoutState,
  type ExperimentalPermissionModePickerProps,
  type ExperimentalProviderModelPickerProps,
  type ExperimentalVoiceInputTextareaProps,
  type PluginEnvironmentProviderInputsRegistration,
  type PluginMachineProviderInputsRegistration,
  type ExperimentalThreadChatMessageAction,
  type ThreadChatProps,
  type DiffProps,
  type SourceCodeProps,
  type JsonValue,
} from "@get-bb/plugin-sdk";
import {
  isMacKeyboardPlatform,
  matchesAppShortcutKey,
  pluginIdSchema,
} from "@bb/domain";
import {
  assertTestMessageSeq,
  assertTestSettingsTarget,
  testSettingsHref,
  testThreadHref,
} from "./navigation-hrefs.js";
import { sliceUtf16Head } from "@bb/text-utils";
import { isComposerDraftEmpty } from "../internal/composer-view.js";
import { serviceOwner, type GraphService } from "../internal/graph-contract.js";
import {
  appendComposerDraft,
  appendQuoteToComposerDraft,
  createComposerHandleBinding,
  reconcileComposerMentions,
  type ComposerHandleTarget,
} from "../internal/composer-handle.js";
import { withPlainNames } from "../internal/preview-names.js";
import { composerDraftFromInsertParts } from "../internal/composer-draft-transforms.js";
import { normalizePluginThreadRowStatus } from "../internal/composer-customization-validation.js";
import { normalizeExperimentalFileOpenOptions } from "../internal/file-navigation-validation.js";
import { experimental_THREAD_ACTION_GROUPS } from "../thread-action-groups.js";
import { experimental_MESSAGE_ACTION_GROUPS } from "../message-action-groups.js";
import { experimental_resolveThreadStatus } from "../internal/thread-status.js";
import { experimental_threadDisplayTitle } from "../thread-display-title.js";
import { experimental_machineIconName } from "../machine-icon-name.js";
import { experimental_matchFileName } from "../file-name-match.js";
import {
  parseMcpElicitation,
  validateMcpFormContent,
} from "../internal/mcp-elicitation.js";
import { makeActionContext } from "./fixtures.js";
import {
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "../thread-info-groups.js";
import {
  appActions,
  scopeAppActions,
  appRealtime,
  createClientRegistry,
  collectPluginAppRegistrations,
  type CollectedPluginCommandRegistration,
  type CollectedPluginProviderIconRegistration,
  type CollectedExperimentalSidebarFooterItem,
} from "../internal/plugin-app-collector.js";
import { corePart, runPart } from "../internal/graph-app.js";

/**
 * `@get-bb/plugin-sdk/testing/app` — the frontend plugin test harness. Tests a
 * plugin's `app.tsx` source directly under vitest + jsdom, without the bb
 * host or the esbuild bundle:
 *
 * - {@link installTestPluginRuntime} fills `globalThis.__bbPluginRuntime.
 *   pluginSdkApp` with a test implementation of the `@get-bb/plugin-sdk/app`
 *   surface (the same seam `bb plugin build` shims to the real app). The
 *   `@get-bb/plugin-sdk/app` exports look the runtime up when they are called
 *   or rendered, so import order does not matter: install the runtime any time
 *   before the first hook runs ({@link loadPluginApp} and {@link renderSlot}
 *   install it for you).
 * - {@link loadPluginApp} runs the definition's setup against a validating
 *   collector (ported from the BB app's interpreter, same error messages)
 *   and returns the typed slot registrations.
 * - {@link renderSlot} mounts one registration's component with mock hook
 *   backends: rpc as a method→handler map with a call log, realtime as a
 *   channel you can push events into, settings/context as plain values, and
 *   navigate/composer as recorders. Its `behavior`, `inspection`, and
 *   `lifecycle` views separate host inputs, assertions, and mount controls;
 *   the existing direct members remain aliases.
 *
 * Add `// @vitest-environment jsdom` to test files using renderSlot.
 */

// ---------------------------------------------------------------------------
// The test-side hook environment (one per renderSlot mount).
// ---------------------------------------------------------------------------

export interface RpcCall {
  method: string;
  input: unknown;
}
/** One recorded `useSdk()` call, as `"<area>.<method>"` plus its arguments. */
export interface SdkCall {
  method: string;
  args: unknown[];
}
type PluginSdkFakeTree<T> = {
  [Key in keyof T]?: T[Key] extends (...args: never[]) => unknown
    ? T[Key]
    : PluginSdkFakeTree<T[Key]>;
};

/**
 * Nested partial fakes for `useSdk()`, mirroring the client's areas and
 * sub-areas (`{ threads: { queuedMessages: { create } } }`). Provide only the
 * methods the slot calls; a call to anything else throws with the missing
 * dot-path so the test fails loudly instead of returning undefined.
 */
export type PluginSdkTestFakes = PluginSdkFakeTree<PluginBrowserBbSdk>;
export type NavigateCall =
  | {
      method: "toThread";
      threadId: string;
      options?: Parameters<BbNavigate["toThread"]>[1];
    }
  | { method: "toProject"; projectId: string }
  | {
      method: "toPluginPanel";
      path: string;
      options?: Parameters<BbNavigate["toPluginPanel"]>[1];
    }
  | {
      method: "toCompose";
      options?: Parameters<BbNavigate["toCompose"]>[0];
    }
  | { method: "openUrl"; url: string }
  | {
      method: "experimental_openFilePreview";
      options: ExperimentalFilePreviewOptions;
    }
  | {
      method: "experimental_openFileExternally";
      options: ExperimentalFileOpenOptions;
    }
  | {
      method: "experimental_openTerminal";
      options: Parameters<BbNavigate["experimental_openTerminal"]>[0];
    }
  | { method: "experimental_toPluginManagement"; pluginId: string }
  | {
      method: "experimental_toSettings";
      target?: ExperimentalSettingsTarget;
    };

interface RetiredActionTabOpenOptions {
  actionId: string;
  title?: string;
  params?: JsonValue;
}

interface RetiredFixedTabOpenCall {
  surface: { kind: "current" };
  panelId?: string;
  tabId: string;
  target?: JsonValue;
}

type RetiredTabOpenOptions = {
  surface: { kind: "current" };
} & ExperimentalOpenTabOptions;

interface RetiredRenderSlotOptions {
  openThreadPanel?: (options: RetiredActionTabOpenOptions) => boolean;
  experimental_openFixedTab?: (call: RetiredFixedTabOpenCall) => boolean;
  experimental_openTab?: (call: RetiredTabOpenOptions) => boolean;
}

type ExperimentalPanelCall =
  | {
      method: "openTab" | "toggleTab";
      options: ExperimentalOpenTabOptions;
    }
  | { method: "selectTab" | "closeTab"; key: string }
  | { method: "close" };

export interface ComposerLog {
  /** Latest plain text in this isolated composer scope. */
  readonly text: string;
  /**
   * Latest text and mention pills, as `useComposer().draft` reports them.
   * The harness composer has no caret, so cursor inserts land at the end.
   */
  readonly draft: ComposerDraftSnapshot;
  /** The key `useComposer().key` reports for the current scope. */
  readonly key: string;
  /** Latest host-provided composer scope. */
  readonly scope: PluginComposerScope;
  /** Current picker snapshot, or null for a composer without pickers. */
  readonly selection: ComposerSelection | null;
  /** Latest host-provided attachment count exposed through `useComposerView()`. */
  readonly attachmentCount: number;
  /** Latest host-rendered text effect requested by the plugin. */
  textEffect: PluginComposerTextEffect | null;
  textEffectCalls: Array<PluginComposerTextEffect | null>;
  /** Whether this plugin currently holds the composer input lock. */
  inputLocked: boolean;
  inputLockCalls: boolean[];
  quotes: string[];
  mentions: PluginComposerMention[];
  focusCount: number;
  /**
   * Every `submit` the plugin ran, in order. The harness composer has no
   * submit pipeline of its own, so it records the options and clears the
   * draft — enough to assert what a picker scheduled and that it tidied up.
   */
  submits: ComposerSubmitOptions[];
  /**
   * Every `setSelection` the harness composer accepted, in order. The
   * harness has no pickers of its own, so it merges accepted fields into
   * its current selection and returns that snapshot. A thread drops
   * project and environment because it has no pickers for them. The
   * queued-message scope rejects, as the app does.
   */
  selections: ComposerSelection[];
}

interface TestComposerStore {
  api: PluginComposerApi;
  apiList: readonly PluginComposerApi[];
  getAttachmentCount(): number;
  getLayout(): "expanded" | "compact";
  getRun(): { isRunning: boolean; isSubmitting: boolean };
  getScope(): PluginComposerScope;
  getText(): string;
  getVersionSnapshot(): number;
  subscribe(listener: () => void): () => void;
}

const appContexts = new WeakMap<object, object>();
/** The slot that answers a loaded app's remote calls: the last one rendered. */
type SystemSnapshot = ReturnType<
  ReturnType<import("../system.js").AppSystem["observe"]>["getSnapshot"]
>;
interface AppSlotLink {
  system?: SystemSnapshot;
  /** The test answers calls to plugins itself, so a rendered slot only lends its SDK. */
  remote?: boolean;
  current?: RpcQueryHost;
  sdk?: PluginBrowserBbSdk;
  /** Each rendered slot starts with an empty cache, like its own app. */
  forget(): void;
  /** Replace the app services that other plugins provide. */
  provide(models: Readonly<Record<string, object>>): void;
}
const slotLinks = new WeakMap<object, AppSlotLink>();
const signalSinks = new WeakMap<
  object,
  (channel: string, payload: unknown) => void
>();
interface SlotEnv {
  appContext: object | undefined;
  rpcQueryHost: RpcQueryHost;
  rpcClient: PluginRpcClient;
  rpcCalls: RpcCall[];
  realtimeHandlers: Map<string, Set<(payload: unknown) => void>>;
  realtimeConnection: TestRealtimeConnectionStore;
  settingsState: PluginSettingsState;
  bbContext: BbContext;
  pluginId: string;
  questionFormHost: ExperimentalQuestionFormHost;
  navigate: BbNavigate;
  navigateCalls: NavigateCall[];
  appPanel: ExperimentalPanelController;
  panelTabs: ExperimentalPanelTabs;
  commandShortcuts: Readonly<Record<string, ExperimentalShortcutPresentation>>;
  fixedTabTarget: TestFixedTabTargetStore;
  composer: TestComposerStore;
  composerLog: ComposerLog;
  sidebarThreads: PluginSidebarThreadsState;
  sidebarActions: PluginSidebarThreadActions;
  sidebarActionCalls: SidebarActionCall[];
  sidebarNavigation: ExperimentalSidebarNavigationState;
  sidebarNavigationCalls: SidebarNavigationCall[];
  environmentArchiveCalls: string[];
  threadRequestCalls: ExperimentalThreadRequestCall[];
  threadActions: TestThreadActionsResolver;
  threadBulkActions: TestThreadBulkActionsResolver;
  threadActionRegistrations: readonly PluginThreadActionRegistrationInfo[];
  sidebarDraftThreadIds: ReadonlySet<string>;
  threadStates: ReadonlyMap<string, ExperimentalThreadState>;
  conversationOutlines: Readonly<Record<string, TestConversationOutlines>>;
  timelineViewport: ExperimentalTimelineViewport | null;
  environmentStates: ReadonlyMap<string, ExperimentalEnvironmentState>;
  threadStorageFiles: ReadonlyMap<string, ExperimentalThreadStorageFilesState>;
  experiments: ReadonlySet<string>;
  threadExtensionStates: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  sidebarRowStatuses: ReadonlyMap<string, PluginSidebarThreadRowStatus>;
  sidebarShortcuts: ReadonlyMap<string, PluginSidebarThreadShortcut>;
  sidebarSplitLayout: PluginSidebarSplitLayout | null;
  composerRenderer: ExperimentalComposerRendererApi | null;
  environmentProviders: PluginEnvironmentProvidersState;
  sdk: PluginBrowserBbSdk;
  sdkCalls: SdkCall[];
  providers: PluginProvidersState;
  codeTheme: PluginCodeThemeState;
  canOpenFileExternally: (target: ExperimentalLiveFileTarget) => boolean;
  filePreview: (
    target: ExperimentalLiveFileTarget,
  ) => ExperimentalFilePreviewFile | null;
  tabVisible: boolean;
  servers: ExperimentalServers | null;
  branchesState: BranchesState;
  checkoutState: CheckoutState;
}

interface TestFixedTabTargetStore {
  clear(sequence: number): void;
  getSnapshot(): {
    panelId: string | null;
    sequence: number;
    tabId: string;
    target: JsonValue;
  } | null;
  subscribe(listener: () => void): () => void;
}

/**
 * What `experimental_useThreadActions(thread)` returns in a test, in menu
 * order; the host's own actions are not emulated. `requestRename` is the
 * caller's rename editor (a no-op when it passed none), for entries whose
 * `run` renames. `thread` is what the plugin passed, as the host reads only
 * its `id`. The fake applies `keys`. Omitted → an empty list. The fake
 * `experimental_ThreadActionsMenu` opens on a trigger click and the fake
 * context menu on right-click; each lists these entries and its `inline`
 * items as `menuitem` buttons, and closes after one runs (calling
 * `onOpenChange(false)` and `onCloseAutoFocus`).
 */
export type TestThreadActionsResolver = (
  thread: { id: string },
  options: { requestRename(threadId: string): void },
) => readonly PluginThreadActionEntry[];

/**
 * What the fake `experimental_ThreadActionsContextMenu` lists when its
 * `experimental_bulkThreads` has two or more threads, in menu order; the host's
 * own actions are not emulated. That menu is labelled `Actions for N threads`,
 * lists these entries and its `inline` items as `menuitem` buttons, closes
 * after one runs, and calls `onEscapeKeyDown` and closes on Escape. Omitted →
 * an empty list.
 */
export type TestThreadBulkActionsResolver = (
  threads: readonly { id: string }[],
) => readonly PluginThreadActionEntry[];

/** One recorded `experimental_useThreadRequests()` call. */
export interface ExperimentalThreadRequestCall {
  method: keyof ExperimentalThreadRequests;
  threadIds: string[];
}

function recordThreadRequests(
  calls: ExperimentalThreadRequestCall[],
): ExperimentalThreadRequests {
  return {
    async requestArchive(threadIds) {
      calls.push({ method: "requestArchive", threadIds: [...threadIds] });
    },
    async requestDelete(threadIds) {
      calls.push({ method: "requestDelete", threadIds: [...threadIds] });
    },
  };
}

/** @internal One recorded `experimental_useSidebarThreadActions()` call; kept for plugins built against older SDKs. */
export interface SidebarActionCall {
  method: keyof PluginSidebarThreadActions;
  threadId?: string;
  environmentId?: string;
  options?: Record<string, unknown>;
  title?: string;
  pinned?: boolean;
  read?: boolean;
}

/**
 * One recorded `experimental_useSidebarNavigation()` action, or a split drag
 * started from `experimental_useSidebarNavigationSplit()` (`beginSplitDrag`).
 */
export interface SidebarNavigationCall {
  method: keyof ExperimentalSidebarNavigationActions | "beginSplitDrag";
  itemId?: string;
  itemIds?: string[];
  isVisible?: boolean;
  target?: ExperimentalSidebarNavigationTarget;
}

function TestSidebarNavigationIcon({
  icon,
  className,
}: ExperimentalSidebarNavigationIconProps) {
  return (
    <span
      aria-hidden="true"
      className={className}
      data-sidebar-navigation-icon={
        icon.kind === "host" ? icon.name : `${icon.pluginId}/${icon.icon ?? ""}`
      }
    />
  );
}

function testComposerKey(scope: PluginComposerScope): string {
  switch (scope.kind) {
    case "thread":
      return `test-composer:thread:${scope.threadId}`;
    case "queued-message":
      return `test-composer:queued-message:${scope.threadId}:${scope.queuedMessageId}`;
    case "new-thread":
      return `test-composer:new-thread:${scope.projectId ?? ""}`;
    case "threads":
      return `test-composer:threads:${scope.threadIds.join(",")}`;
  }
}

function testComposerMentionText(mention: ComposerMention): string {
  switch (mention.kind) {
    case "thread":
      return `@thread:${mention.threadId}`;
    case "project":
      return `@project:${mention.projectId}`;
    case "section":
      return `@section:${mention.sectionId}`;
    case "command":
      return `${mention.trigger}${mention.name}`;
    case "plugin":
    case "attachment":
      return `@${mention.label}`;
    case "path": {
      const path =
        mention.source === "thread-storage"
          ? `thread-storage:${mention.path}`
          : mention.path;
      return `@${path}${mention.entryKind === "directory" && !path.endsWith("/") ? "/" : ""}`;
    }
  }
}

function createSdkFakeNode(
  provided: unknown,
  path: string,
  calls: SdkCall[],
): unknown {
  const callable = function sdkFakeNode() {};
  return new Proxy(callable, {
    apply(_target, _thisArg, args: unknown[]) {
      calls.push({ method: path, args });
      if (typeof provided !== "function") {
        throw new Error(
          `no sdk fake for "${path}" — add it to renderSlot options.sdk`,
        );
      }
      return (provided as (...input: unknown[]) => unknown)(...args);
    },
    get(_target, key) {
      if (typeof key !== "string" || key === "then") return undefined;
      const next =
        provided !== null &&
        typeof provided === "object" &&
        !Array.isArray(provided)
          ? (provided as Record<string, unknown>)[key]
          : undefined;
      return createSdkFakeNode(
        next,
        path === "" ? key : `${path}.${key}`,
        calls,
      );
    },
  });
}

function createSdkFake(
  fakes: PluginSdkTestFakes,
  calls: SdkCall[],
): PluginBrowserBbSdk {
  return createSdkFakeNode(fakes, "", calls) as PluginBrowserBbSdk;
}

function TestThreadTitle({ threadId }: { threadId: string }) {
  const env = useSlotEnv("ThreadTitle");
  const thread = env.sidebarThreads.threads.find((row) => row.id === threadId);
  if (thread === undefined) return null;
  return <span data-thread-title={threadId}>{thread.displayTitle}</span>;
}

/**
 * `experimental_ThreadStatusGlyph` draws nothing for "none" without a row
 * status, and otherwise exposes what the row asked for as data attributes:
 * the indicator (or "archived"), the row status label and tone, and the size.
 */
function TestThreadStatusGlyph({
  indicator,
  archived = false,
  rowStatus = null,
  hideIdleDraftLabel = false,
  size = "default",
}: PluginThreadStatusGlyphProps) {
  if (!archived && indicator === "none" && rowStatus === null) return null;
  return (
    <span
      data-thread-status-glyph={archived ? "archived" : indicator}
      data-row-status={rowStatus?.label}
      data-row-status-tone={rowStatus?.tone}
      data-hide-idle-draft-label={hideIdleDraftLabel ? "" : undefined}
      data-size={size}
    />
  );
}

/**
 * `experimental_ThreadRowMetadata` marks where a row renders other plugins' row
 * items; the test runtime knows no other plugins, so it renders a marker.
 */
function TestThreadRowMetadata({
  thread,
}: ExperimentalThreadRowMetadataLineProps) {
  return <span data-thread-row-metadata={thread.id} />;
}

function SlotLifecycleGuard({
  children,
  onUnmount,
}: {
  children: ReactNode;
  onUnmount: () => void;
}) {
  useEffect(() => () => onUnmount(), [onUnmount]);
  return children;
}

interface TestRealtimeConnectionStore {
  getSnapshot(): PluginRealtimeConnectionState;
  subscribe(listener: () => void): () => void;
  setState(state: PluginRealtimeConnectionState): void;
}

const SlotEnvContext = createContext<SlotEnv | null>(null);

const NO_THREAD_ACTIONS: TestThreadActionsResolver = () => [];
const NO_THREAD_BULK_ACTIONS: TestThreadBulkActionsResolver = () => [];
const NO_THREAD_ACTION_REGISTRATIONS: readonly PluginThreadActionRegistrationInfo[] =
  [];

function noRenameEditor(): void {}

function useTestThreadActions(
  hook: string,
  thread: { id: string },
  options?: PluginThreadActionsOptions,
): readonly PluginThreadActionEntry[] {
  const entries = useSlotEnv(hook).threadActions(thread, {
    requestRename: options?.requestRename ?? noRenameEditor,
  });
  const keys = options?.keys;
  if (keys === undefined) return entries;
  return keys.flatMap((key) => {
    const entry = entries.find((candidate) => candidate.key === key);
    return entry === undefined ? [] : [entry];
  });
}

function TestThreadActionsMenuItems({
  hook,
  thread,
  inline = [],
  requestRename,
  onClose,
}: {
  hook: string;
  thread: { id: string };
  inline?: PluginThreadActionsMenuProps["inline"];
  requestRename?: (threadId: string) => void;
  onClose: () => void;
}) {
  const rename = requestRename ?? noRenameEditor;
  const entries = useTestThreadActions(hook, thread, { requestRename: rename });
  return (
    <TestThreadActionRows
      label="Thread actions"
      entries={entries}
      inline={inline}
      rename={rename}
      onClose={onClose}
    />
  );
}

function TestThreadActionRows({
  label,
  entries,
  inline,
  rename,
  onClose,
  onKeyDown,
}: {
  label: string;
  entries: readonly PluginThreadActionEntry[];
  inline: NonNullable<PluginThreadActionsMenuProps["inline"]>;
  rename: (threadId: string) => void;
  onClose: () => void;
  onKeyDown?: (event: ReactKeyboardEvent) => void;
}) {
  const rows = [
    ...entries.map((entry) => ({
      key: entry.key,
      action: entry.action,
      run: () => entry.action.run(),
    })),
    ...inline.map((item) => ({
      key: item.key,
      action: item.action,
      run: () => item.action.run({ requestRename: rename }),
    })),
  ];
  return (
    <div role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {rows.map((row) => (
        <button
          key={row.key}
          type="button"
          role="menuitem"
          data-thread-action={row.key}
          disabled={row.action.disabled}
          onClick={() => {
            void row.run();
            onClose();
          }}
        >
          {row.action.label}
        </button>
      ))}
    </div>
  );
}

function useTestMenuOpenState({
  onOpenChange,
  onCloseAutoFocus,
}: {
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [open, setOpen] = useState(false);
  return {
    open,
    show: () => {
      setOpen(true);
      onOpenChange?.(true);
    },
    close: () => {
      setOpen(false);
      onOpenChange?.(false);
      onCloseAutoFocus?.(new Event("focus", { cancelable: true }));
    },
  };
}

const TEST_TRIGGER_HOST_CLASS = "bb-test-thread-actions-trigger";

function TestThreadActionsMenu({
  thread,
  trigger,
  inline,
  requestRename,
  onOpenChange,
  onCloseAutoFocus,
}: PluginThreadActionsMenuProps) {
  const menu = useTestMenuOpenState({ onOpenChange, onCloseAutoFocus });
  const triggerElement = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const element = triggerElement.current;
    if (element?.getAttribute("aria-haspopup") !== "menu") {
      throw new Error(
        "experimental_ThreadActionsMenu: `trigger` must spread the props and ref it receives onto the button it renders, or the menu never opens",
      );
    }
    if (!element.classList.contains(TEST_TRIGGER_HOST_CLASS)) {
      throw new Error(
        "experimental_ThreadActionsMenu: `trigger` replaced the host's className; merge props.className into its own",
      );
    }
  });
  return (
    <span data-testid="bb-thread-actions-menu" data-thread-id={thread.id}>
      {trigger({
        ref: triggerElement,
        type: "button",
        className: TEST_TRIGGER_HOST_CLASS,
        "aria-haspopup": "menu",
        "aria-expanded": menu.open,
        onClick: menu.show,
      })}
      {menu.open ? (
        <TestThreadActionsMenuItems
          hook="experimental_ThreadActionsMenu"
          thread={thread}
          inline={inline}
          requestRename={requestRename}
          onClose={menu.close}
        />
      ) : null}
    </span>
  );
}

function TestThreadActionsContextMenu({
  thread,
  children,
  inline = [],
  requestRename,
  onOpenChange,
  onCloseAutoFocus,
  onEscapeKeyDown,
  disabled,
  dragging,
  experimental_bulkThreads,
}: PluginThreadActionsContextMenuProps) {
  const menu = useTestMenuOpenState({ onOpenChange, onCloseAutoFocus });
  const resolveSelection = useSlotEnv(
    "experimental_ThreadActionsContextMenu",
  ).threadBulkActions;
  const selection =
    experimental_bulkThreads !== undefined &&
    experimental_bulkThreads.length > 1
      ? experimental_bulkThreads
      : null;
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape") return;
    onEscapeKeyDown?.(event.nativeEvent);
    menu.close();
  };
  return (
    <div
      data-testid="bb-thread-actions-context-menu"
      data-thread-id={thread.id}
      data-selection-thread-ids={
        selection === null
          ? undefined
          : selection.map((target) => target.id).join(" ")
      }
      data-disabled={disabled === true ? "true" : "false"}
      data-dragging={dragging === true ? "true" : "false"}
      className="contents"
      onContextMenu={(event) => {
        if (disabled === true || dragging === true) return;
        event.preventDefault();
        menu.show();
      }}
    >
      {children}
      {menu.open && selection !== null ? (
        <TestThreadActionRows
          label={`Actions for ${selection.length} threads`}
          entries={resolveSelection(selection)}
          inline={inline}
          rename={requestRename ?? noRenameEditor}
          onClose={menu.close}
          onKeyDown={onKeyDown}
        />
      ) : null}
      {menu.open && selection === null ? (
        <TestThreadActionsMenuItems
          hook="experimental_ThreadActionsContextMenu"
          thread={thread}
          inline={inline}
          requestRename={requestRename}
          onClose={menu.close}
        />
      ) : null}
    </div>
  );
}

function always<T>(value: T) {
  return { getSnapshot: () => value, subscribe: () => () => {} };
}
const LOADING = Object.freeze({ status: "loading", data: null });
const NO_PROVIDERS = Object.freeze({
  status: "ready",
  data: Object.freeze([]),
});
const noProviders: import("../providers.js").AppProviders = {
  observe: () => always(NO_PROVIDERS),
  models: () => always(LOADING),
  state: () => always(LOADING),
  usage: () => always(LOADING),
};

/** A thread's outline items per role, for `conversationOutlines`. */
export interface TestConversationOutlines {
  user?: readonly ExperimentalConversationOutlineItem[];
  assistant?: readonly ExperimentalConversationOutlineItem[];
}

const NO_OUTLINE_ITEMS: readonly ExperimentalConversationOutlineItem[] =
  Object.freeze([]);

const emptyThreads = {
  observe: () => ({
    getSnapshot: () => NOT_FOUND_THREAD,
    subscribe: () => () => {},
  }),
};
const NOT_FOUND_THREAD: ExperimentalThreadState = Object.freeze({
  status: "notFound",
  thread: null,
});
const NOT_FOUND_ENVIRONMENT: ExperimentalEnvironmentState = Object.freeze({
  status: "notFound",
  environment: null,
});
const LOADING_THREAD_STORAGE_FILES: ExperimentalThreadStorageFilesState =
  Object.freeze({ status: "loading", files: null });

function useSlotEnv(hook: string): SlotEnv {
  const env = useContext(SlotEnvContext);
  if (!env) {
    throw new Error(
      `${hook}() needs the test slot environment — mount the component via renderSlot(...) from @get-bb/plugin-sdk/testing/app`,
    );
  }
  return env;
}

// ---------------------------------------------------------------------------
// The fake @get-bb/plugin-sdk/app runtime.
// ---------------------------------------------------------------------------

/** Same shape (and checks) as the BB app's real definePluginApp. */
function definePluginApp(setup: PluginAppSetup): PluginAppDefinition {
  if (typeof setup !== "function") {
    throw new Error("definePluginApp expects a setup function");
  }
  return Object.freeze({ __bbPluginApp: true as const, setup });
}

function isPluginAppDefinition(value: unknown): value is PluginAppDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { __bbPluginApp?: unknown }).__bbPluginApp === true &&
    typeof (value as { setup?: unknown }).setup === "function"
  );
}

/**
 * Stand-in for the host-owned ThreadChat component: a recognizable stub that
 * records every public prop as a data attribute so plugin tests can assert
 * what their slot component passed without the real chat engine.
 * `leadingContent` renders inside the stub. Every
 * `experimental_messageActions` id is listed in `data-message-actions`, and
 * each entry's `experimental_item` is evaluated for one synthetic assistant
 * message in the chat's thread with a {@link makeActionContext} context, a
 * null composer, no Edit request and undefined `data`. An action it returns
 * renders as a button (`data-testid="bb-thread-chat-experimental-action-<id>"`)
 * labelled with its `label` that runs it as an inline-button invocation, so
 * plugin tests can drive the action without the real timeline.
 */
function TestThreadChatMessageAction({
  threadId,
  action,
}: {
  threadId: string;
  action: ExperimentalThreadChatMessageAction;
}) {
  const item =
    action.experimental_item?.({
      ...makeActionContext(),
      composer: null,
      message: {
        id: "test-message",
        threadId,
        role: "assistant",
        text: "test message text",
        sourceSeqEnd: 1,
        experimental_messageSeq: 1,
        experimental_settled: true,
        experimental_attachments: [],
        experimental_imageUrls: [],
      },
      requestEdit: null,
      data: undefined,
    }) ?? null;
  if (item === null) return null;
  return (
    <button
      type="button"
      disabled={item.disabled === true}
      data-testid={`bb-thread-chat-experimental-action-${action.id}`}
      onClick={() => {
        void item.run({ invokedFrom: "button", confirm: () => {} });
      }}
    >
      {item.label}
    </button>
  );
}

function TestThreadChat({
  threadId,
  variant = "full",
  layout = "contained",
  focusRequest,
  permissionPolicy = "inherit",
  className,
  leadingContent,
  experimental_messageActions,
}: ThreadChatProps) {
  return (
    <div
      data-testid="bb-thread-chat"
      data-thread-id={threadId}
      data-variant={variant}
      data-layout={layout}
      data-focus-request={focusRequest ?? 0}
      data-permission-policy={permissionPolicy}
      data-message-actions={(experimental_messageActions ?? [])
        .map((action) => action.id)
        .join(" ")}
      className={className}
    >
      {leadingContent === undefined ? null : (
        <div data-testid="bb-thread-chat-leading-content">{leadingContent}</div>
      )}
      ThreadChat stub ({threadId})
      {(experimental_messageActions ?? []).map((action) => (
        <TestThreadChatMessageAction
          key={action.id}
          threadId={threadId}
          action={action}
        />
      ))}
    </div>
  );
}

/**
 * Stand-in for the host-owned Markdown renderer: emits the raw source in a
 * recognizable wrapper so plugin tests can assert what content they passed
 * without the real renderer.
 */
function TestMarkdown({ content, className }: MarkdownProps) {
  return (
    <div data-testid="bb-markdown" className={className}>
      {content}
    </div>
  );
}

/** Anchor-faithful stand-in backed by the same navigation recorder as the hook. */
function TestUrlLink({
  href,
  onClick,
  rel,
  target,
  ...anchorProps
}: UrlLinkProps) {
  const navigate = useSlotEnv("UrlLink").navigate;
  const normalizedTarget = target?.toLowerCase();
  const opensNewBrowsingContext =
    normalizedTarget !== undefined &&
    normalizedTarget !== "" &&
    normalizedTarget !== "_self" &&
    normalizedTarget !== "_parent" &&
    normalizedTarget !== "_top" &&
    normalizedTarget !== "_unfencedtop";
  const relTokens = rel?.split(/\s+/u).filter(Boolean) ?? [];
  const normalizedRelTokens = relTokens.map((token) => token.toLowerCase());
  const resolvedRel =
    opensNewBrowsingContext && !normalizedRelTokens.includes("opener")
      ? [
          ...relTokens,
          ...(normalizedRelTokens.includes("noopener") ? [] : ["noopener"]),
          ...(normalizedRelTokens.includes("noreferrer") ? [] : ["noreferrer"]),
        ].join(" ")
      : rel;
  return (
    <a
      {...anchorProps}
      href={href}
      target={target}
      rel={resolvedRel}
      onClick={(event: ReactMouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.currentTarget.hasAttribute("download") ||
          event.currentTarget.hasAttribute("target")
        ) {
          return;
        }
        if (navigate.openUrl(href)) event.preventDefault();
      }}
    />
  );
}

/** Anchor-faithful file-link stand-in backed by the navigation recorder. */
function TestFileLink({
  target,
  location = null,
  onClick,
  ...anchorProps
}: ExperimentalFileLinkProps) {
  const navigate = useSlotEnv("experimental_FileLink").navigate;
  const options = normalizeExperimentalFileOpenOptions({ target, location });
  const href =
    options === null
      ? undefined
      : `./${encodeURIComponent(options.target.path)}`;
  return (
    <a
      {...anchorProps}
      href={href}
      onClick={(event: ReactMouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        if (
          options === null ||
          event.defaultPrevented ||
          event.button !== 0 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.currentTarget.hasAttribute("download")
        ) {
          return;
        }
        event.preventDefault();
        navigate.experimental_openFilePreview(options);
      }}
    />
  );
}

/**
 * Stand-in for the host-owned new-thread composer: a textarea plus a submit
 * button that calls `onSubmit` with a fixed, obviously-synthetic request, so
 * plugin tests can drive the create path without the real compose surface.
 */
function TestNewThreadComposer({
  defaultProjectId,
  defaultProviderId,
  defaultModel,
  defaultReasoningLevel,
  defaultServiceTier,
  defaultPermissionMode,
  defaultEnvironment,
  initialPrompt,
  placeholder,
  layout = "contained",
  focusRequest,
  className,
  draftKey,
  onSubmit,
}: NewThreadComposerProps) {
  const [text, setText] = useState(() =>
    typeof initialPrompt === "string" || initialPrompt === undefined
      ? (initialPrompt ?? "")
      : composerDraftFromInsertParts(initialPrompt, {
          pluginId: "test-plugin",
          mentionText: testComposerMentionText,
        }).text,
  );
  return (
    <div
      data-testid="bb-new-thread-composer"
      data-default-project-id={defaultProjectId ?? ""}
      data-default-provider-id={defaultProviderId ?? ""}
      data-default-model={defaultModel ?? ""}
      data-default-reasoning-level={defaultReasoningLevel ?? ""}
      data-default-service-tier={defaultServiceTier ?? ""}
      data-default-permission-mode={defaultPermissionMode ?? ""}
      data-default-environment={
        defaultEnvironment === undefined
          ? ""
          : JSON.stringify(defaultEnvironment)
      }
      data-layout={layout}
      data-focus-request={focusRequest ?? 0}
      data-draft-key={draftKey ?? ""}
      className={className}
    >
      <textarea
        data-testid="bb-new-thread-composer-input"
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button
        type="button"
        data-testid="bb-new-thread-composer-submit"
        onClick={() => {
          // Untouched submits echo the `default*` seeds back, mirroring the
          // real composer's round-trip guarantee so plugin tests can cover
          // the store-then-restore pattern.
          void onSubmit({
            projectId: defaultProjectId ?? "project-test",
            providerId: defaultProviderId ?? "codex",
            model: defaultModel ?? "gpt-5",
            reasoningLevel: defaultReasoningLevel ?? "medium",
            permissionMode: defaultPermissionMode ?? "auto",
            ...(defaultServiceTier !== undefined
              ? { serviceTier: defaultServiceTier }
              : {}),
            executionInputSources: {},
            environment: defaultEnvironment ?? { type: "project-default" },
            input: [{ type: "text", text, mentions: [] }],
          });
        }}
      >
        Start thread
      </button>
    </div>
  );
}

function TestFollowUpComposer({
  threadIds,
  projectId,
  environmentId,
  providerId,
  draftKey,
  placeholder,
  submitLabel,
  destination,
  executionControls,
  steerable,
  onSubmit,
}: FollowUpComposerProps) {
  const [text, setText] = useState("");
  const submit = (mode: "queue-if-active" | "steer-if-active") => {
    const submitted = text;
    setText("");
    void Promise.resolve(
      onSubmit({
        input: [{ type: "text", text: submitted, mentions: [] }],
        mode,
      }),
    ).catch(() => setText(submitted));
  };
  return (
    <div
      data-testid="bb-follow-up-composer"
      data-thread-ids={threadIds.join(",")}
      data-project-id={projectId ?? ""}
      data-environment-id={environmentId ?? ""}
      data-provider-id={providerId ?? ""}
      data-draft-key={draftKey ?? ""}
    >
      {destination}
      <textarea
        data-testid="bb-follow-up-composer-input"
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      {executionControls}
      <button
        type="button"
        data-testid="bb-follow-up-composer-submit"
        aria-label={submitLabel ?? "Send"}
        onClick={() => submit("queue-if-active")}
      />
      {steerable ? (
        <button
          type="button"
          data-testid="bb-follow-up-composer-steer"
          onClick={() => submit("steer-if-active")}
        >
          Steer
        </button>
      ) : null}
    </div>
  );
}

function TestProviderModelPicker({
  value,
  onChange,
  routing,
  allowProviderChange = true,
  align = "start",
  disabled,
  mixed,
  className,
}: ExperimentalProviderModelPickerProps) {
  const [draft, setDraft] = useState(value);
  const { providerId, model, reasoningLevel, serviceTier } = value;
  useEffect(
    () =>
      setDraft({
        providerId,
        model,
        reasoningLevel,
        ...(serviceTier === undefined ? {} : { serviceTier }),
      }),
    [providerId, model, reasoningLevel, serviceTier],
  );
  const reasoningLevels = [
    "none",
    "low",
    "medium",
    "high",
    "xhigh",
    "ultracode",
    "max",
    "ultra",
  ] as const;

  return (
    <div
      data-testid="bb-provider-model-picker"
      data-routing-kind={routing?.kind ?? "primary"}
      data-routing-id={
        routing === undefined
          ? ""
          : routing.kind === "host"
            ? routing.hostId
            : routing.kind === "environment"
              ? routing.environmentId
              : routing.projectId
      }
      data-disabled={disabled ? "true" : "false"}
      data-provider-change-allowed={allowProviderChange ? "true" : "false"}
      data-mixed={mixed ? "true" : "false"}
      data-align={align}
      className={className}
    >
      <fieldset disabled={disabled} className="contents">
        <input
          aria-label="Provider ID"
          disabled={!allowProviderChange}
          value={draft.providerId}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              providerId: event.target.value,
            }))
          }
        />
        <input
          aria-label="Model"
          value={draft.model}
          onChange={(event) =>
            setDraft((current) => ({ ...current, model: event.target.value }))
          }
        />
        <input
          aria-label="Reasoning level"
          value={draft.reasoningLevel}
          onChange={(event) => {
            const reasoningLevel = reasoningLevels.find(
              (candidate) => candidate === event.target.value,
            );
            if (reasoningLevel === undefined) return;
            setDraft((current) => ({ ...current, reasoningLevel }));
          }}
        />
        <select
          aria-label="Service tier"
          value={draft.serviceTier ?? ""}
          onChange={(event) =>
            setDraft((current) => {
              const serviceTier = event.target.value;
              if (serviceTier === "") {
                const next = { ...current };
                delete next.serviceTier;
                return next;
              }
              return { ...current, serviceTier };
            })
          }
        >
          <option value="">Unsupported</option>
          <option value="default">Default</option>
          <option value="fast">Fast</option>
        </select>
        <button type="button" onClick={() => onChange(draft)}>
          Apply execution selection
        </button>
      </fieldset>
    </div>
  );
}

function TestBranchPicker({
  hostId,
  projectId,
  value,
  onChange,
  label,
  placeholder,
  disabled,
}: BranchPickerProps) {
  const inert = hostId === null || projectId === null || disabled === true;
  return (
    <div
      data-testid="bb-branch-picker"
      data-host-id={hostId ?? ""}
      data-project-id={projectId ?? ""}
      data-disabled={inert ? "true" : "false"}
    >
      <input
        aria-label={label ?? "Branch"}
        placeholder={placeholder ?? "Select branch"}
        disabled={inert}
        value={value ?? ""}
        onChange={(event) => {
          const next = event.target.value;
          if (next.length === 0) {
            onChange(null);
          } else {
            onChange(next);
          }
        }}
      />
    </div>
  );
}

function TestPermissionModePicker({
  providerId,
  value,
  onChange,
  routing,
  align = "end",
  disabled,
  className,
}: ExperimentalPermissionModePickerProps) {
  return (
    <select
      aria-label="Permission mode"
      value={value}
      disabled={disabled}
      data-testid="bb-permission-mode-picker"
      data-provider-id={providerId}
      data-align={align}
      data-routing-kind={routing?.kind ?? "primary"}
      data-routing-id={
        routing === undefined
          ? ""
          : routing.kind === "host"
            ? routing.hostId
            : routing.kind === "environment"
              ? routing.environmentId
              : routing.projectId
      }
      className={className}
      onChange={(event) => {
        const permissionMode = event.target.value;
        if (
          permissionMode === "accept-edits" ||
          permissionMode === "auto" ||
          permissionMode === "full"
        ) {
          onChange(permissionMode);
        }
      }}
    >
      <option value="accept-edits">Accept Edits</option>
      <option value="auto">Approve for me</option>
      <option value="full">Full Access</option>
    </select>
  );
}

function TestComposerRoot(_props: ExperimentalComposerRootProps) {
  return null;
}

function TestComposerPluginActions() {
  return null;
}

function TestComposerPluginPopup({
  contribution,
}: ExperimentalComposerPopupProps) {
  return <contribution.popup.component />;
}

function TestComposerMenuEntry({
  contribution,
}: ExperimentalComposerMenuEntryProps) {
  return <div role="menuitem">{contribution.item.label}</div>;
}

const IDLE_COMPOSER_MENTION_SEARCH: ExperimentalComposerMentionSearch = {
  status: "idle",
  refreshing: false,
  groups: [],
  search: () => {},
};

const IDLE_COMPOSER_COMMAND_SEARCH: ExperimentalComposerCommandSearch = {
  status: "idle",
  refreshing: false,
  groups: [],
  search: () => {},
};

const TEST_COMPOSER_CONTRIBUTIONS: ExperimentalComposerContributions = {
  popups: [],
  plusMenuItems: [],
  sendMenuItems: [],
  Actions: TestComposerPluginActions,
  Popup: TestComposerPluginPopup,
  MenuEntry: TestComposerMenuEntry,
};

function TestVoiceInputButton({
  warning: _warning,
  variant: _variant,
  size: _size,
  ...props
}: ExperimentalVoiceInputButtonProps) {
  return <button {...props} />;
}

function TestVoiceRecordingBar({
  state,
  onConfirm,
  onCancel,
}: ExperimentalVoiceRecordingBarProps) {
  return (
    <div data-voice-recording-state={state}>
      <button type="button" onClick={onConfirm}>
        Finish voice input
      </button>
      <button type="button" onClick={onCancel}>
        Cancel voice input
      </button>
    </div>
  );
}

function TestFailedVoiceRecordings({
  recordings,
  className,
}: ExperimentalFailedVoiceRecordingsProps) {
  return (
    <ul className={className}>
      {recordings.map((recording) => (
        <li key={recording.id}>{recording.errorMessage}</li>
      ))}
    </ul>
  );
}

function TestShortcutHint({
  shortcut,
  className,
}: ExperimentalShortcutHintProps) {
  return shortcut === null ? null : (
    <kbd className={className}>{shortcut.label}</kbd>
  );
}

function TestImageLightbox({
  imageSrc,
  imageAlt,
  isOpen,
}: ExperimentalImageLightboxProps) {
  const visible = isOpen ?? imageSrc !== null;
  return visible && imageSrc !== null ? (
    <img alt={imageAlt} src={imageSrc} />
  ) : null;
}

function TestPromptMentionIcon({
  className,
}: ExperimentalPromptMentionIconProps) {
  return <span className={className} aria-hidden />;
}

const TEST_PROMPT_MENTION_ATTRIBUTE = "data-test-prompt-mention";

function testPromptMentionClipboardAttributes(
  mention: ExperimentalComposerMentionTarget,
  text: string,
): Readonly<Record<string, string>> {
  return { [TEST_PROMPT_MENTION_ATTRIBUTE]: JSON.stringify({ mention, text }) };
}

function readTestPromptMentionClipboard(
  element: Element,
): ExperimentalPromptMentionClipboardPill | null {
  const value = element.getAttribute(TEST_PROMPT_MENTION_ATTRIBUTE);
  if (value === null) return null;
  const pill: ExperimentalPromptMentionClipboardPill = JSON.parse(value);
  return pill;
}

function TestWideBlock({
  fit,
  className,
  children,
}: ExperimentalWideBlockProps) {
  return (
    <div data-wide-block={fit} className={className}>
      {children}
    </div>
  );
}

function TestPluginIcon({ className }: ExperimentalPluginIconProps) {
  return <span className={className} aria-hidden />;
}

function TestThreadTitleText({
  title,
  className,
  tooltip = false,
}: ExperimentalThreadTitleTextProps) {
  return (
    <span className={className} title={tooltip ? title : undefined}>
      {title}
    </span>
  );
}

/**
 * Stand-in for the host-owned voice input textarea: a plain controlled
 * textarea with no microphone, matching a host where voice input is
 * unavailable.
 */
function TestVoiceInputTextarea({
  onValueChange,
  onVoiceInputActiveChange: _onVoiceInputActiveChange,
  ...props
}: ExperimentalVoiceInputTextareaProps) {
  return (
    <textarea
      {...props}
      onChange={(event) => onValueChange(event.target.value)}
    />
  );
}

/**
 * Stand-in for the host-owned file preview: a recognizable wrapper carrying
 * the target path, with the plugin's Preview body drawn from the file the
 * `filePreview` option returns for the target (nothing when it returns null).
 */
function TestFilePreview({
  target,
  renderPreview,
}: ExperimentalFilePreviewProps) {
  const file = useSlotEnv("experimental_FilePreview").filePreview(target);
  return (
    <div data-testid="bb-file-preview" data-path={target.path}>
      {file === null ? null : renderPreview(file)}
    </div>
  );
}

/**
 * Stand-in for the host-owned source viewer: emits the raw source in a
 * recognizable wrapper carrying the resolved presentation, so plugin tests can
 * assert what they asked the host to render without the real highlighter.
 */
function TestSourceCode({
  content,
  path,
  overflow = "scroll",
  highlightedLines = null,
  className,
}: SourceCodeProps) {
  return (
    <pre
      data-testid="bb-source-code"
      data-path={path}
      data-overflow={overflow}
      data-highlighted-lines={
        highlightedLines === null
          ? ""
          : `${highlightedLines.start}-${highlightedLines.end}`
      }
      className={className}
    >
      {content}
    </pre>
  );
}

/**
 * Stand-in for the host-owned diff viewer: emits the raw patch in a
 * recognizable wrapper carrying the resolved presentation.
 */
function TestDiff({
  patch,
  path,
  view = "unified",
  overflow = "scroll",
  showLineNumbers = true,
  experimental_fullFileContents,
  className,
}: DiffProps) {
  return (
    <pre
      data-testid="bb-diff"
      data-path={path}
      data-view={view}
      data-overflow={overflow}
      data-show-line-numbers={showLineNumbers ? "true" : "false"}
      data-has-full-file-contents={
        experimental_fullFileContents === undefined ? "false" : "true"
      }
      className={className}
    >
      {patch}
    </pre>
  );
}

/** Stand-in for the Info tab section frame: a labelled section. */
function TestInfoSection({
  label,
  count,
  accessory,
  trailing,
  children,
}: ExperimentalInfoSectionProps) {
  return (
    <section aria-label={label} data-testid="bb-info-section">
      <h3>
        {label}
        {count === undefined ? null : <span>{count}</span>}
      </h3>
      {accessory}
      {trailing}
      {children}
    </section>
  );
}

/**
 * Stand-in for bb's fuzzy picker search: keeps, in order, the options whose
 * label or an alias contains the query, ignoring case.
 */
function testSearchPickerOptions<Option>({
  options,
  query,
  getLabel,
  getAliases,
}: ExperimentalSearchPickerOptionsArgs<Option>): readonly Option[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return options;
  return options.filter((option) =>
    [getLabel(option), ...(getAliases?.(option) ?? [])].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
}

/** Stand-in for bb's thread Info body; bb renders the registered rows and sections. */
function TestThreadInfo({ threadId }: ExperimentalThreadTabProps) {
  return <section aria-label="Thread info" data-thread-id={threadId} />;
}

/** Stand-in for bb's environment Info rows; marks the environment it was given. */
function TestThreadInfoEnvironmentRows({
  environment,
  omitRows = [],
}: ExperimentalThreadInfoEnvironmentRowsProps) {
  return (
    <div
      data-testid="bb-thread-info-environment-rows"
      data-environment-id={environment?.id ?? ""}
      data-omit-rows={omitRows.join(" ")}
    />
  );
}

/** Stand-in for bb's collapsible stack card; always shows its body. */
function TestCollapsibleStackCard({
  label,
  title,
  icon,
  isActive,
  dismiss,
  children,
}: ExperimentalCollapsibleStackCardProps) {
  return (
    <section
      aria-label={label}
      data-testid="bb-collapsible-stack-card"
      data-icon={icon}
      data-active={isActive ? "true" : "false"}
    >
      <h3>{title}</h3>
      {dismiss === undefined ? null : (
        <button type="button" onClick={() => void dismiss.onDismiss()}>
          {dismiss.label}
        </button>
      )}
      {children}
    </section>
  );
}

/** Stand-in for the Info tab label and value row. */
function TestDetailRow({ label, icon, children }: ExperimentalDetailRowProps) {
  return (
    <div data-testid="bb-detail-row" data-icon={icon}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const NO_PANEL_TABS: ExperimentalPanelTabs = {
  open: false,
  selectedKey: null,
  tabs: [],
};

function TestPanelTabIcon({ tabKey }: ExperimentalPanelTabIconProps) {
  return <span data-panel-tab-icon={tabKey} />;
}

function TestThreadContextCardRow(
  props: ExperimentalThreadContextCardRowProps,
) {
  const { icon, leading, label, trailing, title, disabled, action } = props;
  const content = (
    <>
      {leading}
      {label}
      {trailing}
    </>
  );
  const main =
    props.onClick !== undefined ? (
      <button
        type="button"
        data-testid="bb-thread-context-card-row"
        data-icon={icon}
        title={title}
        disabled={disabled}
        onClick={() => props.onClick?.()}
      >
        {content}
      </button>
    ) : (
      <div
        data-testid="bb-thread-context-card-row"
        data-icon={icon}
        title={title}
      >
        {content}
      </div>
    );
  return (
    <>
      {main}
      {action}
    </>
  );
}

/** Stand-in for the Info tab list: every item, with the limit recorded. */
function TestInfoList<Item>({
  items,
  getKey,
  renderItem,
  limit,
}: ExperimentalInfoListProps<Item>) {
  return (
    <ul data-limit={limit}>
      {items.map((item) => (
        <Fragment key={getKey(item)}>{renderItem(item)}</Fragment>
      ))}
    </ul>
  );
}

/** Stand-in for one Info tab list row: a button when it can be selected. */
function TestInfoListRow({
  leading,
  name,
  title,
  context,
  trailing,
  onSelect,
}: ExperimentalInfoListRowProps) {
  return (
    <li>
      {leading}
      {onSelect === undefined ? (
        <span title={title}>{name}</span>
      ) : (
        <button type="button" title={title} onClick={onSelect}>
          {name}
        </button>
      )}
      {context === undefined ? null : <span>{context}</span>}
      {trailing}
    </li>
  );
}

type TestClipboard = (
  content: ExperimentalClipboardContent,
) => Promise<boolean>;

type TestErrorToast = Parameters<
  PluginSdkApp["experimental_showErrorToast"]
>[0];

let activeClipboard: TestClipboard | null = null;
let activeErrorToasts: TestErrorToast[] | null = null;
let loadingWithServers = false;

function captureClipboardWrites(
  result: TestClipboard | undefined,
): ExperimentalClipboardContent[] {
  const writes: ExperimentalClipboardContent[] = [];
  activeClipboard = (content) => {
    writes.push({ ...content });
    return result?.(content) ?? Promise.resolve(true);
  };
  return writes;
}

function captureErrorToasts(): TestErrorToast[] {
  const toasts: TestErrorToast[] = [];
  activeErrorToasts = toasts;
  return toasts;
}

const startedTestLazyLoads: Promise<unknown>[] = [];

function testLazy<T extends React.ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): ExperimentalLazyComponent<React.ComponentProps<T>> {
  type P = React.ComponentProps<T>;
  let loaded: React.ComponentType<P> | null = null;
  const pending = load().then((module) => {
    const component: React.ComponentType<P> = module.default;
    loaded = component;
    return { default: component };
  });
  pending.catch(() => {});
  startedTestLazyLoads.push(pending);
  const Suspending = React.lazy(() => pending);
  function TestLazy(props: P) {
    const [View] = React.useState<React.ComponentType<P>>(
      () => loaded ?? Suspending,
    );
    return <View {...props} />;
  }
  return TestLazy;
}

function useTestSidebarThreads(
  options?: Parameters<PluginSdkApp["experimental_useSidebarThreads"]>[0],
): PluginSidebarThreadsState {
  const { sidebarThreads } = useSlotEnv("experimental_useSidebarThreads");
  if (
    options?.experimental_paginateActive ||
    !sidebarThreads.experimental_page
  ) {
    return sidebarThreads;
  }
  return withPlainNames({ ...sidebarThreads, experimental_page: undefined });
}

const testPluginSdkApp = {
  experimental_lazy: testLazy,
  experimental_getApplicationLinkApprovals: async (): Promise<string[]> => [],
  experimental_revokeApplicationLinkApproval: async (
    _scheme: string | null,
  ): Promise<string[]> => [],
  definePluginApp,
  ...createRpcQueryHooks(() => useSlotEnv("rpc query").rpcQueryHost),
  useRpc<
    Contract extends PluginRpcContract = PluginRpcContract,
  >(): PluginRpcClient<Contract> {
    return useSlotEnv("useRpc").rpcClient as PluginRpcClient<Contract>;
  },
  useRealtime(channel: string, handler: (payload: unknown) => void): void {
    const env = useSlotEnv("useRealtime");
    // Latest handler without resubscribing per render, like the host hook.
    const handlerRef = useRef(handler);
    useEffect(() => {
      handlerRef.current = handler;
    });
    useEffect(() => {
      const listener = (payload: unknown) => handlerRef.current(payload);
      let listeners = env.realtimeHandlers.get(channel);
      if (!listeners) {
        listeners = new Set();
        env.realtimeHandlers.set(channel, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }, [env, channel]);
  },
  useRealtimeConnectionState(): PluginRealtimeConnectionState {
    const connection = useSlotEnv(
      "useRealtimeConnectionState",
    ).realtimeConnection;
    return useSyncExternalStore(
      connection.subscribe,
      connection.getSnapshot,
      connection.getSnapshot,
    );
  },
  useSettings(): PluginSettingsState {
    return useSlotEnv("useSettings").settingsState;
  },
  experimental_useExperiment(key): boolean {
    return useSlotEnv("experimental_useExperiment").experiments.has(key);
  },
  experimental_useThreadExtensionState(threadId, kind): unknown {
    return (
      useSlotEnv("experimental_useThreadExtensionState").threadExtensionStates[
        threadId
      ]?.[kind] ?? null
    );
  },
  useBbContext(): BbContext {
    return useSlotEnv("useBbContext").bbContext;
  },
  experimental_usePluginId(): string {
    return useSlotEnv("experimental_usePluginId").pluginId;
  },
  experimental_useQuestionFormHost(): ExperimentalQuestionFormHost {
    return useSlotEnv("experimental_useQuestionFormHost").questionFormHost;
  },
  useBbNavigate(): BbNavigate {
    return useSlotEnv("useBbNavigate").navigate;
  },
  experimental_useAppPanel(): ExperimentalPanelController {
    return useSlotEnv("experimental_useAppPanel").appPanel;
  },
  experimental_usePanelTabs(): ExperimentalPanelTabs {
    return useSlotEnv("experimental_usePanelTabs").panelTabs;
  },
  experimental_useFixedTabTarget<Target extends JsonValue>(
    tab:
      | import("@get-bb/plugin-sdk").ExperimentalTabTargetReference<Target>
      | ExperimentalPluginFixedTabReference<Target>,
  ): ExperimentalFixedTabTargetState<Target> | null {
    const store = useSlotEnv("experimental_useFixedTabTarget").fixedTabTarget;
    const state = useSyncExternalStore(
      store.subscribe,
      store.getSnapshot,
      store.getSnapshot,
    );
    if (
      state === null ||
      state.panelId !==
        ("context" in tab
          ? tab.context.kind === "nav-panel"
            ? tab.context.panelId
            : null
          : tab.panelId) ||
      state.tabId !== tab.id ||
      tab.experimental_target === undefined
    ) {
      return null;
    }
    try {
      if (!tab.experimental_target.validate(state.target)) return null;
    } catch {
      return null;
    }
    return {
      clear: () => store.clear(state.sequence),
      sequence: state.sequence,
      target: state.target,
    };
  },
  useComposer(): PluginComposerApi {
    const composer = useSlotEnv("useComposer").composer;
    useSyncExternalStore(
      composer.subscribe,
      composer.getVersionSnapshot,
      composer.getVersionSnapshot,
    );
    return composer.api;
  },
  useComposers(): readonly PluginComposerApi[] {
    const composer = useSlotEnv("useComposers").composer;
    useSyncExternalStore(
      composer.subscribe,
      composer.getVersionSnapshot,
      composer.getVersionSnapshot,
    );
    return composer.apiList;
  },
  experimental_useActiveComposer(): PluginComposerApi | null {
    const composer = useSlotEnv("experimental_useActiveComposer").composer;
    useSyncExternalStore(
      composer.subscribe,
      composer.getVersionSnapshot,
      composer.getVersionSnapshot,
    );
    return composer.api;
  },
  ThreadChat: TestThreadChat,
  Markdown: TestMarkdown,
  experimental_FileLink: TestFileLink,
  experimental_Icon: ({ name, fallback, ...props }) => (
    <span {...props} data-icon={name} data-icon-fallback={fallback} />
  ),
  experimental_ProviderIcon: ({
    providerKind,
    provider,
    fallback,
    model,
    ...props
  }) => (
    <span
      {...props}
      data-provider-kind={providerKind}
      data-provider-id={provider.id}
      data-provider-logo={provider.logoUrl ?? undefined}
      data-provider-glyph={
        (typeof provider.icon === "string"
          ? provider.icon
          : provider.icon?.glyph) ?? undefined
      }
      data-provider-tint={
        provider.strings?.iconTint == null
          ? undefined
          : JSON.stringify(provider.strings.iconTint)
      }
      data-provider-fallback={fallback}
      data-provider-model={model ?? undefined}
    />
  ),
  experimental_useProviderIconLabel: ({ provider, model }) =>
    model == null ? provider.displayName : `${provider.displayName}, ${model}`,
  UrlLink: TestUrlLink,
  experimental_NewThreadComposer: TestNewThreadComposer,
  experimental_FollowUpComposer: TestFollowUpComposer,
  experimental_VoiceInputTextarea: TestVoiceInputTextarea,
  experimental_ComposerRoot: TestComposerRoot,
  experimental_VoiceInputButton: TestVoiceInputButton,
  experimental_VoiceRecordingBar: TestVoiceRecordingBar,
  experimental_FailedVoiceRecordings: TestFailedVoiceRecordings,
  experimental_ShortcutHint: TestShortcutHint,
  experimental_useCommandShortcut(
    commandId: string,
  ): ExperimentalShortcutPresentation | null {
    return (
      useSlotEnv("experimental_useCommandShortcut").commandShortcuts[
        commandId
      ] ?? null
    );
  },
  experimental_matchesShortcutKey: (event, key) =>
    matchesAppShortcutKey(
      event,
      key,
      isMacKeyboardPlatform(globalThis.navigator?.platform ?? ""),
    ),
  experimental_sliceUtf16Head: sliceUtf16Head,
  experimental_searchPickerOptions: testSearchPickerOptions,
  experimental_ImageLightbox: TestImageLightbox,
  experimental_PromptMentionIcon: TestPromptMentionIcon,
  experimental_describePromptMention(
    mention: ExperimentalComposerMentionTarget,
  ): ExperimentalPromptMentionPresentation {
    return {
      className: "prompt-mention-pill",
      title: mention.label,
      text: `${mention.kind}: ${mention.label}`,
    };
  },
  experimental_promptMentionClipboardAttributes:
    testPromptMentionClipboardAttributes,
  experimental_readPromptMentionClipboard: readTestPromptMentionClipboard,
  experimental_PluginIcon: TestPluginIcon,
  experimental_WideBlock: TestWideBlock,
  experimental_ThreadTitleText: TestThreadTitleText,
  experimental_useThreadTitleDisplayText(title: string): string {
    return title;
  },
  experimental_ProviderModelPicker: TestProviderModelPicker,
  experimental_PermissionModePicker: TestPermissionModePicker,
  experimental_BranchPicker: TestBranchPicker,
  experimental_useBranches(): BranchesState {
    return useSlotEnv("experimental_useBranches").branchesState;
  },
  experimental_useCheckoutState(): CheckoutState {
    return useSlotEnv("experimental_useCheckoutState").checkoutState;
  },
  experimental_SourceCode: TestSourceCode,
  experimental_FilePreview: TestFilePreview,
  experimental_Diff: TestDiff,
  experimental_InfoSection: TestInfoSection,
  experimental_ThreadInfo: TestThreadInfo,
  experimental_ThreadInfoEnvironmentRows: TestThreadInfoEnvironmentRows,
  experimental_CollapsibleStackCard: TestCollapsibleStackCard,
  experimental_DetailRow: TestDetailRow,
  experimental_ThreadContextCardRow: TestThreadContextCardRow,
  experimental_PanelTabIcon: TestPanelTabIcon,
  experimental_InfoList: TestInfoList,
  experimental_InfoListRow: TestInfoListRow,
  experimental_useSidebarThreads: useTestSidebarThreads,
  experimental_useThread(threadId): ExperimentalThreadState {
    return (
      useSlotEnv("experimental_useThread").threadStates.get(threadId) ??
      NOT_FOUND_THREAD
    );
  },
  experimental_useConversationOutline(
    threadId,
    role,
    options,
  ): ExperimentalConversationOutline {
    const outlines = useSlotEnv("experimental_useConversationOutline")
      .conversationOutlines[threadId];
    const items = outlines?.[role] ?? NO_OUTLINE_ITEMS;
    return options?.enabled === false
      ? { status: "loading", items: NO_OUTLINE_ITEMS }
      : { status: "ready", items };
  },
  experimental_useTimelineViewport(): ExperimentalTimelineViewport | null {
    return useSlotEnv("experimental_useTimelineViewport").timelineViewport;
  },
  experimental_useThreadStorageFiles(
    threadId,
    options,
  ): ExperimentalThreadStorageFilesState {
    const states = useSlotEnv(
      "experimental_useThreadStorageFiles",
    ).threadStorageFiles;
    if (options?.enabled === false) return LOADING_THREAD_STORAGE_FILES;
    return states.get(threadId) ?? LOADING_THREAD_STORAGE_FILES;
  },
  experimental_useEnvironment(environmentId): ExperimentalEnvironmentState {
    return (
      useSlotEnv("experimental_useEnvironment").environmentStates.get(
        environmentId,
      ) ?? NOT_FOUND_ENVIRONMENT
    );
  },
  experimental_useProviders(): PluginProvidersState {
    return useSlotEnv("experimental_useProviders").providers;
  },
  experimental_useCodeTheme(): PluginCodeThemeState {
    return useSlotEnv("experimental_useCodeTheme").codeTheme;
  },
  experimental_useCanOpenFileExternally(
    target: ExperimentalLiveFileTarget,
  ): boolean {
    return useSlotEnv(
      "experimental_useCanOpenFileExternally",
    ).canOpenFileExternally(target);
  },
  experimental_useTabVisible(): boolean {
    return useSlotEnv("experimental_useTabVisible").tabVisible;
  },
  experimental_useServers(): ExperimentalServers | null {
    return useSlotEnv("experimental_useServers").servers;
  },
  experimental_hasServers(): boolean {
    return loadingWithServers;
  },
  experimental_copyToClipboard(
    content: ExperimentalClipboardContent,
  ): Promise<boolean> {
    return activeClipboard?.(content) ?? Promise.resolve(true);
  },
  experimental_appendQuoteToDraft: appendQuoteToComposerDraft,
  experimental_showErrorToast(options: TestErrorToast): void {
    activeErrorToasts?.push({ ...options });
  },
  experimental_saveFile(): Promise<ExperimentalSaveFileOutcome> {
    return Promise.resolve("started");
  },
  experimental_useSidebarThreadActions(): PluginSidebarThreadActions {
    return useSlotEnv("experimental_useSidebarThreadActions").sidebarActions;
  },
  experimental_useThreadActions(
    thread: { id: string },
    options?: PluginThreadActionsOptions,
  ): readonly PluginThreadActionEntry[] {
    return useTestThreadActions(
      "experimental_useThreadActions",
      thread,
      options,
    );
  },
  experimental_useThreadRequests(): ExperimentalThreadRequests {
    const calls = useSlotEnv(
      "experimental_useThreadRequests",
    ).threadRequestCalls;
    return useMemo(() => recordThreadRequests(calls), [calls]);
  },
  experimental_useArchiveEnvironmentThreads(): (
    environmentId: string,
  ) => Promise<void> {
    const calls = useSlotEnv(
      "experimental_useArchiveEnvironmentThreads",
    ).environmentArchiveCalls;
    return useCallback(
      async (environmentId: string) => {
        calls.push(environmentId);
      },
      [calls],
    );
  },
  experimental_useThreadActionRegistrations(): readonly PluginThreadActionRegistrationInfo[] {
    return useSlotEnv("experimental_useThreadActionRegistrations")
      .threadActionRegistrations;
  },
  experimental_ThreadActionsMenu: TestThreadActionsMenu,
  experimental_ThreadActionsContextMenu: TestThreadActionsContextMenu,
  experimental_PluginRpcCallError,
  experimental_THREAD_ACTION_GROUPS,
  experimental_MESSAGE_ACTION_GROUPS,
  experimental_THREAD_CONTEXT_SEGMENT_GROUPS,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
  experimental_useSidebarNavigation(): ExperimentalSidebarNavigationState {
    return useSlotEnv("experimental_useSidebarNavigation").sidebarNavigation;
  },
  experimental_useSidebarNavigationSplit(
    itemId,
    _options,
  ): ExperimentalSidebarNavigationSplit {
    const env = useSlotEnv("experimental_useSidebarNavigationSplit");
    const kind = env.sidebarNavigation.items.find((item) => item.id === itemId)
      ?.action.kind;
    const isAvailable = kind === "new-thread" || kind === "open-plugin-panel";
    return useMemo(
      () => ({
        splitProps: isAvailable
          ? {
              onPointerDown: () => {
                env.sidebarNavigationCalls.push({
                  method: "beginSplitDrag",
                  itemId,
                });
              },
            }
          : {},
        isAvailable,
        layout: null,
      }),
      [env, isAvailable, itemId],
    );
  },
  experimental_SidebarNavigationIcon: TestSidebarNavigationIcon,
  experimental_useSidebarThreadSplit(threadId): PluginSidebarThreadSplit {
    const env = useSlotEnv("experimental_useSidebarThreadSplit");
    return useMemo(() => {
      const panes =
        env.sidebarSplitLayout?.panes.map((pane) => ({
          paneId: pane.paneId,
          rect: pane.rect,
          isMe: pane.threadId === threadId,
          isFocused: pane.isFocused,
        })) ?? [];
      return {
        splitProps: {
          onPointerDown: () => {
            env.sidebarActionCalls.push({ method: "open", threadId });
          },
        },
        isAvailable: true,
        layout: panes.some((pane) => pane.isMe) ? { panes } : null,
      };
    }, [env, threadId]);
  },
  useSidebarThreadDraft(threadId): PluginSidebarThreadDraftState {
    const env = useSlotEnv("useSidebarThreadDraft");
    return useMemo(
      () => ({ hasUnsubmittedDraft: env.sidebarDraftThreadIds.has(threadId) }),
      [env, threadId],
    );
  },
  useSidebarThreadDraftIds(): ReadonlySet<string> {
    return useSlotEnv("useSidebarThreadDraftIds").sidebarDraftThreadIds;
  },
  useSidebarThreadRowStatus(threadId): PluginSidebarThreadRowStatus | null {
    const env = useSlotEnv("useSidebarThreadRowStatus");
    return env.sidebarRowStatuses.get(threadId) ?? null;
  },
  useSidebarThreadRowStatuses(): ReadonlyMap<
    string,
    PluginSidebarThreadRowStatus
  > {
    return useSlotEnv("useSidebarThreadRowStatuses").sidebarRowStatuses;
  },
  useSidebarSplitLayout(): PluginSidebarSplitLayout | null {
    return useSlotEnv("useSidebarSplitLayout").sidebarSplitLayout;
  },
  useSidebarThreadShortcut(threadId): PluginSidebarThreadShortcut | null {
    const env = useSlotEnv("useSidebarThreadShortcut");
    return env.sidebarShortcuts.get(threadId) ?? null;
  },
  ThreadTitle: TestThreadTitle,
  experimental_ThreadStatusGlyph: TestThreadStatusGlyph,
  experimental_resolveThreadStatus,
  experimental_parseMcpElicitation: parseMcpElicitation,
  experimental_validateMcpFormContent: validateMcpFormContent,
  experimental_threadDisplayTitle,
  experimental_machineIconName,
  experimental_matchFileName,
  experimental_ThreadRowMetadata: TestThreadRowMetadata,
  useEnvironmentProviders(): PluginEnvironmentProvidersState {
    return useSlotEnv("useEnvironmentProviders").environmentProviders;
  },
  useSdk(): PluginBrowserBbSdk {
    return useSlotEnv("useSdk").sdk;
  },
  experimental_useComposerRenderer(): ExperimentalComposerRendererApi {
    const renderer = useSlotEnv(
      "experimental_useComposerRenderer",
    ).composerRenderer;
    if (renderer === null) {
      throw new Error(
        "experimental_useComposerRenderer() is only available inside an experimental_composer component; pass composerRenderer to mount it as one.",
      );
    }
    return renderer;
  },
  experimental_useComposerContributions(): ExperimentalComposerContributions {
    if (
      useSlotEnv("experimental_useComposerContributions").composerRenderer ===
      null
    ) {
      throw new Error(
        "experimental_useComposerContributions() is only available inside an experimental_composer component; pass composerRenderer to mount it as one.",
      );
    }
    return TEST_COMPOSER_CONTRIBUTIONS;
  },
  experimental_useComposerMentionSearch(): ExperimentalComposerMentionSearch {
    return IDLE_COMPOSER_MENTION_SEARCH;
  },
  experimental_useComposerCommandSearch(): ExperimentalComposerCommandSearch {
    return IDLE_COMPOSER_COMMAND_SEARCH;
  },
  useComposerView(): ComposerView {
    const composer = useSlotEnv("useComposerView").composer;
    const version = useSyncExternalStore(
      composer.subscribe,
      composer.getVersionSnapshot,
      composer.getVersionSnapshot,
    );
    return useMemo(() => {
      const text = composer.getText();
      const attachmentCount = composer.getAttachmentCount();
      return {
        scope: composer.getScope(),
        layout: composer.getLayout(),
        draft: {
          text,
          isEmpty: isComposerDraftEmpty(text, attachmentCount),
          attachmentCount,
        },
        run: composer.getRun(),
      };
    }, [composer, version]);
  },
} satisfies PluginSdkApp;

interface PluginRuntimeHost {
  __bbPluginRuntime?: {
    pluginSdkApp?: unknown;
    react?: unknown;
    useAppContext?: () => object | undefined;
  };
}

/** For a component that a test renders without the app entry it belongs to. */
const withoutEntry = {
  service({ id }: GraphService) {
    throw new Error(
      `"${id}" is not available here. Render an entry of a loaded app with renderSlot(...), or pass a stand-in in its services.`,
    );
  },
  usePart(service: GraphService, name: string, args: readonly unknown[]) {
    if (!service.core) return withoutEntry.service(service);
    return runPart(service, name, corePart(service, name), args);
  },
};

/**
 * Install the test runtime at `globalThis.__bbPluginRuntime.pluginSdkApp`,
 * plus the React the `@get-bb/plugin-sdk/app` components render through.
 * Idempotent per module instance. Call it before the first SDK hook runs or
 * SDK component renders; when the plugin's modules are imported does not
 * matter.
 */
export function installTestPluginRuntime(): void {
  const host = globalThis as PluginRuntimeHost;
  host.__bbPluginRuntime = {
    ...host.__bbPluginRuntime,
    react: host.__bbPluginRuntime?.react ?? React,
    useAppContext() {
      return useContext(SlotEnvContext)?.appContext ?? withoutEntry;
    },
    pluginSdkApp: testPluginSdkApp,
  };
}

// ---------------------------------------------------------------------------
// loadPluginApp — run setup, capture typed slot registrations.
// ---------------------------------------------------------------------------

export interface CapturedPluginApp {
  /** `app.commands.register` registrations, after the host's validation. */
  commands: PluginCommandRegistration[];
  /** `app.composer.experimental_registerCommand` registrations, after the host's validation. */
  composerCommands: ExperimentalComposerCommandRegistration[];
  homepageSections: PluginHomepageSectionRegistration[];
  settingsSections: PluginSettingsSectionRegistration[];
  appOverlays: ExperimentalAppOverlayRegistration[];
  setupGuideSections: InternalDoNotUseSetupGuideSectionRegistration[];
  navPanels: import("../internal/plugin-app-registration-collector.js").LegacyNavPanelRegistration[];
  tabs: ExperimentalTabRegistration[];
  threadPanelActions: import("../internal/plugin-app-registration-collector.js").LegacyThreadPanelActionRegistration[];
  newThreadPanelActions: PluginNewThreadPanelActionRegistration[];
  composerCustomizations: ComposerCustomization[];
  pendingInteractions: PluginPendingInteractionRegistration[];
  sidebarFooterActions: PluginSidebarFooterActionRegistration[];
  experimentalSidebarFooterItems: CollectedExperimentalSidebarFooterItem[];
  threadLists: PluginThreadListRegistration[];
  experimentalSidebarNavigations: ExperimentalSidebarNavigationRegistration[];
  threadHeaderActions: import("../internal/plugin-app-registration-collector.js").LegacyThreadHeaderActionRegistration[];
  /** `app.slots.experimental_threadContextItem` registrations, after the host's validation: an absent part is null, and `card` carries its `kind`. */
  threadContextItems: import("../internal/plugin-app-registration-collector.js").CollectedThreadContextItemRegistration[];
  threadContextSegments: ExperimentalThreadContextSegmentRegistration[];
  threadInfoRows: ExperimentalThreadInfoRowRegistration[];
  threadRowMetadata: ExperimentalThreadRowMetadataRegistration<unknown>[];
  threadInfoSections: ExperimentalThreadInfoSectionRegistration[];
  threadHeaderRows: ExperimentalThreadHeaderRowRegistration[];
  threadHeaderTitles: ExperimentalThreadHeaderTitleRegistration[];
  threadRails: ExperimentalThreadRailRegistration[];
  threadRailOutlines: ExperimentalThreadRailOutlineRegistration[];
  threadContextCardRows: ExperimentalThreadContextCardRowRegistration[];
  threadContextCardSections: import("../internal/plugin-app-registration-collector.js").CollectedThreadContextCardSectionRegistration[];
  threadActions: PluginThreadActionRegistration<unknown>[];
  browserToolbarActions: ExperimentalPluginBrowserToolbarActionRegistration[];
  fileOpeners: import("../internal/plugin-app-registration-collector.js").CollectedFileOpenerRegistration[];
  sourceCodeRenderers: PluginSourceCodeRendererRegistration[];
  terminalRenderers: ExperimentalTerminalRendererRegistration[];
  diffRenderers: PluginDiffRendererRegistration[];
  composers: ExperimentalComposerRegistration[];
  messageDirectives: PluginMessageDirectiveRegistration[];
  codeFenceRenderers: ExperimentalCodeFenceRendererRegistration[];
  messageActions: PluginMessageActionRegistration<unknown>[];
  messageMetadata: ExperimentalMessageMetadataRegistration[];
  providerIcons: CollectedPluginProviderIconRegistration[];
  icons: ExperimentalIconRegistration[];
  timelineRenderers: PluginTimelineRendererRegistration[];
  environmentProviderInputs: PluginEnvironmentProviderInputsRegistration[];
  machineProviderInputs: PluginMachineProviderInputsRegistration[];
  contentScripts: PluginContentScriptRegistration[];
}

type PluginAppModule = { default: unknown };

export type PluginAppSource =
  | PluginAppDefinition
  | PluginAppModule
  | (() => Promise<PluginAppDefinition | PluginAppModule>);

export interface LoadPluginAppOptions {
  workspace?: import("../internal/app-actions.js").WorkspaceSources;
  sidebar?: import("../sidebar.js").AppSidebar;
  dialogs?: import("../sidebar.js").AppDialogs;
  navigate?: BbNavigate;
  composer?: PluginComposerApi;
  threadRequests?: ExperimentalThreadRequests;
  /** Injected host snapshots for app tests. */
  terminals?: import("../terminals.js").AppTerminals;
  preferences?: import("../preferences.js").AppPreferences;
  system?: import("../system.js").AppSystem;
  hosts?: import("../resources.js").AppHosts;
  /** Omitted: a directory without providers. */
  providers?: import("../providers.js").AppProviders;
  projects?: import("../resources.js").AppProjects;
  environments?: import("../resources.js").AppEnvironments;
  /** Thread service double for an entry injecting threads. Omitted IDs report notFound. */
  threads?: import("../client.js").AppThreads;
  /** The plugin's ID. Omitted: the owner of the first service the app provides. */
  pluginId?: string;
  /** Transport double for declared Context namespaces, scoped to this app generation. */
  remote?: {
    signal: AbortSignal;
    onInvalidate?(
      pluginId: string,
      listener: (tags: readonly string[] | null) => void,
    ): () => void;
    call(
      pluginId: string,
      method: string,
      input: unknown,
      signal: AbortSignal,
    ): Promise<unknown>;
  };
  /**
   * Answer for `experimental_hasServers()` while the app definition runs.
   * Omitted → false, as in a web browser.
   */
  hasServers?: boolean;
  /** IDs of `optional` services that are not available. Omitted: all of them are. */
  without?: readonly string[];
  /** Stand-ins for bb's own services, by ID, from `fakeInApp` of `@get-bb/plugin/testing/app`. */
  coreFakes?: ReadonlyMap<string, object>;
}

function providedAs(definition: object): string | undefined {
  const { provides } = definition as { provides?: unknown };
  if (!Array.isArray(provides) || provides.length === 0) return undefined;
  return serviceOwner((provides as readonly GraphService[])[0]!.id);
}

/**
 * Install the test runtime, resolve the plugin app definition, and capture
 * its slot registrations. Pass the imported module, its default export, or a
 * thunk (`() => import("../app.tsx")`). Waits for the chunks its
 * `experimental_lazy` components start loading, so slots render loaded.
 */
export async function loadPluginApp(
  source: PluginAppSource,
  options: LoadPluginAppOptions = {},
): Promise<CapturedPluginApp> {
  installTestPluginRuntime();
  const resolved = typeof source === "function" ? await source() : source;
  await Promise.allSettled(startedTestLazyLoads.splice(0));
  const definition = isPluginAppDefinition(resolved)
    ? resolved
    : (resolved as PluginAppModule).default;
  if (!isPluginAppDefinition(definition)) {
    throw new Error(
      "the bundle's default export is not definePluginApp(...) from @get-bb/plugin-sdk/app",
    );
  }
  const remote = options.remote;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const appId = options.pluginId ?? providedAs(definition) ?? "test-plugin";
  const lifetime = remote?.signal ?? new AbortController().signal;
  const link: AppSlotLink = {
    remote: remote !== undefined,
    forget: () => {},
    provide: () => {},
  };
  const linkedSlot = () => {
    if (!link.current)
      throw new Error("Render a slot before the app calls its services");
    return link.current;
  };
  const listeners = new Set<import("../internal/channels.js").ReceiveSignal>();
  const send = (channel: string, payload: unknown) => {
    for (const receive of listeners)
      receive({ pluginId: appId, channel, payload });
  };
  const topics = new Map<string, { refs: number; stop: () => void }>();
  function subscribe(id: string) {
    let topic = topics.get(id);
    if (!topic) {
      const stop =
        remote?.onInvalidate?.(id, (tags) => {
          void invalidateTags(queryClient, pluginTagScope(id), tags);
        }) ?? (() => {});
      topic = { refs: 0, stop };
      topics.set(id, topic);
    }
    topic.refs++;
    return () => {
      if (--topic.refs === 0) {
        topics.delete(id);
        topic.stop();
      }
    };
  }
  const registry = createClientRegistry();
  const clients = registry.stage(
    appId,
    lifetime,
    async (read, signal, publish) => {
      if (!remote) {
        await watchRpcStream(linkedSlot(), read, signal, publish);
        return;
      }
      await watchRpcStream(
        {
          pluginId: read.pluginId,
          queryClient,
          call: (id, method, input, request) =>
            remote.call(id, method, input, request ?? signal),
          subscribe,
        },
        read,
        signal,
        publish,
      );
    },
    options.threads ?? emptyThreads,
    {
      "@bb/realtime": appRealtime(appId, lifetime, (receive) => {
        listeners.add(receive);
        return () => listeners.delete(receive);
      }),
      ...appActions(
        lifetime,
        () => {
          const { navigate, composer, threadRequests } = options;
          return {
            get navigate() {
              if (!navigate) throw new Error("Missing test navigation");
              return navigate;
            },
            composer,
            threadRequests,
          };
        },
        options.workspace,
      ),
      "@bb/sdk": new Proxy({} as PluginBrowserBbSdk, {
        get(_, area) {
          if (!link.sdk)
            throw new Error("Render a slot before the app calls the SDK");
          return Reflect.get(link.sdk, area) as unknown;
        },
      }),
      ...(options.sidebar ? { "@bb/sidebar": options.sidebar } : {}),
      ...(options.dialogs ? { "@bb/dialogs": options.dialogs } : {}),
      ...(options.environments
        ? { "@bb/environments": options.environments }
        : {}),
      "@bb/providers": options.providers ?? noProviders,
      ...(options.projects ? { "@bb/projects": options.projects } : {}),
      ...(options.terminals ? { "@bb/terminals": options.terminals } : {}),
      ...(options.preferences
        ? { "@bb/preferences": options.preferences }
        : {}),
      "@bb/system": options.system ?? {
        observe: () => ({
          getSnapshot: () => link.system ?? LOADING,
          subscribe: () => () => {},
        }),
      },
      ...(options.hosts ? { "@bb/hosts": options.hosts } : {}),
    },
  );
  link.forget = clients.forget;
  let others = new AbortController();
  link.provide = (models) => {
    others.abort();
    others = new AbortController();
    for (const [key, model] of Object.entries(models)) {
      const other = registry.stage(
        key.slice(0, key.indexOf(":")),
        others.signal,
        async () => {},
      );
      other.binding.provide({ key: key as `${string}:${string}` }, model);
      other.commit();
    }
  };
  loadingWithServers = options.hasServers ?? false;
  let appContext: object | undefined;
  const coreEntries: { slot: string; entry: object }[] = [];
  let collected: ReturnType<typeof collectPluginAppRegistrations>;
  try {
    collected = collectPluginAppRegistrations(
      definition,
      undefined,
      undefined,
      remote ?? {
        signal: lifetime,
        call: (id, method, input, signal) =>
          linkedSlot().call(id, method, input, signal),
      },
      clients.binding,
      {
        pluginId: appId,
        capture(context) {
          appContext = context;
        },
        realtime: (id) =>
          appRealtime(id, lifetime, (receive) => {
            listeners.add(receive);
            return () => listeners.delete(receive);
          }),
        available: ({ id }) => !options.without?.includes(id),
        added: (slot, entry) => void coreEntries.push({ slot, entry }),
        faked: (service) => options.coreFakes?.get(service),
      },
    );
    if (appContext) {
      const nested = collected.composerCustomizations.flatMap((item) => [
        ...(item.banners ?? []),
        ...(item.actions ?? []),
        ...(item.experimental_popups ?? []),
      ]);
      const written = coreEntries.flatMap(({ entry }) => [
        entry,
        ...["banners", "actions", "popups"].flatMap((name) => {
          const parts: unknown = Reflect.get(entry, name);
          return Array.isArray(parts) ? (parts as object[]) : [];
        }),
      ]);
      for (const items of [...Object.values(collected), nested, written])
        for (const registration of items) {
          appContexts.set(registration, appContext);
          slotLinks.set(registration, link);
          signalSinks.set(registration, send);
        }
    }
    clients.commit();
  } finally {
    loadingWithServers = false;
  }
  await Promise.allSettled(startedTestLazyLoads.splice(0));
  const captured = {
    ...collected,
    ...capturedCommands(collected.commandPaletteActions),
  };
  Object.defineProperty(captured, "coreEntries", { value: coreEntries });
  if (appContext) {
    appContexts.set(captured, appContext);
    slotLinks.set(captured, link);
  }
  return captured;
}

function capturedCommands(
  collected: readonly CollectedPluginCommandRegistration[],
): Pick<CapturedPluginApp, "commands" | "composerCommands"> {
  const commands: PluginCommandRegistration[] = [];
  const composerCommands: ExperimentalComposerCommandRegistration[] = [];
  for (const command of collected) {
    const shortcut =
      command.defaultShortcut === null
        ? {}
        : { defaultShortcut: command.defaultShortcut };
    if (command.target === "app") {
      const { target: _target, defaultShortcut: _shortcut, ...rest } = command;
      commands.push({ ...rest, ...shortcut });
    } else {
      const { target: _target, defaultShortcut: _shortcut, ...rest } = command;
      composerCommands.push({ ...rest, ...shortcut });
    }
  }
  return { commands, composerCommands };
}

export interface ContentScriptTestMountOptions {
  pluginId: string;
  /** Defaults to 1. Pass the host generation you want the plugin to observe. */
  generation?: number;
  /**
   * Simulate an older compatible host that predates the optional experimental
   * thread-row status API. Current-host behavior is enabled by default.
   */
  omitExperimentalThreadRowStatus?: boolean;
  /**
   * Host result for `experimental_copyToClipboard()` writes, which are
   * recorded in `inspection.experimental_clipboardWrites` until another
   * mount or `renderSlot` takes the clipboard. Omitted → every write
   * succeeds.
   */
  experimental_copyToClipboard?: TestClipboard;
}

export interface ContentScriptThreadRowStatusCall {
  threadId: string;
  status: PluginComposerThreadRowStatus | null;
}

export interface MountedPluginContentScripts {
  inspection: {
    readonly mountedIds: readonly string[];
    readonly signal: AbortSignal;
    readonly disposed: boolean;
    readonly threadRowStatusCalls: readonly ContentScriptThreadRowStatusCall[];
    getThreadRowStatus(threadId: string): PluginComposerThreadRowStatus | null;
    /** Every `experimental_copyToClipboard()` write, in order. */
    readonly experimental_clipboardWrites: readonly ExperimentalClipboardContent[];
    /** Every `experimental_showErrorToast()` call, in order. */
    readonly experimental_errorToasts: readonly TestErrorToast[];
  };
  lifecycle: {
    /** Abort, then run returned cleanup functions once in reverse order. */
    dispose(): Promise<void>;
  };
}

/**
 * Mount captured content scripts with host-faithful ordering and rollback.
 * Call this once per simulated app window; each result owns an independent
 * AbortSignal and cleanup lifecycle.
 */
export async function mountPluginContentScripts(
  app: CapturedPluginApp,
  options: ContentScriptTestMountOptions,
): Promise<MountedPluginContentScripts> {
  const controller = new AbortController();
  const generation = options.generation ?? 1;
  const mounted: Array<{
    id: string;
    dispose: PluginContentScriptDisposer | null;
  }> = [];
  const threadRowStatuses = new Map<string, PluginComposerThreadRowStatus>();
  const threadRowStatusCalls: ContentScriptThreadRowStatusCall[] = [];
  const experimental_clipboardWrites = captureClipboardWrites(
    options.experimental_copyToClipboard,
  );
  const experimental_errorToasts = captureErrorToasts();
  let disposed = false;
  const setThreadRowStatus = (threadId: unknown, status: unknown): void => {
    if (controller.signal.aborted) return;
    if (typeof threadId !== "string" || threadId.trim().length === 0) {
      console.warn(
        `bb plugin "${options.pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
      );
      return;
    }
    const normalizedThreadId = threadId.trim();
    const normalizedStatus = normalizePluginThreadRowStatus(status, (reason) =>
      console.warn(`bb plugin "${options.pluginId}": ${reason}`),
    );
    if (normalizedStatus === undefined) return;
    const recordedStatus =
      normalizedStatus === null ? null : { ...normalizedStatus };
    threadRowStatusCalls.push({
      threadId: normalizedThreadId,
      status: recordedStatus,
    });
    if (recordedStatus === null) {
      threadRowStatuses.delete(normalizedThreadId);
    } else {
      threadRowStatuses.set(normalizedThreadId, recordedStatus);
    }
  };

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    controller.abort();
    for (const script of [...mounted].reverse()) {
      if (script.dispose === null) continue;
      try {
        await script.dispose();
      } catch (error) {
        console.warn(
          `[plugin:${options.pluginId}] content script "${script.id}" cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    threadRowStatuses.clear();
  };

  try {
    for (const registration of app.contentScripts) {
      const result = await registration.mount({
        pluginId: options.pluginId,
        generation,
        signal: controller.signal,
        ...(!options.omitExperimentalThreadRowStatus
          ? { experimental_setThreadRowStatus: setThreadRowStatus }
          : {}),
      });
      if (result !== undefined && typeof result !== "function") {
        throw new Error(
          `content script "${registration.id}" mount must return a cleanup function, a promise of one, or nothing`,
        );
      }
      mounted.push({ id: registration.id, dispose: result ?? null });
    }
  } catch (error) {
    await dispose();
    throw error;
  }

  return {
    inspection: {
      get mountedIds() {
        return mounted.map(({ id }) => id);
      },
      signal: controller.signal,
      get disposed() {
        return disposed;
      },
      get threadRowStatusCalls() {
        return threadRowStatusCalls.map(({ threadId, status }) => ({
          threadId,
          status: status === null ? null : { ...status },
        }));
      },
      getThreadRowStatus(threadId) {
        const status = threadRowStatuses.get(threadId);
        return status === undefined ? null : { ...status };
      },
      experimental_clipboardWrites,
      experimental_errorToasts,
    },
    lifecycle: { dispose },
  };
}

// ---------------------------------------------------------------------------
// renderSlot — mount one registration's component with mock hook backends.
// ---------------------------------------------------------------------------

export type PluginRpcTestHandlers<Contract extends PluginRpcContract> = {
  [Method in keyof Contract]: (
    input: StandardSchemaV1InferInput<Contract[Method]["input"]>,
  ) =>
    | PluginRpcResult<Contract[Method]>
    | Promise<PluginRpcResult<Contract[Method]>>;
};

export interface RenderSlotOptions<
  Contract extends PluginRpcContract = PluginRpcContract,
> {
  /**
   * Backing handlers for `useRpc().call`: method name → implementation.
   * Inputs and results are JSON-round-tripped like the wire; a method
   * without a handler rejects, and a throwing handler rejects with its
   * message (what the real rpc client surfaces).
   */
  rpc?: PluginRpcTestHandlers<Contract>;
  /**
   * For a standalone component rather than a captured registration: the
   * loaded app it belongs to, or an explicit Context double.
   */
  appContext?: object;
  /** App services of other plugins, by client key. */
  appServices?: Readonly<Record<string, object>>;
  experimental_rpcContract?: NoInfer<Contract>;
  /** `useSettings()` values; omitted → `{ values: undefined, isLoading: false }`. */
  settings?: Record<string, string | number | boolean>;
  /** `useBbContext()` selection; each defaults to null. */
  context?: {
    projectId?: string | null;
    threadId?: string | null;
    experimental_pluginPanel?: ExperimentalPluginPanelPage | null;
  };
  /** `experimental_usePluginId()` value; defaults to `test-plugin`. */
  pluginId?: string;
  /** Initial `useRealtimeConnectionState()` value; defaults to `connected`. */
  realtimeConnectionState?: PluginRealtimeConnectionState;
  /** Initial state for this render's isolated composer scope and view. */
  composer?: {
    text?: string;
    /** Mention pills already in `text`, with ranges into it. */
    mentions?: readonly ComposerMention[];
    /**
     * Omitted → a `thread` scope for `context.threadId` (project
     * `context.projectId` or `project-test`, no environment), otherwise a
     * `new-thread` scope for `context.projectId`.
     */
    scope?: PluginComposerScope;
    attachmentCount?: number;
    attachments?: readonly ComposerAttachment[];
    layout?: "expanded" | "compact";
    isRunning?: boolean;
    isSubmitting?: boolean;
    selection?: ComposerSelection;
    /**
     * What `submittingBlockedReason` reports, and what `submit` rejects
     * with. Omitted → "Type a message first." while the draft is empty,
     * "Submitting..." while `isSubmitting`, otherwise null.
     */
    submittingBlockedReason?: string | null;
  };
  /**
   * Threads and projects `experimental_useSidebarThreads()` reports. Omitted →
   * a ready, empty list. Pass `{ status: "loading" }` to test that branch.
   */
  sidebarThreads?: Partial<PluginSidebarThreadsState>;
  /**
   * The provider directory `experimental_useProviders()` reports. Omitted →
   * a ready, empty list. Pass `{ status: "loading" }` to test that branch.
   */
  providers?: Partial<PluginProvidersState>;
  /**
   * The code theme `experimental_useCodeTheme()` reports. Omitted → a light
   * mode with no resolved document, the state a plugin sees on first paint.
   */
  codeTheme?: Partial<PluginCodeThemeState>;
  /**
   * Host result for `experimental_copyToClipboard()` writes, which are
   * recorded in `inspection.experimental_clipboardWrites` either way. The
   * clipboard is not slot-scoped: writes from anywhere (components, command
   * callbacks) go to the most recently rendered slot or mounted content
   * scripts. Omitted → every write succeeds.
   */
  experimental_copyToClipboard?: TestClipboard;
  branchesState?: Partial<BranchesState>;
  /** Checkout facts `experimental_useCheckoutState()` reports. */
  checkoutState?: Partial<CheckoutState>;
  /**
   * Thread ids `useSidebarThreadDraft()` and `useSidebarThreadDraftIds()`
   * report as holding an unsent draft. Omitted → none.
   */
  sidebarDraftThreadIds?: readonly string[];
  /**
   * What `experimental_useThread(id)` reports per thread id. Omitted ids
   * report `notFound`.
   */
  threads?: Readonly<Record<string, ExperimentalThreadState>>;
  /**
   * What `experimental_useConversationOutline(id, role)` reports per thread
   * id and role, always `ready`; with `enabled: false` it reports `loading`
   * and no items. Omitted → no items.
   */
  conversationOutlines?: Readonly<Record<string, TestConversationOutlines>>;
  /** What `experimental_useTimelineViewport()` reports. Omitted → null. */
  timelineViewport?: ExperimentalTimelineViewport;
  /**
   * What `experimental_useEnvironment(id)` reports per environment id.
   * Omitted ids report `notFound`.
   */
  environments?: Readonly<Record<string, ExperimentalEnvironmentState>>;
  /**
   * What `experimental_useThreadStorageFiles(threadId)` reports per thread
   * id. Omitted ids, and calls with `{ enabled: false }`, stay `loading`.
   */
  threadStorageFiles?: Readonly<
    Record<string, ExperimentalThreadStorageFilesState>
  >;
  /** Experiment keys `experimental_useExperiment()` reports as on. Omitted → none. */
  experiments?: readonly string[];
  /**
   * What `experimental_useThreadExtensionState(threadId, kind)` reports,
   * keyed by thread id and then by the kind's local name. Omitted → null for
   * every thread and kind.
   */
  threadExtensionStates?: Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >;
  /**
   * Row statuses `useSidebarThreadRowStatus()` reports, keyed by thread id.
   * Omitted → every thread reports null.
   */
  sidebarRowStatuses?: Record<string, PluginSidebarThreadRowStatus>;
  /**
   * Shortcuts `useSidebarThreadShortcut()` reports, keyed by thread id, as
   * if the app command modifier were held. Omitted → every thread reports
   * null.
   */
  sidebarShortcuts?: Record<string, PluginSidebarThreadShortcut>;
  /** The split layout `useSidebarSplitLayout()` reports. Omitted → null. */
  sidebarSplitLayout?: PluginSidebarSplitLayout;
  /**
   * What `experimental_useComposerRenderer()` returns, as if the slot were
   * mounted as an `experimental_composer` replacement. Omitted → the hook
   * throws, as it does outside a composer replacement.
   */
  composerRenderer?: ExperimentalComposerRendererApi;
  /**
   * Items and the active item `experimental_useSidebarNavigation()` reports.
   * Omitted → no items. Actions are recorded in `sidebarNavigationCalls` and
   * do not change the items.
   */
  sidebarNavigation?: {
    items?: readonly ExperimentalSidebarNavigationItem[];
    activeItemId?: string | null;
    isHomeActive?: boolean;
    isShortcutModifierHeld?: boolean;
  };
  /**
   * What `experimental_useThreadActions()` reports for a thread, in menu
   * order. Omitted → an empty list.
   */
  threadActions?: TestThreadActionsResolver;
  /**
   * What `experimental_ThreadActionsContextMenu` lists for an
   * `experimental_bulkThreads`, in menu order. Omitted → an empty list.
   */
  threadBulkActions?: TestThreadBulkActionsResolver;
  /**
   * What `experimental_useThreadActionRegistrations()` reports. Omitted → an
   * empty list.
   */
  threadActionRegistrations?: readonly PluginThreadActionRegistrationInfo[];
  /**
   * The environment provider catalog `useEnvironmentProviders()` reports.
   * Omitted → a ready, empty list. Pass `{ status: "loading" }` to test that
   * branch.
   */
  environmentProviders?: Partial<PluginEnvironmentProvidersState>;
  /**
   * Fakes for `useSdk()`, one partial object per area. Calls are recorded
   * in `inspection.sdkCalls`; a call to a method you did not provide throws.
   */
  sdk?: PluginSdkTestFakes;
  /** Host acceptance for URL intents from the hook or `UrlLink`. */
  openUrl?: (url: string) => boolean;
  /** Host acceptance for preview intents from the hook or file link. */
  openFilePreview?: (options: ExperimentalFilePreviewOptions) => boolean;
  /** Host acceptance for preferred-external file intents. */
  openFileExternally?: (options: ExperimentalFileOpenOptions) => boolean;
  /**
   * Answer for `experimental_useCanOpenFileExternally(target)`. Omitted →
   * false for every target.
   */
  canOpenFileExternally?: (target: ExperimentalLiveFileTarget) => boolean;
  /**
   * The loaded file `experimental_FilePreview` hands its `renderPreview` for a
   * target. Omitted or null → the stand-in draws no Preview body.
   */
  filePreview?: (
    target: ExperimentalLiveFileTarget,
  ) => ExperimentalFilePreviewFile | null;
  /**
   * Answer for `experimental_useTabVisible()`. Omitted → true, as for a tab
   * that is selected in an open panel.
   */
  tabVisible?: boolean;
  /**
   * Answer for `experimental_useServers()`. Omitted → null, as in a web
   * browser. Pass `{ status, servers, switchTo, addServer, accountSignIn }` to
   * act as bb Desktop or the mobile app.
   */
  servers?: ExperimentalServers | null;
  /** Host acceptance for `useBbNavigate().experimental_openTerminal`. */
  openTerminal?: (
    options: Parameters<BbNavigate["experimental_openTerminal"]>[0],
  ) => boolean;
  /**
   * Host acceptance for `experimental_useAppPanel()` calls, one handler per
   * method; an omitted method declines. An accepted `openTab` of a fixed tab
   * with a `target` makes that target visible to `experimental_useFixedTabTarget`.
   */
  experimental_panel?: Partial<ExperimentalPanelController>;
  /**
   * What `experimental_usePanelTabs()` reports. Omitted → a closed panel with
   * no tabs.
   */
  experimental_panelTabs?: ExperimentalPanelTabs;
  /**
   * What `experimental_useCommandShortcut(id)` returns, by this plugin's
   * command id. An omitted id → null, as for an unbound command.
   */
  experimental_commandShortcuts?: Readonly<
    Record<string, ExperimentalShortcutPresentation>
  >;
  /**
   * Initial session target visible to `experimental_useFixedTabTarget`.
   * Omit `panelId` for a thread fixed tab.
   */
  experimental_fixedTabTarget?: {
    panelId?: string;
    tabId: string;
    target: JsonValue;
  };
}

/** Host-originated inputs a slot test can drive deterministically. */
export interface RenderedSlotBehaviorDrivers {
  /**
   * Invalidate the plugin's cached `useRpc` reads carrying any of `tags`, as a
   * backend `bb.rpc.experimental_invalidate` does, wrapped in act. `null`
   * invalidates every read, like `experimental_invalidateAll`. `pluginId`
   * defaults to the rendered plugin.
   */
  experimental_invalidateRpc(
    tags: readonly string[] | null,
    pluginId?: string,
  ): Promise<void>;
  /**
   * Push a realtime event to `useRealtime(channel, …)` subscribers, wrapped
   * in act. The payload is JSON-round-tripped like `bb.realtime.publish`.
   */
  emitRealtime(channel: string, payload: unknown): Promise<void>;
  /** Drive the lifecycle of the same connection used by realtime events. */
  setRealtimeConnectionState(
    state: PluginRealtimeConnectionState,
  ): Promise<void>;
  /** Replace composer text as a host-originated edit, wrapped in act. */
  setComposerText(text: string): Promise<void>;
  /** Replace the scope snapshots returned by composer hooks, wrapped in act. */
  setComposerScope(scope: PluginComposerScope): Promise<void>;
}

/** Read-only call/write logs produced while the slot is mounted. */
export interface RenderedSlotInspectionState {
  /** The registered page title hook's current result; null after unmount. */
  readonly experimental_pageTitle: ExperimentalPageTitle | null;
  /** Every `useRpc().call`, in order. */
  readonly rpcCalls: RpcCall[];
  /** Every `useBbNavigate()` call, in order. */
  readonly navigateCalls: NavigateCall[];
  /** Every `experimental_useAppPanel()` call, in order. */
  readonly experimental_panelCalls: ExperimentalPanelCall[];
  /** @internal Every `experimental_useSidebarThreadActions()` call, in order; kept for plugins built against older SDKs. */
  readonly sidebarActionCalls: SidebarActionCall[];
  /**
   * Every `experimental_useSidebarNavigation()` action and navigation split
   * drag, in order.
   */
  readonly sidebarNavigationCalls: SidebarNavigationCall[];
  /**
   * The environment id of every `experimental_useArchiveEnvironmentThreads()`
   * call, in order.
   */
  readonly experimental_environmentArchiveCalls: string[];
  /** Every request to archive or delete threads with bb's confirmation, in order. */
  readonly experimental_threadRequestCalls: ExperimentalThreadRequestCall[];
  /** Every `useSdk()` call, in order, as `"<area>.<method>"`. */
  readonly sdkCalls: SdkCall[];
  /** Every `experimental_copyToClipboard()` write, in order. */
  readonly experimental_clipboardWrites: ExperimentalClipboardContent[];
  /** Every `experimental_showErrorToast()` call, in order. */
  readonly experimental_errorToasts: TestErrorToast[];
  /** Everything written through `useComposer()`. */
  readonly composer: ComposerLog;
}

/** Explicit mount controls, separate from behavior inputs and call logs. */
export interface RenderedSlotLifecycleControls {
  rerender(ui: ReactNode): void;
  unmount(): void;
}

/**
 * Testing Library result plus BB-specific helpers. Direct members are
 * retained for compatibility; named views make intent explicit in new tests.
 */
export interface RenderedSlot
  extends
    RenderResult,
    RenderedSlotBehaviorDrivers,
    RenderedSlotInspectionState {
  readonly behavior: RenderedSlotBehaviorDrivers;
  readonly inspection: RenderedSlotInspectionState;
  readonly lifecycle: RenderedSlotLifecycleControls;
}

function strictJsonRoundTrip(value: unknown, label: string): JsonValue {
  const ancestors = new Set<object>();
  function visit(current: unknown, path: string): void {
    if (
      current === null ||
      typeof current === "string" ||
      typeof current === "boolean"
    ) {
      return;
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        throw new Error(`${label} at ${path} contains a non-finite number`);
      }
      return;
    }
    if (typeof current !== "object") {
      throw new Error(`${label} at ${path} is not a JSON value`);
    }
    if (ancestors.has(current)) {
      throw new Error(`${label} at ${path} is cyclic`);
    }
    ancestors.add(current);
    try {
      if (Array.isArray(current)) {
        current.forEach((item, index) => visit(item, `${path}[${index}]`));
        return;
      }
      const prototype = Object.getPrototypeOf(current) as object | null;
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error(`${label} at ${path} must be a plain JSON object`);
      }
      if (Reflect.ownKeys(current).some((key) => typeof key === "symbol")) {
        throw new Error(`${label} at ${path} contains a symbol key`);
      }
      for (const [key, child] of Object.entries(current)) {
        visit(child, `${path}.${key}`);
      }
    } finally {
      ancestors.delete(current);
    }
  }
  visit(value, "$");
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export function renderSlot<
  Props extends object,
  Contract extends PluginRpcContract = PluginRpcContract,
>(
  registration: {
    component: ComponentType<Props>;
    experimental_usePageTitle?: (props: Props) => ExperimentalPageTitle | null;
  },
  props: Props,
  options: RenderSlotOptions<Contract> = {},
): RenderedSlot {
  installTestPluginRuntime();
  const rpcCalls: RpcCall[] = [];
  const rpcHandlers = (options.rpc ?? {}) as Record<
    string,
    (input: unknown) => unknown
  >;
  const parseRpcValue = async (
    schema: StandardSchemaV1,
    value: unknown,
    code: "invalid_input" | "invalid_output",
  ) => {
    const parsed = await schema["~standard"].validate(value);
    if (parsed.issues !== undefined)
      throw new experimental_PluginRpcCallError({
        code,
        message: parsed.issues.map((issue) => issue.message).join("; "),
      });
    return parsed.value;
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const callRpc = async (method: string, input?: unknown) => {
    const normalizedInput =
      input === undefined
        ? null
        : strictJsonRoundTrip(input, `rpc "${method}" input`);
    rpcCalls.push({ method, input: normalizedInput });
    const handler = rpcHandlers[method];
    if (!handler) {
      throw new experimental_PluginRpcCallError({
        code: "unknown_method",
        message: `no rpc handler for "${method}" — add it to renderSlot options.rpc`,
      });
    }
    const declaration = options.experimental_rpcContract?.[method];
    const parsedInput = declaration
      ? await parseRpcValue(declaration.input, normalizedInput, "invalid_input")
      : normalizedInput;
    let result: unknown;
    try {
      result = await handler(parsedInput);
    } catch (error) {
      throw experimental_PluginRpcCallError.from(error, "handler_error");
    }
    const parsedOutput = declaration
      ? await parseRpcValue(declaration.output, result, "invalid_output")
      : result;
    return strictJsonRoundTrip(parsedOutput, `rpc "${method}" result`);
  };
  const rpcClient: PluginRpcClient = {
    call: (method, input) => callRpc(method, input),
  };

  const realtimeHandlers = new Map<string, Set<(payload: unknown) => void>>();
  let realtimeConnectionState =
    options.realtimeConnectionState ?? ("connected" as const);
  const realtimeConnectionListeners = new Set<() => void>();
  const realtimeConnection: TestRealtimeConnectionStore = {
    getSnapshot: () => realtimeConnectionState,
    subscribe(listener) {
      realtimeConnectionListeners.add(listener);
      return () => realtimeConnectionListeners.delete(listener);
    },
    setState(state) {
      if (state === realtimeConnectionState) return;
      realtimeConnectionState = state;
      for (const listener of realtimeConnectionListeners) listener();
    },
  };

  const navigateCalls: NavigateCall[] = [];
  const retired: RetiredRenderSlotOptions =
    options as RenderSlotOptions<Contract> & RetiredRenderSlotOptions;
  const experimental_panelCalls: ExperimentalPanelCall[] = [];
  const experimental_fixedTabOpenCalls: RetiredFixedTabOpenCall[] = [];
  const experimental_tabOpenCalls: RetiredTabOpenOptions[] = [];
  let fixedTabTargetSnapshot =
    options.experimental_fixedTabTarget === undefined
      ? null
      : {
          panelId: options.experimental_fixedTabTarget.panelId ?? null,
          sequence: 1,
          tabId: options.experimental_fixedTabTarget.tabId,
          target: strictJsonRoundTrip(
            options.experimental_fixedTabTarget.target,
            "fixed tab target",
          ),
        };
  const fixedTabTargetListeners = new Set<() => void>();
  const fixedTabTarget: TestFixedTabTargetStore = {
    getSnapshot: () => fixedTabTargetSnapshot,
    subscribe(listener) {
      fixedTabTargetListeners.add(listener);
      return () => fixedTabTargetListeners.delete(listener);
    },
    clear(sequence) {
      if (fixedTabTargetSnapshot?.sequence !== sequence) return;
      fixedTabTargetSnapshot = null;
      for (const listener of fixedTabTargetListeners) listener();
    },
  };
  function openTabWithRetiredHosts(tabOptions: ExperimentalOpenTabOptions) {
    if (retired.experimental_openTab !== undefined)
      return retired.experimental_openTab({
        surface: { kind: "current" },
        ...tabOptions,
      });
    if (tabOptions.tab.availability === "action") {
      navigateCalls.push({
        method: "openThreadPanel",
        options: {
          actionId: tabOptions.tab.id,
          ...(tabOptions.title === undefined
            ? {}
            : { title: tabOptions.title }),
          ...(tabOptions.params === undefined
            ? {}
            : { params: tabOptions.params }),
        },
      } as unknown as NavigateCall);
      return (
        retired.openThreadPanel?.({
          actionId: tabOptions.tab.id,
          ...(tabOptions.title === undefined
            ? {}
            : { title: tabOptions.title }),
          ...(tabOptions.params === undefined
            ? {}
            : { params: tabOptions.params }),
        }) ?? false
      );
    }
    const call: RetiredFixedTabOpenCall = {
      surface: { kind: "current" },
      ...(tabOptions.tab.context.kind === "nav-panel"
        ? { panelId: tabOptions.tab.context.panelId }
        : {}),
      tabId: tabOptions.tab.id,
      ...(tabOptions.target === undefined ? {} : { target: tabOptions.target }),
    };
    experimental_fixedTabOpenCalls.push(call);
    return retired.experimental_openFixedTab?.(call) ?? false;
  }
  function jsonTabOptions(
    tabOptions: ExperimentalOpenTabOptions,
  ): ExperimentalOpenTabOptions | null {
    try {
      if (tabOptions.tab.availability === "fixed")
        return tabOptions.target === undefined
          ? { tab: tabOptions.tab }
          : {
              tab: tabOptions.tab,
              target: strictJsonRoundTrip(tabOptions.target, "tab target"),
            };
      return {
        tab: tabOptions.tab,
        ...(tabOptions.title === undefined ? {} : { title: tabOptions.title }),
        ...(tabOptions.key === undefined ? {} : { key: tabOptions.key }),
        ...(tabOptions.params === undefined
          ? {}
          : { params: strictJsonRoundTrip(tabOptions.params, "tab params") }),
      };
    } catch {
      return null;
    }
  }
  const panelController: ExperimentalPanelController = {
    openTab(tabOptions) {
      experimental_panelCalls.push({ method: "openTab", options: tabOptions });
      const json = jsonTabOptions(tabOptions);
      if (json === null) return false;
      const accepted =
        options.experimental_panel?.openTab?.(json) ??
        openTabWithRetiredHosts(json);
      if (
        accepted &&
        json.tab.availability === "fixed" &&
        json.target !== undefined
      ) {
        fixedTabTargetSnapshot = {
          panelId:
            json.tab.context.kind === "nav-panel"
              ? json.tab.context.panelId
              : null,
          sequence: (fixedTabTargetSnapshot?.sequence ?? 0) + 1,
          tabId: json.tab.id,
          target: json.target,
        };
        for (const listener of fixedTabTargetListeners) listener();
      }
      return accepted;
    },
    toggleTab(tabOptions) {
      experimental_panelCalls.push({
        method: "toggleTab",
        options: tabOptions,
      });
      const json = jsonTabOptions(tabOptions);
      if (json === null) return false;
      return options.experimental_panel?.toggleTab?.(json) ?? false;
    },
    getTabs() {
      return (
        options.experimental_panel?.getTabs?.() ??
        options.experimental_panelTabs ??
        NO_PANEL_TABS
      );
    },
    selectTab(key) {
      experimental_panelCalls.push({ method: "selectTab", key });
      return options.experimental_panel?.selectTab?.(key) ?? false;
    },
    closeTab(key) {
      experimental_panelCalls.push({ method: "closeTab", key });
      return options.experimental_panel?.closeTab?.(key) ?? false;
    },
    close() {
      experimental_panelCalls.push({ method: "close" });
      return options.experimental_panel?.close?.() ?? false;
    },
  };
  const appPanel: ExperimentalPanelController & {
    experimental_openTab(tabOptions: RetiredTabOpenOptions): boolean;
    openFixedTab(panelOptions: {
      surface: { kind: "current" };
      tab: {
        id: string;
        panelId?: string;
        experimental_target?: { validate(value: JsonValue): boolean };
      };
      target?: JsonValue;
    }): boolean;
  } = {
    ...panelController,
    experimental_openTab(tabOptions) {
      experimental_tabOpenCalls.push(tabOptions);
      return panelController.openTab(tabOptions);
    },
    openFixedTab(panelOptions) {
      let target: JsonValue | undefined;
      if (panelOptions.target !== undefined) {
        try {
          target = strictJsonRoundTrip(
            panelOptions.target,
            "fixed tab open target",
          );
        } catch {
          return false;
        }
        if (panelOptions.tab.experimental_target === undefined) return false;
        try {
          if (!panelOptions.tab.experimental_target.validate(target)) {
            return false;
          }
        } catch {
          return false;
        }
      }
      if (panelOptions.tab.panelId === undefined && target !== undefined)
        return false;
      return appPanel.experimental_openTab({
        surface: panelOptions.surface,
        tab: {
          id: panelOptions.tab.id,
          context:
            panelOptions.tab.panelId === undefined
              ? { kind: "thread" }
              : { kind: "nav-panel", panelId: panelOptions.tab.panelId },
          availability: "fixed",
        },
        ...(target === undefined ? {} : { target }),
      });
    },
  };
  const sidebarActionCalls: SidebarActionCall[] = [];
  const sidebarNavigationCalls: SidebarNavigationCall[] = [];
  const sidebarNavigation: ExperimentalSidebarNavigationState = {
    items: options.sidebarNavigation?.items ?? [],
    activeItemId: options.sidebarNavigation?.activeItemId ?? null,
    isHomeActive: options.sidebarNavigation?.isHomeActive ?? true,
    isShortcutModifierHeld:
      options.sidebarNavigation?.isShortcutModifierHeld ?? false,
    actions: {
      activate(itemId, activationOptions) {
        sidebarNavigationCalls.push({
          method: "activate",
          itemId,
          target: activationOptions.target,
        });
      },
      goHome(activationOptions) {
        sidebarNavigationCalls.push({
          method: "goHome",
          target: activationOptions?.target ?? "current",
        });
      },
      setVisible(itemId, isVisible) {
        sidebarNavigationCalls.push({
          method: "setVisible",
          itemId,
          isVisible,
        });
      },
      setOrder(itemIds) {
        sidebarNavigationCalls.push({
          method: "setOrder",
          itemIds: [...itemIds],
        });
      },
      openCustomize() {
        sidebarNavigationCalls.push({ method: "openCustomize" });
      },
      openDetails(itemId) {
        sidebarNavigationCalls.push({ method: "openDetails", itemId });
      },
      async disablePlugin(itemId) {
        sidebarNavigationCalls.push({ method: "disablePlugin", itemId });
      },
    },
  };
  const environmentArchiveCalls: string[] = [];
  const threadRequestCalls: ExperimentalThreadRequestCall[] = [];
  const sidebarDraftThreadIds: ReadonlySet<string> = new Set(
    options.sidebarDraftThreadIds ?? [],
  );
  const threadStates: ReadonlyMap<string, ExperimentalThreadState> = new Map(
    Object.entries(options.threads ?? {}),
  );
  const environmentStates: ReadonlyMap<string, ExperimentalEnvironmentState> =
    new Map(Object.entries(options.environments ?? {}));
  const threadStorageFiles: ReadonlyMap<
    string,
    ExperimentalThreadStorageFilesState
  > = new Map(Object.entries(options.threadStorageFiles ?? {}));
  const sidebarRowStatuses = new Map(
    Object.entries(options.sidebarRowStatuses ?? {}),
  );
  const sidebarShortcuts = new Map(
    Object.entries(options.sidebarShortcuts ?? {}),
  );
  const sidebarThreads: PluginSidebarThreadsState = withPlainNames({
    experimental_page: options.sidebarThreads?.experimental_page,
    experimental_archived:
      options.sidebarThreads?.experimental_archived ?? null,
    status: options.sidebarThreads?.status ?? "ready",
    threads: options.sidebarThreads?.threads ?? [],
    experimental_hosts: options.sidebarThreads?.experimental_hosts ?? [],
    projects: options.sidebarThreads?.projects ?? [],
    sections: options.sidebarThreads?.sections ?? [],
  });
  const providers: PluginProvidersState = {
    status: options.providers?.status ?? "ready",
    providers: options.providers?.providers ?? [],
  };
  const environmentProviders: PluginEnvironmentProvidersState = {
    status: options.environmentProviders?.status ?? "ready",
    providers: options.environmentProviders?.providers ?? [],
  };
  const sdkCalls: SdkCall[] = [];
  const sdk = createSdkFake(options.sdk ?? {}, sdkCalls);
  const codeTheme: PluginCodeThemeState = {
    mode: options.codeTheme?.mode ?? "light",
    name: options.codeTheme?.name ?? "pierre-light",
    theme: options.codeTheme?.theme ?? null,
  };
  const experimental_clipboardWrites = captureClipboardWrites(
    options.experimental_copyToClipboard,
  );
  const experimental_errorToasts = captureErrorToasts();
  const sidebarActions: PluginSidebarThreadActions = {
    open(threadId, openOptions) {
      sidebarActionCalls.push({
        method: "open",
        threadId,
        ...(openOptions ? { options: { ...openOptions } } : {}),
      });
    },
    openNewThread(newThreadOptions) {
      sidebarActionCalls.push({
        method: "openNewThread",
        ...(newThreadOptions ? { options: { ...newThreadOptions } } : {}),
      });
    },
    async setPinned(threadId, pinned) {
      sidebarActionCalls.push({ method: "setPinned", threadId, pinned });
    },
    async setRead(threadId, read) {
      sidebarActionCalls.push({ method: "setRead", threadId, read });
    },
    async rename(threadId, title) {
      sidebarActionCalls.push({ method: "rename", threadId, title });
    },
    archive(threadId) {
      sidebarActionCalls.push({ method: "archive", threadId });
    },
    async experimental_archiveEnvironmentThreads(environmentId) {
      sidebarActionCalls.push({
        method: "experimental_archiveEnvironmentThreads",
        environmentId,
      });
    },
    requestDelete(threadId) {
      sidebarActionCalls.push({ method: "requestDelete", threadId });
    },
  };
  const navigate: BbNavigate & {
    openThreadPanel(options: RetiredActionTabOpenOptions): boolean;
  } = {
    toThread(threadId, threadOptions) {
      assertTestMessageSeq(threadOptions?.messageSeq);
      navigateCalls.push({
        method: "toThread",
        threadId,
        ...(threadOptions !== undefined ? { options: threadOptions } : {}),
      });
    },
    toProject(projectId) {
      navigateCalls.push({ method: "toProject", projectId });
    },
    toPluginPanel(path, panelOptions) {
      navigateCalls.push({
        method: "toPluginPanel",
        path,
        ...(panelOptions !== undefined ? { options: panelOptions } : {}),
      });
    },
    toCompose(composeOptions) {
      navigateCalls.push({
        method: "toCompose",
        ...(composeOptions !== undefined ? { options: composeOptions } : {}),
      });
    },
    openThreadPanel(panelOptions) {
      return panelController.openTab({
        tab: {
          id: panelOptions.actionId,
          context: { kind: "thread" },
          availability: "action",
        },
        ...(panelOptions.title === undefined
          ? {}
          : { title: panelOptions.title }),
        ...(panelOptions.params === undefined
          ? {}
          : { params: panelOptions.params }),
      });
    },
    openUrl(url) {
      navigateCalls.push({ method: "openUrl", url });
      return options.openUrl?.(url) ?? false;
    },
    experimental_openFilePreview(fileOptions) {
      navigateCalls.push({
        method: "experimental_openFilePreview",
        options: fileOptions,
      });
      return options.openFilePreview?.(fileOptions) ?? false;
    },
    experimental_openFileExternally(fileOptions) {
      navigateCalls.push({
        method: "experimental_openFileExternally",
        options: fileOptions,
      });
      return options.openFileExternally?.(fileOptions) ?? false;
    },
    async experimental_openTerminal(terminalOptions) {
      navigateCalls.push({
        method: "experimental_openTerminal",
        options: terminalOptions,
      });
      return options.openTerminal?.(terminalOptions) ?? false;
    },
    experimental_toPluginManagement(pluginId) {
      navigateCalls.push({
        method: "experimental_toPluginManagement",
        pluginId: pluginIdSchema.parse(pluginId),
      });
    },
    experimental_toSettings(target) {
      assertTestSettingsTarget(target);
      navigateCalls.push({
        method: "experimental_toSettings",
        ...(target !== undefined ? { target } : {}),
      });
    },
    experimental_threadHref(threadId, hrefOptions) {
      return testThreadHref(threadId, hrefOptions);
    },
    experimental_settingsHref(target) {
      return testSettingsHref(target, options.pluginId ?? "test-plugin");
    },
  };

  const projectId = options.context?.projectId ?? null;
  const threadId = options.context?.threadId ?? null;
  let composerScope: PluginComposerScope =
    options.composer?.scope ??
    (threadId !== null
      ? {
          kind: "thread",
          threadId,
          projectId: projectId ?? "project-test",
          environmentId: null,
        }
      : { kind: "new-thread", projectId });
  let composerSelection: ComposerSelection | null =
    composerScope.kind === "queued-message"
      ? null
      : {
          ...(composerScope.kind === "new-thread" && projectId !== null
            ? { projectId }
            : {}),
          ...options.composer?.selection,
        };

  let composerText = options.composer?.text ?? "";
  let composerMentions: ComposerMention[] = [
    ...(options.composer?.mentions ?? []),
  ];
  let composerAttachments = [...(options.composer?.attachments ?? [])];
  let composerAttachmentCount =
    options.composer?.attachmentCount ?? composerAttachments.length;
  const composerLayout = options.composer?.layout ?? "expanded";
  const composerIsRunning = options.composer?.isRunning ?? false;
  const composerIsSubmitting = options.composer?.isSubmitting ?? false;
  const composerPluginId = options.pluginId ?? "test-plugin";
  let composerVersion = 0;
  const composerListeners = new Set<() => void>();
  const notifyComposerListeners = () => {
    composerVersion += 1;
    for (const listener of composerListeners) listener();
  };
  const commitComposerDraft = (
    nextText: string,
    nextMentions: ComposerMention[],
  ) => {
    if (nextText === composerText && nextMentions === composerMentions) return;
    composerText = nextText;
    composerMentions = nextMentions;
    notifyComposerListeners();
  };
  const commitComposerText = (next: string) => {
    if (next === composerText) return;
    commitComposerDraft(
      next,
      reconcileComposerMentions(composerText, next, composerMentions),
    );
  };
  const composerBlockedReason = (): string | null => {
    if (options.composer?.submittingBlockedReason !== undefined) {
      return options.composer.submittingBlockedReason;
    }
    if (composerIsSubmitting) return "Submitting...";
    return composerText.trim() === "" && composerAttachmentCount === 0
      ? "Type a message first."
      : null;
  };
  let composerDraftCache: {
    version: number;
    draft: ComposerDraftSnapshot;
  } | null = null;
  const composerDraft = (): ComposerDraftSnapshot => {
    if (composerDraftCache?.version !== composerVersion) {
      composerDraftCache = {
        version: composerVersion,
        draft: {
          text: composerText,
          mentions: composerMentions,
          attachments: composerAttachments,
        },
      };
    }
    return composerDraftCache.draft;
  };
  const composerLog: ComposerLog = {
    get text() {
      return composerText;
    },
    get draft() {
      return composerHandle.draft;
    },
    get key() {
      return testComposerKey(composerScope);
    },
    get scope() {
      return composerScope;
    },
    get selection() {
      return composerSelection;
    },
    get attachmentCount() {
      return composerAttachmentCount;
    },
    textEffect: null,
    textEffectCalls: [],
    inputLocked: false,
    inputLockCalls: [],
    quotes: [],
    mentions: [],
    focusCount: 0,
    submits: [],
    selections: [],
  };
  const composerOwnership = { active: true };
  const composerIsAvailable = () =>
    composerOwnership.active || composerScope.kind !== "queued-message";
  const submissionListeners = new Set<() => void>();
  const composerTarget: ComposerHandleTarget = {
    get key() {
      return testComposerKey(composerScope);
    },
    get scope() {
      return composerScope;
    },
    getDraft: composerDraft,
    getAttachmentCount: () => composerAttachmentCount,
    getSelection: () => composerSelection,
    setDraft: (next) => {
      if (next.attachments !== undefined) {
        composerAttachments = [...next.attachments];
        composerAttachmentCount = composerAttachments.length;
      }
      commitComposerDraft(next.text, [...next.mentions]);
    },
    addQuote(text) {
      const trimmed = text.replace(/\r\n|\r/gu, "\n").trim();
      if (trimmed === "") return;
      const block = trimmed
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"))
        .join("\n");
      commitComposerText(
        composerText === "" ? `${block}\n` : `${composerText}\n${block}\n`,
      );
      composerLog.quotes.push(text);
    },
    getEditorState: () => {
      const reason = composerBlockedReason();
      return {
        layout: composerLayout,
        isRunning: composerIsRunning,
        isSubmitting: composerIsSubmitting,
        isSubmittingBlocked: reason !== null,
        submittingBlockedReason: reason,
        isAttaching: false,
        attachmentError: null,
      };
    },
    subscribeEditorState: () => () => {},
    async editorSubmit({ mode, sendAt, pluginSubmission }) {
      const reason = composerBlockedReason();
      if (reason !== null) throw new Error(reason);
      composerLog.submits.push({
        ...(mode === "enter" ? {} : { experimental_mode: mode }),
        ...(sendAt === undefined ? {} : { sendAt }),
        ...(pluginSubmission === undefined
          ? {}
          : { experimental_data: pluginSubmission.data }),
      });
      commitComposerDraft("", []);
      for (const listener of submissionListeners) listener();
    },
    insertAtCursor(value, block) {
      composerTarget.setDraft(
        appendComposerDraft(composerDraft(), value, block),
      );
      return true;
    },
    isAvailable: composerIsAvailable,
    focus() {
      composerLog.focusCount += 1;
    },
    async setSelection(selection) {
      if (composerScope.kind === "queued-message") {
        throw new Error("This composer has no pickers to set.");
      }
      const {
        projectId: _projectId,
        environment: _environment,
        ...rest
      } = selection;
      const accepted: ComposerSelection =
        composerScope.kind === "thread" ? rest : { ...selection };
      composerLog.selections.push(accepted);
      composerSelection = { ...composerSelection, ...accepted };
      notifyComposerListeners();
      return composerSelection;
    },
  };
  const composerHandle = createComposerHandleBinding(
    testComposerKey(composerScope),
    {
      pluginId: composerPluginId,
      target: composerTarget,
      mentionText: testComposerMentionText,
      setTextEffect(effect) {
        if (!composerOwnership.active) return;
        composerLog.textEffect = effect;
        composerLog.textEffectCalls.push(effect);
      },
      setInputLock(locked) {
        if (!composerOwnership.active) return;
        composerLog.inputLocked = locked;
        composerLog.inputLockCalls.push(locked);
      },
      onSubmitted(listener) {
        submissionListeners.add(listener);
        return () => {
          submissionListeners.delete(listener);
        };
      },
    },
  ).handle;
  const forgetLoggedMention = ({
    provider,
    id,
  }: {
    provider: string;
    id: string;
  }) => {
    for (let index = composerLog.mentions.length - 1; index >= 0; index -= 1) {
      const mention = composerLog.mentions[index];
      if (mention?.provider === provider && mention.id === id) {
        composerLog.mentions.splice(index, 1);
      }
    }
  };
  const { insertMention, removeMention, experimental_removeMention } =
    composerHandle;
  Object.assign(composerHandle, {
    insertMention(mention: PluginComposerMention) {
      insertMention(mention);
      composerLog.mentions.push(mention);
    },
    removeMention(mention: { provider: string; id: string }) {
      removeMention(mention);
      forgetLoggedMention(mention);
    },
    experimental_removeMention(mention: { provider: string; id: string }) {
      experimental_removeMention(mention);
      forgetLoggedMention(mention);
    },
  });
  const composer: TestComposerStore = {
    api: composerHandle,
    apiList: [composerHandle],
    getAttachmentCount: () => composerAttachmentCount,
    getLayout: () => composerLayout,
    getRun: () => ({
      isRunning: composerIsRunning,
      isSubmitting: composerIsSubmitting,
    }),
    getScope: () => composerScope,
    getText: () => composerText,
    getVersionSnapshot: () => composerVersion,
    subscribe(listener) {
      composerListeners.add(listener);
      return () => composerListeners.delete(listener);
    },
  };

  const rpcQueryHost: RpcQueryHost = {
    pluginId: options.pluginId ?? "test-plugin",
    queryClient,
    subscribe: () => () => {},
    call: (_pluginId, method, input) => callRpc(method, input),
  };
  const app =
    options.appContext && !appContexts.has(registration)
      ? options.appContext
      : registration;
  const link = slotLinks.get(app);
  if (link) {
    link.sdk = sdk;
    link.system = {
      status: "ready",
      data: {
        experiments: Object.fromEntries(
          (options.experiments ?? []).map((key) => [key, true]),
        ),
      },
    } as unknown as SystemSnapshot;
  }
  if (link && !link.remote) {
    link.forget();
    link.current = rpcQueryHost;
    link.provide(options.appServices ?? {});
  }
  const env: SlotEnv = {
    appContext: scopeAppActions(
      appContexts.get(app) ?? options.appContext,
      () => ({
        navigate,
        composer: composerHandle,
        threadRequests: {
          ...recordThreadRequests(threadRequestCalls),
          requestArchiveEnvironment: async (id: string) => {
            environmentArchiveCalls.push(id);
          },
        },
      }),
    ),
    rpcQueryHost,
    rpcClient,
    rpcCalls,
    realtimeHandlers,
    realtimeConnection,
    settingsState: { values: options.settings, isLoading: false },
    bbContext: withPlainNames({
      projectId,
      threadId,
      experimental_pluginPanel:
        options.context?.experimental_pluginPanel ?? null,
    }),
    pluginId: options.pluginId ?? "test-plugin",
    questionFormHost: {
      density: "default",
      promptShownAbove: null,
      shortcuts: new Map(),
      actionShortcuts: new Map(),
      registerChoiceHandler: () => () => {},
      registerActionHandler: () => () => {},
    },
    navigate,
    navigateCalls,
    appPanel,
    panelTabs: options.experimental_panelTabs ?? NO_PANEL_TABS,
    commandShortcuts: options.experimental_commandShortcuts ?? {},
    fixedTabTarget,
    composer,
    composerLog,
    sidebarThreads,
    sidebarActions,
    sidebarActionCalls,
    sidebarNavigation,
    sidebarNavigationCalls,
    environmentArchiveCalls,
    threadRequestCalls,
    threadActions: options.threadActions ?? NO_THREAD_ACTIONS,
    threadBulkActions: options.threadBulkActions ?? NO_THREAD_BULK_ACTIONS,
    threadActionRegistrations:
      options.threadActionRegistrations ?? NO_THREAD_ACTION_REGISTRATIONS,
    sidebarDraftThreadIds,
    threadStates,
    conversationOutlines: options.conversationOutlines ?? {},
    timelineViewport: options.timelineViewport ?? null,
    environmentStates,
    threadStorageFiles,
    experiments: new Set(options.experiments ?? []),
    threadExtensionStates: options.threadExtensionStates ?? {},
    sidebarRowStatuses,
    sidebarShortcuts,
    sidebarSplitLayout: options.sidebarSplitLayout ?? null,
    composerRenderer: options.composerRenderer ?? null,
    environmentProviders,
    sdk,
    sdkCalls,
    providers,
    codeTheme,
    canOpenFileExternally: options.canOpenFileExternally ?? (() => false),
    filePreview: options.filePreview ?? (() => null),
    tabVisible: options.tabVisible ?? true,
    servers: options.servers ?? null,
    branchesState: {
      branches: options.branchesState?.branches ?? [],
      remoteBranches: options.branchesState?.remoteBranches ?? [],
      isLoading: options.branchesState?.isLoading ?? false,
      refresh: options.branchesState?.refresh ?? (() => Promise.resolve()),
    },
    checkoutState: {
      isGit: true,
      unborn: false,
      detached: false,
      dirty: false,
      currentBranch: "main",
      operation: { kind: "none" },
      ...options.checkoutState,
    },
  };

  const releaseComposerOwnership = (): void => {
    if (!composerOwnership.active) return;
    composerOwnership.active = false;
    composerLog.textEffect = null;
    composerLog.inputLocked = false;
  };
  let pageTitle: ExperimentalPageTitle | null = null;
  const usePageTitle =
    registration.experimental_usePageTitle ??
    (Reflect.get(
      registration,
      "usePageTitle",
    ) as typeof registration.experimental_usePageTitle);
  function SlotPageTitle({ children }: { children: ReactNode }) {
    const value = usePageTitle ? usePageTitle(props) : null;
    useLayoutEffect(() => {
      pageTitle = value;
      return () => {
        pageTitle = null;
      };
    }, [value]);
    return <>{children}</>;
  }
  const renderSlotTree = (ui: ReactNode): ReactElement => (
    <SlotEnvContext.Provider value={env}>
      <SlotLifecycleGuard onUnmount={releaseComposerOwnership}>
        <SlotPageTitle>{ui}</SlotPageTitle>
      </SlotLifecycleGuard>
    </SlotEnvContext.Provider>
  );
  const Component = registration.component;
  const element = renderSlotTree(<Component {...props} />);
  const result = render(element);

  const rerenderSlot = (ui: ReactNode): void => {
    result.rerender(renderSlotTree(ui));
  };
  const emitRealtime = async (
    channel: string,
    payload: unknown,
  ): Promise<void> => {
    const normalized =
      payload === undefined
        ? null
        : strictJsonRoundTrip(payload, `realtime "${channel}" payload`);
    const listeners = realtimeHandlers.get(channel);
    await act(async () => {
      signalSinks.get(registration)?.(channel, normalized);
      for (const listener of [...(listeners ?? [])]) {
        listener(normalized);
      }
    });
  };
  const setRealtimeConnectionState = async (
    state: PluginRealtimeConnectionState,
  ): Promise<void> => {
    await act(async () => {
      realtimeConnection.setState(state);
      if (state === "connected")
        await invalidateTags(
          queryClient,
          pluginTagScope(options.pluginId ?? "test-plugin"),
          null,
        );
    });
  };
  const setComposerText = async (text: string): Promise<void> => {
    await act(async () => commitComposerText(text));
  };
  const setComposerScope = async (
    scope: PluginComposerScope,
  ): Promise<void> => {
    await act(async () => {
      composerScope = scope;
      notifyComposerListeners();
    });
  };
  const experimental_invalidateRpc = async (
    tags: readonly string[] | null,
    pluginId = options.pluginId ?? "test-plugin",
  ) => {
    await act(async () => {
      await invalidateTags(queryClient, pluginTagScope(pluginId), tags);
    });
  };
  const unmountSlot = (): void => {
    if (!composerOwnership.active) return;
    result.unmount();
  };

  const retiredLogs = {
    experimental_fixedTabOpenCalls,
    experimental_tabOpenCalls,
  };
  return {
    ...result,
    rerender: rerenderSlot,
    unmount: unmountSlot,
    rpcCalls,
    experimental_invalidateRpc,
    emitRealtime,
    setRealtimeConnectionState,
    setComposerText,
    setComposerScope,
    navigateCalls,
    experimental_panelCalls,
    ...retiredLogs,
    sidebarActionCalls,
    sidebarNavigationCalls,
    experimental_environmentArchiveCalls: environmentArchiveCalls,
    experimental_threadRequestCalls: threadRequestCalls,
    sdkCalls,
    experimental_clipboardWrites,
    experimental_errorToasts,
    composer: composerLog,
    behavior: {
      experimental_invalidateRpc,
      emitRealtime,
      setRealtimeConnectionState,
      setComposerText,
      setComposerScope,
    },
    inspection: {
      get experimental_pageTitle() {
        return pageTitle;
      },
      rpcCalls,
      navigateCalls,
      experimental_panelCalls,
      ...retiredLogs,
      sidebarActionCalls,
      sidebarNavigationCalls,
      experimental_environmentArchiveCalls: environmentArchiveCalls,
      experimental_threadRequestCalls: threadRequestCalls,
      sdkCalls,
      experimental_clipboardWrites,
      experimental_errorToasts,
      composer: composerLog,
    },
    get experimental_pageTitle() {
      return pageTitle;
    },
    lifecycle: { rerender: rerenderSlot, unmount: unmountSlot },
  };
}
