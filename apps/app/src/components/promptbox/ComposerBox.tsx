import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useSyncExternalStore,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type {
  ComposerAttachment,
  ComposerView,
  ExperimentalComposerAction,
  ExperimentalComposerContributions,
  ExperimentalComposerEditor,
  ExperimentalComposerEditorVoice,
  ExperimentalComposerAttachments,
  ExperimentalComposerHistory,
  ExperimentalComposerInput,
  ExperimentalComposerPromptAction,
  ExperimentalComposerRendererApi,
  ExperimentalComposerSubmission,
  ExperimentalComposerVoice,
  PluginComposerScope,
  PluginMentionTrigger,
} from "@get-bb/plugin-sdk";
import type { ThreadResponse } from "@bb/server-contract";
import {
  DEFAULT_PLUGIN_MENTION_TRIGGER,
  promptDraftFromComposerDraft,
  type PromptDraftAttachment,
  type PromptDraftState,
  type PromptMentionLinkResolver,
} from "@bb/client-core";
import { isProjectAttachmentPath } from "@/lib/file-content-urls";
import { ComposerFrameContext, isFrame } from "@/lib/composer-frame";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import { composerMentionResource } from "./mentions/prompt-mention-pill";
import {
  PluginSlotMount,
  resetCrashedPluginSlots,
} from "@/components/plugin/PluginSlotMount";
import {
  composerViewDraft,
  PluginComposerHostProvider,
  PluginComposerViewProvider,
  useOptionalPluginComposerStaticView,
  usePluginComposerHost,
  usePluginComposerStaticViewModel,
  type ComposerDraftStore,
  type PluginComposerHost,
  type PluginComposerStaticView,
} from "@/components/plugin/plugin-composer-host";
import { useResolvedComposerContributions } from "@/components/plugin/composer-slot-hooks";
import {
  useAppCommandKeyDispatch,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { useAttachmentOpener } from "@/components/secondary-panel/AttachmentOpenerContext";
import { useThreadTitleMentionResources } from "@/components/thread/ThreadTitleMentions";
import { appToast } from "@/components/ui/app-toast";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import {
  voiceUnsupportedMessage,
  type VoiceUnsupportedReason,
} from "@/hooks/voice-input-support";
import {
  getLocalAttachmentPreviewSrc,
  releaseLocalAttachmentPreview,
} from "@/lib/attachment-local-previews";
import {
  clearComposerEditorBridge,
  publishComposerEditorBridge,
} from "@/lib/composer-editor-registry";
import type {
  ComposerEditorSubmission,
  ComposerSubmitExtras,
} from "@get-bb/plugin-sdk/internal/composer-handle";
import {
  composerHostState,
  type ComposerHostState,
} from "./composer-host-state";
import {
  readMessageClipboardHtml,
  readMessageClipboardImage,
} from "@/lib/message-clipboard";
import {
  usePluginFrontendLoadFailed,
  usePluginFrontendsSettled,
} from "@/lib/plugin-frontend-boot-state";
import { composerDraftFromPromptDraft } from "@/lib/plugin-composer-handle";
import { schedulePluginFrontendReconcile } from "@/lib/plugin-frontend-lazy";
import { useComposerInputLock } from "@/lib/plugin-sdk-hooks";
import { sdk } from "@/lib/sdk";
import {
  parseThreadLink,
  resolveThreadMentionsInBatches,
} from "@/lib/thread-links";
import { toUserAttachmentImageSrc } from "@/lib/user-attachment-images";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import { ComposerPlaceholder } from "./ComposerPlaceholder";
import { PluginComposerPopup } from "@/components/plugin/PluginComposerPopup";
import {
  ComposerContributionsContext,
  ComposerMenuEntry,
  ComposerPluginActions,
  ComposerRootHostContext,
  NoComposerPluginActions,
  type ComposerRootHost,
} from "./composer-root";
import {
  composerDecorationSources,
  createDraftObserverRunner,
} from "./composer-decorations";
import type { ComposerTextEffectSource } from "@/lib/composer-text-effects";
import { useComposerReplacement } from "./composer-provider";
import { QueuedEditorTypeaheadLayoutContext } from "./queued-editor-typeahead-layout";
import { ComposerSearchProvider } from "./composer-search";
import type { CommandSuggestionSource } from "@/hooks/useCommandSuggestions";
import type { PromptMentionSource } from "@/hooks/usePromptMentions";
import { ComposerMaxHeightContext } from "./composer-max-height";
import {
  modifierSubmitShortcutAria,
  modifierSubmitShortcutLabel,
} from "./modifier-submit-shortcut";

interface TypeaheadMentionConfig {
  triggers?: readonly PluginMentionTrigger[];
  source: PromptMentionSource;
  resolveLink?: PromptMentionLinkResolver;
}
interface TypeaheadCommandConfig {
  source: CommandSuggestionSource;
}
export interface TypeaheadConfig {
  mention: TypeaheadMentionConfig;
  command: TypeaheadCommandConfig;
}
export interface AttachmentsConfig extends Omit<
  ExperimentalComposerAttachments,
  "items" | "onAttachFiles" | "onUpdate"
> {
  onAttachFiles?(files: File[]): Promise<PromptDraftAttachment[]>;
  onUpdate?(
    update: (attachments: PromptDraftAttachment[]) => PromptDraftAttachment[],
  ): void;
}
export interface HistoryConfig {
  entries: readonly PromptDraftState[];
  onSelectEntry(draft: PromptDraftState): void;
  resetKey?: string | number;
}
export interface PromptBoxHandle {
  focusEnd(): void;
  readonly voice: ExperimentalComposerEditorVoice | null;
}
export type PromptBoxAction = ExperimentalComposerPromptAction;
export type MentionMenuPlacement =
  ExperimentalComposerInput["mentionMenuPlacement"];

export const DEFAULT_COMPOSER_SCOPE = {
  kind: "new-thread",
  projectId: null,
} as const satisfies PluginComposerScope;

export interface PromptVoiceConfig extends Omit<
  ExperimentalComposerVoice,
  "unsupportedMessage"
> {
  unsupportedReason?: VoiceUnsupportedReason | null;
  stream: MediaStream | null;
}

export interface PromptBoxSubmissionConfig extends Omit<
  ExperimentalComposerSubmission,
  "enter" | "modifier" | "showModifierInMenu"
> {
  onModifierSubmit?: (extras?: ComposerSubmitExtras) => void | Promise<void>;
  queuesDraft?: boolean;
  swapSubmitActions?: boolean;
  showModifierSubmitAction?: boolean;
}

export type ComposerBoxProps = Omit<
  ExperimentalComposerInput,
  | "voice"
  | "submission"
  | "mentionTriggers"
  | "commandTriggers"
  | "resolveMentionLink"
  | "attachments"
  | "history"
  | "maxHeight"
> & {
  typeahead: TypeaheadConfig;
  attachments?: AttachmentsConfig;
  history?: HistoryConfig;
  draft: ComposerDraftStore;
  onSubmit(extras?: ComposerSubmitExtras): void | Promise<void>;
  submission?: PromptBoxSubmissionConfig;
  textEffects?: readonly ComposerTextEffectSource[];
  voice?: PromptVoiceConfig;
  promptBoxRef?: Ref<PromptBoxHandle>;
  onFocusCommand?(): void;
  suppressPluginComposerCustomizations?: boolean;
  onComposerLayoutChange?(layout: ComposerView["layout"]): void;
  focusEndKey?: string | number;
};

const COMPOSER_SLOT_KIND = "composer";

const ignoreReportedSubmitError = () => {};

const ENTER_SHORTCUT = { label: "Enter", ariaKeyshortcuts: "Enter" };

function composerSubmission(
  submission: PromptBoxSubmissionConfig | undefined,
  onSubmit: ComposerBoxProps["onSubmit"],
): ExperimentalComposerSubmission {
  const {
    onModifierSubmit,
    queuesDraft = false,
    swapSubmitActions = false,
    showModifierSubmitAction = false,
    ...state
  } = submission ?? {};
  const runReported =
    (handler: () => void | Promise<void>): ExperimentalComposerAction["run"] =>
    () => {
      void Promise.resolve(handler()).catch(ignoreReportedSubmitError);
    };
  const draft = {
    kind: queuesDraft || swapSubmitActions ? "queue" : "send",
    requiresInput: true,
    run: runReported(() => onSubmit()),
  } as const;
  const steer =
    onModifierSubmit === undefined
      ? null
      : ({
          kind: "steer",
          requiresInput: false,
          run: runReported(() => onModifierSubmit()),
        } as const);
  const [enter, modifier] =
    swapSubmitActions && steer !== null ? [steer, draft] : [draft, steer];
  return {
    ...state,
    enter: { ...enter, shortcut: ENTER_SHORTCUT },
    modifier:
      modifier === null
        ? null
        : {
            ...modifier,
            shortcut: {
              label: modifierSubmitShortcutLabel(),
              ariaKeyshortcuts: modifierSubmitShortcutAria(),
            },
          },
    showModifierInMenu: showModifierSubmitAction,
  };
}

interface RetiredComposerRendererMembers {
  view: ComposerView;
  key: string;
  input: ExperimentalComposerInput & RetiredComposerInputMembers;
}

interface RetiredComposerInputMembers {
  handoff?: ReactNode;
}

const ComposerRendererContext =
  createContext<ExperimentalComposerRendererApi | null>(null);

export function useComposerRendererApi(): ExperimentalComposerRendererApi {
  const api = useContext(ComposerRendererContext);
  if (api === null) {
    throw new Error(
      "experimental_useComposerRenderer() is only available inside an experimental_composer component.",
    );
  }
  return api;
}

function composerVoice(
  voice: PromptVoiceConfig | undefined,
): ExperimentalComposerVoice | undefined {
  if (voice === undefined) return undefined;
  const { unsupportedReason, ...rest } = voice;
  return {
    ...rest,
    unsupportedMessage: voiceUnsupportedMessage(unsupportedReason ?? null),
  };
}

const DEFAULT_MENTION_TRIGGERS: readonly PluginMentionTrigger[] = [
  DEFAULT_PLUGIN_MENTION_TRIGGER,
];

interface MentionLinkSources {
  resolveLink: PromptMentionLinkResolver | undefined;
  attachments: readonly PromptDraftAttachment[];
  attachmentProjectId: string | undefined;
  openAttachment: ReturnType<typeof useAttachmentOpener>;
}

function mentionLinkResolver({
  resolveLink,
  attachments,
  attachmentProjectId,
  openAttachment,
}: MentionLinkSources): ExperimentalComposerInput["resolveMentionLink"] {
  return (mention) => {
    if (mention.kind !== "attachment") {
      return resolveLink?.(composerMentionResource(mention)) ?? null;
    }
    const attachment = attachments.find((item) => item.path === mention.path);
    const projectId = attachment?.sourceProjectId ?? attachmentProjectId;
    if (
      !attachment ||
      !openAttachment ||
      !projectId ||
      !isProjectAttachmentPath(attachment)
    ) {
      return null;
    }
    return () =>
      openAttachment({
        name: attachment.name,
        path: attachment.path,
        projectId,
      });
  };
}

function useStableComposerHostState(
  next: ComposerHostState,
): ComposerHostState {
  const {
    isRunning,
    isSubmitting,
    isSubmittingBlocked,
    submittingBlockedReason,
    isAttaching,
    attachmentError,
  } = next;
  return useMemo(
    () => ({
      isRunning,
      isSubmitting,
      isSubmittingBlocked,
      submittingBlockedReason,
      isAttaching,
      attachmentError,
    }),
    [
      isRunning,
      isSubmitting,
      isSubmittingBlocked,
      submittingBlockedReason,
      isAttaching,
      attachmentError,
    ],
  );
}

function composerAttachments(
  attachments: AttachmentsConfig | undefined,
  items: PromptDraftAttachment[],
): ExperimentalComposerAttachments | undefined {
  if (attachments === undefined) return undefined;
  const { onUpdate, ...rest } = attachments;
  return {
    ...rest,
    items,
    onUpdate:
      onUpdate &&
      ((update) =>
        onUpdate((current) =>
          update(current).map(promptDraftAttachmentFromComposer),
        )),
  };
}

function promptDraftAttachmentFromComposer(
  attachment: ComposerAttachment,
): PromptDraftAttachment {
  return { ...attachment };
}

function composerHistory(
  history: HistoryConfig | undefined,
  currentDraft: PromptDraftState,
): ExperimentalComposerHistory | undefined {
  if (history === undefined) return undefined;
  return {
    currentDraft: composerDraftFromPromptDraft(currentDraft),
    entries: history.entries.map(composerDraftFromPromptDraft),
    onSelectEntry: (draft) =>
      history.onSelectEntry(promptDraftFromComposerDraft(draft)),
    resetKey: history.resetKey,
  };
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
}

function createPromptBoxHandle(
  getEditor: () => ExperimentalComposerEditor,
): PromptBoxHandle {
  return {
    focusEnd: () => getEditor().focusEnd(),
    get voice() {
      return getEditor().voice ?? null;
    },
  };
}

function useComposerRendererHostApi({
  draft: draftStore,
  onSubmit,
  submission,
  textEffects,
  voice,
  promptBoxRef,
  onComposerLayoutChange,
  focusEndKey,
  onFocusCommand,
  suppressPluginComposerCustomizations: suppress = false,
  typeahead,
  attachments,
  history,
  ...input
}: ComposerBoxProps): {
  api: ExperimentalComposerRendererApi & RetiredComposerRendererMembers;
  view: PluginComposerStaticView;
  boxHost: PluginComposerHost;
  rootHost: ComposerRootHost;
  contributions: ExperimentalComposerContributions;
  typeahead: TypeaheadConfig;
} {
  const host = usePluginComposerHost();
  const syntheticKey = useId();
  const [layout, setLayout] = useState<ComposerView["layout"]>("expanded");
  const handleLayoutChange = useCallback(
    (next: ComposerView["layout"]) => {
      setLayout(next);
      onComposerLayoutChange?.(next);
    },
    [onComposerLayoutChange],
  );
  const localView = usePluginComposerStaticViewModel({
    scope: host?.scope ?? DEFAULT_COMPOSER_SCOPE,
    layout,
    isRunning: submission?.isRunning ?? false,
    isSubmitting: submission?.isSubmitting ?? false,
  });
  const view = useOptionalPluginComposerStaticView() ?? localView;
  const mountsScopedContributions = !suppress;
  const resolved = useResolvedComposerContributions(
    view.scope.kind,
    mountsScopedContributions,
  );
  const draft = useSyncExternalStore(
    draftStore.subscribeDraft,
    draftStore.getCurrent,
    draftStore.getCurrent,
  );
  const draftAttachments = draft.attachments;
  const liveView = useMemo<ComposerView>(
    () => ({ ...view, draft: composerViewDraft(draft) }),
    [draft, view],
  );
  const previousAttachmentPathsRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const paths = new Set(draftAttachments.map((item) => item.path));
    for (const path of previousAttachmentPathsRef.current) {
      if (!paths.has(path)) releaseLocalAttachmentPreview(path);
    }
    previousAttachmentPathsRef.current = paths;
  }, [draftAttachments]);
  const inputSubmission = composerSubmission(submission, onSubmit);
  const hostState = useStableComposerHostState(
    composerHostState({
      submission: inputSubmission,
      attachments: attachments ?? {},
      voiceState: voice?.state ?? null,
      hasInput: draft.text.trim().length > 0 || draft.attachments.length > 0,
    }),
  );
  const submitForPlugin =
    (state: ComposerHostState) =>
    async ({ mode, ...extras }: ComposerEditorSubmission) => {
      if (host?.sendsOnEnter !== true) {
        throw new Error("This composer cannot submit programmatically.");
      }
      const current = host.getCurrent();
      if (
        current.text.trim().length === 0 &&
        current.attachments.length === 0
      ) {
        throw new Error("Type a message first.");
      }
      const onModifierSubmit = submission?.onModifierSubmit;
      const runsSteer =
        mode === "steer-if-active"
          ? onModifierSubmit !== undefined
          : mode === "enter" && submission?.swapSubmitActions === true;
      const run = runsSteer ? onModifierSubmit : onSubmit;
      if (run === undefined || state.isSubmittingBlocked) {
        throw new Error(
          state.submittingBlockedReason ??
            "This composer can't submit right now.",
        );
      }
      await run(extras);
    };
  const boxHost = useMemo<PluginComposerHost>(
    () => ({
      ...(host ?? {
        scope: DEFAULT_COMPOSER_SCOPE,
        textEffectKey: `composer-box:${syntheticKey}`,
        focus: () => {},
      }),
      getCurrent: draftStore.getCurrent,
      subscribeDraft: draftStore.subscribeDraft,
      setDraft: draftStore.setDraft,
    }),
    [draftStore, host, syntheticKey],
  );
  const key = boxHost.textEffectKey;
  const inputLocked = useComposerInputLock(key);
  const focusComposerShortcut = useAppCommandShortcut("composer.focus");
  const dispatchAppCommandKey = useAppCommandKeyDispatch();
  const openAttachment = useAttachmentOpener();
  const threadTitleResources = useThreadTitleMentionResources();
  const queryClient = useContext(QueryClientContext);
  const reportTypeaheadLayout = useContext(QueuedEditorTypeaheadLayoutContext);
  const maxHeight = useContext(ComposerMaxHeightContext);
  const isFocusedPane = useOptionalPaneContext()?.isFocused ?? true;
  const [mountedInFocusedPane] = useState(isFocusedPane);

  const decorationSources = composerDecorationSources(
    resolved.effects,
    textEffects ?? [],
  );
  const [draftObserverRunner] = useState(createDraftObserverRunner);
  useEffect(() => {
    draftObserverRunner.update({
      text: draft.text,
      mentions: draft.mentions,
      view: liveView,
      observers: resolved.observers,
    });
  });
  useEffect(() => () => draftObserverRunner.dispose(), [draftObserverRunner]);
  const submitForPluginRef = useRef(submitForPlugin);
  useLayoutEffect(() => {
    submitForPluginRef.current = submitForPlugin;
  });
  const pluginCustomizable = host !== null && !suppress;
  const registerEditor = useCallback<ComposerRootHost["registerEditor"]>(
    (editor) => {
      if (editor.state.layout !== layout) {
        handleLayoutChange(editor.state.layout);
      }
      const bridge = {
        host: host ?? boxHost,
        pluginCustomizable,
        ...editor,
        state: { ...hostState, layout: editor.state.layout },
        submit: (submission: ComposerEditorSubmission) =>
          submitForPluginRef.current(hostState)(submission),
      };
      publishComposerEditorBridge(key, bridge);
      return () => clearComposerEditorBridge(key, bridge);
    },
    [
      boxHost,
      handleLayoutChange,
      host,
      hostState,
      key,
      layout,
      pluginCustomizable,
    ],
  );
  const getCachedThreadLink = (threadId: string) => {
    const thread =
      threadTitleResources.threadById.get(threadId) ??
      queryClient?.getQueryData<ThreadResponse>(threadQueryKey(threadId));
    return thread
      ? {
          threadId,
          projectId: thread.projectId,
          label: getThreadDisplayTitle(thread),
        }
      : null;
  };

  const mentionTriggers =
    typeahead.mention.triggers ?? DEFAULT_MENTION_TRIGGERS;
  const api: ExperimentalComposerRendererApi & RetiredComposerRendererMembers =
    {
      input: {
        ...input,
        ...(input.destination === undefined
          ? {}
          : { handoff: input.destination }),
        ...(mountedInFocusedPane ? {} : { autoFocus: false }),
        ...(maxHeight === undefined ? {} : { maxHeight }),
        submission: inputSubmission,
        voice: composerVoice(voice),
        mentionTriggers,
        commandTriggers: typeahead.command.source.skillsTriggers.filter(
          (trigger) => !mentionTriggers.some((mention) => mention === trigger),
        ),
        resolveMentionLink: mentionLinkResolver({
          resolveLink: typeahead.mention.resolveLink,
          attachments: draftAttachments,
          attachmentProjectId: attachments?.projectId,
          openAttachment,
        }),
        attachments: composerAttachments(attachments, draftAttachments),
        history: composerHistory(history, draft),
      },
      view: liveView,
      key,
      inputLocked,
      focusComposerShortcut,
      decorationSources,
      threadLinks: {
        parse: (url) => parseThreadLink(url, window.location.origin),
        cached: getCachedThreadLink,
        resolve: (threadIds, signal, onBatch) =>
          resolveThreadMentionsInBatches(
            threadIds,
            (batch, batchSignal) =>
              sdk.threads.resolveMentions({
                threadIds: batch,
                signal: batchSignal,
              }),
            signal,
            ({ threads }) => onBatch(threads),
          ),
      },
      clipboard: {
        readMessage: readMessageClipboardHtml,
        readMessageImage: readMessageClipboardImage,
      },
      dispatchAppCommandKey,
      showError: (message) => appToast.error(message),
      attachmentSrc: (path, projectId) =>
        getLocalAttachmentPreviewSrc(path) ??
        toUserAttachmentImageSrc(path, projectId),
    };
  const getEditorRef = useRef<(() => ExperimentalComposerEditor) | null>(null);
  const lastFocusEndKeyRef = useRef(focusEndKey);
  useLayoutEffect(() => {
    if (focusEndKey === undefined) return;
    if (focusEndKey === lastFocusEndKeyRef.current) return;
    lastFocusEndKeyRef.current = focusEndKey;
    getEditorRef.current?.().focusEnd();
  }, [focusEndKey]);
  const attachEditor = useCallback<ComposerRootHost["attachEditor"]>(
    (getEditor) => {
      getEditorRef.current = getEditor;
      assignRef(promptBoxRef, createPromptBoxHandle(getEditor));
      return () => {
        getEditorRef.current = null;
        assignRef(promptBoxRef, null);
      };
    },
    [promptBoxRef],
  );
  const rootHost: ComposerRootHost = {
    key,
    registerEditor,
    attachEditor,
    onFocusCommand,
    reportMenuLayout: reportTypeaheadLayout,
    runsPluginCommands: host !== null,
    composerHost: host,
  };
  const contributions: ExperimentalComposerContributions = {
    popups: resolved.popups,
    plusMenuItems: resolved.plusMenuItems,
    sendMenuItems: resolved.sendMenuItems,
    Actions: mountsScopedContributions
      ? ComposerPluginActions
      : NoComposerPluginActions,
    Popup: PluginComposerPopup,
    MenuEntry: ComposerMenuEntry,
  };
  return { api, view, boxHost, rootHost, contributions, typeahead };
}

