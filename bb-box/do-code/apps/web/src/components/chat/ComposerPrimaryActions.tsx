import {
  memo,
  type MouseEvent as ReactMouseEvent,
  type MouseEventHandler,
  type PointerEventHandler,
} from "react";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { CheckIcon, ChevronLeftIcon, CornerDownLeftIcon, PlayIcon } from "~/lib/icons";
import { CornerUpRight, ListPlus } from "~/lib/iconNodes";
import { MorphIcon } from "~/components/MorphIcon";
import { useEnvironmentIdentificationMode } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useShortcutModifierState } from "../../shortcutModifierState";
import { StageBackdropButtonArt, useSidebarStageBackdropVariant } from "../SidebarStageBackdrop";
import {
  alternateComposerDispatchAction,
  resolveComposerDispatchMode,
} from "~/model/state/composerDispatch";

// do-code: "Implement in a new thread" is not offered. Do Code's server completes a plan only
// in the thread that holds it, so the entry made a thread, was refused, and took the thread
// away again without a word. Implement, in the plan's own thread, is what there is
// (`onImplementPlanInNewThread` is accepted and unused).

interface PendingActionState {
  questionIndex: number;
  isLastQuestion: boolean;
  canAdvance: boolean;
  isResponding: boolean;
  isComplete: boolean;
}

interface ComposerPrimaryActionsProps {
  compact: boolean;
  canOperateThread: boolean;
  pendingAction: PendingActionState | null;
  isRunning: boolean;
  canInterrupt: boolean;
  followUpBehavior?: "queue" | "steer";
  canSteer?: boolean;
  alternateShortcutLabel?: string | null;
  showPlanFollowUpPrompt: boolean;
  promptHasText: boolean;
  isSendBusy: boolean;
  sendDisabledReason: string | null;
  isConnecting: boolean;
  isEnvironmentUnavailable: boolean;
  isPreparingWorktree: boolean;
  hasSendableContent: boolean;
  canResume?: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  isEditingQueuedMessage?: boolean;
  onSubmitMessage?: MouseEventHandler<HTMLButtonElement>;
  onResume?: () => void;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  onImplementPlanInNewThread: () => void;
}

const formatPendingPrimaryActionLabel = (input: {
  compact: boolean;
  isLastQuestion: boolean;
  isResponding: boolean;
  questionIndex: number;
}) => {
  if (input.isResponding) {
    return "Submitting...";
  }
  if (input.compact) {
    return input.isLastQuestion ? "Submit" : "Next";
  }
  if (!input.isLastQuestion) {
    return "Next question";
  }
  return input.questionIndex > 0 ? "Submit answers" : "Submit answer";
};

const preventPointerFocus: PointerEventHandler<HTMLElement> = (event) => {
  event.preventDefault();
};

