import { WIRE_ENVIRONMENT_ID } from "~/wireEnvironmentId";
import { serves } from "~/served";
import { ModelAccountPicker } from "../agents/ModelAccountPicker"; // agents
import { useComposerTypingGuard } from "./useComposerTypingGuard";
import { insertAttachmentReferencesForDraft } from "./composerAttachmentReferences";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { useServerKnown } from "../../state/environments";
import { useRightPanelStore } from "~/rightPanelStore";
import { AttachmentFilePreview } from "../files/AttachmentFilePreview";
import { Dialog } from "@astryxdesign/core/Dialog";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  importPastedComposerText,
  readPastedComposerContext,
} from "../composerInlineTokenPaste";
import { RefreshIcon } from "~/components/common/RefreshIcon";
import {
  questionAttachmentDraftId,
  countQuestionAttachments,
  useQuestionAttachmentPreparation,
  changeQuestionAttachmentPreparation,
} from "../../questionAttachments";
import type {
  KeybindingCommand,
  AssistantCitation,
  ChatAttachment as ContractChatAttachment,
  ChatFileAttachment,
  EnvironmentId,
  ProjectId,
  ProviderApprovalDecision,
  ThreadContextRecord,
  ResolvedKeybindingsConfig,
  RuntimeRequestId,
  ScopedThreadRef,
  ServerProviderSkill,
  ThreadId,
  SnapShotSource,
} from "@bb-box/agents-shared/types";
import {
  AuthOrchestrationOperateScope,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@bb-box/agents-shared/types";
import type { ConnectionPresentation } from "@bb-box/agents-client/connection";
import {
  isPasteAsTextShortcut,
  nextPastedTextFileName,
  pastedTextDisposition,
  wouldTextPasteExceedLimit,
  largePasteAttachedToast,
} from "~/model/textPaste";
import { serializeComposerFileLink } from "@bb-box/agents-shared/composerTrigger";
import { folderDropTarget, resolveDroppedFolderPath } from "./folderDrop";
import { splitTransferredFiles } from "./workspaceFileDrop";
import {
  Fragment,
  memo,
  type ComponentProps,
  type ReactNode,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal, flushSync } from "react-dom";
import {
  clampCollapsedComposerCursor,
  type ComposerTrigger,
  type ComposerSubmissionIntent,
  collapseExpandedComposerCursor,
  composerRequiresModifier,
  composerSubmissionIntentForKey,
  composerStateAtPromptEnd,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  formatAssistantCitationForComposer,
  isPathSuggestionCurrent,
  replaceTextRange,
} from "../../composer-logic";
import { composerPlaceholder } from "../../composerPlaceholder";
import {
  listContinuationForEnter,
  listIndentForTab,
} from "../../composer-list-continuation";
import {
  deriveComposerSendState,
  readFileAsDataUrl,
  threadShellHasStarted,
} from "../ChatView.logic";
import {
  dataTransferHasComposerMention,
  makeComposerMentionDragHandlers,
} from "./composerMentionDrag";
import {
  composerFloatingLayerProps,
  isInsideCollapsedComposerControls,
  isInsideRestingComposerControlScope,
} from "./composerEventScope";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
  type PersistedComposerFileAttachment,
  type PersistedComposerImageAttachment,
  composerFileDedupKey,
  composerFileMatchesReattachMarker,
  composerFileNeedsReattach,
  composerDraftHasUserContent,
  composerTargetKey,
  hydrateImagesFromPersisted,
  useComposerDraftStore,
  useComposerThreadDraft,
  useComposerDraftModel,
} from "../../composerDraftStore";
import {
  MAX_STASH_ENTRIES,
  partitionStashAttachments,
  usePromptStashStore,
  type PromptStashEntry,
} from "../../promptStashStore";
import { ComposerStashBadge } from "./ComposerStashBadge";
import { ComposerStashMenu } from "./ComposerStashMenu";
import { useComposerTriggerState } from "./useComposerTriggerState";
import { useComposerFocusState } from "./useComposerFocusState";
import { useComposerMultilinePrompt } from "./useComposerMultilinePrompt";
import {
  ComposerTasksBadge,
  ComposerTasksContent,
  ComposerTasksDrawer,
  type ComposerTaskStep,
  type ComposerTasksProgress,
} from "./ComposerTasksBadge";
import { ComposerActivityRow } from "./ComposerActivityStatus";
import {
  reconcileAttachmentContextReferences,
  useRetainedContextPayloads,
} from "./composerContextUndo";
import type { ThreadSyncPhase } from "../../threadSync";
import { ComposerBanner } from "./ComposerBanner";
import {
  COMPOSER_SURFACE_VARS_CLASS,
  ComposerSurface,
} from "./ComposerSurface";
import {
  ComposerBannerStack,
  type ComposerBannerStackContent,
  type ComposerBannerStackItem,
} from "./ComposerBannerStack";
import {
  compressImageForStash,
  isHeicImageFile,
} from "../../lib/imageCompression";
import { AttachmentImage } from "../media/AttachmentImage";
import {
  fileAttachmentTooLargeMessage,
  formatAttachmentSize,
} from "~/model/state/attachments";
import {
  attachmentsToReleaseOnUploadCapabilityLoss,
  composerOtherFilesForPresentation,
  classifyComposerAttachmentFile,
  composerImageFromFile,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  isPreviewableComposerVideo,
  normalizeComposerImageFileMimeType,
  shouldHandleComposerAttachmentPaste,
} from "./composerAttachmentFiles";
import {
  readAttachmentUpload,
  releaseAttachmentUpload,
  releaseDraftAttachment,
  releasePersistedAttachmentUpload,
  retryAttachmentUpload,
  startAttachmentUpload,
  useAttachmentUploadStore,
  verifyStashedAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import {
  attachmentUploadBlockReason,
  formatAttachmentUploadProgress,
} from "../../lib/attachmentUploadState";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { getTerminalFocusOwner } from "../../lib/terminalFocus";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../../keybindings";
import {
  type TerminalContextDraft,
  type TerminalContextSelection,
} from "../../lib/terminalContext";
import {
  replaceComposerContextReferences,
  toKindScopedComposerContextId,
} from "@bb-box/agents-shared/composerContextReferences";
import {
  getRestingComposerImagePreviewCounts,
  resolveRestingComposerControlsLayout,
  shouldAnimateComposerRestingTransition,
  shouldUseCompactComposerPrimaryActions,
  shouldUseCompactComposerFooter,
  shouldUseRestingComposerLayout,
} from "../composerFooterLayout";
import { measureRestingComposerControls } from "./restingComposerControlsMeasurement";
import {
  type ComposerCitationCommentRequest,
  type ComposerPromptEditorHandle,
  ComposerPromptEditor,
} from "../ComposerPromptEditor";
import {
  ComposerContextActionsContext,
  composerContextRecordsFromDraft,
  uploadedContextRecordFromDraft,
} from "../composerContextPresentation";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import {
  collectInlineContextIds,
  stripInlineContextReferences,
  type ComposerContextReference,
  ensureInlineContextReferences,
  formatInlineContextReference,
  insertInlineContextReference,
  inlineContextReferenceReplacement,
} from "~/lib/composerContextReferences";
import {
  asKnownContextRecord,
  attachmentContextRecord,
  composerContextImportLookupIds,
  isSameComposerContextPayload,
  uploadedAttachmentContextRecord,
  fileContextReference,
  imageContextReference,
  reviewCommentContextId,
  reviewCommentContextReference,
  reviewCommentContextRecord,
  reviewCommentFromRecord,
  terminalContextDraftFromRecord,
  terminalContextReference,
  terminalContextRecord,
  threadContextRecord,
  threadContextReference,
} from "~/lib/composerContextRecords";
import {
  copiedComposerAttachmentFile,
  rememberCopiedComposerAttachments,
} from "~/lib/copiedComposerAttachments";
import { matchComposerThreadItems } from "~/model/composerThreadItems";
import {
  useThreadContextDrop,
  threadContextDropTargetProps,
} from "./threadContextDrag";
import { readThreadShell, useThreadShells } from "~/state/entities";
import { requestConfirmDialog } from "~/confirmDialog";
import { encodeComposerContextFragment } from "@bb-box/agents-shared/composerContextClipboard";
import type {
  ComposerContextClipboardFragment,
  ComposerContextRecord,
} from "@bb-box/agents-shared/types";
import { resolveAssetUrl } from "~/assets/assetUrls";
import { pageLink } from "~/state/pages";
import { readPreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useComposerPathSearch } from "~/state/queries";
import { ProviderModelPicker } from "./ProviderModelPicker";
import {
  type ComposerCommandItem,
  ComposerCommandMenu,
  composerSuggestionOptionId,
} from "./ComposerCommandMenu";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ComposerImageThumbnail } from "./ComposerImageThumbnail";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { ComposerPendingApprovalPanel } from "./ComposerPendingApprovalPanel";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { ComposerControl, ComposerControlSeparator } from "./ComposerControl";
import { resolveComposerMenuActiveItemId } from "./composerMenuHighlight";
import { buildPullRequestReferenceContext } from "../pullRequest/pullRequestDetail.logic";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";
import {
  nextThinking,
  ThinkingPicker,
  thinkingMenuGroup,
  type ThinkingChoice,
} from "./ThinkingPicker";
import type { TraitsMenuGroupsRender } from "./CompactComposerControlsMenu";
import { ContextWindowMeterPlaceholder } from "./ContextWindowMeter";
import { shouldReserveContextWindowMeter } from "./ContextWindowMeter.logic";
import {
  attachVideoThumbnail,
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "./ExpandedImagePreview";
import {
  SNAP_SHOT_ATTACHMENT_FRAME_CLASS,
  SnapShotAttachmentDetails,
} from "./SnapShotAttachmentDetails";
import {
  getPendingSnapShotAnimations,
  pendingSnapShotAnimationIdsForTarget,
  shouldAnimateSnapShotArrival,
  subscribeToPendingSnapShotAnimations,
} from "../../lib/snapShotAnimation";
import { resizeSnapShotSource } from "../../lib/snapShotSource";
import { basenameOfPath } from "../../pierre-icons";
import { cn, isMacPlatform, randomUUID } from "~/lib/utils";
import {
  getComposerPromptLengthValidationMessage,
  getComposerSubmissionValidationMessage,
  submitComposerDraft,
} from "./composerSubmission";
import { ComposerPromptLengthValidation } from "./ComposerPromptLengthValidation";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { pendingDraftWork } from "./pendingDraftWork";
import { remainingComposerAttachmentSlots } from "./composerThreadImport";
import { isTimelineScrollTarget } from "./timelineScrollTarget";
import {
  createComposerScrollGestureState,
  recordComposerScrollGestureEvent,
  shouldCollapseComposerForScrollKey,
  resetComposerScrollGesture,
  suppressActiveComposerScrollGesture,
} from "./composerScrollGesture";
import { prepareVideoFirstFrame } from "../../lib/videoFirstFrame";
import { observeResize } from "~/lib/observeResize";

function ComposerVideoThumbnail({ file }: { file: File }) {
  const setVideo = (video: HTMLVideoElement | null) => {
    if (!video) return;
    return attachVideoThumbnail(video, file);
  };

  return (
    <video
      ref={setVideo}
      muted
      playsInline
      preload="metadata"
      aria-hidden="true"
      onLoadedMetadata={(event) => prepareVideoFirstFrame(event.currentTarget)}
      className="pointer-events-none absolute inset-0 size-full object-cover"
    />
  );
}

type ComposerCommandMenuPosition = {
  bottom: number;
  left: number;
  maxHeight: number;
  width: number;
};

function SnapShotAttachmentFrame({
  animationId,
  animationSource,
  arrival,
  animateArrival,
  className,
  ...props
}: ComponentProps<"div"> & {
  readonly animationId?: string | undefined;
  readonly animationSource?: SnapShotSource | undefined;
  readonly arrival?: boolean | undefined;
  readonly animateArrival?: boolean | undefined;
}) {
  const frameRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame || (!animationId && !arrival)) return;
    frame.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [animationId, arrival]);

  return (
    <div
      ref={frameRef}
      className={cn(
        animateArrival &&
          !animationId &&
          "origin-center transition-[opacity,scale] duration-300 ease-drawer starting:scale-95 starting:opacity-0 motion-reduce:transition-none motion-reduce:starting:scale-100 motion-reduce:starting:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

// agents: bb's collapsing grid (PromptBoxInternal's COLLAPSING_GRID_CLASS): the card's two
// layouts fold through grid-template-rows, 180ms on an ease-out curve.
const COMPOSER_COLLAPSE_TRANSITION_MS = 180;
const COMPOSER_COLLAPSING_GRID_CLASS =
  "grid transition-[grid-template-rows,opacity] duration-[180ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none";
const COMPOSER_SCROLL_COLLAPSE_THRESHOLD_PX = 24;
const COMPOSER_SCROLL_GESTURE_RESET_MS = 120;
const COMPOSER_RESTING_TRANSITION_CLEANUP_BUFFER_MS = 50;
const COMPOSER_RESTING_TRANSITION_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX = 4;

function useComposerRestingTransition(
  isCollapsed: boolean,
  isResting: boolean,
  restingControlsRef: React.RefObject<HTMLDivElement | null>,
  onOverlayHeightChange: (height: number) => void,
  animationsActive: boolean,
  animationDurationMs: number,
) {
  const elementRef = useRef<HTMLDivElement>(null);
  const isCollapsedRef = useRef(isCollapsed);
  const previousCollapsedRef = useRef(isCollapsed);
  const previousRestingRef = useRef(isResting);
  const previousHeightRef = useRef<number | null>(null);
  const previousModelStripHeightRef = useRef<number | null>(null);
  const previousContentOffsetsRef = useRef<{
    promptFromTop: number | null;
    promptHeight: number | null;
    actionFromBottom: number | null;
    controlsFromBottom: number | null;
    controlsFromLeft: number | null;
    surfaceBottomInset: number | null;
  }>({
    promptFromTop: null,
    promptHeight: null,
    actionFromBottom: null,
    controlsFromBottom: null,
    controlsFromLeft: null,
    surfaceBottomInset: null,
  });
  const animationRef = useRef<Animation | null>(null);
  const animationTargetHeightRef = useRef<number | null>(null);
  const contentAnimationsRef = useRef<Animation[]>([]);
  const stateChangeAnimationsRef = useRef<Animation[]>([]);
  const pinnedOverlayRef = useRef<HTMLElement | null>(null);
  const transitionCleanupTimeoutRef = useRef<number | null>(null);
  const transitionLayoutRequestRef = useRef(0);
  const hasCompletedInitialLayoutRef = useRef(false);

  const clearOverlayPin = () => {
    // The overlay belongs to the chat view and outlives this composer, so it
    // is remembered from pin time rather than re-resolved through a ref that
    // React may already have detached during unmount.
    const overlay = pinnedOverlayRef.current;
    pinnedOverlayRef.current = null;
    overlay?.style.removeProperty("height");
    overlay?.style.removeProperty("display");
    overlay?.style.removeProperty("flex-direction");
    overlay?.style.removeProperty("justify-content");
  };

  const clearTransitionStyles = () => {
    const element = elementRef.current;
    const footer = element?.querySelector<HTMLElement>(
      '[data-chat-composer-footer="true"]',
    );
    element?.style.removeProperty("overflow");
    element?.style.removeProperty("clip-path");
    element?.style.removeProperty("overflow-clip-margin");
    element
      ?.querySelector<HTMLElement>('[data-chat-composer-surface="true"]')
      ?.style.removeProperty("height");
    footer?.style.removeProperty("position");
    footer?.style.removeProperty("top");
    footer?.style.removeProperty("bottom");
    footer?.style.removeProperty("left");
    footer?.style.removeProperty("right");
    footer?.style.removeProperty("height");
    const shell = element?.closest<HTMLElement>('[data-slot="composer-shell"]');
    shell?.removeAttribute("data-model-strip-transition");
    const modelStrip = shell?.querySelector<HTMLElement>(
      '[data-composer-model-strip="true"]',
    );
    for (const property of [
      "position",
      "top",
      "visibility",
      "height",
      "min-height",
      "padding-top",
      "align-items",
      "z-index",
      "pointer-events",
    ]) {
      modelStrip?.style.removeProperty(property);
    }
    clearOverlayPin();
  };

  useLayoutEffect(() => {
    isCollapsedRef.current = isCollapsed;
  });

  const transitionToCurrentGeometry = (stateChanged: boolean) => {
    const element = elementRef.current;
    const surface = element?.querySelector<HTMLElement>(
      '[data-chat-composer-surface="true"]',
    );
    if (!element || !surface) return;

    const nextIsCollapsed = isCollapsedRef.current;

    const visibleTransitionElement = (selector: string) =>
      Array.from(element.querySelectorAll<HTMLElement>(selector)).find(
        (candidate) => candidate.getClientRects().length > 0,
      ) ?? null;
    const prompt = visibleTransitionElement(
      '[data-composer-prompt-surface="true"], [data-chat-composer-transition-prompt="true"]',
    );
    const action = visibleTransitionElement(
      '[data-chat-composer-transition-actions="true"]',
    );
    const footer = element.querySelector<HTMLElement>(
      '[data-chat-composer-footer="true"]',
    );
    const continuousControls =
      element.dataset.inlineRestingControls === "true" ||
      element.dataset.modelOnlyStrip === "true";
    const controls = nextIsCollapsed
      ? restingControlsRef.current
      : element.querySelector<HTMLElement>(
          '[data-chat-composer-controls="left"]',
        );

    const shell = element.closest<HTMLElement>('[data-slot="composer-shell"]');
    const modelStrip = shell?.querySelector<HTMLElement>(
      '[data-composer-model-strip="true"]',
    );
    const interruptedStripHeight =
      animationRef.current && modelStrip
        ? modelStrip.getBoundingClientRect().height
        : null;
    const interruptedAnimation = animationRef.current;
    const interruptedPromptTop = interruptedAnimation
      ? (prompt?.getBoundingClientRect().top ?? null)
      : null;
    const interruptedActionTop = interruptedAnimation
      ? (action?.getBoundingClientRect().top ?? null)
      : null;
    const interruptedControlsLeft = interruptedAnimation
      ? (controls?.getBoundingClientRect().left ?? null)
      : null;
    const interruptedControlsTop = interruptedAnimation
      ? (controls?.getBoundingClientRect().top ?? null)
      : null;
    const interruptedHeight = interruptedAnimation
      ? element.getBoundingClientRect().height
      : null;
    const interruptedTargetHeight = animationTargetHeightRef.current;
    const interruptedCurrentTime =
      typeof interruptedAnimation?.currentTime === "number"
        ? interruptedAnimation.currentTime
        : null;
    const interruptedDuration =
      interruptedAnimation?.effect?.getComputedTiming().duration;
    if (transitionCleanupTimeoutRef.current !== null) {
      window.clearTimeout(transitionCleanupTimeoutRef.current);
      transitionCleanupTimeoutRef.current = null;
    }
    interruptedAnimation?.cancel();
    animationRef.current = null;
    for (const animation of contentAnimationsRef.current) animation.cancel();
    contentAnimationsRef.current = [];
    if (stateChanged) {
      for (const animation of stateChangeAnimationsRef.current)
        animation.cancel();
      stateChangeAnimationsRef.current = [];
    }
    clearTransitionStyles();

    const nextRect = element.getBoundingClientRect();
    const nextHeight = nextRect.height;
    const nextModelStripHeight =
      modelStrip?.getBoundingClientRect().height ?? null;
    // The chat view resize-observes the overlay to place the timeline
    // inset, the scroll-to-end pill, and the mini player. Publishing the
    // destination height here turns that feedback into one update instead
    // of a ChatView re-render on every animation frame.
    const overlay = element.closest<HTMLElement>(
      '[data-chat-composer-overlay="true"]',
    );
    const overlayRect = overlay?.getBoundingClientRect();
    const overlayHeight = overlayRect?.height ?? null;
    if (overlayHeight !== null) {
      onOverlayHeightChange(overlayHeight);
    }
    const nextPromptRect = prompt?.getBoundingClientRect() ?? null;
    const nextPromptTop = nextPromptRect?.top ?? null;
    const nextActionTop = action?.getBoundingClientRect().top ?? null;
    const nextControlsRect = controls?.getBoundingClientRect() ?? null;
    const nextControlsTop = nextControlsRect?.top ?? null;
    const footerBottom = footer
      ? nextRect.bottom - footer.getBoundingClientRect().bottom
      : 1;
    const previousHeight = interruptedHeight ?? previousHeightRef.current;
    const targetChanged =
      interruptedTargetHeight === null ||
      Math.abs(interruptedTargetHeight - nextHeight) >= 0.5;
    const shouldAnimate = shouldAnimateComposerRestingTransition({
      hasCompletedInitialLayout: hasCompletedInitialLayoutRef.current,
      stateChanged,
      hasInterruptedAnimation: interruptedHeight !== null,
    });

    if (
      shouldAnimate &&
      animationsActive &&
      previousHeight !== null &&
      Math.abs(previousHeight - nextHeight) >= 0.5
    ) {
      const remainingDuration =
        typeof interruptedDuration === "number" &&
        interruptedCurrentTime !== null
          ? Math.max(1, interruptedDuration - interruptedCurrentTime)
          : animationDurationMs;
      const duration =
        interruptedHeight !== null && !targetChanged
          ? remainingDuration
          : animationDurationMs;
      element.style.overflow = "clip";
      if (modelStrip) {
        const controlsClearance = Math.max(
          nextModelStripHeight ?? 0,
          previousModelStripHeightRef.current ?? 0,
        );
        element.style.overflowClipMargin = `${controlsClearance}px`;
        element.style.clipPath = `inset(0 0 -${controlsClearance}px 0)`;
      }
      surface.style.height = "100%";

      if (overlay && overlayHeight !== null) {
        overlay.style.height = `${String(overlayHeight)}px`;
        overlay.style.display = "flex";
        overlay.style.flexDirection = "column";
        overlay.style.justifyContent = "flex-end";
        pinnedOverlayRef.current = overlay;
      }

      if (footer) {
        footer.style.position = "absolute";
        footer.style.top = "auto";
        footer.style.bottom = `${String(footerBottom)}px`;
        footer.style.height = "3rem";
        if (nextIsCollapsed) {
          footer.style.left = "auto";
          footer.style.right = "1px";
        } else {
          footer.style.left = "1px";
          footer.style.right = "1px";
        }
      }

      let stripAnimation: Animation | null = null;
      if (modelStrip) {
        const stripHeight = modelStrip.getBoundingClientRect().height;
        const stripOverlap = -Number.parseFloat(
          getComputedStyle(modelStrip).marginTop,
        );
        const fromHeight =
          interruptedStripHeight ??
          (previousCollapsedRef.current
            ? (previousModelStripHeightRef.current ?? stripHeight)
            : stripOverlap);
        const toHeight = nextIsCollapsed ? stripHeight : stripOverlap;
        modelStrip.style.position = "relative";
        modelStrip.style.top = "auto";
        modelStrip.style.visibility = "visible";
        modelStrip.style.minHeight = "0";
        modelStrip.style.paddingTop = "0";
        modelStrip.style.alignItems = "flex-end";
        modelStrip.style.pointerEvents = "none";
        modelStrip.style.zIndex = "20";
        shell?.setAttribute("data-model-strip-transition", "true");
        stripAnimation = modelStrip.animate(
          [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }],
          {
            duration,
            easing: COMPOSER_RESTING_TRANSITION_EASING,
            fill: "both",
          },
        );
      }

      const animation = element.animate(
        [{ height: `${previousHeight}px` }, { height: `${nextHeight}px` }],
        {
          duration,
          easing: COMPOSER_RESTING_TRANSITION_EASING,
          fill: "both",
        },
      );
      animationRef.current = animation;
      animationTargetHeightRef.current = nextHeight;

      const animatedRect = element.getBoundingClientRect();
      const previousBottom =
        overlayRect &&
        previousContentOffsetsRef.current.surfaceBottomInset !== null
          ? overlayRect.bottom -
            previousContentOffsetsRef.current.surfaceBottomInset
          : animatedRect.bottom;
      const bottomShift = previousBottom - animatedRect.bottom;
      const previousPromptTop =
        interruptedPromptTop ??
        (previousContentOffsetsRef.current.promptFromTop === null
          ? null
          : animatedRect.top +
            bottomShift +
            previousContentOffsetsRef.current.promptFromTop);
      const previousActionTop =
        interruptedActionTop ??
        (previousContentOffsetsRef.current.actionFromBottom === null
          ? null
          : previousBottom -
            previousContentOffsetsRef.current.actionFromBottom);
      const contentAnimations: Animation[] = stripAnimation
        ? [stripAnimation]
        : [];
      const animateContentPosition = (
        content: HTMLElement | null,
        previousTop: number | null,
        previousLeft: number | null = null,
      ) => {
        if (!content || previousTop === null) return;
        const rect = content.getBoundingClientRect();
        const offset = previousTop - rect.top;
        const offsetX = previousLeft === null ? 0 : previousLeft - rect.left;
        if (Math.abs(offset) < 0.5 && Math.abs(offsetX) < 0.5) return;
        contentAnimations.push(
          content.animate(
            [
              { transform: `translate(${offsetX}px, ${offset}px)` },
              { transform: "none" },
            ],
            {
              duration,
              easing: COMPOSER_RESTING_TRANSITION_EASING,
            },
          ),
        );
      };
      animateContentPosition(prompt, previousPromptTop);
      animateContentPosition(action, previousActionTop);
      if (continuousControls) {
        const previousControlsTop =
          interruptedControlsTop ??
          (previousContentOffsetsRef.current.controlsFromBottom === null
            ? null
            : previousBottom -
              previousContentOffsetsRef.current.controlsFromBottom);
        const previousControlsLeft =
          interruptedControlsLeft ??
          (previousContentOffsetsRef.current.controlsFromLeft === null
            ? null
            : animatedRect.left +
              previousContentOffsetsRef.current.controlsFromLeft);
        animateContentPosition(
          controls,
          previousControlsTop,
          previousControlsLeft,
        );
      }
      contentAnimationsRef.current = contentAnimations;

      if (stateChanged) {
        const stateChangeAnimations: Animation[] = [];

        const previousPromptHeight =
          previousContentOffsetsRef.current.promptHeight;
        if (
          !nextIsCollapsed &&
          prompt &&
          nextPromptRect &&
          previousPromptHeight !== null &&
          nextPromptRect.height - previousPromptHeight >= 0.5
        ) {
          const hiddenHeight = nextPromptRect.height - previousPromptHeight;
          stateChangeAnimations.push(
            prompt.animate(
              [
                { clipPath: `inset(0 0 ${String(hiddenHeight)}px 0)` },
                { clipPath: "inset(0 0 0 0)" },
              ],
              {
                duration,
                easing: COMPOSER_RESTING_TRANSITION_EASING,
              },
            ),
          );
        }

        const arrivingControls = nextIsCollapsed
          ? restingControlsRef.current
          : element.querySelector<HTMLElement>(
              '[data-chat-composer-controls="left"]',
            );
        if (arrivingControls && !continuousControls) {
          const drift = nextIsCollapsed
            ? -COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX
            : COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX;
          stateChangeAnimations.push(
            arrivingControls.animate(
              [
                { opacity: 0, transform: `translateY(${String(drift)}px)` },
                { opacity: 1, transform: "none" },
              ],
              {
                duration: nextIsCollapsed ? duration : duration / 2,
                delay: nextIsCollapsed ? 0 : duration / 2,
                fill: "backwards",
                easing: COMPOSER_RESTING_TRANSITION_EASING,
              },
            ),
          );
        }

        const arrivingImagePreviews = nextIsCollapsed
          ? Array.from(
              element.querySelectorAll<HTMLElement>(
                '[data-chat-composer-resting-images="true"]',
              ),
            )
          : Array.from(
              element.querySelectorAll<HTMLElement>(
                '[data-chat-composer-expanded-image="true"]',
              ),
            );
        for (const imagePreview of arrivingImagePreviews) {
          stateChangeAnimations.push(
            imagePreview.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: nextIsCollapsed ? duration : duration / 2,
              delay: nextIsCollapsed ? 0 : duration / 2,
              fill: "backwards",
              easing: COMPOSER_RESTING_TRANSITION_EASING,
            }),
          );
        }
        stateChangeAnimationsRef.current = stateChangeAnimations;
      }

      const finishTransition = (cancelAnimations: boolean) => {
        if (animationRef.current !== animation) return;
        if (transitionCleanupTimeoutRef.current !== null) {
          window.clearTimeout(transitionCleanupTimeoutRef.current);
          transitionCleanupTimeoutRef.current = null;
        }
        if (cancelAnimations) {
          animation.cancel();
          for (const contentAnimation of contentAnimationsRef.current) {
            contentAnimation.cancel();
          }
          for (const stateChangeAnimation of stateChangeAnimationsRef.current) {
            stateChangeAnimation.cancel();
          }
        }
        animationRef.current = null;
        animationTargetHeightRef.current = null;
        contentAnimationsRef.current = [];
        stateChangeAnimationsRef.current = [];
        animation.cancel();
        stripAnimation?.cancel();
        clearTransitionStyles();
      };
      void animation.finished
        .catch(() => undefined)
        .then(() => finishTransition(false));
      // A suspended document timeline can leave `finished` pending while
      // these measurement styles remain active. Wall-clock cleanup makes
      // the natural layout the eventual source of truth in that case.
      transitionCleanupTimeoutRef.current = window.setTimeout(
        () => finishTransition(true),
        duration + COMPOSER_RESTING_TRANSITION_CLEANUP_BUFFER_MS,
      );
    } else {
      animationTargetHeightRef.current = null;
    }

    previousCollapsedRef.current = nextIsCollapsed;
    previousHeightRef.current = nextHeight;
    previousModelStripHeightRef.current = nextModelStripHeight;
    previousContentOffsetsRef.current = {
      promptFromTop:
        nextPromptTop === null ? null : nextPromptTop - nextRect.top,
      promptHeight: nextPromptRect?.height ?? null,
      actionFromBottom:
        nextActionTop === null ? null : nextRect.bottom - nextActionTop,
      controlsFromBottom:
        nextControlsTop === null ? null : nextRect.bottom - nextControlsTop,
      controlsFromLeft:
        nextControlsRect === null
          ? null
          : nextControlsRect.left - nextRect.left,
      surfaceBottomInset: overlayRect
        ? overlayRect.bottom - nextRect.bottom
        : null,
    };
  };

  useLayoutEffect(() => {
    const requestId = transitionLayoutRequestRef.current + 1;
    transitionLayoutRequestRef.current = requestId;
    const stateChanged = previousCollapsedRef.current !== isCollapsed;
    // A non-Git context strip enters or leaves flow through ChatView state in
    // an earlier layout effect. Let React flush that parent update before the
    // FLIP reads its destination geometry, while still running before paint.
    queueMicrotask(() => {
      if (transitionLayoutRequestRef.current !== requestId) return;
      transitionToCurrentGeometry(stateChanged);
    });
    return () => {
      if (transitionLayoutRequestRef.current === requestId) {
        transitionLayoutRequestRef.current += 1;
      }
    };
  }, [isCollapsed, transitionToCurrentGeometry]);

  useLayoutEffect(() => {
    if (previousRestingRef.current === isResting) return;
    previousRestingRef.current = isResting;
    if (animationRef.current) return;
    const overlay = elementRef.current?.closest<HTMLElement>(
      '[data-chat-composer-overlay="true"]',
    );
    if (overlay) onOverlayHeightChange(overlay.getBoundingClientRect().height);
  }, [isResting, onOverlayHeightChange]);

  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    const body = element.querySelector<HTMLElement>(
      '[data-chat-composer-body="true"]',
    );
    return observeResize(body ? [element, body] : element, (entries) => {
      if (animationRef.current) {
        if (body && entries.some((entry) => entry.target === body)) {
          transitionToCurrentGeometry(false);
        }
        return;
      }
      const elementRect = element.getBoundingClientRect();
      const visibleTransitionElement = (selector: string) =>
        Array.from(element.querySelectorAll<HTMLElement>(selector)).find(
          (candidate) => candidate.getClientRects().length > 0,
        ) ?? null;
      const promptRect = visibleTransitionElement(
        '[data-composer-prompt-surface="true"], [data-chat-composer-transition-prompt="true"]',
      )?.getBoundingClientRect();
      const actionTop = visibleTransitionElement(
        '[data-chat-composer-transition-actions="true"]',
      )?.getBoundingClientRect().top;
      const controlsRect = (
        isCollapsedRef.current
          ? restingControlsRef.current
          : visibleTransitionElement('[data-chat-composer-controls="left"]')
      )?.getBoundingClientRect();
      previousHeightRef.current = elementRect.height;
      previousContentOffsetsRef.current = {
        promptFromTop:
          promptRect === undefined ? null : promptRect.top - elementRect.top,
        promptHeight: promptRect?.height ?? null,
        actionFromBottom:
          actionTop === undefined ? null : elementRect.bottom - actionTop,
        controlsFromBottom:
          controlsRect === undefined
            ? null
            : elementRect.bottom - controlsRect.top,
        controlsFromLeft:
          controlsRect === undefined
            ? null
            : controlsRect.left - elementRect.left,
        surfaceBottomInset:
          (element
            .closest<HTMLElement>('[data-chat-composer-overlay="true"]')
            ?.getBoundingClientRect().bottom ?? elementRect.bottom) -
          elementRect.bottom,
      };
    });
  }, [restingControlsRef, transitionToCurrentGeometry]);

  useEffect(() => {
    hasCompletedInitialLayoutRef.current = true;
    return () => {
      if (transitionCleanupTimeoutRef.current !== null) {
        window.clearTimeout(transitionCleanupTimeoutRef.current);
        transitionCleanupTimeoutRef.current = null;
      }
      animationRef.current?.cancel();
      animationRef.current = null;
      animationTargetHeightRef.current = null;
      for (const animation of contentAnimationsRef.current) animation.cancel();
      contentAnimationsRef.current = [];
      for (const animation of stateChangeAnimationsRef.current)
        animation.cancel();
      stateChangeAnimationsRef.current = [];
      clearTransitionStyles();
    };
  }, [clearTransitionStyles]);

  return elementRef;
}