export function ComposerRendererHostProvider({
  children,
  ...props
}: ComposerBoxProps & { children: ReactNode }) {
  const { api, view, boxHost, rootHost, contributions, typeahead } =
    useComposerRendererHostApi(props);
  return (
    <ComposerRendererContext.Provider value={api}>
      <ComposerRootHostContext.Provider value={rootHost}>
        <ComposerContributionsContext.Provider value={contributions}>
          <PluginComposerViewProvider view={view} draft={props.draft}>
            <PluginComposerHostProvider value={boxHost}>
              <ComposerSearchProvider typeahead={typeahead}>
                {children}
              </ComposerSearchProvider>
            </PluginComposerHostProvider>
          </PluginComposerViewProvider>
        </ComposerContributionsContext.Provider>
      </ComposerRootHostContext.Provider>
    </ComposerRendererContext.Provider>
  );
}

function WithEditor({
  editor,
  children,
}: {
  editor: ReactNode;
  children: ReactNode;
}) {
  const { input, inputLocked } = useComposerRendererApi();
  return (
    <ComposerFrameContext.Provider
      value={{
        surface: input.surface,
        locked: inputLocked,
        enter: input.submission.enter.kind,
        editor,
      }}
    >
      {children}
    </ComposerFrameContext.Provider>
  );
}
export function ComposerBox(props: ComposerBoxProps) {
  const replacement = useComposerReplacement();
  const bootSettled = usePluginFrontendsSettled();
  const loadFailed = usePluginFrontendLoadFailed();
  const [attempt, setAttempt] = useState(0);
  const registration =
    replacement.kind === "plugin" ? replacement.registration : null;
  const fallback = replacement.kind === "plugin" ? replacement.fallback : null;
  const pluginId = registration?.pluginId ?? null;
  const handleReload = useCallback(() => {
    if (pluginId !== null) resetCrashedPluginSlots(pluginId);
    setAttempt((current) => current + 1);
  }, [pluginId]);
  const handleCrash = useCallback(
    (crashedPluginId: string) => {
      appToast.error(`${registration?.title ?? "Composer"} crashed`, {
        description:
          fallback === null
            ? `The ${crashedPluginId} plugin's composer stopped working.`
            : `The ${crashedPluginId} plugin's composer stopped working; showing ${fallback.title} until you reload it.`,
        action: { label: "Reload", onClick: handleReload },
        duration: Number.POSITIVE_INFINITY,
      });
    },
    [fallback, handleReload, registration?.title],
  );

  if (registration === null) {
    const loadingShape =
      props.surface === "new-thread"
        ? "new-thread"
        : props.compact?.when === "always"
          ? "thread-compact"
          : "thread";
    return (
      <ComposerPlaceholder
        state={
          replacement.kind === "loading" || !bootSettled
            ? { kind: "loading", shape: loadingShape }
            : loadFailed
              ? { kind: "failed", onRetry: schedulePluginFrontendReconcile }
              : { kind: "missing" }
        }
      />
    );
  }
  const Composer = registration.component;
  const crashedPlaceholder = (
    <ComposerPlaceholder
      state={{
        kind: "crashed",
        pluginTitle: registration.title,
        onReload: handleReload,
      }}
    />
  );
  const FallbackComposer = fallback?.component;
  const editor =
    fallback === null || FallbackComposer === undefined ? (
      crashedPlaceholder
    ) : (
      <PluginSlotMount
        key={`${fallback.pluginId}/${fallback.id}/${fallback.generation}`}
        pluginId={fallback.pluginId}
        slotKind={COMPOSER_SLOT_KIND}
        slotId={fallback.id}
        crashFallback={crashedPlaceholder}
      >
        <FallbackComposer />
      </PluginSlotMount>
    );
  return (
    <ComposerRendererHostProvider {...props}>
      <div data-composer-box="" className="w-full">
        <PluginSlotMount
          key={`${registration.pluginId}/${registration.id}/${registration.generation}/${attempt}`}
          pluginId={registration.pluginId}
          slotKind={COMPOSER_SLOT_KIND}
          slotId={registration.id}
          crashFallback={editor}
          onCrash={handleCrash}
        >
          {isFrame(Composer) ? (
            <WithEditor editor={editor}>
              <Composer />
            </WithEditor>
          ) : (
            <Composer />
          )}
        </PluginSlotMount>
      </div>
    </ComposerRendererHostProvider>
  );
}