export const ComposerPrimaryActions = memo(function ComposerPrimaryActions({
  compact,
  canOperateThread,
  pendingAction,
  isRunning,
  canInterrupt,
  followUpBehavior = "steer",
  canSteer = true,
  alternateShortcutLabel = null,
  showPlanFollowUpPrompt,
  promptHasText,
  isSendBusy,
  sendDisabledReason,
  isConnecting,
  isEnvironmentUnavailable,
  isPreparingWorktree,
  hasSendableContent,
  canResume = false,
  preserveComposerFocusOnPointerDown = false,
  isEditingQueuedMessage = false,
  onSubmitMessage,
  onResume,
  onPreviousPendingQuestion,
  onInterrupt,
}: ComposerPrimaryActionsProps) {
  const pointerFocusProps = preserveComposerFocusOnPointerDown
    ? { onPointerDown: preventPointerFocus }
    : undefined;
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const shortcutModifiers = useShortcutModifierState();
  const isQueuing =
    !isEditingQueuedMessage &&
    resolveComposerDispatchMode({
      running: isRunning,
      activeTurnDefault: followUpBehavior,
      canSteer,
      alternateModifier: shortcutModifiers.metaKey || shortcutModifiers.ctrlKey,
    }) === "queue";
  const alternateAction = alternateComposerDispatchAction(followUpBehavior);
  const isSendDisabled = !canOperateThread || sendDisabledReason !== null;
  const stageBackdropVariant = useSidebarStageBackdropVariant(
    environmentIdentificationMode === "artwork",
  );

  const renderStopGenerationButton = (insidePendingAction: boolean) => (
    <IconButton
      key="interrupt"
      variant="primary"
      size={insidePendingAction ? "sm" : "md"}
      label="Stop generation"
      data-composer-stop=""
      tooltip="Interrupt"
      {...pointerFocusProps}
      isDisabled={!canOperateThread}
      onClick={() => {
        if (canOperateThread) onInterrupt();
      }}
      icon={
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <rect x="3" y="3" width="10" height="10" rx="2" />
        </svg>
      }
    />
  );

  if (pendingAction) {
    return (
      <div className={cn("flex items-center justify-end", compact ? "gap-1.5" : "gap-2")}>
        {canInterrupt ? renderStopGenerationButton(true) : null}
        {pendingAction.questionIndex > 0 ? (
          compact ? (
            <IconButton
              size="sm"
              variant="secondary"
              label="Previous question"
              {...pointerFocusProps}
              onClick={onPreviousPendingQuestion}
              isDisabled={pendingAction.isResponding}
              icon={<ChevronLeftIcon className="size-3.5" />}
            />
          ) : (
            <Button
              size="sm"
              variant="secondary"
              label="Previous"
              {...pointerFocusProps}
              onClick={onPreviousPendingQuestion}
              isDisabled={pendingAction.isResponding}
            />
          )
        ) : null}
        <Button
          type="submit"
          size="sm"
          variant="primary"
          label={formatPendingPrimaryActionLabel({
            compact,
            isLastQuestion: pendingAction.isLastQuestion,
            isResponding: pendingAction.isResponding,
            questionIndex: pendingAction.questionIndex,
          })}
          {...pointerFocusProps}
          isDisabled={
            !canOperateThread ||
            isEnvironmentUnavailable ||
            pendingAction.isResponding ||
            (pendingAction.isLastQuestion ? !pendingAction.isComplete : !pendingAction.canAdvance)
          }
        />
      </div>
    );
  }

  if (showPlanFollowUpPrompt && (promptHasText || !canResume)) {
    const busy = isConnecting || isSendBusy;
    return (
      <div data-chat-composer-implement-actions="true" className="flex items-center justify-end">
        <Button
          type="submit"
          size="md"
          variant="primary"
          label={busy ? "Sending..." : promptHasText ? "Refine" : "Implement"}
          {...pointerFocusProps}
          isDisabled={isSendBusy || isSendDisabled || isConnecting || isEnvironmentUnavailable}
        />
      </div>
    );
  }

  if (canInterrupt && !hasSendableContent && !isEditingQueuedMessage) {
    return renderStopGenerationButton(false);
  }

  const showResume = canResume && !hasSendableContent && !isEditingQueuedMessage;

  const submitLabel = showResume
    ? "Resume thread"
    : isEditingQueuedMessage
      ? "Update queued message"
      : isQueuing
        ? "Queue message"
        : isRunning
          ? "Steer message"
          : "Submit message";
  const submitStatus = isEnvironmentUnavailable
    ? "Environment disconnected"
    : (sendDisabledReason ??
      (isConnecting
        ? "Connecting"
        : isPreparingWorktree
          ? "Preparing worktree"
          : isSendBusy
            ? isEditingQueuedMessage
              ? "Updating queued message"
              : "Submitting message"
            : null));
  const submitTooltip =
    submitStatus ??
    (isRunning && !isEditingQueuedMessage && canSteer
      ? `Click to ${followUpBehavior}, Ctrl/⌘-click${alternateShortcutLabel ? ` or ${alternateShortcutLabel}` : ""} to ${alternateAction}`
      : submitLabel);

  const sendIcon = showResume ? (
    <PlayIcon className="size-4 fill-current" aria-hidden="true" />
  ) : isEditingQueuedMessage ? (
    <CheckIcon className="size-4" aria-hidden="true" />
  ) : isRunning ? (
    <MorphIcon className="size-4" icon={isQueuing ? ListPlus : CornerUpRight} />
  ) : (
    <CornerDownLeftIcon className="size-4" aria-hidden="true" />
  );

  // The send button: Astryx's primary icon button with a return-key glyph. One shape in both
  // states: ink when there is something to send, a faint tint when there is not (index.css).
  const submit = (
    <IconButton
      key="submit"
      data-composer-send=""
      type={showResume ? "button" : "submit"}
      variant="primary"
      size="md"
      label={submitStatus ?? submitLabel}
      tooltip={submitTooltip}
      className={cn(stageBackdropVariant && "relative isolate overflow-hidden")}
      {...pointerFocusProps}
      onClick={(event) => {
        if (showResume) onResume?.();
        else onSubmitMessage?.(event as ReactMouseEvent<HTMLButtonElement>);
      }}
      isLoading={isConnecting || isSendBusy}
      isDisabled={
        isSendDisabled || isEnvironmentUnavailable || (!hasSendableContent && !showResume)
      }
      icon={
        stageBackdropVariant ? (
          <>
            <span className="pointer-events-none absolute inset-0 -z-10" aria-hidden="true">
              <StageBackdropButtonArt variant={stageBackdropVariant} />
            </span>
            {sendIcon}
          </>
        ) : (
          sendIcon
        )
      }
    />
  );
  return submit;
});