function composerCommandMenuPositionsEqual(
  a: ComposerCommandMenuPosition,
  b: ComposerCommandMenuPosition,
): boolean {
  return (
    a.bottom === b.bottom &&
    a.left === b.left &&
    a.maxHeight === b.maxHeight &&
    a.width === b.width
  );
}

function ComposerCommandMenuLayer(props: {
  anchor: HTMLElement | null;
  children: ReactNode;
}) {
  const [position, setPosition] = useState<ComposerCommandMenuPosition | null>(
    null,
  );

  useLayoutEffect(() => {
    const anchor = props.anchor;
    if (!anchor) return;

    const updatePosition = () => {
      const form = anchor.closest<HTMLElement>(
        '[data-chat-composer-form="true"]',
      );
      const mainSurface = form?.querySelector<HTMLElement>(
        '[data-chat-composer-main-surface="true"]',
      );
      const rect = (mainSurface ?? form ?? anchor).getBoundingClientRect();
      const rootFontSizePx =
        Number.parseFloat(
          window.getComputedStyle(document.documentElement).fontSize,
        ) || 16;
      const drawerInsetRem = Number.parseFloat(
        window
          .getComputedStyle(form ?? anchor)
          .getPropertyValue("--chat-composer-drawer-inset"),
      );
      const drawerInset = drawerInsetRem * rootFontSizePx;
      const width = rect.width - drawerInset * 2;
      if (width <= 0) {
        setPosition(null);
        return;
      }
      const composerOverlap = rootFontSizePx + 1;
      const next = {
        bottom: window.innerHeight - rect.top - composerOverlap,
        left: rect.left + drawerInset,
        maxHeight: Math.max(96, rect.top - 24 + composerOverlap),
        width,
      };
      setPosition((current) =>
        current && composerCommandMenuPositionsEqual(current, next)
          ? current
          : next,
      );
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    const observed: Element[] = [anchor];
    for (
      let element = anchor.parentElement;
      element;
      element = element.parentElement
    ) {
      observed.push(element);
    }
    const stopObserving = observeResize(observed, updatePosition);

    return () => {
      stopObserving();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [props.anchor]);

  if (!props.anchor || !position) return null;

  return createPortal(
    <div
      className={cn(
        "pointer-events-auto fixed z-40 flex flex-col",
        COMPOSER_SURFACE_VARS_CLASS,
      )}
      data-composer-drawer-layer="true"
      style={{
        bottom: position.bottom,
        left: position.left,
        maxHeight: position.maxHeight,
        width: position.width,
      }}
    >
      {props.children}
    </div>,
    document.body,
  );
}
import { toastManager } from "~/toasts";
import {
  CircleAlertIcon,
  CornerDownLeftIcon,
  PlayIcon,
  PlusIcon,
  ShieldIcon,
  XIcon,
} from "~/lib/icons";
import {
  composerModelOf,
  defaultThinkingOf,
  type ModelCatalog,
  type ModelChoice,
  type ThinkingLevel,
} from "../../models";
import type { UnifiedSettings } from "~/hooks/useSettings";
import {
  isVideoAttachment,
  type ChatMessage,
  type SessionPhase,
  type Thread,
  type ThreadShell,
  videoMimeType,
} from "../../types";
import {
  buildComposerPromptHistoryEntries,
  stepComposerPromptHistory,
  type ComposerPromptHistoryPosition,
} from "./composerPromptHistory";
import type { PendingUserInputDraftAnswer } from "../../pendingUserInput";
import type { PendingApproval, PendingUserInput } from "../../threadRequests";
import {
  resolveComposerDispatchMode,
  type ComposerDispatchMode,
} from "~/model/state/composerDispatch";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useSoftwareKeyboardOpen } from "../../hooks/useSoftwareKeyboardOpen";
import { useStableCallback } from "../../hooks/useStableCallback";
import { usePanelAnimationSettings } from "../../panelAnimations";
import { readEnvironmentScope } from "../../state/session";
import type { ReviewCommentContext } from "../../reviewCommentContext";

/** Reads and disarms a paste-as-text deadline: the shortcut applies to one paste only. */
function consumePasteAsTextShortcut(deadline: { current: number }): boolean {
  const armed = Date.now() <= deadline.current;
  deadline.current = 0;
  return armed;
}

async function downloadAttachmentBlob(url: string): Promise<Blob | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  }
}

const extendReplacementRangeForTrailingSpace = (
  text: string,
  rangeEnd: number,
  replacement: string,
): number => {
  if (!replacement.endsWith(" ")) {
    return rangeEnd;
  }
  return text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
};

function useRestingComposerControlsLayout(
  host: HTMLDivElement | null,
  useControlsAsHost = false,
) {
  const [controls, setControls] = useState<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const attachControls = (element: HTMLDivElement | null) => {
    controlsRef.current = element;
    setControls(element);
  };
  const [layout, setLayout] = useState<{
    hiddenCount: number;
    iconOnlyCount?: number;
    visible: boolean;
  }>({ hiddenCount: 0, visible: true });

  const measure = () => {
    const currentHost = useControlsAsHost ? controls : host;
    if (currentHost === null || !controls) return;

    const measurement = measureRestingComposerControls(controls);
    if (!measurement) return;
    const style = getComputedStyle(currentHost);
    const hostWidth =
      currentHost.clientWidth -
      (Number.parseFloat(style.paddingInlineStart) || 0) -
      (Number.parseFloat(style.paddingInlineEnd) || 0);

    setLayout((current) => {
      const next = resolveRestingComposerControlsLayout({
        ...measurement,
        hostWidth,
        previous: current,
      });
      return next.hiddenCount === current.hiddenCount &&
        next.iconOnlyCount === current.iconOnlyCount &&
        next.visible === current.visible
        ? current
        : next;
    });
  };

  useLayoutEffect(() => {
    const currentHost = useControlsAsHost ? controls : host;
    if (!currentHost || !controls) return;
    let stopObserving = () => {};
    const observeControls = () => {
      stopObserving();
      stopObserving = observeResize(
        [
          currentHost,
          controls,
          ...controls.querySelectorAll<HTMLElement>(
            "[data-resting-block], [data-composer-control-label], [data-chat-provider-model-picker-label]",
          ),
        ],
        measure,
      );
      measure();
    };
    observeControls();
    const mutations = new MutationObserver(observeControls);
    mutations.observe(controls, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      stopObserving();
      mutations.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [host, controls, useControlsAsHost, measure]);

  return {
    controlsRef,
    attachControls,
    hiddenBlockCount: layout.hiddenCount,
    iconOnlyBlockCount: layout.iconOnlyCount ?? 0,
    controlsVisible: layout.visible,
  };
}

const ComposerFooterPrimaryActions = memo(
  function ComposerFooterPrimaryActions(props: {
    compact: boolean;
    canOperateThread: boolean;
    reserveContextWindowMeter: boolean;
    isPreparingWorktree: boolean;
    pendingAction: {
      questionIndex: number;
      isLastQuestion: boolean;
      canAdvance: boolean;
      isResponding: boolean;
      isComplete: boolean;
    } | null;
    isRunning: boolean;
    canInterrupt: boolean;
    followUpBehavior: "queue" | "steer";
    canSteer: boolean;
    alternateShortcutLabel: string | null;
    isSendBusy: boolean;
    sendDisabledReason: string | null;
    isConnecting: boolean;
    isEnvironmentUnavailable: boolean;
    hasSendableContent: boolean;
    canResume: boolean;
    preserveComposerFocusOnPointerDown?: boolean;
    isEditingQueuedMessage: boolean;
    onSubmitMessage: React.MouseEventHandler<HTMLButtonElement>;
    onResume: () => void;
    onPreviousPendingQuestion: () => void;
    onInterrupt: () => void;
  }) {
    return (
      <>
        {props.reserveContextWindowMeter ? (
          <ContextWindowMeterPlaceholder />
        ) : null}
        <ComposerPrimaryActions
          compact={props.compact}
          canOperateThread={props.canOperateThread}
          pendingAction={props.pendingAction}
          isRunning={props.isRunning}
          canInterrupt={props.canInterrupt}
          followUpBehavior={props.followUpBehavior}
          canSteer={props.canSteer}
          alternateShortcutLabel={props.alternateShortcutLabel}
          isSendBusy={props.isSendBusy}
          sendDisabledReason={props.sendDisabledReason}
          isConnecting={props.isConnecting}
          isEnvironmentUnavailable={props.isEnvironmentUnavailable}
          isPreparingWorktree={props.isPreparingWorktree}
          hasSendableContent={props.hasSendableContent}
          canResume={props.canResume}
          preserveComposerFocusOnPointerDown={
            props.preserveComposerFocusOnPointerDown ?? false
          }
          isEditingQueuedMessage={props.isEditingQueuedMessage}
          onSubmitMessage={props.onSubmitMessage}
          onResume={props.onResume}
          onPreviousPendingQuestion={props.onPreviousPendingQuestion}
          onInterrupt={props.onInterrupt}
        />
      </>
    );
  },
);

export interface ChatComposerHandle {
  focusAtEnd: () => void;
  focusAt: (cursor: number) => void;
  restoreAfterTimelineReachedEnd: () => void;
  collapseForTimelineScrollKey: (key: string) => void;
  addDroppedFiles: (files: File[]) => void;
  addDroppedFolders: (folders: File[]) => void;
  hasPendingAttachments: () => boolean;
  insertTextAtEnd: (
    text: string,
    options?: { ensureLeadingBoundary?: boolean; clipboardData?: DataTransfer },
  ) => boolean;
  pasteTextAtEnd: (
    text: string,
    options?: { bypassAutoAttachment?: boolean },
  ) => boolean;
  citeAssistantText: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
  openModelPicker: () => void;
  stepReasoningEffort: (direction: 1 | -1) => void;
  toggleModelPicker: () => void;
  openControl: (command: KeybindingCommand) => void;
  isModelPickerOpen: () => boolean;
  isCaretAtStart: () => boolean;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  };
  resetCursorState: (options?: {
    cursor?: number;
    prompt?: string;
    detectTrigger?: boolean;
  }) => void;
  addTerminalContext: (selection: TerminalContextSelection) => void;
  getSendContext: () => {
    answeringPendingUserInput: boolean;
    prompt: string;
    images: ComposerImageAttachment[];
    files: ComposerFileAttachment[];
    terminalContexts: TerminalContextDraft[];
    reviewComments: ReviewCommentContext[];
    threadContexts: ThreadContextRecord[];
    /** The model and thinking the message goes with. */
    model: ModelChoice;
    /** The composer has models to offer, so a message can be sent. */
    modelsOffered: boolean;
  };
  validateProviderInput: (providerInput: string) => boolean;
}

export interface ChatComposerProps {
  composerDraftTarget: ScopedThreadRef | DraftId;
  canOperateThread: boolean;
  attachmentUploadsCapabilityKnown: boolean;
  maxFileAttachmentBytes: number | null;
  routeKind: "server" | "draft";
  routeThreadRef: ScopedThreadRef;
  draftId: DraftId | null;

  activeThreadId: ThreadId | null;
  activeThread: Thread | undefined;
  activeThreadShell: ThreadShell | null;
  /** The thread's messages, asked for when ArrowUp recalls one. Must be a stable function. */
  getPromptHistoryMessages: () => ReadonlyArray<ChatMessage>;
  isServerThread: boolean;
  isLocalDraftThread: boolean;
  forceExpandedOnMobile: boolean;
  projectSelectionRequired: boolean;

  phase: SessionPhase;
  canInterrupt: boolean;
  isConnecting: boolean;
  isSendBusy: boolean;
  canResume: boolean;
  sendDisabledReason: string | null;
  isPreparingWorktree: boolean;
  isCompacting: boolean;
  bannerItems: readonly ComposerBannerStackItem[];
  environmentUnavailable: {
    readonly label: string;
    readonly connection: ConnectionPresentation;
  } | null;

  activePendingApproval: PendingApproval | null;
  pendingApprovals: ReadonlyArray<PendingApproval>;
  pendingUserInputs: ReadonlyArray<PendingUserInput>;
  activePendingProgress: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    customAnswer: string;
    activeQuestion: {
      id: string;
      initialAnswer?: string | undefined;
      multiSelect?: boolean | undefined;
      allowCustomAnswer?: boolean | undefined;
    } | null;
  } | null;
  activePendingResolvedAnswers: Record<string, unknown> | null;
  activePendingIsResponding: boolean;
  activePendingDraftAnswers: Record<string, PendingUserInputDraftAnswer>;
  activePendingQuestionIndex: number;
  respondingRequestIds: RuntimeRequestId[];

  activeTasksProgress: ComposerTasksProgress | null;
  activeTaskSteps: readonly ComposerTaskStep[] | null;
  threadSyncPhase: ThreadSyncPhase | null;

  /** The model picker opens on every model (a thread something ran in), not the starred ones. */
  modelPickerOpensOnAll: boolean;
  /** The models the composer offers; null until they and the server are known. */
  catalog: ModelCatalog | null;
  /** The deployment's models were read. */
  modelsKnown: boolean;
  /** A new thread's model (Settings). */
  newThreadModel: ModelChoice | null;
  activeThreadModel: ModelChoice | null | undefined;
  activeProjectId: ProjectId | null;

  resolvedTheme: "light" | "dark";
  settings: UnifiedSettings;
  keybindings: ResolvedKeybindingsConfig;
  terminalOpen: boolean;
  gitCwd: string | null;
  restingControlsHost: HTMLDivElement | null;
  restingControlsHaveLeadingContext: boolean;
  onRestingControlsVisibilityChange: (visible: boolean) => void;
  getTimelineScrollableNode: () => HTMLElement | null;
  isTimelineAtLogicalEnd: () => boolean;
  timelineOverflows: boolean;
  onComposerOverlayHeightChange: (height: number) => void;
  onRestingChange: (resting: boolean) => void;

  promptRef: React.RefObject<string>;
  composerImagesRef: React.RefObject<ComposerImageAttachment[]>;
  composerFilesRef: React.RefObject<ComposerFileAttachment[]>;
  composerTerminalContextsRef: React.RefObject<TerminalContextDraft[]>;
  composerRef: React.RefObject<ChatComposerHandle | null>;
  onPageScrollKeyDown: (key: "PageUp" | "PageDown") => void;
  onPageScrollKeyUp: (key: string) => void;
  onPageScrollRelease: () => void;

  queuedRunsControl?: ReactNode;
  editingQueuedAttachments: ReadonlyArray<{
    readonly attachment: ContractChatAttachment;
    readonly url: string | null;
  }> | null;
  onRemoveEditingQueuedAttachment: (attachmentId: string) => void;

  onSend: (
    e?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
  ) => void;
  onResume: () => void;
  onInterrupt: () => void;
  onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
  onSelectActivePendingUserInputOption: (
    questionId: string,
    optionValue: string,
  ) => void;
  onAdvanceActivePendingUserInput: () => void;
  onDismissActivePendingUserInput: (requestId: RuntimeRequestId) => void;
  onPreviousActivePendingUserInputQuestion: () => void;
  onChangeActivePendingUserInputCustomAnswer: (
    questionId: string,
    value: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
  ) => void;

  onProviderModelSelect: (
    model: string,
    options?: { focusComposer?: boolean },
  ) => void;

  focusComposer: () => void;
  scheduleComposerFocus: () => void;
  setThreadError: (threadId: ThreadId | null, error: string | null) => void;
  onExpandImage: (preview: ExpandedImagePreview) => void;
  onFileOpen: (attachment: ChatFileAttachment) => void;
}

/**
 * Follows the SnapShots still animating into this draft and splits the draft's images into
 * pending SnapShots and standalone images.
 */
function useComposerImageGroups(
  composerDraftTarget: ScopedThreadRef | DraftId,
  composerImages: ReadonlyArray<ComposerImageAttachment>,
) {
  const pendingSnapShotAnimations = useSyncExternalStore(
    subscribeToPendingSnapShotAnimations,
    getPendingSnapShotAnimations,
    getPendingSnapShotAnimations,
  );
  const pendingSnapShotIds = pendingSnapShotAnimationIdsForTarget(
    pendingSnapShotAnimations,
    composerDraftTarget,
  );
  return {
    pendingSnapShotAnimations,
    pendingSnapShotIds,
    pendingSnapShotIdSet: new Set(pendingSnapShotIds),
    uncommittedSnapShotIds: pendingSnapShotIds.filter(
      (id) => !composerImages.some((image) => image.id === id),
    ),
    standaloneComposerImages: composerImages,
  };
}

/** Agents' models bring no skills of their own to name in the editor. */
const NO_SKILLS: ReadonlyArray<ServerProviderSkill> = [];

export const ChatComposer = memo(function ChatComposer(
  props: ChatComposerProps,
) {
  const {
    composerDraftTarget,
    canOperateThread,
    attachmentUploadsCapabilityKnown,
    maxFileAttachmentBytes,
    routeKind,
    routeThreadRef,
    draftId,
    activeThreadId,
    activeThread,
    getPromptHistoryMessages,
    isServerThread,
    isLocalDraftThread: _isLocalDraftThread,
    forceExpandedOnMobile,
    projectSelectionRequired,
    phase,
    canInterrupt,
    isConnecting,
    isSendBusy,
    canResume,
    sendDisabledReason: externalSendDisabledReason,
    isPreparingWorktree,
    isCompacting,
    environmentUnavailable,
    activePendingApproval: incomingPendingApproval,
    pendingApprovals,
    pendingUserInputs: incomingPendingUserInputs,
    activePendingProgress: incomingPendingProgress,
    activePendingResolvedAnswers,
    activePendingIsResponding: incomingPendingIsResponding,
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    respondingRequestIds,
    modelPickerOpensOnAll,
    catalog,
    modelsKnown,
    newThreadModel,
    activeThreadModel,
    resolvedTheme,
    settings,
    keybindings,
    terminalOpen,
    gitCwd,
    restingControlsHost,
    restingControlsHaveLeadingContext,
    onRestingControlsVisibilityChange,
    getTimelineScrollableNode,
    isTimelineAtLogicalEnd,
    timelineOverflows,
    onComposerOverlayHeightChange,
    onRestingChange,
    promptRef,
    composerRef,
    composerImagesRef,
    composerFilesRef,
    composerTerminalContextsRef,
    onPageScrollKeyDown,
    onPageScrollKeyUp,
    onPageScrollRelease,
    onSend,
    onResume,
    onInterrupt,
    onRespondToApproval,
    onSelectActivePendingUserInputOption,
    onAdvanceActivePendingUserInput,
    onDismissActivePendingUserInput,
    onPreviousActivePendingUserInputQuestion,
    onChangeActivePendingUserInputCustomAnswer,
    onProviderModelSelect,
    focusComposer,
    scheduleComposerFocus,
    setThreadError,
    onExpandImage,
    onFileOpen,
    editingQueuedAttachments,
    onRemoveEditingQueuedAttachment,
  } = props;
  const serverKnown = useServerKnown();
  const composerDraftTargetKey = composerTargetKey(composerDraftTarget);
  const {
    heldRequestIds,
    onDraftChange: onTypingGuardDraftChange,
    onFocus: onTypingGuardFocus,
    onBlur: onTypingGuardBlur,
    onSend: onTypingGuardSend,
  } = useComposerTypingGuard(composerDraftTargetKey, [
    ...pendingApprovals.map((request) => request.requestId),
    ...incomingPendingUserInputs.map((request) => request.requestId),
  ]);
  const activePendingApproval =
    incomingPendingApproval &&
    !heldRequestIds.has(incomingPendingApproval.requestId)
      ? incomingPendingApproval
      : null;
  const holdingUserInput = incomingPendingUserInputs[0]
    ? heldRequestIds.has(incomingPendingUserInputs[0].requestId)
    : false;
  const pendingUserInputs = holdingUserInput ? [] : incomingPendingUserInputs;
  const activePendingProgress = holdingUserInput
    ? null
    : incomingPendingProgress;
  const activePendingIsResponding =
    !holdingUserInput && incomingPendingIsResponding;
  const shownSyncPhase = useDelayedStatus(
    composerDraftTargetKey,
    props.threadSyncPhase,
  );
  const activeTasksProgress =
    shownSyncPhase === null ? props.activeTasksProgress : null;
  const activeTaskSteps =
    shownSyncPhase === null ? props.activeTaskSteps : null;
  const isEditingQueuedMessage = editingQueuedAttachments !== null;
  const composerDraft = useComposerThreadDraft(composerDraftTarget);
  const composerDraftTargetKeyRef = useRef("");
  useLayoutEffect(() => {
    composerDraftTargetKeyRef.current = composerDraftTargetKey;
  });
  const questionAttachmentTarget =
    pendingUserInputs[0] && activePendingProgress?.activeQuestion
      ? questionAttachmentDraftId(
          activeThreadId!,
          pendingUserInputs[0].requestId,
          activePendingProgress.activeQuestion.id,
        )
      : null;
  const attachmentDraftTarget = questionAttachmentTarget ?? composerDraftTarget;
  const attachmentDraft = useComposerThreadDraft(attachmentDraftTarget);
  const questionRequest = pendingUserInputs[0];
  // Publish eligibility before async captures can observe a question the UI has already closed.
  useLayoutEffect(() => {
    return;
  }, [
    activeThreadId,
    questionAttachmentTarget,
    questionRequest,
    routeThreadRef,
  ]);
  const attachmentTargetKey = composerTargetKey(attachmentDraftTarget);
  // An import that finishes after a draft change must compare against the draft open *now*, not
  // the one captured in the closure that started it.
  const attachmentTargetKeyRef = useRef(attachmentTargetKey);
  useLayoutEffect(() => {
    attachmentTargetKeyRef.current = attachmentTargetKey;
  });
  const questionPreparations = useQuestionAttachmentPreparation(
    (state) => state.counts,
  );
  const prompt = composerDraft.prompt;
  const composerImages = attachmentDraft.images;
  const composerFiles = attachmentDraft.files;
  const inlineFileIdSet = (() => {
    if (questionAttachmentTarget) return new Set<string>();
    const contextIds = new Set(collectInlineContextIds(prompt));
    return new Set(
      composerFiles
        .filter((file) =>
          contextIds.has(toKindScopedComposerContextId("file", file.id)),
        )
        .map((file) => file.id),
    );
  })();
  const composerVideos = composerFiles.filter((file) =>
    isPreviewableComposerVideo(file),
  );
  const composerOtherFiles = composerOtherFilesForPresentation(
    composerFiles,
    inlineFileIdSet,
  );
  const composerTerminalContexts = composerDraft.terminalContexts;
  const composerReviewComments = composerDraft.reviewComments;
  const composerThreadContexts = attachmentDraft.threadContexts;
  const {
    pendingSnapShotAnimations,
    pendingSnapShotIds,
    pendingSnapShotIdSet,
    uncommittedSnapShotIds,
    standaloneComposerImages,
  } = useComposerImageGroups(attachmentDraftTarget, composerImages);
  const nonPersistedComposerImageIds = attachmentDraft.nonPersistedImageIds;
  const uploadsByImageId = useAttachmentUploadStore(
    (state) => state.uploadsByImageId,
  );
  const openPrLink = useOpenPrLink(routeThreadRef);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const previewFile = composerFiles.find((file) => file.id === previewFileId);
  const composerContextActions = {
    cwd: gitCwd ?? undefined,
    expandImage: (imageId: string) => {
      const preview = buildExpandedImagePreview(composerImages, imageId);
      if (preview) onExpandImage(preview);
    },
    openFile: setPreviewFileId,
    openMention: (path: string) =>
      useRightPanelStore.getState().openFile(routeThreadRef, path),
    expandVideo: (fileId: string) => {
      const file = composerFiles.find((candidate) => candidate.id === fileId);
      if (!file || !isVideoAttachment(file)) return;
      const localPreview = buildExpandedImagePreview([file], file.id);
      if (localPreview) {
        onExpandImage(localPreview);
        return;
      }
      if (file.uploadedAttachmentId === undefined) {
        return;
      }
      const persistedPreview = buildAttachmentVideoPreview({
        type: "file",
        id: file.uploadedAttachmentId,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      });
      if (persistedPreview) onExpandImage(persistedPreview);
    },
    openPullRequest: (event: React.MouseEvent<HTMLElement>, url: string) => {
      openPrLink(event, url);
    },
  };
  const composerContextRecords = composerContextRecordsFromDraft({
    terminalContexts: composerTerminalContexts,
    reviewComments: composerReviewComments,
    threadContexts: composerThreadContexts,
    images: composerImages,
    files: composerFiles,
    uploadsByImageId,
  });
  const needsReattachFileCount = composerFiles.filter(
    composerFileNeedsReattach,
  ).length;
  const fileStagingLimit = fileAttachmentStagingLimit({
    attachmentUploadsCapabilityKnown,
    maxFileAttachmentBytes,
  });
  const fileCapabilityBlockReason = fileAttachmentCapabilityBlockReason({
    files: composerFiles,
    attachmentUploadsCapabilityKnown,
    maxFileAttachmentBytes,
  });
  const attachmentBlockReason =
    (questionAttachmentTarget &&
    (composerImages.length > 0 || composerFiles.length > 0)
      ? "Update this server to send files with question answers"
      : null) ??
    fileCapabilityBlockReason ??
    (needsReattachFileCount > 0
      ? needsReattachFileCount === 1
        ? "Attach the interrupted file again or remove it"
        : "Attach the interrupted files again or remove them"
      : attachmentUploadBlockReason({
          imageIds: [...composerImages, ...composerFiles].map(
            (attachment) => attachment.id,
          ),
          uploadsByImageId,
        }));
  const setComposerDraftPrompt = useComposerDraftStore(
    (store) => store.setPrompt,
  );
  const addComposerDraftImages = useComposerDraftStore(
    (store) => store.addImages,
  );
  const removeComposerDraftImage = useComposerDraftStore(
    (store) => store.removeImage,
  );
  const addComposerDraftFiles = useComposerDraftStore(
    (store) => store.addFiles,
  );
  const removeComposerDraftFile = useComposerDraftStore(
    (store) => store.removeFile,
  );
  const setComposerDraftFileUpload = useComposerDraftStore(
    (store) => store.setFileUpload,
  );
  const insertComposerDraftTerminalContext = useComposerDraftStore(
    (store) => store.insertTerminalContext,
  );
  const setComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.setTerminalContexts,
  );
  const removeComposerDraftReviewComment = useComposerDraftStore(
    (store) => store.removeReviewComment,
  );
  const clearComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.clearPersistedAttachments,
  );
  const clearComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.clearTerminalContexts,
  );
  const clearComposerDraftPromptAndImages = useComposerDraftStore(
    (store) => store.clearComposerPromptAndImages,
  );
  const syncComposerDraftPersistedAttachments = useComposerDraftStore(
    (store) => store.syncPersistedAttachments,
  );
  const getComposerDraft = useComposerDraftStore(
    (store) => store.getComposerDraft,
  );

  useEffect(() => {
    if (!attachmentUploadsCapabilityKnown) {
      return;
    }
    if (!canOperateThread) return;
    const invalidFiles =
      maxFileAttachmentBytes === null
        ? composerFiles
        : composerFiles.filter(
            (file) => file.sizeBytes > maxFileAttachmentBytes,
          );
    for (const attachment of attachmentsToReleaseOnUploadCapabilityLoss(
      invalidFiles,
    )) {
      releaseAttachmentUpload(attachment.id);
    }
    const uploadableFiles =
      maxFileAttachmentBytes === null
        ? []
        : composerFiles.filter(
            (file) => file.sizeBytes <= maxFileAttachmentBytes,
          );
    const uploadableAttachments = [...composerImages, ...uploadableFiles];
    for (const attachment of uploadableAttachments) {
      if (attachment.type === "file" && composerFileNeedsReattach(attachment)) {
        continue;
      }
      startAttachmentUpload({
        image: attachment,
        draftTarget: attachmentDraftTarget,
      });
    }
  }, [
    attachmentUploadsCapabilityKnown,
    attachmentDraftTarget,
    canOperateThread,
    composerFiles,
    composerImages,
    maxFileAttachmentBytes,
  ]);

  useEffect(() => {
    for (const file of composerFiles) {
      if (
        !attachmentUploadsCapabilityKnown ||
        maxFileAttachmentBytes === null ||
        file.sizeBytes > maxFileAttachmentBytes
      ) {
        continue;
      }
      const upload = uploadsByImageId[file.id];
      if (upload?.status === "ready") {
        setComposerDraftFileUpload(
          attachmentDraftTarget,
          file.id,
          upload.attachmentId,
        );
      }
    }
  }, [
    attachmentUploadsCapabilityKnown,
    attachmentDraftTarget,
    composerFiles,
    maxFileAttachmentBytes,
    setComposerDraftFileUpload,
    uploadsByImageId,
  ]);

  // The composer's model: the draft's pick, else the thread's, else a new thread's.
  const draftModel = useComposerDraftModel(composerDraftTarget);
  const composerModel = composerModelOf({
    catalog,
    draft: draftModel,
    thread: activeThreadModel,
    project: newThreadModel,
  });
  const selectedModel = composerModel.model;
  // No models to offer yet: while they are being read the picker waits, after that it says so.
  const noProviderAvailable = catalog === null;
  const providerCatalogPending = noProviderAvailable && !modelsKnown;
  const showProviderUnavailable =
    noProviderAvailable && !providerCatalogPending;

  const sendDisabledReason =
    externalSendDisabledReason ??
    (activePendingProgress
      ? attachmentBlockReason
      : (attachmentBlockReason ?? null));
  const isSendDisabled = sendDisabledReason !== null;

  const reserveContextWindowMeter = shouldReserveContextWindowMeter({
    meterEnabled: settings.contextWindowMeterEnabled,
    detailLoading: props.threadSyncPhase === "loading",
    threadStarted: threadShellHasStarted(props.activeThreadShell),
    providerReportsContextWindow: catalog !== null ? false : null,
  });

  const [composerCursor, setComposerCursor] = useState(() => {
    return collapseExpandedComposerCursor(prompt, prompt.length);
  });
  const {
    trigger: composerTrigger,
    setTrigger: setComposerTrigger,
    resolveTrigger: resolveComposerTrigger,
    dismissTrigger: dismissComposerTrigger,
    resetTrigger: resetComposerTrigger,
  } = useComposerTriggerState(() =>
    detectComposerTrigger(prompt, prompt.length),
  );
  const [composerHighlightedItemId, setComposerHighlightedItemId] = useState<
    string | null
  >(null);
  const composerSuggestionId = useId();
  const composerSuggestionListId = `${composerSuggestionId}-${encodeURIComponent(draftId ?? activeThreadId ?? "new")}-suggestions`;
  const promptHistoryPositionRef = useRef<{
    targetKey: string;
    position: ComposerPromptHistoryPosition;
  } | null>(null);
  const [composerHighlightedSearchKey, setComposerHighlightedSearchKey] =
    useState<string | null>(null);
  const [isDragOverComposer, setIsDragOverComposer] = useState(false);
  const [isComposerFooterCompact, setIsComposerFooterCompact] = useState(false);
  const [isComposerPrimaryActionsCompact, setIsComposerPrimaryActionsCompact] =
    useState(false);
  const [isComposerModelPickerOpen, setIsComposerModelPickerOpen] =
    useState(false);
  const isMobileViewport = useMediaQuery("max-sm");
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const {
    isComposerFocused,
    setIsComposerFocused,
    isComposerScrollCollapsed,
    setIsComposerScrollCollapsed,
    restoreAfterTimelineReachedEnd,
  } = useComposerFocusState();
  const [composerSubmissionError, setComposerSubmissionError] = useState<
    string | null
  >(null);
  const [providerInputSubmissionError, setProviderInputSubmissionError] =
    useState<string | null>(null);
  const [composerMenuAnchor, setComposerMenuAnchor] =
    useState<HTMLDivElement | null>(null);
  const hasWrappedPrompt = useComposerMultilinePrompt(composerMenuAnchor);
  const hasMultilinePrompt = prompt.includes("\n") || hasWrappedPrompt;
  const [isStashMenuOpen, setIsStashMenuOpen] = useState(false);
  const [isTasksDrawerOpen, setIsTasksDrawerOpen] = useState(false);
  const [stashPulse, setStashPulse] = useState<{
    key: number;
    active: boolean;
  }>({
    key: 0,
    active: false,
  });
  // A pending question stays expanded: its card moves into the banner dock,
  // so collapsing would leave the surface empty and squashed beneath it.
  const isComposerCollapsedMobile =
    isMobileViewport &&
    !forceExpandedOnMobile &&
    !isComposerFocused &&
    !hasMultilinePrompt &&
    pendingUserInputs.length === 0;

  const composerEditorRef = useRef<ComposerPromptEditorHandle>(null);
  const pasteAsTextShortcutUntilRef = useRef(0);
  const pastedTextFileNamesRef = useRef<{
    targetKey: string;
    names: Set<string>;
  }>({
    targetKey: "",
    names: new Set(),
  });
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const composerSurfaceRef = useRef<HTMLDivElement>(null);
  const providerInputRejectedRef = useRef(false);
  const composerSelectLockRef = useRef(false);
  const composerMenuOpenRef = useRef(false);
  const composerMenuItemsRef = useRef<ComposerCommandItem[]>([]);
  const activeComposerMenuItemRef = useRef<ComposerCommandItem | null>(null);
  const composerBlurFrameRef = useRef<number | null>(null);
  const mobileComposerExpandFrameRef = useRef<number | null>(null);
  const mobileComposerExpandReleaseFrameRef = useRef<number | null>(null);
  const mobileComposerExpandInFlightRef = useRef(false);
  const composerScrollCollapseTimeoutRef = useRef<number | null>(null);
  const composerScrollCollapseEligibleRef = useRef(false);
  const windowRefocusInFlightRef = useRef(false);
  const composerScrollGestureRef = useRef(createComposerScrollGestureState());
  const stashPulseKeyRef = useRef(0);
  const stashPulseTimeoutRef = useRef<number | null>(null);
  const stashInFlightRef = useRef<Set<string>>(new Set());
  const pendingImageCompressionsRef = useRef<Map<string, number>>(new Map());
  const pendingThreadImportsRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const armPasteAsTextShortcut = () => {
      // Browsers deliver keydown before the paste event. A short deadline
      // covers that paste without leaving later pastes in bypass mode.
      pasteAsTextShortcutUntilRef.current = Date.now() + 1_000;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof Node &&
        composerFormRef.current?.contains(event.target) &&
        isPasteAsTextShortcut(event, isMacPlatform(navigator.platform))
      ) {
        armPasteAsTextShortcut();
      }
    };
    const onBlur = () => {
      pasteAsTextShortcutUntilRef.current = 0;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const composerSendState = deriveComposerSendState({
    prompt,
    imageCount: composerImages.length + composerFiles.length,
    terminalContexts: composerTerminalContexts,
    elementContextCount: composerReviewComments.length,
  });
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const pathTriggerQuery =
    composerTrigger?.kind === "path" ? composerTrigger.query : "";
  const isPathTrigger = composerTriggerKind === "path";
  const environmentThreadShells = useThreadShells(isPathTrigger);
  const workspaceEntries = useComposerPathSearch({
    cwd: isPathTrigger ? gitCwd : null,
    query: isPathTrigger ? pathTriggerQuery : null,
  });

  const composerMenuItems = ((): ComposerCommandItem[] => {
    if (!composerTrigger) return [];
    if (composerTrigger.kind === "path") {
      return [
        ...matchComposerThreadItems({
          shells: environmentThreadShells,
          excludeThreadId: activeThreadId,
          query: composerTrigger.query,
        }),
        ...workspaceEntries.entries.map((entry) => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path" as const,
          path: entry.path,
          pathKind: entry.kind,
          searchTarget: workspaceEntries.searchedTarget,
          label: basenameOfPath(entry.path),
          description: entry.path.slice(
            0,
            Math.max(0, entry.path.lastIndexOf("/")),
          ),
        })),
      ];
    }
    if (composerTrigger.kind === "slash-command") {
      const builtInSlashCommandItems = [
        {
          id: "slash:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: "Switch response model for this thread",
        },
      ] satisfies ReadonlyArray<
        Extract<ComposerCommandItem, { type: "slash-command" }>
      >;
      const query = composerTrigger.query.trim().toLowerCase();
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [...builtInSlashCommandItems],
        composerTrigger.rangeStart === 0,
      );
      return searchSlashCommandItems(slashCommandItems, query);
    }
    return [];
  })();

  const composerMenuOpen = Boolean(composerTrigger);
  const composerMenuSearchKey = composerTrigger
    ? `${composerSuggestionListId}:${composerTrigger.kind}:${composerTrigger.query.trim().toLowerCase()}`
    : null;
  const activeComposerMenuItemId = resolveComposerMenuActiveItemId({
    items: composerMenuItems,
    highlightedItemId: composerHighlightedItemId,
    currentSearchKey: composerMenuSearchKey,
    highlightedSearchKey: composerHighlightedSearchKey,
  });
  const activeComposerMenuItem =
    composerMenuItems.find((item) => item.id === activeComposerMenuItemId) ??
    null;

  useLayoutEffect(() => {
    composerMenuOpenRef.current = composerMenuOpen;
    composerMenuItemsRef.current = composerMenuItems;
    activeComposerMenuItemRef.current = activeComposerMenuItem;
  });

  const nonPersistedComposerImageIdSet = new Set(nonPersistedComposerImageIds);

  const isComposerApprovalState = activePendingApproval !== null;
  const composerSuggestionsVisible =
    composerMenuOpen && !isComposerApprovalState;
  const composerSuggestionListVisible =
    composerSuggestionsVisible && composerMenuItems.length > 0;
  const activePendingUserInput = pendingUserInputs[0] ?? null;
  const isChoiceOnlyPendingQuestion =
    activePendingProgress?.activeQuestion?.allowCustomAnswer === false;
  const showComposerTopDrawer =
    isComposerApprovalState || pendingUserInputs.length > 0;
  const showCollapsedMobilePromptRow =
    isComposerCollapsedMobile && !isComposerApprovalState;
  // agents: pictures and files are uploaded (`uploads.place`): no Attach where that is not served.
  const uploadsServed = serves("uploads.place");
  const showComposerAttachAction =
    uploadsServed && fileStagingLimit !== null && !activePendingProgress;
  const composerFooterHasWideActions = activePendingProgress !== null;

  const isComposerMenuLoading =
    (composerTriggerKind === "path" &&
      pathTriggerQuery.length > 0 &&
      workspaceEntries.isPending) ||
    false;
  const composerMenuEmptyState = (() => {
    if (composerTriggerKind === "skill") {
      return "No skills found. Try / to browse provider commands.";
    }
    if (composerTriggerKind === "pull-request") {
      return "Pull requests are not available for this project.";
    }
    return composerTriggerKind === "path"
      ? "No matching files or folders."
      : "No matching command.";
  })();

  // How hard the model thinks: picked for this composer's thread or draft, and remembered for
  // the next new draft.
  const thinkingTarget =
    routeKind === "server"
      ? routeThreadRef
      : routeKind === "draft" && draftId
        ? draftId
        : null;
  const setThinking = (thinking: ThinkingLevel) => {
    if (thinkingTarget === null) return;
    useComposerDraftStore.getState().setThinking(thinkingTarget, thinking, {
      model: selectedModel,
      persistSticky: true,
    });
  };
  const setThinkingStable = useStableCallback(setThinking);
  // agents: a thread that is there changes its model or thinking with `threads.configure`; where
  // that is not served, its picker shows what the thread has and offers no other.
  const modelFixed = isServerThread && !serves("threads.configure");
  const thinkingChoice: ThinkingChoice | null =
    thinkingTarget === null || composerModel.levels.length === 0
      ? null
      : {
          levels: composerModel.levels,
          thinking: composerModel.thinking,
          defaultThinking: defaultThinkingOf(catalog, selectedModel),
          onChange: setThinkingStable,
        };
  const providerTraitsMenuGroups: TraitsMenuGroupsRender | null =
    thinkingChoice === null || modelFixed
      ? null
      : (render) => render([thinkingMenuGroup(thinkingChoice)]);
  const providerTraitsPicker =
    thinkingChoice === null ? null : (
      <ThinkingPicker
        {...thinkingChoice}
        isComposerOwned
        disabled={modelFixed}
      />
    );
  const [inlineRestingControlsHost, setInlineRestingControlsHost] =
    useState<HTMLDivElement | null>(null);
  const {
    controlsRef: restingComposerControlsRef,
    attachControls: attachRestingComposerControls,
    hiddenBlockCount: restingControlsHiddenBlockCount,
    iconOnlyBlockCount: restingControlsIconOnlyBlockCount,
    controlsVisible: restingControlsVisible,
  } = useRestingComposerControlsLayout(
    restingControlsHost ?? inlineRestingControlsHost,
  );
  const {
    attachControls: attachExpandedComposerControls,
    hiddenBlockCount: expandedControlsHiddenBlockCount,
    iconOnlyBlockCount: expandedControlsIconOnlyBlockCount,
  } = useRestingComposerControlsLayout(null, true);
  const pendingPrimaryAction = activePendingProgress
    ? {
        questionIndex: activePendingProgress.questionIndex,
        isLastQuestion: activePendingProgress.isLastQuestion,
        canAdvance:
          activePendingProgress.canAdvance &&
          !attachmentBlockReason &&
          !(questionPreparations[attachmentTargetKey] ?? 0),
        isResponding: activePendingIsResponding,
        isComplete: Boolean(activePendingResolvedAnswers),
      }
    : null;
  const showResumeAction =
    canResume &&
    !composerDraftHasUserContent(composerDraft) &&
    !isEditingQueuedMessage;
  const collapsedComposerPrimaryActionDisabled =
    phase === "running" ||
    isSendBusy ||
    isSendDisabled ||
    isConnecting ||
    noProviderAvailable ||
    projectSelectionRequired ||
    environmentUnavailable !== null ||
    (!composerSendState.hasSendableContent && !showResumeAction);
  const collapsedComposerPrimaryActionLabel = showResumeAction
    ? "Resume thread"
    : "Send message";
  const showMobilePendingAnswerActions =
    isMobileViewport &&
    !isComposerCollapsedMobile &&
    pendingPrimaryAction !== null;

  const setPrompt = (nextPrompt: string) => {
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
  };

  const addComposerImage = (image: ComposerImageAttachment) =>
    addComposerDraftImages(attachmentDraftTarget, [image]);

  const addComposerImagesToDraft = (images: ComposerImageAttachment[]) =>
    addComposerDraftImages(attachmentDraftTarget, images);

  const addComposerFilesToDraft = (files: ComposerFileAttachment[]) =>
    addComposerDraftFiles(attachmentDraftTarget, files, {
      appendReference: questionAttachmentTarget === null,
    });

  const removeComposerImageFromDraft = (imageId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    releaseAttachmentUpload(imageId);
    removeComposerDraftImage(attachmentDraftTarget, imageId);
  };

  const removeComposerFileFromDraft = (fileId: string) => {
    if (questionAttachmentTarget && activePendingIsResponding) return;
    // Release by the draft attachment, not the bare queue key: a hydrated
    // file's upload lives server-side under its persisted attachment id.
    const file = composerFilesRef.current.find(
      (candidate) => candidate.id === fileId,
    );
    if (file) {
      releaseDraftAttachment(file);
    } else {
      releaseAttachmentUpload(fileId);
    }
    removeComposerDraftFile(attachmentDraftTarget, fileId);
  };

  const addComposerDraftTerminalContexts = useComposerDraftStore(
    (store) => store.addTerminalContexts,
  );
  const addComposerDraftReviewComment = useComposerDraftStore(
    (store) => store.addReviewComment,
  );
  const addComposerDraftThreadContexts = useComposerDraftStore(
    (store) => store.addThreadContexts,
  );
  const setComposerDraftThreadContexts = useComposerDraftStore(
    (store) => store.setThreadContexts,
  );
  const buildContextClipboardFragment = (
    contextIds: ReadonlyArray<string>,
  ): string | null => {
    const wanted = new Set(contextIds);
    const copiedFiles = new Map<string, File>();
    const records: ComposerContextRecord[] = [
      ...composerTerminalContexts
        .filter((c) => wanted.has(terminalContextReference(c).contextId))
        .map(terminalContextRecord),
      ...composerThreadContexts.filter((record) =>
        wanted.has(record.contextId),
      ),
      ...composerReviewComments
        .filter((c) => wanted.has(reviewCommentContextId(c.id)))
        .map(reviewCommentContextRecord),
      ...[...composerImages, ...composerFiles]
        .filter((attachment) =>
          wanted.has(
            toKindScopedComposerContextId(attachment.type, attachment.id),
          ),
        )
        .flatMap((attachment) => {
          const record =
            uploadedAttachmentContextRecord(
              attachment,
              uploadsByImageId[attachment.id],
            ) ??
            (attachment.file
              ? attachmentContextRecord({
                  attachment,
                  attachmentId: attachment.id,
                })
              : null);
          if (!record) return [];
          if (attachment.file)
            copiedFiles.set(record.attachmentId, attachment.file);
          return [record];
        }),
    ];
    if (records.length === 0) return null;
    const fragment = encodeComposerContextFragment({
      version: 1,
      source: {
        environmentId: WIRE_ENVIRONMENT_ID,
        ...(activeThread ? { threadId: activeThread.id } : {}),
      },
      records,
    });
    if (fragment) rememberCopiedComposerAttachments(copiedFiles);
    return fragment;
  };
  const buildContextClipboardFragmentStable = useStableCallback(
    buildContextClipboardFragment,
  );
  const createAssetUrl = useAtomQueryRunner(pageLink, { reportFailure: false });
  const countReservedAttachments = () => {
    const questionRequest = pendingUserInputs[0];
    const otherQuestionKeys =
      questionAttachmentTarget && questionRequest && activeThreadId
        ? questionRequest.questions
            .map((question) =>
              questionAttachmentDraftId(
                activeThreadId,
                questionRequest.requestId,
                question.id,
              ),
            )
            .filter((key) => key !== questionAttachmentTarget)
        : [];
    const draft = getComposerDraft(attachmentDraftTarget);
    return (
      (draft?.images.length ?? 0) +
      (draft?.files.length ?? 0) +
      (pendingImageCompressionsRef.current.get(attachmentTargetKey) ?? 0) +
      (pendingThreadImportsRef.current.get(attachmentTargetKey) ?? 0) +
      countQuestionAttachments(otherQuestionKeys)
    );
  };
  const runAttachmentImport = async (
    record: Extract<ComposerContextRecord, { kind: "image" | "file" }>,
    localId: string,
    sourceEnvironmentId: EnvironmentId,
    importTargetKey: string,
  ) => {
    const fail = (reason: string) => {
      toastManager.add({
        type: "error",
        title: `Couldn't bring ${record.name} into this message`,
        description: `${reason} Remove the chip or attach the file again.`,
      });
    };
    let file = copiedComposerAttachmentFile(record.attachmentId);
    if (!file) {
      const sourceConnection = readPreparedConnection();
      if (!sourceConnection) {
        fail("The environment it came from is not connected.");
        return;
      }
      const result = await createAssetUrl({
        resource: { _tag: "attachment", attachmentId: record.attachmentId },
      });
      const url =
        result._tag === "Success"
          ? resolveAssetUrl(sourceConnection.httpBaseUrl, result.value.url)
          : null;
      if (!url) {
        fail("The original attachment is no longer available.");
        return;
      }
      const blob = await downloadAttachmentBlob(url);
      if (!blob) {
        fail("Downloading it from the source failed.");
        return;
      }
      file = new File([blob], record.name, {
        type: record.mimeType || blob.type,
      });
    }
    // The draft these bytes belong to may have been sent or switched away from while they
    // downloaded. Dropping them here keeps them out of whatever draft is open now.
    if (attachmentTargetKeyRef.current !== importTargetKey) return;
    const replacesFileMarker =
      record.kind === "file" &&
      composerFilesRef.current.some(
        (candidate) =>
          composerFileNeedsReattach(candidate) &&
          composerFileMatchesReattachMarker(candidate, {
            name: record.name,
            mimeType: file.type,
            sizeBytes: file.size,
          }),
      );
    if (
      !replacesFileMarker &&
      (pendingThreadImportsRef.current.get(importTargetKey) ?? 0) > 0 &&
      countReservedAttachments() >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS
    ) {
      fail("The attachment limit has been reached.");
      return;
    }
    if (record.kind === "image") {
      const accepted = addComposerDraftImages(
        attachmentDraftTarget,
        [
          {
            type: "image",
            id: localId,
            name: record.name,
            mimeType: file.type,
            sizeBytes: file.size,
            previewUrl: URL.createObjectURL(file),
            file,
          },
        ],
        {
          allowDuplicates: false,
        },
      );
      if (!accepted.includes(localId))
        fail(
          "The draft rejected this attachment (duplicate or attachment limit reached).",
        );
    } else {
      const accepted = addComposerFilesToDraft([
        {
          type: "file",
          id: localId,
          name: record.name,
          mimeType: file.type,
          sizeBytes: file.size,
          file,
        },
      ]);
      if (!accepted.includes(localId))
        fail(
          "The draft rejected this attachment (duplicate or attachment limit reached).",
        );
    }
  };
  const importAttachmentRecord = async (
    record: Extract<ComposerContextRecord, { kind: "image" | "file" }>,
    localId: string,
    sourceEnvironmentId: EnvironmentId,
  ) => {
    // The chip lands in the draft immediately while these bytes are still downloading. Count
    // the transfer against its own draft so a send cannot snapshot a message whose chip has no
    // attachment behind it, and so bytes for an abandoned draft never enter the next one.
    const importTargetKey = attachmentTargetKey;
    pendingDraftWork.begin(importTargetKey);
    await runAttachmentImport(
      record,
      localId,
      sourceEnvironmentId,
      importTargetKey,
    ).finally(() => pendingDraftWork.end(importTargetKey));
  };
  const importContextRecords = (
    records: ReadonlyArray<ComposerContextRecord>,
    sourceEnvironmentId: EnvironmentId | null,
    threadDraftTarget = attachmentDraftTarget,
  ): ReadonlyMap<string, string> => {
    const rewritten = new Map<string, string>();
    const skippedDependentAttachmentIds = new Set<string>();
    // Annotations come before the screenshot records they own, whatever order a foreign
    // clipboard producer emitted them in, so a crop is skipped with its annotation.
    const orderedRecords = records.toSorted((left, right) =>
      left.kind === "preview-annotation" && right.kind !== "preview-annotation"
        ? -1
        : right.kind === "preview-annotation" &&
            left.kind !== "preview-annotation"
          ? 1
          : 0,
    );
    for (const candidate of orderedRecords) {
      // Producer ids fold into context ids, so two different excerpts can collide. Only skip
      // when the draft already holds the same payload; a colliding but different record is
      // re-minted under a fresh id so both survive the paste.
      const record = asKnownContextRecord(candidate);
      if (!record) continue;
      const existing = composerContextImportLookupIds(record).flatMap(
        (contextId) => {
          const found = composerContextRecords.get(contextId);
          return found ? [found] : [];
        },
      )[0];
      // Upload completion can change the server id since copy; the local bytes still match.
      if (
        sourceEnvironmentId !== null &&
        (record.kind === "image" || record.kind === "file") &&
        (existing?.kind === "image" || existing?.kind === "file") &&
        existing.record.file !== null &&
        existing.record.file ===
          copiedComposerAttachmentFile(record.attachmentId)
      )
        continue;
      const existingRecord =
        existing?.kind === "terminal"
          ? terminalContextRecord(existing.record)
          : existing?.kind === "review-comment"
            ? reviewCommentContextRecord(existing.record)
            : existing?.kind === "thread"
              ? existing.record
              : existing
                ? (uploadedContextRecordFromDraft(existing) ?? undefined)
                : undefined;
      if (
        existingRecord &&
        isSameComposerContextPayload(existingRecord, record) &&
        (record.kind !== "thread" ||
          threadDraftTarget === attachmentDraftTarget)
      ) {
        continue;
      }
      const conflicts = existing !== undefined;
      switch (record.kind) {
        case "terminal": {
          const threadId = activeThread?.id ?? activeThreadId;
          if (!threadId) break;
          const imported = terminalContextDraftFromRecord(record, threadId);
          const draft = conflicts
            ? { ...imported, id: randomUUID() }
            : imported;
          addComposerDraftTerminalContexts(composerDraftTarget, [draft], {
            appendReference: false,
          });
          rewritten.set(
            record.contextId,
            terminalContextReference(draft).contextId,
          );
          break;
        }
        case "review-comment": {
          const imported = reviewCommentFromRecord(record);
          const comment = conflicts
            ? { ...imported, id: randomUUID() }
            : imported;
          addComposerDraftReviewComment(composerDraftTarget, comment, {
            appendReference: false,
          });
          rewritten.set(record.contextId, reviewCommentContextId(comment.id));
          break;
        }
        case "element":
        case "preview-annotation": {
          // agents: annotations were made in the in-app preview, which there is not here. A
          // pasted one is not taken, nor the crop that went with it.
          if (
            record.kind === "preview-annotation" &&
            record.screenshotContextId
          ) {
            skippedDependentAttachmentIds.add(record.screenshotContextId);
          }
          break;
        }
        case "thread": {
          addComposerDraftThreadContexts(threadDraftTarget, [record], {
            appendReference: false,
          });
          rewritten.set(record.contextId, record.contextId);
          break;
        }
        case "image":
        case "file": {
          if (skippedDependentAttachmentIds.has(record.contextId)) break;
          if (sourceEnvironmentId === null && !conflicts) {
            rewritten.set(record.contextId, record.contextId);
            break;
          }
          if (sourceEnvironmentId === null) break;
          const localId = randomUUID();
          rewritten.set(
            record.contextId,
            toKindScopedComposerContextId(record.kind, localId),
          );
          void importAttachmentRecord(record, localId, sourceEnvironmentId);
          break;
        }
        default:
          break;
      }
    }
    return rewritten;
  };
  const importContextFragment = (
    fragment: ComposerContextClipboardFragment,
  ): ReadonlyMap<string, string> =>
    importContextRecords(fragment.records, fragment.source.environmentId);
  const importContextFragmentStable = useStableCallback(importContextFragment);

  useEffect(() => {
    promptRef.current = prompt;
  }, [prompt, promptRef]);
  const [cursorClampedFor, setCursorClampedFor] = useState(prompt);
  if (cursorClampedFor !== prompt) {
    setCursorClampedFor(prompt);
    setComposerCursor((existing) =>
      clampCollapsedComposerCursor(prompt, existing),
    );
  }

  // A shown length error follows the prompt so it clears once the prompt fits.
  if (composerSubmissionError !== null) {
    const nextError = getComposerPromptLengthValidationMessage(prompt);
    if (nextError !== composerSubmissionError) {
      setComposerSubmissionError(nextError);
    }
  }

  const providerInputInputs = [
    composerReviewComments,
    composerTerminalContexts,
    prompt,
    selectedModel,
    composerModel.thinking,
  ] as const;
  const [providerInputValidatedFor, setProviderInputValidatedFor] =
    useState(providerInputInputs);
  if (
    providerInputInputs.some(
      (value, index) => value !== providerInputValidatedFor[index],
    )
  ) {
    setProviderInputValidatedFor(providerInputInputs);
    setProviderInputSubmissionError(null);
  }

  useEffect(() => {
    composerImagesRef.current = composerImages;
  }, [composerImages, composerImagesRef]);

  useEffect(() => {
    composerFilesRef.current = composerFiles;
  }, [composerFiles, composerFilesRef]);

  useEffect(() => {
    composerTerminalContextsRef.current = composerTerminalContexts;
  }, [composerTerminalContexts, composerTerminalContextsRef]);

  // The highlight is stored resolved, so keyboard handlers and the next
  // search compare against the item that is actually shown as active.
  const resolvedHighlightedItemId = composerMenuOpen
    ? activeComposerMenuItemId
    : null;
  const resolvedHighlightedSearchKey = composerMenuOpen
    ? composerMenuSearchKey
    : null;
  if (composerHighlightedItemId !== resolvedHighlightedItemId) {
    setComposerHighlightedItemId(resolvedHighlightedItemId);
  }
  if (composerHighlightedSearchKey !== resolvedHighlightedSearchKey) {
    setComposerHighlightedSearchKey(resolvedHighlightedSearchKey);
  }

  const lastSyncedPendingInputRef = useRef<{
    requestId: string | null;
    questionId: string | null;
  } | null>(null);

  useEffect(() => {
    const nextCustomAnswer = activePendingProgress?.customAnswer;
    if (typeof nextCustomAnswer !== "string") {
      if (lastSyncedPendingInputRef.current !== null) {
        promptRef.current = prompt;
        const { cursor, trigger } = composerStateAtPromptEnd(prompt);
        setComposerCursor(cursor);
        resetComposerTrigger(trigger);
      }
      lastSyncedPendingInputRef.current = null;
      return;
    }

    const nextRequestId = activePendingUserInput?.requestId ?? null;
    const nextQuestionId = activePendingProgress?.activeQuestion?.id ?? null;
    const questionChanged =
      lastSyncedPendingInputRef.current?.requestId !== nextRequestId ||
      lastSyncedPendingInputRef.current?.questionId !== nextQuestionId;
    const textChangedExternally = promptRef.current !== nextCustomAnswer;

    lastSyncedPendingInputRef.current = {
      requestId: nextRequestId,
      questionId: nextQuestionId,
    };

    if (!questionChanged && !textChangedExternally) {
      return;
    }

    promptRef.current = nextCustomAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(nextCustomAnswer);
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setComposerHighlightedItemId(null);
  }, [
    activePendingProgress?.customAnswer,
    activePendingProgress?.activeQuestion?.id,
    activePendingUserInput?.requestId,
    prompt,
    promptRef,
    resetComposerTrigger,
  ]);

  const composerSessionKey = `${draftId ?? ""}:${activeThreadId ?? ""}`;
  const [shownComposerSessionKey, setShownComposerSessionKey] =
    useState(composerSessionKey);
  if (shownComposerSessionKey !== composerSessionKey) {
    setShownComposerSessionKey(composerSessionKey);
    setComposerHighlightedItemId(null);
    setComposerHighlightedSearchKey(null);
    setComposerSubmissionError(null);
    setProviderInputSubmissionError(null);
    const pendingAnswer = activePendingProgress?.customAnswer;
    const { cursor, trigger } = composerStateAtPromptEnd(
      typeof pendingAnswer === "string" ? pendingAnswer : prompt,
    );
    setComposerCursor(cursor);
    resetComposerTrigger(trigger);
    setIsDragOverComposer(false);
    setIsComposerScrollCollapsed(false);
  }

  useLayoutEffect(() => {
    const composerForm = composerFormRef.current;
    if (!composerForm) return;
    const measureComposerFormWidth = () => composerForm.clientWidth;
    const measureFooterCompactness = () => {
      const composerFormWidth = measureComposerFormWidth();
      const footerCompact = shouldUseCompactComposerFooter(composerFormWidth, {
        hasWideActions: composerFooterHasWideActions,
      });
      const primaryActionsCompact =
        footerCompact &&
        shouldUseCompactComposerPrimaryActions(composerFormWidth, {
          hasWideActions: composerFooterHasWideActions,
        });
      return {
        primaryActionsCompact,
        footerCompact,
      };
    };

    const initialCompactness = measureFooterCompactness();
    setIsComposerPrimaryActionsCompact(
      initialCompactness.primaryActionsCompact,
    );
    setIsComposerFooterCompact(initialCompactness.footerCompact);
    return observeResize(composerForm, () => {
      const nextCompactness = measureFooterCompactness();
      setIsComposerPrimaryActionsCompact((previous) =>
        previous === nextCompactness.primaryActionsCompact
          ? previous
          : nextCompactness.primaryActionsCompact,
      );
      setIsComposerFooterCompact((previous) =>
        previous === nextCompactness.footerCompact
          ? previous
          : nextCompactness.footerCompact,
      );
    });
  }, [composerFooterHasWideActions]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (composerImages.length === 0) {
        clearComposerDraftPersistedAttachments(attachmentDraftTarget);
        return;
      }
      const getPersistedAttachmentsForThread = () =>
        getComposerDraft(attachmentDraftTarget)?.persistedAttachments ?? [];
      try {
        const currentPersistedAttachments = getPersistedAttachmentsForThread();
        const existingPersistedById = new Map(
          currentPersistedAttachments.map((attachment) => [
            attachment.id,
            attachment,
          ]),
        );
        const stagedAttachmentById = new Map<
          string,
          PersistedComposerImageAttachment
        >();
        await Promise.all(
          composerImages.map(async (image) => {
            try {
              const dataUrl = await readFileAsDataUrl(image.file);
              stagedAttachmentById.set(image.id, {
                id: image.id,
                name: image.name,
                mimeType: image.mimeType,
                sizeBytes: image.sizeBytes,
                dataUrl,
                ...(image.source ? { source: image.source } : {}),
              });
            } catch {
              const existingPersisted = existingPersistedById.get(image.id);
              if (existingPersisted) {
                stagedAttachmentById.set(image.id, existingPersisted);
              }
            }
          }),
        );
        const serialized = Array.from(stagedAttachmentById.values());
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(
          attachmentDraftTarget,
          serialized,
        );
      } catch {
        const currentImageIds = new Set(
          composerImages.map((image) => image.id),
        );
        const fallbackPersistedAttachments = getPersistedAttachmentsForThread();
        const fallbackPersistedIds: Array<string> = [];
        for (const attachment of fallbackPersistedAttachments) {
          if (currentImageIds.has(attachment.id)) {
            fallbackPersistedIds.push(attachment.id);
          }
        }
        const fallbackPersistedIdSet = new Set(fallbackPersistedIds);
        const fallbackAttachments = fallbackPersistedAttachments.filter(
          (attachment) => fallbackPersistedIdSet.has(attachment.id),
        );
        if (cancelled) return;
        syncComposerDraftPersistedAttachments(
          attachmentDraftTarget,
          fallbackAttachments,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    attachmentDraftTarget,
    clearComposerDraftPersistedAttachments,
    composerImages,
    getComposerDraft,
    syncComposerDraftPersistedAttachments,
  ]);

  const expandComposerForEditorChange = () => {
    suppressActiveComposerScrollGesture(
      composerScrollGestureRef.current,
      window.performance.now(),
      COMPOSER_SCROLL_GESTURE_RESET_MS,
    );
    setIsComposerScrollCollapsed(false);
  };
  const expandComposerForEditorChangeStable = useStableCallback(
    expandComposerForEditorChange,
  );

  const retainedContextPayloads = useRetainedContextPayloads(
    composerDraftTargetKey,
  );

  const onPromptChange = (
    nextPrompt: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    contextIds: string[],
  ) => {
    expandComposerForEditorChange();
    if (activePendingProgress?.activeQuestion && pendingUserInputs.length > 0) {
      if (activePendingProgress.activeQuestion.allowCustomAnswer === false)
        return;
      setComposerCursor(nextCursor);
      setComposerTrigger(
        cursorAdjacentToMention
          ? null
          : detectComposerTrigger(nextPrompt, expandedCursor),
      );
      onChangeActivePendingUserInputCustomAnswer(
        activePendingProgress.activeQuestion.id,
        nextPrompt,
        nextCursor,
        expandedCursor,
        cursorAdjacentToMention,
      );
      return;
    }
    onTypingGuardDraftChange();
    promptRef.current = nextPrompt;
    setPrompt(nextPrompt);
    if (promptHistoryPositionRef.current?.position.recalled !== nextPrompt) {
      promptHistoryPositionRef.current = null;
    }
    const referenced = new Set(contextIds);
    const retained = retainedContextPayloads;

    const liveTerminalIds = new Set<string>(
      composerTerminalContexts.map(
        (context) => terminalContextReference(context).contextId,
      ),
    );
    const restoredTerminals = [...referenced].flatMap((contextId) => {
      if (liveTerminalIds.has(contextId)) return [];
      const context = retained.terminals.get(contextId);
      return context ? [context] : [];
    });
    const nextTerminals = [
      ...composerTerminalContexts.filter((context) =>
        referenced.has(terminalContextReference(context).contextId),
      ),
      ...restoredTerminals,
    ];
    for (const context of composerTerminalContexts) {
      const contextId = terminalContextReference(context).contextId;
      if (!referenced.has(contextId))
        retained.terminals.set(contextId, context);
    }
    if (
      nextTerminals.length !== composerTerminalContexts.length ||
      restoredTerminals.length > 0
    ) {
      setComposerDraftTerminalContexts(composerDraftTarget, nextTerminals);
    }

    const liveThreadIds = new Set<string>(
      composerThreadContexts.map((record) => record.contextId),
    );
    const restoredThreads = [...referenced].flatMap((contextId) => {
      if (liveThreadIds.has(contextId)) return [];
      const record = retained.threads.get(contextId);
      return record ? [record] : [];
    });
    const nextThreads = [
      ...composerThreadContexts.filter((record) =>
        referenced.has(record.contextId),
      ),
      ...restoredThreads,
    ];
    for (const record of composerThreadContexts) {
      if (!referenced.has(record.contextId))
        retained.threads.set(record.contextId, record);
    }
    if (
      nextThreads.length !== composerThreadContexts.length ||
      restoredThreads.length > 0
    ) {
      setComposerDraftThreadContexts(composerDraftTarget, nextThreads);
    }

    for (const comment of composerReviewComments) {
      const contextId = reviewCommentContextId(comment.id);
      if (!referenced.has(contextId)) {
        retained.reviewComments.set(contextId, comment);
        removeComposerDraftReviewComment(composerDraftTarget, comment.id);
      }
    }
    const liveReviewIds = new Set<string>(
      composerReviewComments.map((comment) =>
        reviewCommentContextId(comment.id),
      ),
    );
    for (const contextId of referenced) {
      if (liveReviewIds.has(contextId)) continue;
      const comment = retained.reviewComments.get(contextId);
      if (comment) {
        addComposerDraftReviewComment(composerDraftTarget, comment, {
          appendReference: false,
        });
      }
    }

    const attachmentChanges = reconcileAttachmentContextReferences({
      referencedContextIds: referenced,
      files: composerFiles,
      retained: retainedContextPayloads,
    });
    for (const fileId of attachmentChanges.filesToRemove) {
      removeComposerDraftFile(attachmentDraftTarget, fileId);
    }
    if (attachmentChanges.filesToRestore.length > 0) {
      addComposerDraftFiles(
        attachmentDraftTarget,
        attachmentChanges.filesToRestore,
      );
    }
    setComposerCursor(nextCursor);
    setComposerTrigger(
      cursorAdjacentToMention
        ? null
        : detectComposerTrigger(nextPrompt, expandedCursor),
    );
  };
  const onPromptChangeStable = useStableCallback(onPromptChange);

  const applyPromptReplacement = (
    rangeStart: number,
    rangeEnd: number,
    replacement: string,
    options?: {
      expectedText?: string;
      expandedCursorAfterReplace?: number;
      focusEditorAfterReplace?: boolean;
      citationComment?: {
        start: number;
        sourceAnchor: AssistantCitationSourceAnchor;
        insertedSpaces: ComposerCitationCommentRequest["insertedSpaces"];
      };
    },
  ): boolean => {
    if (
      activePendingUserInput &&
      activePendingProgress?.activeQuestion?.allowCustomAnswer === false
    ) {
      return false;
    }
    const currentText = promptRef.current;
    const safeStart = Math.max(0, Math.min(currentText.length, rangeStart));
    const safeEnd = Math.max(safeStart, Math.min(currentText.length, rangeEnd));
    if (
      options?.expectedText !== undefined &&
      currentText.slice(safeStart, safeEnd) !== options.expectedText
    ) {
      return false;
    }
    const next = replaceTextRange(
      promptRef.current,
      rangeStart,
      rangeEnd,
      replacement,
    );
    const nextCursor = collapseExpandedComposerCursor(
      next.text,
      options?.expandedCursorAfterReplace ?? next.cursor,
    );
    const nextExpandedCursor = expandCollapsedComposerCursor(
      next.text,
      nextCursor,
    );
    if (options?.citationComment) {
      composerEditorRef.current?.requestCitationComment({
        previousValue: currentText,
        value: next.text,
        citationStart: options.citationComment.start,
        sourceAnchor: options.citationComment.sourceAnchor,
        insertedSpaces: options.citationComment.insertedSpaces,
      });
    }
    promptRef.current = next.text;
    const activePendingQuestion = activePendingProgress?.activeQuestion;
    if (activePendingQuestion && activePendingUserInput) {
      onChangeActivePendingUserInputCustomAnswer(
        activePendingQuestion.id,
        next.text,
        nextCursor,
        nextExpandedCursor,
        false,
      );
    } else {
      setPrompt(next.text);
      onTypingGuardDraftChange();
    }
    setComposerCursor(nextCursor);
    setComposerTrigger(detectComposerTrigger(next.text, nextExpandedCursor));
    if (options?.focusEditorAfterReplace !== false) {
      window.requestAnimationFrame(() => {
        if (promptRef.current !== next.text) return;
        composerEditorRef.current?.focusAt(nextCursor);
      });
    }
    return true;
  };
  const applyPromptReplacementStable = useStableCallback(
    applyPromptReplacement,
  );

  const readComposerSnapshot = (): {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  } => {
    const editorSnapshot = composerEditorRef.current?.readSnapshot();
    if (editorSnapshot) {
      return editorSnapshot;
    }
    return {
      value: promptRef.current,
      cursor: composerCursor,
      expandedCursor: expandCollapsedComposerCursor(
        promptRef.current,
        composerCursor,
      ),
      contextIds: collectInlineContextIds(promptRef.current),
    };
  };
  const readComposerSnapshotStable = useStableCallback(readComposerSnapshot);

  const resolveActiveComposerTrigger = (): {
    snapshot: { value: string; cursor: number; expandedCursor: number };
    trigger: ComposerTrigger | null;
  } => {
    const snapshot = readComposerSnapshot();
    return {
      snapshot,
      trigger: resolveComposerTrigger(
        detectComposerTrigger(snapshot.value, snapshot.expandedCursor),
      ),
    };
  };

  const onSelectComposerItem = (item: ComposerCommandItem) => {
    if (composerSelectLockRef.current) return;
    composerSelectLockRef.current = true;
    window.requestAnimationFrame(() => {
      composerSelectLockRef.current = false;
    });
    const { snapshot, trigger } = resolveActiveComposerTrigger();
    if (!trigger) return;
    if (item.type === "path") {
      if (!isPathSuggestionCurrent(item.searchTarget, trigger, gitCwd)) return;
      const replacement = `${serializeComposerFileLink(item.path)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(
        trigger.rangeStart,
        replacementRangeEnd,
        replacement,
        {
          expectedText: snapshot.value.slice(
            trigger.rangeStart,
            replacementRangeEnd,
          ),
        },
      );
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "slash-command") {
      // "/model", the one built-in command, opens the model picker.
      const applied = applyPromptReplacement(
        trigger.rangeStart,
        trigger.rangeEnd,
        "",
        {
          expectedText: snapshot.value.slice(
            trigger.rangeStart,
            trigger.rangeEnd,
          ),
          focusEditorAfterReplace: false,
        },
      );
      if (applied) {
        setComposerHighlightedItemId(null);
        setIsComposerModelPickerOpen(true);
      }
      return;
    }
    if (item.type === "provider-slash-command") {
      const replacement = `/${item.command.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(
        trigger.rangeStart,
        replacementRangeEnd,
        replacement,
        {
          expectedText: snapshot.value.slice(
            trigger.rangeStart,
            replacementRangeEnd,
          ),
        },
      );
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "skill") {
      const replacement = `$${item.skill.name} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(
        trigger.rangeStart,
        replacementRangeEnd,
        replacement,
        {
          expectedText: snapshot.value.slice(
            trigger.rangeStart,
            replacementRangeEnd,
          ),
        },
      );
      if (applied) {
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "pull-request") {
      if (
        trigger.kind !== "pull-request" ||
        !composerMenuItemsRef.current.some(
          (candidate) => candidate.id === item.id,
        )
      ) {
        return;
      }
      const comment = buildPullRequestReferenceContext(item.pullRequest);
      const replacement = `${formatInlineContextReference(reviewCommentContextReference(comment))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(
        trigger.rangeStart,
        replacementRangeEnd,
        replacement,
        {
          expectedText: snapshot.value.slice(
            trigger.rangeStart,
            replacementRangeEnd,
          ),
        },
      );
      if (applied) {
        addComposerDraftReviewComment(composerDraftTarget, comment, {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
    if (item.type === "thread") {
      if (trigger.kind !== "path") return;
      const shell = readThreadShell(item.thread);
      if (!shell) return;
      const record = threadContextRecord(item.thread, shell.title);
      const replacement = `${formatInlineContextReference(threadContextReference(record))} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        snapshot.value,
        trigger.rangeEnd,
        replacement,
      );
      const applied = applyPromptReplacement(
        trigger.rangeStart,
        replacementRangeEnd,
        replacement,
        {
          expectedText: snapshot.value.slice(
            trigger.rangeStart,
            replacementRangeEnd,
          ),
        },
      );
      if (applied) {
        addComposerDraftThreadContexts(attachmentDraftTarget, [record], {
          appendReference: false,
        });
        setComposerHighlightedItemId(null);
      }
      return;
    }
  };
  const onSelectComposerItemStable = useStableCallback(onSelectComposerItem);

  const onComposerMenuItemHighlighted = (itemId: string | null) => {
    setComposerHighlightedItemId(itemId);
    setComposerHighlightedSearchKey(composerMenuSearchKey);
  };
  const onComposerMenuItemHighlightedStable = useStableCallback(
    onComposerMenuItemHighlighted,
  );

  const nudgeComposerMenuHighlight = (key: "ArrowDown" | "ArrowUp") => {
    if (composerMenuItems.length === 0) return;
    const highlightedIndex = composerMenuItems.findIndex(
      (item) => item.id === composerHighlightedItemId,
    );
    const normalizedIndex =
      highlightedIndex >= 0 ? highlightedIndex : key === "ArrowDown" ? -1 : 0;
    const offset = key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      (normalizedIndex + offset + composerMenuItems.length) %
      composerMenuItems.length;
    const nextItem = composerMenuItems[nextIndex];
    setComposerHighlightedItemId(nextItem?.id ?? null);
  };

  const blurMobileComposerAfterSend = () => {
    if (!isSoftwareKeyboardOpen) return;
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) {
      activeElement.blur();
    }
    setIsComposerFocused(false);
  };

  const shouldBlurMobileComposerOnSubmit = () => {
    if (!isSoftwareKeyboardOpen) return false;
    if (
      isSendBusy ||
      isSendDisabled ||
      isConnecting ||
      noProviderAvailable ||
      environmentUnavailable !== null ||
      phase === "running"
    ) {
      return false;
    }
    if (activePendingProgress) {
      return (
        activePendingProgress.isLastQuestion &&
        Boolean(activePendingResolvedAnswers)
      );
    }
    return composerSendState.hasSendableContent;
  };

  const submitComposer = (
    event?: { preventDefault: () => void },
    dispatchMode?: ComposerDispatchMode,
    submissionIntent?: ComposerSubmissionIntent,
  ) => {
    if (
      noProviderAvailable ||
      isSendDisabled ||
      !readEnvironmentScope(AuthOrchestrationOperateScope)
    ) {
      event?.preventDefault();
      return;
    }
    // A send while a pasted image is still compressing would strand that image:
    // the turn snapshot wouldn't include it, and it would surface in the *next*
    // draft instead.
    if (
      activeThreadId &&
      (pendingImageCompressionsRef.current.get(attachmentTargetKey) ?? 0) > 0
    ) {
      event?.preventDefault();
      toastManager.add({
        type: "info",
        title: "Still compressing a pasted image.",
        description: "Send again once its thumbnail appears.",
      });
      return;
    }
    if (pendingDraftWork.has(attachmentTargetKey)) {
      event?.preventDefault();
      toastManager.add({
        type: "info",
        title: "Still bringing attached context into this message.",
        description: "Send again once its chip resolves.",
      });
      return;
    }
    const submission = submitComposerDraft({
      prompt: promptRef.current,
      submissionTarget: activePendingProgress
        ? "pending-user-input"
        : "provider-turn",
      event,
      onSend: (sendEvent) => {
        providerInputRejectedRef.current = false;
        onSend(
          sendEvent,
          dispatchMode ??
            resolveComposerDispatchMode({
              running: phase === "running",
              alternateModifier: false,
              activeTurnDefault: settings.followUp,
              canSteer: !isCompacting,
            }),
          submissionIntent,
        );
        return !providerInputRejectedRef.current;
      },
    });
    setComposerSubmissionError(submission.validationMessage);
    if (!submission.didDispatch) return;
    onTypingGuardSend();
    if (shouldBlurMobileComposerOnSubmit()) {
      blurMobileComposerAfterSend();
    }
  };
  const submitComposerStable = useStableCallback(submitComposer);
  const handleSubmitMessage = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    submitComposer(
      event,
      resolveComposerDispatchMode({
        running: phase === "running",
        alternateModifier: event.metaKey || event.ctrlKey,
        activeTurnDefault: settings.followUp,
        canSteer: !isCompacting,
      }),
    );
  };
  const handleSubmitMessageStable = useStableCallback(handleSubmitMessage);
  const submitCitationAndSend = () => {
    submitComposer(
      undefined,
      resolveComposerDispatchMode({
        running: phase === "running",
        alternateModifier: false,
        activeTurnDefault: settings.followUp,
        canSteer: !isCompacting,
      }),
    );
  };
  const submitCitationAndSendStable = useStableCallback(submitCitationAndSend);
  // A question or approval took the editor while a citation comment was
  // unsaved. Keep the comment in the prompt that comes back afterward.
  const saveCitationDraftToPrompt = (
    replacedValue: string,
    savedValue: string,
  ) => {
    if (replacedValue !== prompt) return;
    if (promptRef.current === replacedValue) promptRef.current = savedValue;
    setPrompt(savedValue);
  };
  const saveCitationDraftToPromptStable = useStableCallback(
    saveCitationDraftToPrompt,
  );
  const expandMobileComposer = () => {
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
      composerBlurFrameRef.current = null;
    }
    if (mobileComposerExpandFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
    }
    if (mobileComposerExpandReleaseFrameRef.current !== null) {
      window.cancelAnimationFrame(mobileComposerExpandReleaseFrameRef.current);
    }
    mobileComposerExpandInFlightRef.current = true;
    // iOS only raises the keyboard for a focus() made inside the tap's own
    // handler; one deferred to a frame lands without it, so the first tap
    // just unfolded the composer and a second was needed to type. Commit
    // the expanded layout now (the editor sits under display:none while
    // folded) and focus in the same handler.
    flushSync(() => setIsComposerFocused(true));
    composerEditorRef.current?.focusAtEnd();
    mobileComposerExpandFrameRef.current = window.requestAnimationFrame(() => {
      mobileComposerExpandFrameRef.current = null;
      // Again once React has settled, for callers that changed the draft
      // just before expanding (an insert at the end).
      composerEditorRef.current?.focusAtEnd();
      mobileComposerExpandReleaseFrameRef.current =
        window.requestAnimationFrame(() => {
          mobileComposerExpandReleaseFrameRef.current = null;
          mobileComposerExpandInFlightRef.current = false;
        });
    });
  };
  const expandMobileComposerStable = useStableCallback(expandMobileComposer);

  // The composer persists across threads. A recall from thread A must not
  // be treated as active in thread B, where the text-match fallback could
  // otherwise turn B's own draft into a browsing position.
  const promptHistoryTargetKey = composerTargetKey(composerDraftTarget);

  const replacePromptFromHistory = (nextPrompt: string) => {
    promptRef.current = nextPrompt;
    setComposerDraftPrompt(composerDraftTarget, nextPrompt);
    setComposerCursor(
      collapseExpandedComposerCursor(nextPrompt, nextPrompt.length),
    );
    setComposerTrigger(null);
    setComposerHighlightedItemId(null);
  };

  const navigatePromptHistory = (
    direction: "backward" | "forward",
    event: KeyboardEvent,
  ): boolean => {
    if (
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.isComposing
    ) {
      return false;
    }
    if (isComposerApprovalState || pendingUserInputs.length > 0) return false;
    if (
      composerImagesRef.current.length > 0 ||
      composerFilesRef.current.length > 0 ||
      composerTerminalContextsRef.current.length > 0 ||
      composerReviewComments.length > 0
    ) {
      return false;
    }
    const recalled = promptHistoryPositionRef.current;
    const position =
      recalled?.targetKey === promptHistoryTargetKey ? recalled.position : null;
    if (position === null && promptRef.current.length > 0) {
      return false;
    }
    const editor = composerEditorRef.current;
    if (
      !editor?.isCaretOnVisualEdge(direction === "backward" ? "start" : "end")
    ) {
      return false;
    }
    const step = stepComposerPromptHistory({
      direction,
      entries: buildComposerPromptHistoryEntries(getPromptHistoryMessages()),
      position,
      currentPrompt: promptRef.current,
    });
    if (!step) return false;
    promptHistoryPositionRef.current = step.position
      ? { targetKey: promptHistoryTargetKey, position: step.position }
      : null;
    replacePromptFromHistory(step.prompt);
    return true;
  };

  const onComposerCommandKey = (
    key: string,
    event: KeyboardEvent,
    isTaskItem = false,
  ) => {
    const submissionIntent = composerSubmissionIntentForKey({
      event,
      keybindings,
      isSoftwareKeyboardOpen,
      isDraftThread: routeKind === "draft",
      isRunning: phase === "running",
      sendShortcut: settings.sendShortcut,
      prompt: promptRef.current,
    });
    const { trigger } = resolveActiveComposerTrigger();
    const menuIsActive = composerMenuOpenRef.current || trigger !== null;
    if (key === "Escape") {
      if (!menuIsActive || event.isComposing || event.keyCode === 229)
        return false;
      dismissComposerTrigger(trigger);
      composerMenuOpenRef.current = false;
      return true;
    }
    if (
      menuIsActive &&
      (submissionIntent === null || submissionIntent === "foreground")
    ) {
      const currentItems = composerMenuItemsRef.current;
      const selectedItem = activeComposerMenuItemRef.current ?? currentItems[0];
      if (key === "ArrowDown" && currentItems.length > 0) {
        nudgeComposerMenuHighlight("ArrowDown");
        return true;
      }
      if (key === "ArrowUp" && currentItems.length > 0) {
        nudgeComposerMenuHighlight("ArrowUp");
        return true;
      }
      if ((key === "Enter" || key === "Tab") && selectedItem) {
        onSelectComposerItem(selectedItem);
        return true;
      }
    }
    if (
      (key === "ArrowUp" || key === "ArrowDown") &&
      submissionIntent === null
    ) {
      return navigatePromptHistory(
        key === "ArrowUp" ? "backward" : "forward",
        event,
      );
    }
    if (submissionIntent) {
      submitComposer(
        undefined,
        resolveComposerDispatchMode({
          running: phase === "running",
          alternateModifier: submissionIntent === "alternate",
          activeTurnDefault: settings.followUp,
          canSteer: !isCompacting,
        }),
        submissionIntent,
      );
      return true;
    }
    if (key === "Enter" && isTaskItem) return false;
    if (
      !event.isComposing &&
      (key === "Enter" || (key === "Tab" && !event.shiftKey))
    ) {
      const selection = composerEditorRef.current?.readSelectionRange();
      const snapshot = readComposerSnapshot();
      if (
        selection &&
        selection.start === selection.end &&
        snapshot.value === promptRef.current
      ) {
        const edit =
          key === "Enter"
            ? listContinuationForEnter(snapshot.value, selection.start)
            : listIndentForTab(snapshot.value, selection.start, selection.end);
        if (
          edit &&
          applyPromptReplacement(edit.start, edit.end, edit.replacement, {
            expandedCursorAfterReplace: edit.cursorAfter,
          })
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const stashQueue = usePromptStashStore((state) => state.entries);
  const stashEntryToQueue = usePromptStashStore((state) => state.stashEntry);
  const takeStashEntry = usePromptStashStore((state) => state.takeEntry);
  const finalizeStashEntryImages = usePromptStashStore(
    (state) => state.finalizeEntryImages,
  );

  useEffect(() => {
    return () => {
      if (stashPulseTimeoutRef.current !== null) {
        window.clearTimeout(stashPulseTimeoutRef.current);
      }
    };
  }, []);

  const pulseStashBadge = () => {
    stashPulseKeyRef.current += 1;
    setStashPulse({ key: stashPulseKeyRef.current, active: true });
    if (stashPulseTimeoutRef.current !== null) {
      window.clearTimeout(stashPulseTimeoutRef.current);
    }
    stashPulseTimeoutRef.current = window.setTimeout(() => {
      stashPulseTimeoutRef.current = null;
      setStashPulse((current) => ({ ...current, active: false }));
    }, 1200);
  };

  const restoreStashEntry = async (menuEntry: PromptStashEntry) => {
    const filesToVerify = menuEntry.files ?? [];
    if (filesToVerify.some((file) => false)) {
      toastManager.add({
        type: "error",
        title: "Stashed files belong to another environment",
        description:
          "Restore this prompt in the environment that received its files.",
      });
      return;
    }
    setIsStashMenuOpen(false);

    // An expired upload restores as a needs-reattach row instead of a reference
    // the next send would fail to verify. Verify BEFORE taking: the take
    // removes the entry from durable storage, and a tab closed during this
    // await must still find it there after reload.
    const verifications = await Promise.all(
      filesToVerify.map((file) =>
        verifyStashedAttachmentUpload({ attachmentId: file.attachmentId }),
      ),
    );
    const expiredAttachmentIds = new Set(
      filesToVerify
        .filter((_, index) => verifications[index]?.status === "missing")
        .map((file) => file.attachmentId),
    );

    // A thread switch during the verify await would mix the new thread's
    // prompt with this invocation's captured target. Nothing was taken yet,
    // so abort and leave the entry restorable where the user now is.
    if (
      composerTargetKey(composerDraftTarget) !==
      composerDraftTargetKeyRef.current
    ) {
      return;
    }

    const { entry, durable } = takeStashEntry(menuEntry.id);
    if (!entry) return;
    if (!durable) {
      toastManager.add({
        type: "warning",
        title: "Restored prompt may reappear in the stash",
        description:
          "Browser storage rejected the update, so this entry could still be there after a reload.",
        data: { hideCopyButton: true },
      });
    }

    const rewrittenContextIds = entry.records
      ? importContextRecords(entry.records, null, composerDraftTarget)
      : new Map<string, string>();
    const restoredPrompt = replaceComposerContextReferences(
      entry.prompt,
      (reference) => {
        const contextId = rewrittenContextIds.get(reference.contextId);
        return contextId
          ? formatInlineContextReference({
              ...reference,
              contextId,
            })
          : reference.source;
      },
    );
    const currentPrompt = promptRef.current;
    const nextPrompt =
      restoredPrompt.length === 0
        ? currentPrompt
        : currentPrompt.trim().length
          ? `${currentPrompt.replace(/\s+$/, "")}\n\n${restoredPrompt}`
          : restoredPrompt;
    let promptChanged = nextPrompt !== currentPrompt;
    if (promptChanged) {
      promptRef.current = nextPrompt;
      setComposerDraftPrompt(composerDraftTarget, nextPrompt);
      setComposerCursor(
        collapseExpandedComposerCursor(nextPrompt, nextPrompt.length),
      );
      setComposerTrigger(null);
    }

    let unrestoredFileNames: string[] = [];
    const expiredFileNames: string[] = [];
    let restoredFileCount = 0;
    const stashedFiles = entry.files ?? [];
    if (stashedFiles.length > 0) {
      const composerFilesNow = composerFilesRef.current;
      const existingFileIds = new Set(composerFilesNow.map((file) => file.id));
      const retainedUploadIds = new Set(
        composerFilesNow.flatMap((file) =>
          file.uploadedAttachmentId ? [file.uploadedAttachmentId] : [],
        ),
      );
      const existingFileKeys = new Set(
        composerFilesNow.map(composerFileDedupKey),
      );
      const reattachMarkers = composerFilesNow.filter(
        composerFileNeedsReattach,
      );
      const restoredMarkerIds = new Set<string>();
      const duplicateFiles: PersistedComposerFileAttachment[] = [];
      const markerReplacements: ComposerFileAttachment[] = [];
      const appendedFiles: ComposerFileAttachment[] = [];
      for (const file of stashedFiles) {
        const expired = expiredAttachmentIds.has(file.attachmentId);
        const key = composerFileDedupKey(file);
        const restored: ComposerFileAttachment = {
          type: "file",
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          file: null,
          ...(file.source ? { source: file.source } : {}),
          ...(expired
            ? {}
            : {
                uploadedAttachmentId: file.attachmentId,
              }),
        };
        if (existingFileIds.has(file.id)) {
          if (!expired && !retainedUploadIds.has(file.attachmentId)) {
            duplicateFiles.push(file);
          }
          continue;
        }
        const reattachMarker = reattachMarkers.find(
          (marker) =>
            !restoredMarkerIds.has(marker.id) &&
            composerFileMatchesReattachMarker(marker, file),
        );
        if (reattachMarker) {
          restoredMarkerIds.add(reattachMarker.id);
          existingFileIds.add(file.id);
          existingFileKeys.add(key);
          if (expired) {
            expiredFileNames.push(file.name);
          } else {
            retainedUploadIds.add(file.attachmentId);
            markerReplacements.push(restored);
          }
          continue;
        }
        if (existingFileKeys.has(key)) {
          if (!expired && !retainedUploadIds.has(file.attachmentId)) {
            duplicateFiles.push(file);
          }
          continue;
        }
        existingFileIds.add(file.id);
        existingFileKeys.add(key);
        if (expired) {
          expiredFileNames.push(file.name);
        } else {
          retainedUploadIds.add(file.attachmentId);
        }
        appendedFiles.push(restored);
      }
      const capacity = remainingComposerAttachmentSlots(
        composerImagesRef.current.length + composerFilesNow.length,
        pendingThreadImportsRef.current.get(
          composerTargetKey(composerDraftTarget),
        ) ?? 0,
      );
      const filesToAppend = appendedFiles.slice(0, capacity);
      const skippedFiles = appendedFiles.slice(capacity);
      unrestoredFileNames = skippedFiles.map((file) => file.name);
      // A non-durable take can resurrect the stash entry after a reload;
      // deleting these uploads would leave it pointing at nothing.
      if (durable) {
        for (const file of duplicateFiles) {
          releasePersistedAttachmentUpload({
            id: file.id,
            attachmentId: file.attachmentId,
          });
        }
        for (const file of skippedFiles) {
          if (file.uploadedAttachmentId) {
            releasePersistedAttachmentUpload({
              id: file.id,
              attachmentId: file.uploadedAttachmentId,
            });
          }
        }
      }
      const restoredFiles = [...markerReplacements, ...filesToAppend];
      if (restoredFiles.length > 0) {
        addComposerDraftFiles(composerDraftTarget, restoredFiles, {
          appendReference: true,
        });
        const restoredFilePrompt =
          getComposerDraft(composerDraftTarget)?.prompt;
        if (
          restoredFilePrompt !== undefined &&
          restoredFilePrompt !== promptRef.current
        ) {
          promptRef.current = restoredFilePrompt;
          setComposerCursor(
            collapseExpandedComposerCursor(
              restoredFilePrompt,
              restoredFilePrompt.length,
            ),
          );
          setComposerTrigger(null);
          promptChanged = true;
        }
        restoredFileCount = filesToAppend.length;
      }
    }

    let unrestoredImageNames: string[] = [];
    if (entry.attachments.length > 0) {
      const existingIds = new Set(
        composerImagesRef.current.map((image) => image.id),
      );
      // The draft store also dedupes by mimeType+sizeBytes+name, so filter
      // on the same key here. Counting a duplicate against capacity would
      // burn a slot the store then refuses to fill, pushing a genuinely
      // unique image into the overflow list for nothing.
      const existingDedupKeys = new Set(
        composerImagesRef.current.map(
          (image) => `${image.mimeType}\0${image.sizeBytes}\0${image.name}`,
        ),
      );
      const capacity = remainingComposerAttachmentSlots(
        composerImagesRef.current.length +
          composerFilesRef.current.length +
          restoredFileCount,
        pendingThreadImportsRef.current.get(
          composerTargetKey(composerDraftTarget),
        ) ?? 0,
      );
      const pending = entry.attachments.filter(
        (attachment) =>
          !existingIds.has(attachment.id) &&
          !existingDedupKeys.has(
            `${attachment.mimeType}\0${attachment.sizeBytes}\0${attachment.name}`,
          ),
      );
      unrestoredImageNames = pending
        .slice(capacity)
        .map((attachment) => attachment.name);
      const restoredImages = hydrateImagesFromPersisted(
        pending.slice(0, capacity),
      );
      if (restoredImages.length > 0) {
        addComposerDraftImages(composerDraftTarget, restoredImages);
      }
    }

    const missingImageReasons: string[] = [];
    if (entry.droppedImageNames.length > 0) {
      missingImageReasons.push(
        `${entry.droppedImageNames.join(", ")} exceeded the stash size limit when this prompt was saved.`,
      );
    }
    if (entry.unreadableImageNames && entry.unreadableImageNames.length > 0) {
      missingImageReasons.push(
        `${entry.unreadableImageNames.join(", ")} could not be read when this prompt was saved.`,
      );
    }
    if (unrestoredImageNames.length > 0) {
      missingImageReasons.push(
        `${unrestoredImageNames.join(", ")} could not be restored: the composer is at its ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}-attachment limit.`,
      );
    }
    if (unrestoredFileNames.length > 0) {
      missingImageReasons.push(
        `${unrestoredFileNames.join(", ")} could not be restored: the composer is at its ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS}-attachment limit.`,
      );
    }
    if (expiredFileNames.length > 0) {
      missingImageReasons.push(
        `${expiredFileNames.join(", ")}: stashed files are kept for 24 hours and this upload expired. Attach the file again.`,
      );
    }
    if (missingImageReasons.length > 0) {
      toastManager.add({
        type: "warning",
        title: "Some attachments were not restored",
        description: missingImageReasons.join(" "),
      });
    }

    if (promptChanged) {
      window.requestAnimationFrame(() => {
        composerEditorRef.current?.focusAtEnd();
      });
    }
  };
  const restoreStashEntryStable = useStableCallback(restoreStashEntry);

  const deleteStashEntry = (entry: PromptStashEntry) => {
    const { entry: removed, durable } = takeStashEntry(entry.id);
    if (!stashQueue.some((candidate) => candidate.id !== entry.id)) {
      setIsStashMenuOpen(false);
    }
    if (durable && removed) {
      for (const file of removed.files ?? []) {
        releasePersistedAttachmentUpload({
          id: file.id,
          attachmentId: file.attachmentId,
        });
      }
    }
    if (!durable) {
      toastManager.add({
        type: "warning",
        title: "Stash entry may come back",
        description:
          "Browser storage rejected the delete, so this prompt could reappear after a reload.",
        data: { hideCopyButton: true },
      });
    }
  };
  const deleteStashEntryStable = useStableCallback(deleteStashEntry);

  const stashCurrentPrompt = async () => {
    // Stashing clears the draft. A pasted attachment still downloading would then land in the
    // emptied composer instead of travelling with the entry it belongs to.
    if (pendingDraftWork.has(attachmentTargetKeyRef.current)) {
      toastManager.add({
        type: "info",
        title: "Still bringing attached context into this message.",
        description: "Stash again once its chip resolves.",
      });
      return;
    }
    const prompt = promptRef.current.trim();
    const images = [...composerImagesRef.current];
    const files = [...composerFilesRef.current];
    const stashedRecords: ComposerContextRecord[] = [
      ...composerThreadContexts,
      ...composerTerminalContextsRef.current.map(terminalContextRecord),
      ...composerReviewComments.map(reviewCommentContextRecord),
    ];
    if (prompt.length === 0 && images.length === 0 && files.length === 0) {
      const entries = usePromptStashStore.getState().entries;
      const entry = entries.length === 1 ? entries[0] : undefined;
      if (entry && !entry.pendingImageCount) {
        await restoreStashEntry(entry);
      } else {
        setIsStashMenuOpen((open) => !open);
      }
      return;
    }
    const stashedFiles: PersistedComposerFileAttachment[] = [];
    for (const file of files) {
      if (composerFileNeedsReattach(file)) {
        toastManager.add({
          type: "error",
          title: "Attach dropped files again or remove them before stashing",
        });
        return;
      }
      const upload = readAttachmentUpload(file.id);
      if (upload?.status !== "ready") {
        toastManager.add({
          type: "error",
          title: "Wait for file uploads before stashing this prompt",
        });
        return;
      }
      stashedFiles.push({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        attachmentId: upload.attachmentId,
        ...(file.source ? { source: file.source } : {}),
      });
    }
    // A repeat ⌘S on the *same* still-unencoded snapshot would stash it
    // twice. Guard on the snapshot itself rather than a bare boolean: once
    // the composer has been cleared the user can type something genuinely
    // new (or switch threads) while encoding continues, and that deserves its
    // own entry.
    const attachmentKey = images
      .map((image) => `image:${image.id}`)
      .concat(files.map((file) => `file:${file.id}`))
      .join(",");
    const snapshotKey = [
      String(composerDraftTarget),
      prompt,
      attachmentKey,
    ].join("\n");
    if (stashInFlightRef.current.has(snapshotKey)) return;
    stashInFlightRef.current.add(snapshotKey);

    const stashTarget = composerDraftTarget;
    const entryId = randomUUID();
    const stashAndEncode = async () => {
      // Ordering matters in both directions: writing before clearing means a
      // crash or closed tab mid-encode still leaves the prompt recoverable,
      // while clearing before the async image work means edits typed during
      // encoding are not wiped.
      const { evicted, written, durable } = stashEntryToQueue({
        id: entryId,
        createdAt: new Date().toISOString(),
        prompt,
        attachments: [],
        ...(stashedFiles.length > 0 ? { files: stashedFiles } : {}),
        droppedImageNames: [],
        unreadableImageNames: [],
        pendingImageCount: images.length,
        ...(stashedRecords.length > 0 ? { records: stashedRecords } : {}),
      });

      // If it was rejected (quota) the store has already rolled itself back,
      // so leave the composer untouched rather than making it the second
      // casualty of a reload.
      if (!written) {
        toastManager.add({
          type: "error",
          title: "Could not stash this prompt",
          description:
            "Browser storage rejected the write, so the composer was left as-is. Free up site data and try again.",
          data: { hideCopyButton: true },
        });
        return;
      }
      if (!durable) {
        toastManager.add({
          type: "warning",
          title: "Stashed prompt will not survive a reload",
          description:
            "Browser storage is unavailable, so this stash is kept in memory only for this session.",
          data: { hideCopyButton: true },
        });
      }

      promptRef.current = "";
      clearComposerDraftPromptAndImages(stashTarget);
      clearComposerDraftTerminalContexts(stashTarget);
      setComposerDraftThreadContexts(stashTarget, []);
      for (const comment of composerReviewComments) {
        removeComposerDraftReviewComment(stashTarget, comment.id);
      }
      setComposerDraftPrompt(stashTarget, "");
      for (const image of images) {
        releaseAttachmentUpload(image.id);
      }
      setComposerCursor(0);
      setComposerTrigger(null);
      pulseStashBadge();

      if (evicted) {
        for (const file of evicted.files ?? []) {
          releasePersistedAttachmentUpload({
            id: file.id,
            attachmentId: file.attachmentId,
          });
        }
        toastManager.add({
          type: "warning",
          title: "Oldest stashed prompt discarded",
          description: `The stash holds ${MAX_STASH_ENTRIES} prompts; the oldest was removed to make room.`,
          data: { hideCopyButton: true },
        });
      }

      // Images are re-encoded for the stash rather than stored verbatim: the
      // composer allows up to 10MB per image, but localStorage gives the whole
      // origin ~5MB.
      const candidateAttachments: PersistedComposerImageAttachment[] = [];
      const oversizedImageNames: string[] = [];
      const unreadableImageNames: string[] = [];
      for (const image of images) {
        const result = await compressImageForStash(image.file);
        if (!result.ok) {
          (result.reason === "too-large"
            ? oversizedImageNames
            : unreadableImageNames
          ).push(image.name);
          continue;
        }
        candidateAttachments.push({
          id: image.id,
          name: image.name,
          mimeType: result.image.mimeType,
          sizeBytes: result.image.sizeBytes,
          dataUrl: result.image.dataUrl,
          ...(image.source
            ? {
                source: resizeSnapShotSource(
                  image.source,
                  result.image.imageSize,
                ),
              }
            : {}),
        });
      }
      const { kept, droppedNames } =
        partitionStashAttachments(candidateAttachments);

      const { attached, durable: imagesDurable } = finalizeStashEntryImages(
        entryId,
        {
          attachments: kept,
          droppedImageNames: [...oversizedImageNames, ...droppedNames],
          unreadableImageNames,
        },
      );
      if (attached) {
        if (!imagesDurable && durable && images.length > 0) {
          toastManager.add({
            type: "warning",
            title: "Stashed images were not saved",
            description:
              "The prompt was stashed, but browser storage rejected its images. They will be missing if you reload.",
            data: { hideCopyButton: true },
          });
        }
      } else if (kept.length > 0) {
        toastManager.add({
          type: "warning",
          title: "Stashed images did not attach",
          description: `That prompt was restored or deleted before ${kept.length} image${kept.length === 1 ? "" : "s"} finished saving. Re-attach ${kept.length === 1 ? "it" : "them"} if you still need ${kept.length === 1 ? "it" : "them"}.`,
          data: { hideCopyButton: true },
        });
      }
    };
    await stashAndEncode().finally(() =>
      stashInFlightRef.current.delete(snapshotKey),
    );
  };
  const stashCurrentPromptStable = useStableCallback(stashCurrentPrompt);

  const toggleStashMenu = () => {
    if (isComposerCollapsedMobile) {
      expandMobileComposer();
      setIsStashMenuOpen(true);
      return;
    }
    setIsStashMenuOpen((open) => !open);
  };
  const toggleStashMenuStable = useStableCallback(toggleStashMenu);
  const toggleTasksDrawer = () => {
    setIsTasksDrawerOpen((open) => !open);
  };
  const toggleTasksDrawerStable = useStableCallback(toggleTasksDrawer);
  const hasBannerItems = props.bannerItems.length > 0;
  const hasBlockingComposerTopDrawer =
    activePendingApproval !== null || pendingUserInputs.length > 0;
  const showInlineTasksBadge =
    activeTasksProgress !== null &&
    activeTaskSteps !== null &&
    !isTasksDrawerOpen &&
    !hasBlockingComposerTopDrawer &&
    (hasBannerItems || showComposerTopDrawer || isComposerCollapsedMobile);
  const inlineTasksBadge = showInlineTasksBadge ? (
    <ComposerTasksBadge
      expanded={false}
      onToggle={toggleTasksDrawerStable}
      placement="inline"
      progress={activeTasksProgress}
      steps={activeTaskSteps}
    />
  ) : null;
  const hasImageAttachmentAttention = standaloneComposerImages.some((image) => {
    const upload = uploadsByImageId[image.id];
    const failedInCurrentEnvironment = upload?.status === "failed";
    return (
      nonPersistedComposerImageIdSet.has(image.id) &&
      !failedInCurrentEnvironment
    );
  });
  const composerHasExpandedChrome =
    showComposerTopDrawer ||
    isTasksDrawerOpen ||
    composerMenuOpen ||
    isStashMenuOpen ||
    isDragOverComposer ||
    isPreparingWorktree ||
    showProviderUnavailable ||
    projectSelectionRequired ||
    environmentUnavailable !== null ||
    composerSubmissionError !== null ||
    providerInputSubmissionError !== null ||
    hasImageAttachmentAttention;
  const composerHasAttachments =
    composerImages.length > 0 ||
    composerFiles.length > 0 ||
    composerTerminalContexts.length > 0 ||
    composerReviewComments.length > 0 ||
    composerThreadContexts.length > 0 ||
    (editingQueuedAttachments?.length ?? 0) > 0;
  // agents: while the transcript is scrolled up to read, the composer folds to bb's compact
  // layout: one 48px row inside the same card (the draft or "Ask for a follow-up", and send),
  // with no strip of controls under it.
  // One placeholder for a thread that has messages and one for a new thread, whatever the
  // composer's state or the window's width.
  const isExistingThread = routeKind === "server" && activeThreadId !== null;
  const restingPlaceholder = composerPlaceholder(isExistingThread);
  const isComposerResting = shouldUseRestingComposerLayout({
    isExistingThread,
    isMobileViewport,
    isScrollCollapsed: isComposerScrollCollapsed,
    hasExpandedChrome: composerHasExpandedChrome,
    hasMultilinePrompt,
    hasAttachments: composerHasAttachments,
    timelineOverflows,
  });
  // The card animates between its layouts with CSS (COMPOSER_COLLAPSING_GRID_CLASS); the chat
  // view hears "resting" from the moment it folds until it has finished opening again, so the
  // transcript's inset holds the expanded height while the card grows back into it.
  const [composerRestingSettled, setComposerRestingSettled] =
    useState(isComposerResting);
  const composerRestingReported = isComposerResting || composerRestingSettled;
  useEffect(() => {
    if (isComposerResting) {
      setComposerRestingSettled(true);
      return;
    }
    const timeout = window.setTimeout(
      () => setComposerRestingSettled(false),
      COMPOSER_COLLAPSE_TRANSITION_MS + 20,
    );
    return () => window.clearTimeout(timeout);
  }, [isComposerResting]);
  // Typing into the folded composer (its editor can keep focus while the transcript is scrolled
  // up) opens it, so nothing is typed out of sight.
  const restingPromptRef = useRef(prompt);
  useEffect(() => {
    if (restingPromptRef.current === prompt) return;
    restingPromptRef.current = prompt;
    if (isComposerResting) setIsComposerScrollCollapsed(false);
  }, [prompt, isComposerResting, setIsComposerScrollCollapsed]);
  const expandedComposerImages = standaloneComposerImages;
  const composerControlsCollapsed = isComposerCollapsedMobile;
  const showInlineRestingControls =
    composerControlsCollapsed && restingControlsHost === null;
  const composerControlsVisibleInStrip =
    composerControlsCollapsed &&
    restingControlsHost !== null &&
    restingControlsVisible;
  const composerControlsHidden =
    isComposerResting || (composerControlsCollapsed && !restingControlsVisible);
  if (composerControlsHidden && isComposerModelPickerOpen) {
    setIsComposerModelPickerOpen(false);
  }
  useLayoutEffect(() => {
    onRestingControlsVisibilityChange(composerControlsVisibleInStrip);
  }, [composerControlsVisibleInStrip, onRestingControlsVisibilityChange]);
  useLayoutEffect(() => {
    onRestingChange(composerRestingReported);
  }, [composerRestingReported, onRestingChange]);
  const restingImagePreviewCounts = getRestingComposerImagePreviewCounts(
    standaloneComposerImages.length,
  );
  const restingComposerImages = standaloneComposerImages.slice(
    0,
    restingImagePreviewCounts.visibleCount,
  );
  const collapsedComposerImagePreviews =
    restingComposerImages.length > 0 ? (
      <div
        data-chat-composer-resting-images="true"
        className="flex shrink-0 items-center gap-1 ps-1"
      >
        {restingComposerImages.map((image) => (
          <button
            key={image.id}
            type="button"
            className="relative size-7 shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted"
            aria-label={`Preview ${image.name}`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              const preview = buildExpandedImagePreview(
                composerImages,
                image.id,
              );
              if (preview) onExpandImage(preview);
            }}
          >
            {image.previewUrl ? (
              <ComposerImageThumbnail
                file={image.file}
                alt=""
                className="size-full object-cover"
                fallback={
                  isHeicImageFile({
                    name: image.name,
                    type: image.mimeType,
                  }) ? (
                    <AttachmentImage
                      name={image.name}
                      mimeType={image.mimeType}
                      src={image.previewUrl}
                      alt=""
                      className="size-full object-cover"
                    />
                  ) : (
                    <PierreEntryIcon
                      pathValue={image.name}
                      kind="file"
                      theme={resolvedTheme}
                      className="m-auto size-3.5"
                    />
                  )
                }
              />
            ) : (
              <PierreEntryIcon
                pathValue={image.name}
                kind="file"
                theme={resolvedTheme}
                className="m-auto size-3.5"
              />
            )}
          </button>
        ))}
        {restingImagePreviewCounts.overflowCount > 0 ? (
          <button
            type="button"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-muted font-medium text-muted-foreground text-xs tabular-nums outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
            aria-label={`Show ${String(restingImagePreviewCounts.overflowCount)} more image attachments`}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              if (isComposerCollapsedMobile) {
                expandMobileComposer();
                return;
              }
              setIsComposerScrollCollapsed(false);
              setIsComposerFocused(true);
              scheduleComposerFocus();
            }}
          >
            +{restingImagePreviewCounts.overflowCount}
          </button>
        ) : null}
      </div>
    ) : null;
  const {
    active: panelAnimationsActive,
    durationMs: panelAnimationDurationMs,
  } = usePanelAnimationSettings();
  const composerMainSurfaceRef = useComposerRestingTransition(
    composerControlsCollapsed,
    composerRestingReported,
    restingComposerControlsRef,
    onComposerOverlayHeightChange,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const canTrackComposerScrollGesture =
    routeKind === "server" && activeThreadId !== null && !isMobileViewport;
  const canScrollCollapseComposer =
    canTrackComposerScrollGesture &&
    settings.composerCollapseOnScroll &&
    !hasMultilinePrompt &&
    !composerHasExpandedChrome &&
    !showInlineTasksBadge;
  const composerScrollCollapseEligible =
    canScrollCollapseComposer && !isComposerResting;
  useLayoutEffect(() => {
    composerScrollCollapseEligibleRef.current = composerScrollCollapseEligible;
  });

  // A transcript that stops overflowing (the page was zoomed out, or the window grew) opens the
  // folded composer, and forgets the fold: kept, it folded the composer again as soon as the
  // transcript overflowed once more, so zooming in and out flipped it, and its send/stop button
  // with it, back and forth without a scroll.
  useEffect(() => {
    if (!canScrollCollapseComposer || !timelineOverflows) {
      setIsComposerScrollCollapsed(false);
    }
  }, [
    canScrollCollapseComposer,
    timelineOverflows,
    setIsComposerScrollCollapsed,
  ]);

  // agents: when the folded composer opens again (the end was reached, or it was clicked), the
  // rest of that scroll gesture may not fold it straight back.
  const wasComposerScrollCollapsedRef = useRef(isComposerScrollCollapsed);
  useEffect(() => {
    const was = wasComposerScrollCollapsedRef.current;
    wasComposerScrollCollapsedRef.current = isComposerScrollCollapsed;
    if (was && !isComposerScrollCollapsed) {
      suppressActiveComposerScrollGesture(
        composerScrollGestureRef.current,
        window.performance.now(),
        COMPOSER_SCROLL_GESTURE_RESET_MS,
      );
    }
  }, [isComposerScrollCollapsed]);

  // Returning to the window re-fires focus on the element that already held
  // it. That focus arrives after the window's own event, so a window focus
  // marks the frame in which it should be ignored by the form's capture.
  useEffect(() => {
    if (!isComposerScrollCollapsed) return;
    let frame: number | null = null;
    const onWindowFocus = () => {
      windowRefocusInFlightRef.current = true;
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = null;
        windowRefocusInFlightRef.current = false;
      });
    };
    window.addEventListener("focus", onWindowFocus);
    return () => {
      window.removeEventListener("focus", onWindowFocus);
      if (frame !== null) window.cancelAnimationFrame(frame);
      windowRefocusInFlightRef.current = false;
    };
  }, [isComposerScrollCollapsed]);

  useEffect(() => {
    if (!canTrackComposerScrollGesture) return;

    const finishScrollGesture = () => {
      if (composerScrollCollapseTimeoutRef.current !== null) {
        window.clearTimeout(composerScrollCollapseTimeoutRef.current);
      }
      composerScrollCollapseTimeoutRef.current = null;
      resetComposerScrollGesture(composerScrollGestureRef.current);
    };
    const handleTimelineWheel = (event: WheelEvent) => {
      if (event.ctrlKey || !(event.target instanceof Element)) {
        return;
      }

      const scrollNode = getTimelineScrollableNode();
      if (!scrollNode) return;
      const targetsTimeline = isTimelineScrollTarget(
        event.target,
        scrollNode,
        event.deltaY,
      );
      if (
        !scrollNode.contains(event.target) &&
        !composerScrollGestureRef.current.collapseSuppressed
      )
        return;

      if (composerScrollCollapseTimeoutRef.current !== null) {
        window.clearTimeout(composerScrollCollapseTimeoutRef.current);
      }
      composerScrollCollapseTimeoutRef.current = window.setTimeout(
        finishScrollGesture,
        COMPOSER_SCROLL_GESTURE_RESET_MS,
      );

      const canScrollInGestureDirection =
        targetsTimeline &&
        (event.deltaY < 0
          ? scrollNode.scrollTop > 0
          : scrollNode.scrollTop <
            scrollNode.scrollHeight - scrollNode.clientHeight);
      const deltaPx =
        Math.abs(event.deltaY) *
        (event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? scrollNode.clientHeight
            : 1);
      const shouldCollapse = recordComposerScrollGestureEvent(
        composerScrollGestureRef.current,
        {
          now: window.performance.now(),
          deltaPx,
          collapseThresholdPx: COMPOSER_SCROLL_COLLAPSE_THRESHOLD_PX,
          collapseEligible:
            targetsTimeline && composerScrollCollapseEligibleRef.current,
          canScrollInGestureDirection,
          // agents: only scrolling back through the transcript folds the composer. Scrolling
          // toward the end never does: once the composer opened at the end, a trackpad's momentum
          // (or new text moving the end away) folded it again, and it flashed open and shut.
          scrollsTowardLogicalEnd: event.deltaY > 0,
        },
      );
      if (!shouldCollapse) {
        return;
      }

      setIsComposerScrollCollapsed(true);
    };

    document.addEventListener("wheel", handleTimelineWheel, {
      capture: true,
      passive: true,
    });
    return () => {
      document.removeEventListener("wheel", handleTimelineWheel, true);
      finishScrollGesture();
    };
  }, [
    canTrackComposerScrollGesture,
    getTimelineScrollableNode,
    isTimelineAtLogicalEnd,
    setIsComposerScrollCollapsed,
  ]);

  const restingHiddenBlockCount = composerControlsCollapsed
    ? restingControlsHiddenBlockCount
    : expandedControlsHiddenBlockCount;
  const iconOnlyBlockCount = composerControlsCollapsed
    ? restingControlsIconOnlyBlockCount
    : expandedControlsIconOnlyBlockCount;
  // agents: bb's model picker reads "Opus 5.5 Medium": the effort sits just after the model's
  // name in subtle text, with the one chevron at its end and no divider or glyph of its own.
  const restingProviderTraitsPicker =
    thinkingChoice === null ? null : (
      <ThinkingPicker
        {...thinkingChoice}
        isComposerOwned
        size={composerControlsCollapsed ? "xs" : "sm"}
        hidden={composerControlsHidden || restingHiddenBlockCount > 1}
        {...(composerControlsCollapsed
          ? {}
          : {
              triggerClassName:
                "-ms-1.5 ps-1.5 font-normal text-muted-foreground [&_[data-composer-control-icon]]:hidden",
            })}
      />
    );
  const restingBlockDefs = [
    // agents: which of the person's accounts with the model's provider the thread runs on,
    // where they have more than one.
    ...(activeThreadId !== null
      ? [
          {
            id: "model-account",
            content: (
              <ModelAccountPicker
                model={selectedModel}
                threadId={routeKind === "server" ? activeThreadId : null}
                draftThreadId={routeKind === "draft" ? activeThreadId : null}
                size={composerControlsCollapsed ? "xs" : "sm"}
              />
            ),
          },
        ]
      : []),
    ...(providerTraitsPicker
      ? [
          {
            id: "traits",
            content: (
              <>
                {composerControlsCollapsed ? (
                  <ComposerControlSeparator size="xs" />
                ) : null}
                {restingProviderTraitsPicker}
              </>
            ),
          },
        ]
      : []),
  ];
  const hiddenRestingBlockIds = restingBlockDefs
    .slice(restingBlockDefs.length - restingHiddenBlockCount)
    .map((def) => def.id);
  const composerControls = showProviderUnavailable ? (
    <ComposerControl
      type="button"
      disabled
      data-chat-provider-unavailable="true"
      className="shrink-0"
    >
      <CircleAlertIcon className="size-4" />
      No provider available
    </ComposerControl>
  ) : (
    <>
      {composerControlsCollapsed &&
      restingControlsHost !== null &&
      restingControlsHaveLeadingContext ? (
        <ComposerControlSeparator
          size="xs"
          className="@max-[400px]/composer-surface:hidden"
          data-resting-controls-separator="true"
        />
      ) : null}
      <ProviderModelPicker
        compact={false}
        isComposerOwned
        disabled={providerCatalogPending || isSendBusy || modelFixed}
        catalog={catalog}
        model={
          providerCatalogPending
            ? (activeThreadModel?.model ?? selectedModel)
            : selectedModel
        }
        openOnAllModels={modelPickerOpensOnAll}
        keybindings={keybindings}
        size={composerControlsCollapsed ? "xs" : "sm"}
        triggerClassName={
          composerControlsCollapsed
            ? cn(
                "min-w-13 shrink text-xs!",
                !showInlineRestingControls &&
                  "@max-[640px]/composer-surface:[&_[data-chat-provider-model-picker-label]]:w-0 @max-[640px]/composer-surface:[&_[data-chat-provider-model-picker-label]]:flex-none",
              )
            : cn(
                "min-w-13",
                providerTraitsPicker &&
                  restingHiddenBlockCount <= 1 &&
                  "[&_[data-composer-control-chevron]]:hidden",
              )
        }
        terminalOpen={terminalOpen}
        open={isComposerModelPickerOpen}
        onOpenChange={setIsComposerModelPickerOpen}
        onModelChange={(model) => onProviderModelSelect(model)}
      />

      <>
        {restingBlockDefs.map((def, index) => {
          const hidden =
            index >= restingBlockDefs.length - restingHiddenBlockCount;
          return (
            <Fragment key={def.id}>
              <div
                data-resting-block={def.id}
                data-composer-block-icon-only={
                  index >= restingBlockDefs.length - iconOnlyBlockCount
                    ? "true"
                    : "false"
                }
                aria-hidden={hidden || undefined}
                inert={hidden || undefined}
                className={cn(
                  "flex w-max min-w-max shrink-0 items-center gap-1",
                  hidden && "pointer-events-none invisible absolute",
                  index >= restingBlockDefs.length - iconOnlyBlockCount &&
                    "[&_[data-composer-control-label]]:pointer-events-none [&_[data-composer-control-label]]:invisible [&_[data-composer-control-label]]:absolute [&_[data-composer-control-label]]:w-max [&_[data-composer-control-label]]:max-w-none [&_[data-composer-control-compact-icon]]:[visibility:inherit] [&_[data-composer-control-compact-icon]]:relative",
                )}
              >
                {def.content}
              </div>
            </Fragment>
          );
        })}
        <div
          data-resting-controls-overflow
          aria-hidden={hiddenRestingBlockIds.length === 0 || undefined}
          inert={hiddenRestingBlockIds.length === 0 || undefined}
          className={cn(
            "min-w-0 shrink-0",
            hiddenRestingBlockIds.length === 0 &&
              "pointer-events-none invisible absolute",
          )}
        >
          <CompactComposerControlsMenu
            size={composerControlsCollapsed ? "xs" : "sm"}
            hidden={
              composerControlsHidden || hiddenRestingBlockIds.length === 0
            }
            traits={
              hiddenRestingBlockIds.includes("traits")
                ? (providerTraitsMenuGroups ?? undefined)
                : undefined
            }
          />
        </div>
      </>
    </>
  );
  const showTasksTab =
    !hasBannerItems &&
    !showComposerTopDrawer &&
    !isTasksDrawerOpen &&
    !isComposerCollapsedMobile &&
    activeTasksProgress !== null &&
    activeTaskSteps !== null &&
    activeTasksProgress.totalSteps > 0;
  const activityStackContent = hasBannerItems ? (
    shownSyncPhase ? (
      <ComposerActivityRow phase={shownSyncPhase} />
    ) : !hasBlockingComposerTopDrawer &&
      activeTasksProgress &&
      activeTaskSteps ? (
      <ComposerTasksContent
        expanded={isTasksDrawerOpen}
        onToggle={toggleTasksDrawerStable}
        progress={activeTasksProgress}
        steps={activeTaskSteps}
      />
    ) : null
  ) : null;
  const activityStackItem: ComposerBannerStackContent | null =
    activityStackContent
      ? {
          id: "composer-activity",
          variant: "default",
          priority: "activity",
          content: activityStackContent,
        }
      : null;
  const bannerStackItems = activityStackItem
    ? [activityStackItem, ...props.bannerItems]
    : props.bannerItems;
  const [tasksDrawerThreadId, setTasksDrawerThreadId] =
    useState(activeThreadId);
  if (
    isTasksDrawerOpen &&
    (activeTasksProgress === null ||
      activeTaskSteps === null ||
      hasBlockingComposerTopDrawer ||
      tasksDrawerThreadId !== activeThreadId)
  ) {
    setIsTasksDrawerOpen(false);
  }
  if (tasksDrawerThreadId !== activeThreadId)
    setTasksDrawerThreadId(activeThreadId);

  const [stashMenuClosesOn, setStashMenuClosesOn] = useState({
    prompt,
    composerMenuOpen,
  });
  if (
    stashMenuClosesOn.prompt !== prompt ||
    stashMenuClosesOn.composerMenuOpen !== composerMenuOpen
  ) {
    setStashMenuClosesOn({ prompt, composerMenuOpen });
    if (stashMenuClosesOn.prompt !== prompt || composerMenuOpen)
      setIsStashMenuOpen(false);
  }

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: getTerminalFocusOwner() !== null,
          terminalOpen,
          modelPickerOpen: isComposerModelPickerOpen,
        },
      });
      if (command !== "composer.stash") return;
      // Always claim the shortcut so the browser save dialog never opens,
      // even when the composer is in a state that can't stash.
      event.preventDefault();
      event.stopPropagation();
      if (isCommandPaletteOpen()) {
        return;
      }
      if (pendingUserInputs.length > 0 && !isComposerApprovalState) {
        setIsStashMenuOpen((open) => !open);
        return;
      }
      if (
        isComposerApprovalState ||
        projectSelectionRequired ||
        activePendingProgress !== null
      ) {
        return;
      }
      void stashCurrentPromptStable();
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [
    activePendingProgress,
    isComposerApprovalState,
    isComposerModelPickerOpen,
    keybindings,
    pendingUserInputs.length,
    projectSelectionRequired,
    stashCurrentPromptStable,
    terminalOpen,
  ]);

  const addComposerAttachments = async (
    files: File[],
    options?: {
      readonly source?: ChatFileAttachment["source"];
      readonly selection?: { start: number; end: number };
      readonly skipImageInlineChip?: boolean;
    },
  ): Promise<boolean> => {
    if (!activeThreadId || files.length === 0) return false;
    if (!uploadsServed) {
      // agents: a picture or file dropped or pasted here is not taken, and the person is told.
      toastManager.add({
        type: "info",
        title: "Attaching files is not available here yet.",
      });
      return false;
    }
    if (pendingUserInputs.length > 0) {
      toastManager.add({
        type: "error",
        title: "This question cannot accept attachments.",
      });
      return false;
    }
    // Captured before the awaits below: the user may switch threads while a
    // large image is being compressed, and the attachments and errors belong
    // to the thread the paste happened in.
    const threadId = activeThreadId;
    const imageAttachmentsGetChips =
      !options?.skipImageInlineChip &&
      (options?.selection !== undefined ||
        isConnecting ||
        isComposerApprovalState ||
        pendingUserInputs.length > 0 ||
        projectSelectionRequired ||
        stripInlineContextReferences(promptRef.current).trim().length > 0);

    // Validation happens synchronously so concurrent pastes see each other:
    // accepted files reserve their attachment slots (via the pending counter)
    // before the first await, keeping the total under the limit.
    const pendingCount =
      pendingImageCompressionsRef.current.get(attachmentTargetKey) ?? 0;
    let reservedCount = countReservedAttachments();
    // A pick that matches a needs-reattach marker replaces it in the draft, so
    // it must not consume a slot; a draft full of markers would otherwise hit
    // the capacity error before the replacement path could run.
    const reattachMarkers = composerFilesRef.current.filter(
      composerFileNeedsReattach,
    );
    const replacedReattachMarkerIds = new Set<string>();
    const acceptedImages: File[] = [];
    const acceptedFiles: ComposerFileAttachment[] = [];
    let error: string | null = null;
    for (const file of files) {
      const attachmentKind = classifyComposerAttachmentFile(file);
      const fileMimeType =
        attachmentKind === "file"
          ? (videoMimeType({ name: file.name, mimeType: file.type }) ??
            (file.type || "application/octet-stream"))
          : file.type;
      const matchingReattachMarker =
        attachmentKind === "file"
          ? reattachMarkers.find(
              (marker) =>
                !replacedReattachMarkerIds.has(marker.id) &&
                composerFileMatchesReattachMarker(marker, {
                  name: file.name || "file",
                  mimeType: fileMimeType,
                  sizeBytes: file.size,
                }),
            )
          : undefined;
      if (matchingReattachMarker) {
        replacedReattachMarkerIds.add(matchingReattachMarker.id);
      }
      if (
        !matchingReattachMarker &&
        reservedCount >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS
      ) {
        error = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`;
        continue;
      }
      if (attachmentKind === "unsupported-image") {
        error = `'${file.name}' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.`;
        continue;
      }
      if (attachmentKind === "image") {
        acceptedImages.push(normalizeComposerImageFileMimeType(file));
      } else {
        if (fileStagingLimit === null) {
          error = "This server does not support file attachments.";
          continue;
        }
        if (file.size <= 0) {
          error = `'${file.name}' is empty or could not be read.`;
          continue;
        }
        if (file.size > fileStagingLimit) {
          error = fileAttachmentTooLargeMessage(file.name, fileStagingLimit);
          continue;
        }
        const attachmentFile =
          file.type === fileMimeType
            ? file
            : new File([file], file.name, {
                type: fileMimeType,
                lastModified: file.lastModified,
              });
        acceptedFiles.push({
          type: "file",
          id: randomUUID(),
          name: attachmentFile.name || "file",
          mimeType: fileMimeType,
          sizeBytes: attachmentFile.size,
          file: attachmentFile,
          ...(options?.source ? { source: options.source } : {}),
        });
      }
      if (!matchingReattachMarker) {
        reservedCount += 1;
      }
    }
    setThreadError(threadId, error);
    let insertedAny = false;
    if (acceptedFiles.length > 0) {
      const storedIds = new Set(addComposerFilesToDraft(acceptedFiles));
      const storedFiles = acceptedFiles.filter((file) =>
        storedIds.has(file.id),
      );
      if (storedFiles.length > 0) {
        insertedAny = insertAttachmentReferences(
          storedFiles.map(fileContextReference),
          options?.selection,
        );
      }
      if (options?.source?._tag === "pasted-text" && storedFiles.length > 0) {
        const attached = storedFiles[0]!;
        toastManager.add({
          type: "info",
          ...largePasteAttachedToast({
            name: attached.name,
            size: formatAttachmentSize(attached.sizeBytes),
            macPlatform: isMacPlatform(navigator.platform),
          }),
          data: { hideCopyButton: true },
        });
      }
    }
    if (acceptedImages.length === 0) return insertedAny;

    pendingImageCompressionsRef.current.set(
      attachmentTargetKey,
      pendingCount + acceptedImages.length,
    );
    if (questionAttachmentTarget)
      changeQuestionAttachmentPreparation(
        questionAttachmentTarget,
        acceptedImages.length,
      );
    const compressAndStoreImages = async (): Promise<boolean> => {
      const nextImages: ComposerImageAttachment[] = [];
      let compressionError: string | null = null;
      for (const file of acceptedImages) {
        // agents: made ready as a place's composer makes a picture ready too.
        const prepared = await composerImageFromFile(file);
        if (!prepared.ok) {
          compressionError = prepared.error;
          continue;
        }
        nextImages.push(prepared.image);
      }
      if (
        questionAttachmentTarget &&
        !useQuestionAttachmentPreparation.getState().counts[
          questionAttachmentTarget
        ]
      ) {
        for (const image of nextImages) URL.revokeObjectURL(image.previewUrl);
        return false;
      }
      const storedImageIds = new Set(
        nextImages.length === 1 && nextImages[0]
          ? addComposerImage(nextImages[0])
          : nextImages.length > 1
            ? addComposerImagesToDraft(nextImages)
            : [],
      );
      const storedImages = nextImages.filter((image) =>
        storedImageIds.has(image.id),
      );
      if (storedImages.length > 0 && imageAttachmentsGetChips) {
        insertedAny =
          insertAttachmentReferences(storedImages.map(imageContextReference)) ||
          insertedAny;
      }
      // Only failures are reported here. Success must not pass `null`: by
      // now other work (a failed send, an overlapping paste) may have set a
      // thread error this call knows nothing about, and clearing it would
      // swallow that message.
      if (compressionError !== null) {
        setThreadError(threadId, compressionError);
      }
      return insertedAny;
    };
    return await compressAndStoreImages().finally(() => {
      if (questionAttachmentTarget)
        changeQuestionAttachmentPreparation(
          questionAttachmentTarget,
          -acceptedImages.length,
        );
      const remaining =
        (pendingImageCompressionsRef.current.get(attachmentTargetKey) ?? 0) -
        acceptedImages.length;
      if (remaining > 0) {
        pendingImageCompressionsRef.current.set(attachmentTargetKey, remaining);
      } else {
        pendingImageCompressionsRef.current.delete(attachmentTargetKey);
      }
    });
  };

  const insertAttachmentReferences = (
    references: ReadonlyArray<ComposerContextReference>,
    selection?: { start: number; end: number },
  ): boolean => {
    if (references.length === 0) return false;
    // Question answers carry attachments beside the answer, never as chips. Falling back to
    // the thread prompt here would hide the file behind a reference the question never shows.
    if (questionAttachmentTarget) return false;
    return insertAttachmentReferencesForDraft({
      target: composerDraftTarget,
      liveAttachmentTargetKey: attachmentTargetKeyRef.current,
      references,
      insertReferences: () => {
        if (selection) {
          const edit = inlineContextReferenceReplacement(
            promptRef.current,
            selection,
            references,
          );
          return applyPromptReplacement(edit.start, edit.end, edit.text);
        }
        const text = references.map(formatInlineContextReference).join(" ");
        const inserted = insertComposerText(`${text} `, "cursor", {
          ensureLeadingBoundary: true,
        });
        if (!inserted) {
          setPrompt(
            ensureInlineContextReferences(promptRef.current, references),
          );
        }
        return true;
      },
    });
  };

  const removeComposerImage = (imageId: string) => {
    const image = composerImagesRef.current.find(
      (candidate) => candidate.id === imageId,
    );
    const referenced = collectInlineContextIds(promptRef.current).includes(
      image ? imageContextReference(image).contextId : "",
    );
    if (!referenced) {
      removeComposerImageFromDraft(imageId);
      return;
    }
    const confirmation = requestConfirmDialog(
      `Remove ${image?.name ?? "this image"} from the message?\nIt is referenced in your text; removing it also removes every reference.`,
      { variant: "destructive" },
    );
    if (!confirmation) {
      removeComposerImageFromDraft(imageId);
      return;
    }
    void confirmation.then((confirmed) => {
      if (confirmed) removeComposerImageFromDraft(imageId);
    });
  };

  const foldPastedText = (
    plainText: string,
    bypassAutoAttachment: boolean,
    selectionOverride?: { start: number; end: number },
  ): boolean => {
    const questionCanAttach = pendingUserInputs.length === 0;
    const hasAttachmentSlot =
      countReservedAttachments() < PROVIDER_SEND_TURN_MAX_ATTACHMENTS;
    const selection =
      selectionOverride ?? composerEditorRef.current?.readSelectionRange();
    const wouldExceedInputLimit = wouldTextPasteExceedLimit({
      valueLength: promptRef.current.length,
      selection: selection ?? { start: 0, end: 0 },
      textLength: plainText.length,
      maxLength: PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
    });
    const shouldFold =
      pastedTextDisposition({
        text: plainText,
        bypassAutoAttachment,
        wouldExceedInputLimit,
        canAttach: true,
      }) === "attachment";
    if (!shouldFold) {
      return false;
    }

    const canStageAttachment =
      Boolean(activeThreadId) && questionCanAttach && hasAttachmentSlot;
    if (!canStageAttachment || fileStagingLimit === null) {
      if (!wouldExceedInputLimit) {
        return false;
      }
      toastManager.add({
        type: "error",
        title: "Pasted text is too large for this message",
        description: "Remove some text or an attachment, then paste again.",
        data: { hideCopyButton: true },
      });
      return true;
    }

    if (pastedTextFileNamesRef.current.targetKey !== attachmentTargetKey) {
      pastedTextFileNamesRef.current = {
        targetKey: attachmentTargetKey,
        names: new Set(),
      };
    }
    const reservedNames = pastedTextFileNamesRef.current.names;
    for (const file of composerFilesRef.current) reservedNames.add(file.name);
    const foldedFileName = nextPastedTextFileName([...reservedNames]);
    reservedNames.add(foldedFileName);
    const foldedFile = new File([plainText], foldedFileName, {
      type: "text/plain;charset=utf-8",
    });
    if (foldedFile.size > fileStagingLimit) {
      reservedNames.delete(foldedFileName);
      if (!wouldExceedInputLimit) return false;
      toastManager.add({
        type: "error",
        title: "Pasted text is too large to attach",
        description:
          "Reduce the clipboard contents or save a smaller excerpt as a file.",
        data: { hideCopyButton: true },
      });
      return true;
    }

    void addComposerAttachments([foldedFile], {
      source: { _tag: "pasted-text" },
      ...(selection ? { selection } : {}),
    });
    return true;
  };

  const onComposerCommandKeyStable = useStableCallback(onComposerCommandKey);
  const isPathQueryActiveStable = useStableCallback(
    () => resolveActiveComposerTrigger().trigger?.kind === "path",
  );

  const insertComposerText = (
    text: string,
    position: "cursor" | "end",
    options?: {
      ensureLeadingBoundary?: boolean;
      citationCommentAnchor?: AssistantCitationSourceAnchor;
      clipboardData?: DataTransfer;
    },
  ): boolean => {
    if (
      text.length === 0 ||
      isConnecting ||
      isComposerApprovalState ||
      activePendingIsResponding ||
      (pendingUserInputs.length > 0 &&
        !activePendingProgress?.activeQuestion) ||
      projectSelectionRequired ||
      (options?.citationCommentAnchor && !composerEditorRef.current)
    ) {
      return false;
    }
    if (options?.clipboardData) {
      text = importPastedComposerText(
        options.clipboardData,
        importContextFragment,
      );
    }
    const prompt = promptRef.current;
    const cursor =
      position === "cursor"
        ? readComposerSnapshot().expandedCursor
        : prompt.length;
    const needsLeadingSpace =
      (options?.ensureLeadingBoundary ?? false) &&
      cursor > 0 &&
      !/\s/.test(prompt[cursor - 1] ?? "");
    const rangeEnd = extendReplacementRangeForTrailingSpace(
      prompt,
      cursor,
      text,
    );
    return applyPromptReplacement(
      cursor,
      rangeEnd,
      needsLeadingSpace ? ` ${text}` : text,
      options?.citationCommentAnchor
        ? {
            citationComment: {
              start: cursor + (needsLeadingSpace ? 1 : 0),
              sourceAnchor: options.citationCommentAnchor,
              insertedSpaces: {
                before: needsLeadingSpace,
                after: rangeEnd === cursor,
              },
            },
            focusEditorAfterReplace: false,
          }
        : undefined,
    );
  };
  const insertComposerTextStable = useStableCallback(insertComposerText);

  const insertComposerTextAtEnd: ChatComposerHandle["insertTextAtEnd"] = (
    text,
    options,
  ) => {
    const inserted = insertComposerText(text, "end", options);
    if (inserted && isComposerCollapsedMobile) {
      // The expanded editor is hidden at phone widths, so its scheduled
      // focus cannot expand the composer by itself. Reveal it before the
      // focus frame runs to preserve type-to-focus and external inserts.
      expandMobileComposer();
    }
    return inserted;
  };
  const insertComposerTextAtEndStable = useStableCallback(
    insertComposerTextAtEnd,
  );

  const addComposerFolders = (folders: File[]) => {
    const target = folderDropTarget({
      localEnvironmentDisabled: isLocalEnvironmentDisabled(),
      serverKnown,
    });
    if (target === "remote") {
      toastManager.add({
        type: "error",
        title:
          "Folders can only be referenced in the local desktop environment",
      });
      return;
    }
    for (const folder of folders) {
      const path = resolveDroppedFolderPath(folder, undefined);
      if (path === null) {
        toastManager.add({
          type: "error",
          title: `Couldn't get the path of "${folder.name}"`,
          description: "Type the folder path with @ instead.",
        });
        continue;
      }
      const inserted = insertComposerTextAtEndStable(
        `${serializeComposerFileLink(path)} `,
        {
          ensureLeadingBoundary: true,
        },
      );
      if (!inserted) {
        toastManager.add({
          type: "error",
          title: "Unable to add folder",
          description: "The composer is busy; try again once it is ready.",
        });
        break;
      }
    }
    focusComposer();
  };
  const addComposerFoldersStable = useStableCallback(addComposerFolders);

  const onComposerPaste = (event: React.ClipboardEvent<HTMLElement>) => {
    const { files, folders } = splitTransferredFiles(event.clipboardData);
    const plainText = event.clipboardData.getData("text/plain");
    const bypassAutoAttachment = consumePasteAsTextShortcut(
      pasteAsTextShortcutUntilRef,
    );
    if (
      folders.length > 0 ||
      (activeThreadId &&
        files.length > 0 &&
        shouldHandleComposerAttachmentPaste({ files, plainText }))
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (folders.length > 0) addComposerFoldersStable(folders);
      if (files.length > 0) {
        void addComposerAttachments(files, {
          skipImageInlineChip: bypassAutoAttachment,
        });
      }
      return;
    }

    if (
      (readPastedComposerContext(event.clipboardData)?.records.length ?? 0) > 0
    )
      return;
    if (!foldPastedText(plainText, bypassAutoAttachment)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  };
  // The editor is memoized; fresh closures here re-render it on every parent
  // render, which during a stream is every delta.
  const onComposerPasteStable = useStableCallback(onComposerPaste);
  const insertContextReferencesAtCaret = (
    references: ReadonlyArray<ComposerContextReference>,
  ): boolean =>
    insertComposerText(
      `${references.map(formatInlineContextReference).join(" ")} `,
      "cursor",
      {
        ensureLeadingBoundary: true,
      },
    );
  const insertContextReferencesAtCaretStable = useStableCallback(
    insertContextReferencesAtCaret,
  );
  const setContextInsertionHandler = useComposerDraftStore(
    (store) => store.setContextInsertionHandler,
  );
  useEffect(() => {
    return setContextInsertionHandler(
      composerDraftTarget,
      insertContextReferencesAtCaretStable,
    );
  }, [
    composerDraftTarget,
    insertContextReferencesAtCaretStable,
    setContextInsertionHandler,
  ]);

  // File-tree drags land as mentions, pull request rows as their context chip. Handled in the capture phase so the
  // editor never sees the drop; the load-bearing rules (native stop, "move"
  // effect, no eager focus) live in makeComposerMentionDragHandlers.
  const composerMentionDragHandlers = makeComposerMentionDragHandlers({
    insertMentionAtEnd: (text) =>
      insertComposerTextAtEndStable(text, { ensureLeadingBoundary: true }),
    insertPullRequestAtEnd: (pullRequest) => {
      const comment = buildPullRequestReferenceContext(pullRequest);
      const inserted = insertComposerTextAtEndStable(
        `${formatInlineContextReference(reviewCommentContextReference(comment))} `,
        { ensureLeadingBoundary: true },
      );
      if (inserted) {
        addComposerDraftReviewComment(composerDraftTarget, comment, {
          appendReference: false,
        });
      }
      return inserted;
    },
    setDragActive: setIsDragOverComposer,
    onInsertRejected: () => {
      toastManager.add({
        type: "error",
        title: "Unable to add to chat",
        description: "The composer is busy; try again once it is ready.",
      });
    },
  });

  useThreadContextDrop(
    composerFormRef,
    attachmentTargetKey,
    (refs, isActive) => {
      const records = refs.flatMap((ref) => {
        const shell = readThreadShell(ref);
        return shell ? [threadContextRecord(ref, shell.title)] : [];
      });
      if (records.length === 0) return;
      if (questionAttachmentTarget !== null) {
        const canAnswer =
          canOperateThread &&
          !isConnecting &&
          !isComposerApprovalState &&
          !activePendingIsResponding &&
          activePendingProgress?.activeQuestion?.allowCustomAnswer !== false;
        const text = `${records
          .map((record) =>
            formatInlineContextReference(threadContextReference(record)),
          )
          .join(" ")} `;
        const snapshot = readComposerSnapshotStable();
        const cursor = snapshot.expandedCursor;
        const leadingSpace =
          cursor > 0 && !/\s/.test(snapshot.value[cursor - 1] ?? "");
        const inserted =
          canAnswer &&
          applyPromptReplacementStable(
            cursor,
            extendReplacementRangeForTrailingSpace(
              snapshot.value,
              cursor,
              text,
            ),
            leadingSpace ? ` ${text}` : text,
          );
        if (!inserted) {
          toastManager.add({
            type: "error",
            title: "Unable to add thread",
            description: "The composer is busy; try again once it is ready.",
          });
          return;
        }
        addComposerDraftThreadContexts(questionAttachmentTarget, records, {
          appendReference: false,
        });
        if (isComposerCollapsedMobile) expandMobileComposerStable();
      } else {
        addComposerDraftThreadContexts(composerDraftTarget, records);
      }
    },
  );

  const onComposerMentionDragLeaveCapture = (
    event: React.DragEvent<HTMLFormElement>,
  ) => {
    if (!dataTransferHasComposerMention(event.dataTransfer.types)) return;
    event.stopPropagation();
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget))
      return;
    setIsDragOverComposer(false);
  };

  // A cancelled drag (Escape) can end without a dragleave on the hovered
  // target, which would leave the drop highlight stuck. dragend always fires
  // on the in-page drag source and bubbles to window, so it is the reset of
  // last resort while the highlight is up.
  useEffect(() => {
    if (!isDragOverComposer) return;
    const onWindowDragEnd = () => {
      setIsDragOverComposer(false);
    };
    window.addEventListener("dragend", onWindowDragEnd);
    return () => window.removeEventListener("dragend", onWindowDragEnd);
  }, [isDragOverComposer]);
  const handleInterruptPrimaryAction = () => {
    void onInterrupt();
  };
  const handleInterruptPrimaryActionStable = useStableCallback(
    handleInterruptPrimaryAction,
  );
  const scheduleComposerCollapseCheck = () => {
    if (!isMobileViewport || mobileComposerExpandInFlightRef.current) {
      return;
    }
    if (composerBlurFrameRef.current !== null) {
      window.cancelAnimationFrame(composerBlurFrameRef.current);
    }
    composerBlurFrameRef.current = window.requestAnimationFrame(() => {
      composerBlurFrameRef.current = null;
      if (mobileComposerExpandInFlightRef.current) {
        return;
      }
      const composerSurface = composerSurfaceRef.current;
      const composerForm = composerFormRef.current;
      const activeElement = document.activeElement;
      if (isInsideRestingComposerControlScope(activeElement)) {
        return;
      }
      if (
        activeElement instanceof Node &&
        ((composerSurface && composerSurface.contains(activeElement)) ||
          (composerForm && composerForm.contains(activeElement)))
      ) {
        return;
      }
      setIsComposerFocused(false);
    });
  };
  const scheduleComposerCollapseCheckStable = useStableCallback(
    scheduleComposerCollapseCheck,
  );

  // Answering or dismissing a question unmounts the control that held focus,
  // and React fires no blur for a removed element.
  const activePendingUserInputRequestId =
    activePendingUserInput?.requestId ?? null;
  useEffect(() => {
    if (activePendingUserInputRequestId !== null) return;
    scheduleComposerCollapseCheckStable();
  }, [activePendingUserInputRequestId, scheduleComposerCollapseCheckStable]);

  useEffect(() => {
    return () => {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
      }
      if (mobileComposerExpandFrameRef.current !== null) {
        window.cancelAnimationFrame(mobileComposerExpandFrameRef.current);
      }
      if (mobileComposerExpandReleaseFrameRef.current !== null) {
        window.cancelAnimationFrame(
          mobileComposerExpandReleaseFrameRef.current,
        );
      }
    };
  }, []);

  const openModelPicker = () => {
    if (composerControlsHidden) {
      if (composerBlurFrameRef.current !== null) {
        window.cancelAnimationFrame(composerBlurFrameRef.current);
        composerBlurFrameRef.current = null;
      }
      setIsComposerScrollCollapsed(false);
      setIsComposerFocused(true);
    }
    setIsComposerModelPickerOpen(true);
  };
  const openModelPickerStable = useStableCallback(openModelPicker);

  useImperativeHandle(
    composerRef,
    () => ({
      focusAtEnd: () => {
        composerEditorRef.current?.focusAtEnd();
      },
      focusAt: (cursor: number) => {
        composerEditorRef.current?.focusAt(cursor);
      },
      restoreAfterTimelineReachedEnd,
      collapseForTimelineScrollKey: (key) => {
        const scrollNode = getTimelineScrollableNode();
        if (
          composerScrollCollapseEligibleRef.current &&
          scrollNode &&
          shouldCollapseComposerForScrollKey({
            key,
            scrollTop: scrollNode.scrollTop,
            scrollHeight: scrollNode.scrollHeight,
            clientHeight: scrollNode.clientHeight,
            isAtLogicalEnd: isTimelineAtLogicalEnd(),
          })
        ) {
          setIsComposerScrollCollapsed(true);
        }
      },
      addDroppedFiles: (files: File[]) => {
        void addComposerAttachments(files).then((inserted) => {
          if (!inserted) focusComposer();
        });
      },
      addDroppedFolders: addComposerFoldersStable,
      hasPendingAttachments: () =>
        (pendingImageCompressionsRef.current.get(attachmentTargetKey) ?? 0) >
          0 || pendingDraftWork.has(attachmentTargetKey),
      insertTextAtEnd: insertComposerTextAtEndStable,
      pasteTextAtEnd: (text: string, options) => {
        const shortcutArmed = consumePasteAsTextShortcut(
          pasteAsTextShortcutUntilRef,
        );
        const bypassAutoAttachment =
          options?.bypassAutoAttachment === true || shortcutArmed;
        const promptLength = promptRef.current.length;
        if (
          !foldPastedText(text, bypassAutoAttachment, {
            start: promptLength,
            end: promptLength,
          })
        ) {
          return false;
        }
        focusComposer();
        return true;
      },
      citeAssistantText: (citation, sourceAnchor) =>
        insertComposerTextStable(
          formatAssistantCitationForComposer(citation, citation.comment),
          "cursor",
          { ensureLeadingBoundary: true, citationCommentAnchor: sourceAnchor },
        ),
      openModelPicker: openModelPickerStable,
      stepReasoningEffort: (direction) => {
        if (
          noProviderAvailable ||
          isComposerApprovalState ||
          pendingUserInputs.length > 0 ||
          // A queued-message edit draft is discarded when the edit ends.
          isEditingQueuedMessage
        ) {
          return;
        }
        const next = nextThinking(
          composerModel.levels,
          composerModel.thinking,
          defaultThinkingOf(catalog, selectedModel),
          direction,
        );
        if (next === null) return;
        useComposerDraftStore
          .getState()
          .setThinking(composerDraftTarget, next, {
            model: selectedModel,
            persistSticky: true,
          });
      },
      toggleModelPicker: () => {
        if (isComposerModelPickerOpen) {
          setIsComposerModelPickerOpen(false);
        } else {
          openModelPickerStable();
        }
      },
      openControl: (command) => {
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
          composerBlurFrameRef.current = null;
        }
        flushSync(() => {
          setIsComposerScrollCollapsed(false);
          setIsComposerFocused(true);
        });
        const shell = composerFormRef.current?.closest(
          '[data-slot="composer-shell"]',
        );
        const trigger = Array.from(
          shell?.querySelectorAll<HTMLButtonElement>(
            // A control is the marked button, or the button inside a marked wrapper (the
            // access selector's trigger).
            `button[data-composer-shortcut~="${command}"]:not(:disabled), [data-composer-shortcut~="${command}"] button[role="combobox"]:not(:disabled)`,
          ) ?? [],
        ).find(
          (element) =>
            !element.closest("[inert]") &&
            element.checkVisibility({ visibilityProperty: true }),
        );
        if (!trigger) return;
        trigger.focus({ preventScroll: true });
        trigger.click();
      },
      isModelPickerOpen: () => isComposerModelPickerOpen,
      isCaretAtStart: () => {
        const range = composerEditorRef.current?.readSelectionRange();
        return range !== undefined && range.start === 0 && range.end === 0;
      },
      readSnapshot: () => {
        return readComposerSnapshotStable();
      },
      resetCursorState: (options?: {
        cursor?: number;
        prompt?: string;
        detectTrigger?: boolean;
      }) => {
        const promptForState = options?.prompt ?? promptRef.current;
        const cursor = clampCollapsedComposerCursor(
          promptForState,
          options?.cursor ?? 0,
        );
        setComposerHighlightedItemId(null);
        setComposerCursor(cursor);
        resetComposerTrigger(
          options?.detectTrigger
            ? detectComposerTrigger(
                promptForState,
                expandCollapsedComposerCursor(promptForState, cursor),
              )
            : null,
        );
      },
      addTerminalContext: (selection: TerminalContextSelection) => {
        if (!activeThread || isChoiceOnlyPendingQuestion) return;
        const snapshot = readComposerSnapshotStable();
        const context = {
          id: randomUUID(),
          threadId: activeThread.id,
          createdAt: new Date().toISOString(),
          ...selection,
        };
        const insertion = insertInlineContextReference(
          snapshot.value,
          snapshot.expandedCursor,
          terminalContextReference(context),
        );
        const nextCollapsedCursor = collapseExpandedComposerCursor(
          insertion.prompt,
          insertion.cursor,
        );
        const inserted = insertComposerDraftTerminalContext(
          composerDraftTarget,
          insertion.prompt,
          context,
          composerTerminalContexts.length,
        );
        if (!inserted) return;
        promptRef.current = insertion.prompt;
        setComposerCursor(nextCollapsedCursor);
        setComposerTrigger(
          detectComposerTrigger(insertion.prompt, insertion.cursor),
        );
        window.requestAnimationFrame(() => {
          composerEditorRef.current?.focusAt(nextCollapsedCursor);
        });
      },
      getSendContext: () => ({
        answeringPendingUserInput: activePendingProgress !== null,
        prompt: promptRef.current,
        images: composerImagesRef.current,
        files: composerFilesRef.current,
        terminalContexts: composerTerminalContextsRef.current,
        reviewComments: composerReviewComments,
        threadContexts: composerThreadContexts,
        model: composerModel.choice,
        modelsOffered: !noProviderAvailable,
      }),
      validateProviderInput: (providerInput: string) => {
        const validationMessage = getComposerSubmissionValidationMessage({
          prompt: promptRef.current,
          providerInput,
          submissionTarget: "provider-turn",
        });
        providerInputRejectedRef.current = validationMessage !== null;
        setProviderInputSubmissionError(validationMessage);
        return validationMessage === null;
      },
    }),
    [
      activeThread,
      addComposerAttachments,
      addComposerFoldersStable,
      foldPastedText,
      composerDraftTarget,
      composerModel,
      catalog,
      isEditingQueuedMessage,
      composerCursor,
      activePendingProgress,
      composerTerminalContexts,
      insertComposerDraftTerminalContext,
      insertComposerTextStable,
      insertComposerTextAtEndStable,
      promptRef,
      composerImagesRef,
      composerFilesRef,
      composerTerminalContextsRef,
      composerReviewComments,
      focusComposer,
      serverKnown,
      isConnecting,
      isComposerApprovalState,
      isChoiceOnlyPendingQuestion,
      pendingUserInputs.length,
      projectSelectionRequired,
      applyPromptReplacementStable,
      isComposerModelPickerOpen,
      openModelPickerStable,
      readComposerSnapshotStable,
      resetComposerTrigger,
      setComposerTrigger,
      selectedModel,
      routeKind,
      noProviderAvailable,
      null,
      restoreAfterTimelineReachedEnd,
      getTimelineScrollableNode,
      isTimelineAtLogicalEnd,
      setIsComposerScrollCollapsed,
    ],
  );

  return (
    <form
      ref={composerFormRef}
      onSubmit={submitComposerStable}
      onPointerDownCapture={(event) => {
        const target = event.target;
        if (isInsideRestingComposerControlScope(target)) return;
        if (isInsideCollapsedComposerControls(target)) return;
        if (!(target instanceof Element)) return;
        const isInteractive = Boolean(
          target.closest(
            'button, a, input, select, [role="button"], [role="menuitem"]',
          ),
        );
        if (isInteractive) return;

        setIsComposerScrollCollapsed(false);
        if (
          isComposerResting &&
          !target.closest('[data-testid="composer-editor"]')
        ) {
          event.preventDefault();
          setIsComposerFocused(true);
          scheduleComposerFocus();
        }
      }}
      onFocusCapture={(event) => {
        const activeElement = event.target;
        if (
          activeElement instanceof Element &&
          activeElement.closest('[data-testid="composer-editor"]')
        ) {
          onTypingGuardFocus();
        }
        if (
          composerControlsCollapsed &&
          isInsideRestingComposerControlScope(activeElement)
        ) {
          return;
        }
        if (isInsideCollapsedComposerControls(activeElement)) {
          return;
        }
        if (!windowRefocusInFlightRef.current) {
          setIsComposerScrollCollapsed(false);
        }
        if (composerBlurFrameRef.current !== null) {
          window.cancelAnimationFrame(composerBlurFrameRef.current);
          composerBlurFrameRef.current = null;
        }
        setIsComposerFocused(true);
      }}
      onBlurCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-testid="composer-editor"]')
        ) {
          onTypingGuardBlur();
        }
        scheduleComposerCollapseCheck();
      }}
      onDragEnterCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDragEnter(event);
      }}
      onDragOverCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDragOver(event);
      }}
      onDragLeaveCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        onComposerMentionDragLeaveCapture(event);
      }}
      onDropCapture={(event) => {
        if (isInsideRestingComposerControlScope(event.target)) return;
        composerMentionDragHandlers.onDrop(event);
      }}
      className="mx-auto w-full min-w-0 max-w-(--chat-content-max-width)"
      data-chat-composer-form="true"
      {...threadContextDropTargetProps()}
    >
      {composerControlsCollapsed && restingControlsHost
        ? createPortal(
            <div
              ref={attachRestingComposerControls}
              data-chat-composer-resting-controls="true"
              aria-hidden={restingControlsVisible ? undefined : true}
              inert={restingControlsVisible ? undefined : true}
              className={cn(
                "relative flex w-max min-w-0 max-w-full items-center gap-1 font-normal text-muted-foreground [&_button]:text-xs!",
                !restingControlsVisible && "invisible",
              )}
            >
              {composerControls}
            </div>,
            restingControlsHost,
          )
        : null}
      <ComposerBanner.Dock>
        <ComposerBanner.Column>
          <ComposerBannerStack
            key={activeThreadId}
            className="relative z-0"
            items={bannerStackItems}
            attachedAbove={props.queuedRunsControl}
          />
          {!activityStackItem && (shownSyncPhase || inlineTasksBadge) ? (
            <ComposerBanner.Attachment>
              <ComposerBanner.Root data-chat-composer-activity-strip="true">
                {shownSyncPhase ? (
                  <ComposerActivityRow phase={shownSyncPhase} />
                ) : (
                  inlineTasksBadge
                )}
              </ComposerBanner.Root>
            </ComposerBanner.Attachment>
          ) : null}
          {showComposerTopDrawer &&
          (!isTasksDrawerOpen || hasBlockingComposerTopDrawer) ? (
            <ComposerBanner.Attachment>
              <ComposerBanner.Root
                data-chat-composer-top-drawer="true"
                variant={activePendingApproval ? "warning" : "info"}
                density={activePendingApproval ? "spacious" : "default"}
              >
                {activePendingApproval ? (
                  <ComposerBanner.Row
                    layout="approval"
                    data-chat-composer-collapsed-controls="true"
                  >
                    <ComposerBanner.Icon>
                      <ShieldIcon />
                    </ComposerBanner.Icon>
                    <ComposerBanner.Content>
                      <ComposerPendingApprovalPanel
                        approval={activePendingApproval}
                        pendingCount={pendingApprovals.length}
                      />
                    </ComposerBanner.Content>
                    <ComposerBanner.Actions>
                      <ComposerPendingApprovalActions
                        requestId={activePendingApproval.requestId}
                        disabled={!canOperateThread}
                        isResponding={respondingRequestIds.includes(
                          activePendingApproval.requestId,
                        )}
                        options={activePendingApproval.options}
                        link={activePendingApproval.link}
                        onRespondToApproval={onRespondToApproval}
                      />
                    </ComposerBanner.Actions>
                  </ComposerBanner.Row>
                ) : pendingUserInputs.length > 0 ? (
                  <ComposerPendingUserInputPanel
                    pendingUserInputs={pendingUserInputs}
                    cwd={gitCwd ?? undefined}
                    threadRef={routeThreadRef}
                    disabled={!canOperateThread}
                    respondingRequestIds={
                      activePendingIsResponding && activePendingUserInput
                        ? [
                            ...respondingRequestIds,
                            activePendingUserInput.requestId,
                          ]
                        : respondingRequestIds
                    }
                    answers={activePendingDraftAnswers}
                    questionIndex={activePendingQuestionIndex}
                    onToggleOption={onSelectActivePendingUserInputOption}
                    onAdvance={onAdvanceActivePendingUserInput}
                    onDismiss={onDismissActivePendingUserInput}
                  />
                ) : null}
              </ComposerBanner.Root>
            </ComposerBanner.Attachment>
          ) : null}
          {!activityStackItem &&
          isTasksDrawerOpen &&
          !hasBlockingComposerTopDrawer &&
          activeTasksProgress &&
          activeTaskSteps ? (
            <ComposerTasksDrawer
              onCollapse={toggleTasksDrawerStable}
              progress={activeTasksProgress}
              steps={activeTaskSteps}
            />
          ) : null}
          {showTasksTab ? (
            <ComposerBanner.Attachment>
              <ComposerTasksBadge
                expanded={false}
                onToggle={toggleTasksDrawerStable}
                progress={activeTasksProgress}
                steps={activeTaskSteps}
              />
            </ComposerBanner.Attachment>
          ) : null}
        </ComposerBanner.Column>
        {!isComposerApprovalState ? (
          <ComposerStashBadge
            count={stashQueue.length}
            menuOpen={isStashMenuOpen}
            pulseKey={stashPulse.key}
            pulsing={stashPulse.active}
            onToggleMenu={toggleStashMenuStable}
          />
        ) : null}
      </ComposerBanner.Dock>
      <div className="relative">
        <ComposerSurface.Main
          ref={composerMainSurfaceRef}
          data-inline-resting-controls={
            restingControlsHost === null ? "true" : undefined
          }
          data-model-only-strip={
            restingControlsHost?.closest("[data-composer-model-strip]")
              ? "true"
              : undefined
          }
        >
          <div
            ref={composerSurfaceRef}
            data-chat-composer-surface="true"
            data-chat-composer-mobile-collapsed={
              isComposerCollapsedMobile ? "true" : "false"
            }
            className={cn(
              "rounded-[calc(var(--composer-radius)-1px)] transition-[background-color] duration-200",
              "in-data-[thread-context-over]:bg-(--color-overlay-hover) in-data-[thread-context-over]:ring-2 in-data-[thread-context-over]:ring-inset in-data-[thread-context-over]:ring-(--color-accent)",
              isDragOverComposer
                ? "bg-(--color-overlay-hover) ring-2 ring-inset ring-(--color-accent)"
                : null,
              projectSelectionRequired ? "opacity-75" : null,
            )}
          >
            {showCollapsedMobilePromptRow ? (
              <div
                className={cn(
                  "flex items-center justify-between gap-2",
                  showInlineRestingControls
                    ? "min-h-11 px-4 pt-3 pb-1"
                    : "px-3 py-2",
                )}
              >
                <button
                  type="button"
                  data-chat-composer-transition-prompt="true"
                  className={cn(
                    "min-w-0 flex-1 truncate bg-transparent p-0 text-left font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) focus:outline-none max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)",
                    prompt.trim() ? "text-foreground" : "text-placeholder",
                  )}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={expandMobileComposerStable}
                  aria-label="Expand composer"
                >
                  {prompt.trim() ||
                    (showProviderUnavailable
                      ? "Enable a provider in Settings"
                      : restingPlaceholder)}
                </button>
                {collapsedComposerImagePreviews}
                <IconButton
                  variant="primary"
                  size="md"
                  // With the controls in the card, send ends their row, as in the open composer.
                  className={cn(
                    showInlineRestingControls && "absolute right-2 bottom-2",
                  )}
                  data-chat-composer-transition-actions="true"
                  data-composer-send=""
                  isDisabled={collapsedComposerPrimaryActionDisabled}
                  label={collapsedComposerPrimaryActionLabel}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (showResumeAction) onResume();
                    else submitComposer();
                  }}
                  icon={
                    showResumeAction ? (
                      <PlayIcon
                        className="size-4 fill-current"
                        aria-hidden="true"
                      />
                    ) : (
                      <CornerDownLeftIcon
                        className="size-4"
                        aria-hidden="true"
                      />
                    )
                  }
                />
              </div>
            ) : null}

            <div
              data-chat-composer-expanded-layout="true"
              className={COMPOSER_COLLAPSING_GRID_CLASS}
              style={{
                gridTemplateRows: isComposerResting ? "0fr" : "1fr",
                opacity: isComposerResting ? 0 : 1,
              }}
            >
              <div
                className={cn(
                  "min-w-0",
                  composerRestingReported && "min-h-0 overflow-hidden",
                )}
              >
                <div
                  ref={setComposerMenuAnchor}
                  data-chat-composer-body="true"
                  className={cn(
                    // agents: bb's editor area: 12px above the text, 16px in, at least 52px tall.
                    "relative ps-4 pe-3.5 pt-3",
                    isComposerApprovalState && "pb-3 sm:pb-4",
                    isComposerCollapsedMobile && "hidden",
                  )}
                >
                  {isStashMenuOpen &&
                    !composerMenuOpen &&
                    !isComposerApprovalState && (
                      <ComposerCommandMenuLayer anchor={composerMenuAnchor}>
                        <ComposerStashMenu
                          composerFormRef={composerFormRef}
                          entries={stashQueue}
                          stashShortcutLabel={shortcutLabelForCommand(
                            keybindings,
                            "composer.stash",
                            {
                              context: {
                                terminalFocus: false,
                                terminalOpen,
                                modelPickerOpen: false,
                              },
                            },
                          )}
                          onRestore={restoreStashEntryStable}
                          onDelete={deleteStashEntryStable}
                          onClose={() => setIsStashMenuOpen(false)}
                        />
                      </ComposerCommandMenuLayer>
                    )}

                  <div role="status" aria-atomic="true" className="sr-only">
                    {composerSuggestionsVisible &&
                    composerMenuItems.length === 0
                      ? isComposerMenuLoading
                        ? composerTriggerKind === "pull-request"
                          ? "Finding pull request..."
                          : "Searching workspace files..."
                        : composerMenuEmptyState
                      : ""}
                  </div>
                  {composerSuggestionsVisible && (
                    <ComposerCommandMenuLayer anchor={composerMenuAnchor}>
                      <ComposerCommandMenu
                        listId={composerSuggestionListId}
                        items={composerMenuItems}
                        resolvedTheme={resolvedTheme}
                        isLoading={isComposerMenuLoading}
                        triggerKind={composerTriggerKind}
                        emptyStateText={composerMenuEmptyState}
                        activeItemId={activeComposerMenuItem?.id ?? null}
                        onHighlightedItemChange={
                          onComposerMenuItemHighlightedStable
                        }
                        onSelect={onSelectComposerItemStable}
                      />
                    </ComposerCommandMenuLayer>
                  )}

                  {!isComposerCollapsedMobile &&
                    !isComposerApprovalState &&
                    pendingUserInputs.length === 0 &&
                    editingQueuedAttachments !== null &&
                    editingQueuedAttachments.length > 0 && (
                      <div className="mb-3 flex flex-wrap gap-2">
                        {editingQueuedAttachments.map(({ attachment, url }) => (
                          <div
                            key={attachment.id}
                            className="relative h-16 w-16 overflow-hidden rounded-lg border border-border bg-background"
                          >
                            {attachment.type === "image" && url ? (
                              <img
                                src={url}
                                alt={attachment.name}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center px-1 text-center text-3xs text-muted-foreground">
                                {attachment.name}
                              </div>
                            )}
                            <IconButton
                              variant="secondary"
                              size="sm"
                              className="absolute right-1 top-1 size-6 min-w-6"
                              onClick={() =>
                                onRemoveEditingQueuedAttachment(attachment.id)
                              }
                              label={`Remove ${attachment.name}`}
                              icon={<XIcon className="size-3.5" />}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                  {!isComposerCollapsedMobile &&
                    !isComposerApprovalState &&
                    (uncommittedSnapShotIds.length > 0 ||
                      composerVideos.length > 0 ||
                      expandedComposerImages.length > 0) && (
                      <div
                        className={cn(
                          "mb-3 flex max-w-full gap-2",
                          pendingSnapShotIds.length > 0 ||
                            expandedComposerImages.some(
                              (image) => image.source?.kind === "snap-shot",
                            )
                            ? "snap-x snap-proximity overflow-x-auto overscroll-x-contain pb-1 scrollbar-thumb-foreground/18 scrollbar-track-transparent [scrollbar-width:thin] [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-3 [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-foreground/18 [&::-webkit-scrollbar-thumb]:bg-clip-content [&::-webkit-scrollbar-thumb:hover]:bg-foreground/28 [&::-webkit-scrollbar-track]:mx-1 [&::-webkit-scrollbar-track]:bg-transparent"
                            : "flex-wrap",
                        )}
                      >
                        {expandedComposerImages
                          .map((image) => {
                            const upload = uploadsByImageId[image.id];
                            const snapShotAnimationPending =
                              image.source?.kind === "snap-shot" &&
                              pendingSnapShotIdSet.has(image.id);
                            const snapShotArrival =
                              image.source?.kind === "snap-shot" &&
                              shouldAnimateSnapShotArrival(
                                image.source.capturedAt,
                              );
                            return (
                              <SnapShotAttachmentFrame
                                key={image.id}
                                data-chat-composer-expanded-image="true"
                                aria-hidden={
                                  snapShotAnimationPending || undefined
                                }
                                inert={snapShotAnimationPending || undefined}
                                arrival={snapShotArrival}
                                animateArrival={
                                  settings.snapShotAnimations &&
                                  !snapShotAnimationPending &&
                                  snapShotArrival
                                }
                                animationId={
                                  snapShotAnimationPending
                                    ? image.id
                                    : undefined
                                }
                                animationSource={
                                  snapShotAnimationPending
                                    ? image.source
                                    : undefined
                                }
                                className={cn(
                                  "group/attachment shrink-0 snap-start bg-background",
                                  image.source?.kind === "snap-shot"
                                    ? SNAP_SHOT_ATTACHMENT_FRAME_CLASS
                                    : "relative h-16 w-16 overflow-hidden rounded-lg border border-border",
                                  snapShotAnimationPending && "invisible",
                                )}
                              >
                                {image.previewUrl ? (
                                  <button
                                    type="button"
                                    className="h-full w-full cursor-zoom-in"
                                    aria-label={`Preview ${image.name}`}
                                    onClick={() => {
                                      const preview = buildExpandedImagePreview(
                                        composerImages,
                                        image.id,
                                      );
                                      if (!preview) return;
                                      onExpandImage(preview);
                                    }}
                                  >
                                    <ComposerImageThumbnail
                                      file={image.file}
                                      alt={image.name}
                                      className="h-full w-full object-cover"
                                      fallback={
                                        isHeicImageFile({
                                          name: image.name,
                                          type: image.mimeType,
                                        }) ? (
                                          <AttachmentImage
                                            name={image.name}
                                            mimeType={image.mimeType}
                                            src={image.previewUrl}
                                            alt={image.name}
                                            className="h-full w-full object-cover"
                                          />
                                        ) : (
                                          <span className="flex h-full items-center justify-center px-1 text-3xs text-muted-foreground">
                                            {image.name}
                                          </span>
                                        )
                                      }
                                    />
                                  </button>
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center px-1 text-center text-3xs text-muted-foreground">
                                    {image.name}
                                  </div>
                                )}
                                {image.source?.kind === "snap-shot" ? (
                                  <SnapShotAttachmentDetails
                                    source={image.source}
                                    className={cn(
                                      upload?.status === "uploading" &&
                                        "bottom-4",
                                      upload?.status === "failed" && "bottom-8",
                                    )}
                                  />
                                ) : null}
                                {nonPersistedComposerImageIdSet.has(
                                  image.id,
                                ) && (
                                  <Tooltip content="Draft attachment could not be saved locally and may be lost on navigation.">
                                    <span
                                      role="img"
                                      aria-label="Draft attachment may not persist"
                                      className="absolute left-1 top-1 inline-flex items-center justify-center rounded bg-(--color-background-surface) p-0.5 text-warning-foreground"
                                    >
                                      <CircleAlertIcon className="size-3" />
                                    </span>
                                  </Tooltip>
                                )}
                                {upload?.status === "uploading" && (
                                  <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-background/85 px-1 text-center text-3xs text-foreground">
                                    {formatAttachmentUploadProgress(
                                      upload.progress,
                                    )}
                                  </span>
                                )}
                                {upload?.status === "failed" && (
                                  <IconButton
                                    variant="secondary"
                                    size="sm"
                                    className="absolute bottom-1 left-1 size-6 min-w-6"
                                    onClick={() =>
                                      retryAttachmentUpload({
                                        image,
                                        draftTarget: attachmentDraftTarget,
                                      })
                                    }
                                    isDisabled={!canOperateThread}
                                    label={`Retry upload for ${image.name}`}
                                    tooltip={upload.reason}
                                    icon={<RefreshIcon className="size-3.5" />}
                                  />
                                )}
                                <span
                                  className={cn(
                                    "absolute right-1 top-1 flex",
                                    image.source?.kind === "snap-shot" &&
                                      "opacity-0 transition-opacity pointer-coarse:opacity-100 group-hover/attachment:opacity-100 group-focus-within/attachment:opacity-100",
                                  )}
                                >
                                  <IconButton
                                    variant="secondary"
                                    size="sm"
                                    onClick={() =>
                                      removeComposerImage(image.id)
                                    }
                                    label={`Remove ${image.name}`}
                                    className="size-6 min-w-6"
                                    icon={<XIcon className="size-3.5" />}
                                  />
                                </span>
                              </SnapShotAttachmentFrame>
                            );
                          })
                          .concat(
                            uncommittedSnapShotIds.map((captureId) => (
                              <SnapShotAttachmentFrame
                                key={captureId}
                                aria-hidden="true"
                                animationId={captureId}
                                animationSource={
                                  pendingSnapShotAnimations.find(
                                    (capture) => capture.id === captureId,
                                  )?.source
                                }
                                className={cn(
                                  SNAP_SHOT_ATTACHMENT_FRAME_CLASS,
                                  "invisible shrink-0 snap-start bg-background",
                                )}
                              />
                            )),
                          )}
                        {composerVideos.map((file) => {
                          const fileCanUpload =
                            maxFileAttachmentBytes !== null &&
                            file.sizeBytes <= maxFileAttachmentBytes;
                          const upload = fileCanUpload
                            ? uploadsByImageId[file.id]
                            : undefined;
                          return (
                            <div
                              key={file.id}
                              className="relative h-16 w-16 shrink-0 snap-start overflow-hidden rounded-lg border border-border bg-black"
                            >
                              <button
                                type="button"
                                className="flex h-full w-full cursor-zoom-in flex-col items-center justify-center gap-1 px-1 text-white"
                                aria-label={`Play ${file.name}`}
                                onClick={() => {
                                  if (file.file !== null) {
                                    const preview = buildExpandedImagePreview(
                                      [file],
                                      file.id,
                                    );
                                    if (preview) onExpandImage(preview);
                                    return;
                                  }
                                  if (!file.uploadedAttachmentId) return;
                                  onFileOpen({
                                    ...file,
                                    id: file.uploadedAttachmentId,
                                  });
                                }}
                              >
                                {file.file && (
                                  <>
                                    <ComposerVideoThumbnail file={file.file} />
                                    <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-black/10" />
                                  </>
                                )}
                                <PlayIcon className="relative z-10 size-4 fill-current drop-shadow-md" />
                              </button>
                              {upload?.status === "uploading" && (
                                <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-background/85 px-1 text-center text-3xs text-foreground">
                                  {formatAttachmentUploadProgress(
                                    upload.progress,
                                  )}
                                </span>
                              )}
                              {upload?.status === "failed" && (
                                <IconButton
                                  variant="secondary"
                                  size="sm"
                                  className="absolute bottom-1 left-1 size-6 min-w-6"
                                  onClick={() =>
                                    retryAttachmentUpload({
                                      image: file,
                                      draftTarget: attachmentDraftTarget,
                                    })
                                  }
                                  isDisabled={!canOperateThread}
                                  label={`Retry upload for ${file.name}`}
                                  tooltip={upload.reason}
                                  icon={<RefreshIcon className="size-3.5" />}
                                />
                              )}
                              <IconButton
                                variant="secondary"
                                size="sm"
                                className="absolute right-1 top-1 size-6 min-w-6"
                                onClick={() =>
                                  removeComposerFileFromDraft(file.id)
                                }
                                label={`Remove ${file.name}`}
                                icon={<XIcon className="size-3.5" />}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}

                  {!isComposerCollapsedMobile &&
                    !isComposerApprovalState &&
                    composerOtherFiles.length > 0 && (
                      <div className="mb-3 flex flex-col gap-1">
                        {composerOtherFiles.map((file) => {
                          const fileCanUpload =
                            maxFileAttachmentBytes !== null &&
                            file.sizeBytes <= maxFileAttachmentBytes;
                          const upload = fileCanUpload
                            ? uploadsByImageId[file.id]
                            : undefined;
                          const needsReattach = composerFileNeedsReattach(file);
                          const canReattachFile =
                            fileStagingLimit !== null &&
                            file.sizeBytes <= fileStagingLimit;
                          return (
                            <div
                              key={file.id}
                              className="flex min-w-0 items-center gap-2 py-1 text-sm text-foreground"
                            >
                              <PierreEntryIcon
                                pathValue={file.name}
                                kind="file"
                                theme={resolvedTheme}
                              />
                              <button
                                type="button"
                                disabled={needsReattach}
                                className="min-w-0 flex-1 truncate text-left hover:underline focus-visible:outline-2"
                                onClick={() => setPreviewFileId(file.id)}
                              >
                                {file.name}
                              </button>
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {needsReattach
                                  ? canReattachFile
                                    ? "Attach again"
                                    : "Remove to send"
                                  : upload?.status === "uploading"
                                    ? formatAttachmentUploadProgress(
                                        upload.progress,
                                      )
                                    : formatAttachmentSize(file.sizeBytes)}
                              </span>
                              {!needsReattach && upload?.status === "failed" ? (
                                <IconButton
                                  variant="ghost"
                                  size="sm"
                                  onClick={() =>
                                    retryAttachmentUpload({
                                      image: file,
                                      draftTarget: attachmentDraftTarget,
                                    })
                                  }
                                  isDisabled={!canOperateThread}
                                  label={`Retry upload for ${file.name}`}
                                  className="size-6 min-w-6"
                                  tooltip={upload.reason}
                                  icon={<RefreshIcon className="size-3.5" />}
                                />
                              ) : null}
                              <IconButton
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  removeComposerFileFromDraft(file.id)
                                }
                                label={`Remove ${file.name}`}
                                className="size-6 min-w-6"
                                icon={<XIcon className="size-3.5" />}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}

                  <div className="relative">
                    {previewFile ? (
                      <Dialog
                        isOpen
                        onOpenChange={(open) => {
                          if (!open) setPreviewFileId(null);
                        }}
                        width="min(56rem, calc(100vw - 2rem))"
                        maxHeight="min(85vh, 52rem)"
                        padding={0}
                        aria-label={previewFile.name}
                        {...composerFloatingLayerProps}
                      >
                        <div className="h-[min(85vh,52rem)] overflow-hidden">
                          <AttachmentFilePreview
                            key={previewFile.id}
                            name={previewFile.name}
                            mimeType={previewFile.mimeType}
                            sizeBytes={previewFile.sizeBytes}
                            file={previewFile.file}
                            origin="Draft"
                            {...(previewFile.uploadedAttachmentId
                              ? {
                                  asset: {
                                    attachmentId:
                                      previewFile.uploadedAttachmentId,
                                  },
                                }
                              : {})}
                            onRemove={() => {
                              removeComposerFileFromDraft(previewFile.id);
                              setPreviewFileId(null);
                            }}
                            onClose={() => setPreviewFileId(null)}
                          />
                        </div>
                      </Dialog>
                    ) : null}
                    <ComposerContextActionsContext
                      value={composerContextActions}
                    >
                      <ComposerPromptEditor
                        draftKey={composerDraftTargetKey}
                        ariaLabel="Message"
                        suggestionListId={composerSuggestionListId}
                        activeSuggestionId={
                          composerSuggestionListVisible &&
                          activeComposerMenuItem
                            ? composerSuggestionOptionId(
                                composerSuggestionListId,
                                activeComposerMenuItem.id,
                              )
                            : undefined
                        }
                        editorRef={composerEditorRef}
                        richTextEnabled={settings.composerRichTextEnabled}
                        isPathQueryActive={isPathQueryActiveStable}
                        value={
                          isComposerApprovalState
                            ? ""
                            : activePendingProgress
                              ? activePendingProgress.customAnswer
                              : prompt
                        }
                        cursor={composerCursor}
                        contextRecords={composerContextRecords}
                        buildContextClipboardFragment={
                          buildContextClipboardFragmentStable
                        }
                        importContextFragment={importContextFragmentStable}
                        skills={NO_SKILLS}
                        className={cn(
                          // agents: BB's message box has room for a few lines before it grows.
                          "min-h-12 sm:min-h-20",
                          showMobilePendingAnswerActions && "max-sm:pb-12",
                          isComposerApprovalState && "min-h-10 sm:min-h-10",
                        )}
                        placeholderClassName={cn()}
                        onChange={onPromptChangeStable}
                        onVisibleSelectionChange={
                          expandComposerForEditorChangeStable
                        }
                        onCommandKeyDown={onComposerCommandKeyStable}
                        onPageScrollKeyDown={onPageScrollKeyDown}
                        onPageScrollKeyUp={onPageScrollKeyUp}
                        onPageScrollRelease={onPageScrollRelease}
                        onCitationSubmitAndSend={submitCitationAndSendStable}
                        onCitationDraftSave={saveCitationDraftToPromptStable}
                        onPaste={onComposerPasteStable}
                        placeholder={
                          isComposerApprovalState
                            ? "Resolve this approval request to continue"
                            : activePendingProgress
                              ? isChoiceOnlyPendingQuestion
                                ? "Choose an option above"
                                : "Type your own answer, or leave this blank to use the selected option"
                              : projectSelectionRequired
                                ? "Choose a project above to start a thread"
                                : showProviderUnavailable
                                  ? "Enable a provider in Settings to send a message"
                                  : // agents: a short placeholder; @, $ and / announce themselves as they are typed.
                                    // A thread that has messages asks for a follow-up even
                                    // before its state says how its run stands (no runtime
                                    // reads as "disconnected"): opened, it never offers a
                                    // new thread's composer.
                                    restingPlaceholder
                        }
                        disabled={
                          isConnecting ||
                          isComposerApprovalState ||
                          projectSelectionRequired ||
                          isChoiceOnlyPendingQuestion ||
                          activePendingIsResponding
                        }
                      />
                    </ComposerContextActionsContext>
                    {showMobilePendingAnswerActions ? (
                      <div
                        data-chat-composer-mobile-pending-actions="true"
                        className="absolute bottom-0 right-0 flex items-center justify-end gap-1"
                      >
                        <ComposerPrimaryActions
                          compact
                          canOperateThread={canOperateThread}
                          pendingAction={pendingPrimaryAction}
                          isRunning={false}
                          canInterrupt={false}
                          isSendBusy={isSendBusy}
                          sendDisabledReason={sendDisabledReason}
                          isConnecting={isConnecting}
                          isEnvironmentUnavailable={
                            environmentUnavailable !== null ||
                            noProviderAvailable ||
                            projectSelectionRequired
                          }
                          isPreparingWorktree={false}
                          hasSendableContent={false}
                          preserveComposerFocusOnPointerDown
                          onPreviousPendingQuestion={
                            onPreviousActivePendingUserInputQuestion
                          }
                          onInterrupt={handleInterruptPrimaryActionStable}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>

                <ComposerPromptLengthValidation
                  message={
                    providerInputSubmissionError ?? composerSubmissionError
                  }
                />

                {isComposerCollapsedMobile || isComposerApprovalState ? null : (
                  <div
                    data-chat-composer-footer="true"
                    data-chat-composer-footer-compact={
                      isComposerFooterCompact ? "true" : "false"
                    }
                    inert={isComposerResting || undefined}
                    className={cn(
                      // agents: bb's action row: "+", the model, then the access control and send
                      // at the end, 6px above and 8px below and right, where the folded row puts send too.
                      "flex min-w-0 flex-nowrap items-center gap-1 overflow-visible pt-1.5 pb-2 ps-2.5 pe-2",
                      pendingUserInputs.length > 0 && "pt-2",
                      showMobilePendingAnswerActions && "hidden sm:flex",
                    )}
                  >
                    {showComposerAttachAction ? (
                      <>
                        <input
                          ref={attachmentInputRef}
                          type="file"
                          multiple
                          className="hidden"
                          onChange={(event) => {
                            const files = Array.from(
                              event.currentTarget.files ?? [],
                            );
                            event.currentTarget.value = "";
                            // Inserting a chip refocuses the editor after the draft renders;
                            // focusing synchronously here would report the editor's stale text
                            // over the prompt that was just written.
                            void addComposerAttachments(files).then(
                              (inserted) => {
                                if (!inserted) focusComposer();
                              },
                            );
                          }}
                        />
                        <IconButton
                          variant="ghost"
                          size="sm"
                          label="Attach files"
                          tooltip="Attach files"
                          className="shrink-0"
                          onPointerDown={(event) => event.preventDefault()}
                          onClick={() => attachmentInputRef.current?.click()}
                          icon={<PlusIcon className="size-4" />}
                        />
                      </>
                    ) : null}
                    <div
                      ref={attachExpandedComposerControls}
                      data-chat-composer-controls="left"
                      data-chat-composer-footer-controls="true"
                      className="relative -m-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    >
                      {composerControlsCollapsed ? null : composerControls}
                    </div>

                    <div
                      data-chat-composer-actions="right"
                      data-chat-composer-transition-actions="true"
                      data-chat-composer-primary-actions-compact={
                        isComposerPrimaryActionsCompact ? "true" : "false"
                      }
                      className="flex shrink-0 flex-nowrap items-center justify-end gap-1"
                    >
                      <ComposerFooterPrimaryActions
                        compact={isComposerPrimaryActionsCompact}
                        canOperateThread={canOperateThread}
                        reserveContextWindowMeter={reserveContextWindowMeter}
                        pendingAction={pendingPrimaryAction}
                        isRunning={phase === "running"}
                        canInterrupt={canInterrupt}
                        followUpBehavior={settings.followUp}
                        canSteer={!isCompacting}
                        alternateShortcutLabel={shortcutLabelForCommand(
                          keybindings,
                          "composer.sendAlternate",
                          {
                            context: {
                              composerFocus: true,
                              draftThreadRoute: routeKind === "draft",
                              turnRunning: true,
                              composerRequiresModifier:
                                composerRequiresModifier(
                                  settings.sendShortcut,
                                  prompt,
                                ),
                            },
                          },
                        )}
                        isSendBusy={isSendBusy}
                        sendDisabledReason={sendDisabledReason}
                        isConnecting={isConnecting}
                        isEnvironmentUnavailable={
                          environmentUnavailable !== null ||
                          noProviderAvailable ||
                          projectSelectionRequired
                        }
                        isPreparingWorktree={isPreparingWorktree}
                        hasSendableContent={
                          composerSendState.hasSendableContent
                        }
                        canResume={showResumeAction}
                        preserveComposerFocusOnPointerDown={isMobileViewport}
                        isEditingQueuedMessage={isEditingQueuedMessage}
                        onSubmitMessage={handleSubmitMessageStable}
                        onResume={onResume}
                        onPreviousPendingQuestion={
                          onPreviousActivePendingUserInputQuestion
                        }
                        onInterrupt={handleInterruptPrimaryActionStable}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div
              data-chat-composer-compact-layout="true"
              aria-hidden={isComposerResting ? undefined : true}
              inert={isComposerResting ? undefined : true}
              className={COMPOSER_COLLAPSING_GRID_CLASS}
              style={{
                gridTemplateRows: isComposerResting ? "1fr" : "0fr",
                opacity: isComposerResting ? 1 : 0,
              }}
            >
              <div className="min-h-0 overflow-hidden">
                {composerRestingReported ? (
                  <div
                    data-chat-composer-compact-row="true"
                    className="flex h-12 min-w-0 items-center gap-1 ps-4 pe-2"
                  >
                    <button
                      type="button"
                      className={cn(
                        // The open composer's face and size, so the placeholder does not change as it folds.
                        "h-full min-w-0 flex-1 cursor-text truncate bg-transparent p-0 text-left font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) focus:outline-none max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)",
                        prompt.trim() ? "text-foreground" : "text-placeholder",
                      )}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setIsComposerScrollCollapsed(false);
                        setIsComposerFocused(true);
                        scheduleComposerFocus();
                      }}
                      aria-label="Expand composer"
                    >
                      {prompt.trim() || restingPlaceholder}
                    </button>
                    <ComposerPrimaryActions
                      compact
                      canOperateThread={canOperateThread}
                      pendingAction={pendingPrimaryAction}
                      isRunning={phase === "running"}
                      canInterrupt={canInterrupt}
                      followUpBehavior={settings.followUp}
                      canSteer={!isCompacting}
                      isSendBusy={isSendBusy}
                      sendDisabledReason={sendDisabledReason}
                      isConnecting={isConnecting}
                      isEnvironmentUnavailable={
                        environmentUnavailable !== null ||
                        noProviderAvailable ||
                        projectSelectionRequired
                      }
                      isPreparingWorktree={isPreparingWorktree}
                      hasSendableContent={composerSendState.hasSendableContent}
                      canResume={showResumeAction}
                      preserveComposerFocusOnPointerDown
                      isEditingQueuedMessage={isEditingQueuedMessage}
                      onSubmitMessage={handleSubmitMessageStable}
                      onResume={onResume}
                      onPreviousPendingQuestion={
                        onPreviousActivePendingUserInputQuestion
                      }
                      onInterrupt={handleInterruptPrimaryActionStable}
                    />
                  </div>
                ) : null}
              </div>
            </div>
            {showInlineRestingControls ? (
              <div className="h-10">
                {/* The row under the prompt: the controls from the card's inset, clear of send
                    at its end. */}
                <div
                  ref={setInlineRestingControlsHost}
                  className="absolute bottom-2 left-2.5 flex h-8 min-w-0 items-center right-12"
                >
                  <div
                    ref={restingComposerControlsRef}
                    data-chat-composer-resting-controls="true"
                    data-chat-composer-resting-controls-inline="true"
                    aria-hidden={restingControlsVisible ? undefined : true}
                    inert={restingControlsVisible ? undefined : true}
                    className={cn(
                      // In the card, the pickers are in the text colour, as the open composer's
                      // are on a wide screen; under it (the strip) they are the quiet ones.
                      "relative flex w-max min-w-0 max-w-full items-center gap-1 [&_button]:font-normal! [&_button]:text-foreground! [&_button]:text-xs!",
                      !restingControlsVisible && "invisible",
                    )}
                  >
                    {composerControls}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </ComposerSurface.Main>
      </div>
    </form>
  );
});
