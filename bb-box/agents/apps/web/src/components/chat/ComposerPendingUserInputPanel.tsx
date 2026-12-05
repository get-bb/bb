import {
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@bb-box/agents-shared/types";
import { Kbd } from "@astryxdesign/core/Kbd";
import {
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { type PendingUserInput } from "../../threadRequests";
import {
  derivePendingUserInputProgress,
  type PendingUserInputDraftAnswer,
} from "../../pendingUserInput";
import { CheckIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { ComposerBanner } from "./ComposerBanner";
import ChatMarkdown from "../ChatMarkdown";

interface PendingUserInputPanelProps {
  pendingUserInputs: ReadonlyArray<PendingUserInput>;
  cwd: string | undefined;
  threadRef: ScopedThreadRef;
  disabled?: boolean;
  respondingRequestIds: RuntimeRequestId[];
  answers: Record<string, PendingUserInputDraftAnswer>;
  questionIndex: number;
  onToggleOption: (questionId: string, optionValue: string) => void;
  onAdvance: () => void;
  onDismiss: (requestId: RuntimeRequestId) => void;
}

export const ComposerPendingUserInputPanel = memo(
  function ComposerPendingUserInputPanel({
    pendingUserInputs,
    cwd,
    threadRef,
    disabled = false,
    respondingRequestIds,
    answers,
    questionIndex,
    onToggleOption,
    onAdvance,
    onDismiss,
  }: PendingUserInputPanelProps) {
    if (pendingUserInputs.length === 0) return null;
    const activePrompt = pendingUserInputs[0];
    if (!activePrompt) return null;

    return (
      <ComposerPendingUserInputCard
        key={activePrompt.requestId}
        prompt={activePrompt}
        cwd={cwd}
        threadRef={threadRef}
        disabled={disabled}
        isResponding={respondingRequestIds.includes(activePrompt.requestId)}
        answers={answers}
        questionIndex={questionIndex}
        onToggleOption={onToggleOption}
        onAdvance={onAdvance}
        onDismiss={onDismiss}
      />
    );
  },
);

const ComposerPendingUserInputCard = memo(
  function ComposerPendingUserInputCard({
    prompt,
    cwd,
    threadRef,
    disabled,
    isResponding,
    answers,
    questionIndex,
    onToggleOption,
    onAdvance,
    onDismiss,
  }: {
    prompt: PendingUserInput;
    cwd: string | undefined;
    threadRef: ScopedThreadRef;
    disabled: boolean;
    isResponding: boolean;
    answers: Record<string, PendingUserInputDraftAnswer>;
    questionIndex: number;
    onToggleOption: (questionId: string, optionValue: string) => void;
    onAdvance: () => void;
    onDismiss: (requestId: RuntimeRequestId) => void;
  }) {
    const responseDisabled = disabled || isResponding;
    const autoAdvanceTimerRef = useRef<number | null>(null);
    // The auto-advance timer fires after the render that armed it.
    const advance = useStableCallback(onAdvance);
    const [optimisticSingleSelect, setOptimisticSingleSelect] = useState<{
      questionId: string;
      optionValue: string;
    } | null>(null);
    const [collapsedQuestionId, setCollapsedQuestionId] = useState<
      string | null
    >(null);
    const panelId = useId();
    // The active question keys the shortcut listener, so it must keep its identity across renders.
    const progress = derivePendingUserInputProgress(
      prompt.questions,
      answers,
      questionIndex,
    );
    const activeQuestion = progress.activeQuestion;
    const customAnswerActive = progress.customAnswer.trim().length > 0;
    // Read here, before the hooks below, so the compiler can keep `activeQuestion` cached.
    const draftSelectedOptions = activeQuestion?.options.map(
      (option) =>
        !customAnswerActive &&
        progress.selectedOptionValues.includes(option.value ?? option.label),
    );
    const isCollapsed =
      collapsedQuestionId !== null &&
      collapsedQuestionId === activeQuestion?.id;

    // The optimistic pick is dropped once the draft confirms it or the question moves on.
    if (
      optimisticSingleSelect &&
      activeQuestion &&
      !activeQuestion.multiSelect &&
      (optimisticSingleSelect.questionId !== activeQuestion.id ||
        (!customAnswerActive &&
          progress.selectedOptionValues.includes(
            optimisticSingleSelect.optionValue,
          )))
    ) {
      setOptimisticSingleSelect(null);
    }

    // A delayed answer only advances its own question, while permission remains granted.
    useEffect(() => {
      const clearAutoAdvance = () => {
        if (autoAdvanceTimerRef.current !== null) {
          window.clearTimeout(autoAdvanceTimerRef.current);
          autoAdvanceTimerRef.current = null;
        }
      };
      if (disabled || activeQuestion?.id === undefined) clearAutoAdvance();
      return clearAutoAdvance;
    }, [activeQuestion?.id, disabled]);

    const handleOptionSelection = (questionId: string, optionValue: string) => {
      if (disabled || isResponding) return;
      if (activeQuestion?.multiSelect) {
        onToggleOption(questionId, optionValue);
        return;
      }
      setOptimisticSingleSelect({ questionId, optionValue });
      onToggleOption(questionId, optionValue);
      if (autoAdvanceTimerRef.current !== null) {
        window.clearTimeout(autoAdvanceTimerRef.current);
      }
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        autoAdvanceTimerRef.current = null;
        advance();
      }, 200);
    };

    const selectOptionFromShortcut = useEffectEvent(handleOptionSelection);

    useEffect(() => {
      if (!activeQuestion || responseDisabled || isCollapsed) return;
      const handler = (event: globalThis.KeyboardEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target;
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement
        ) {
          return;
        }
        if (
          target instanceof HTMLElement &&
          target.closest('[contenteditable]:not([contenteditable="false"])')
        ) {
          return;
        }
        const digit = Number.parseInt(event.key, 10);
        if (Number.isNaN(digit) || digit < 1 || digit > 9) return;
        const optionIndex = digit - 1;
        if (optionIndex >= activeQuestion.options.length) return;
        const option = activeQuestion.options[optionIndex];
        if (!option) return;
        event.preventDefault();
        selectOptionFromShortcut(
          activeQuestion.id,
          option.value ?? option.label,
        );
      };
      document.addEventListener("keydown", handler);
      return () => document.removeEventListener("keydown", handler);
    }, [activeQuestion, isCollapsed, responseDisabled]);

    if (!activeQuestion) {
      return null;
    }

    const toggleQuestion = () =>
      setCollapsedQuestionId(isCollapsed ? null : activeQuestion.id);

    return (
      <div>
        <ComposerBanner.Row>
          <button
            type="button"
            aria-expanded={!isCollapsed}
            aria-controls={panelId}
            title={
              isCollapsed
                ? "Show the question and its options"
                : "Hide the question and its options"
            }
            data-pending-user-input-toggle={
              isCollapsed ? "collapsed" : "expanded"
            }
            onClick={toggleQuestion}
            className="col-span-2 col-start-1 row-start-1 grid cursor-pointer grid-cols-subgrid items-center rounded-md text-start outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <ComposerBanner.Icon />
            <ComposerBanner.Content>
              <span className="shrink-0 font-medium text-muted-foreground">
                {activeQuestion.header}
              </span>
              {isCollapsed ? (
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {activeQuestion.question}
                </span>
              ) : null}
            </ComposerBanner.Content>
          </button>
          <ComposerBanner.Actions>
            {prompt.questions.length > 1 ? (
              <span className="text-3xs font-medium text-muted-foreground tabular-nums">
                {questionIndex + 1}/{prompt.questions.length}
              </span>
            ) : null}
            <button
              type="button"
              tabIndex={-1}
              aria-hidden
              className="cursor-pointer"
              onClick={toggleQuestion}
            >
              <ComposerBanner.ToggleIcon expanded={!isCollapsed} />
            </button>
            {prompt.dismissible ? (
              <ComposerBanner.Dismiss
                aria-label="Dismiss question without answering"
                disabled={isResponding}
                data-pending-user-input-dismiss="true"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onDismiss(prompt.requestId);
                }}
              />
            ) : null}
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        {isCollapsed ? null : (
          <div id={panelId}>
            <ComposerBanner.Scroll>
              <ComposerBanner.Body className="pe-1 pb-1 wrap-anywhere">
                <ChatMarkdown
                  text={activeQuestion.question}
                  cwd={cwd}
                  threadRef={threadRef}
                  className="text-foreground"
                />
                {activeQuestion.multiSelect ? (
                  <p className="mt-1 text-muted-foreground text-xs">
                    Select one or more options.
                  </p>
                ) : null}
                <div className="mt-2 space-y-0.5">
                  {activeQuestion.options.map((option, index) => {
                    const optionValue = option.value ?? option.label;
                    const isOptimisticallySelected =
                      optimisticSingleSelect?.questionId ===
                        activeQuestion.id &&
                      optimisticSingleSelect.optionValue === optionValue;
                    const isSelected =
                      isOptimisticallySelected ||
                      draftSelectedOptions?.[index] === true;
                    const shortcutKey = index < 9 ? index + 1 : null;
                    const className = cn(
                      "group flex w-full items-center gap-2 rounded-(--radius-element) px-2.5 py-2 text-left outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      isSelected
                        ? "bg-(--color-overlay-hover) text-foreground"
                        : "bg-transparent text-foreground hover:bg-(--color-overlay-hover)",
                      (disabled || isResponding) &&
                        "opacity-50 cursor-not-allowed",
                      !disabled && !isResponding && "cursor-pointer",
                    );
                    const content = (
                      <>
                        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                          <span className="text-sm font-medium">
                            {option.label}
                          </span>
                          {option.description &&
                          option.description !== option.label ? (
                            <span className="text-muted-foreground text-2xs">
                              {option.description}
                            </span>
                          ) : null}
                        </div>
                        {isSelected ? (
                          <CheckIcon className="size-3.5 shrink-0 text-primary" />
                        ) : shortcutKey !== null ? (
                          <Kbd
                            keys={String(shortcutKey)}
                            className="shrink-0"
                          />
                        ) : null}
                      </>
                    );
                    return (
                      <button
                        key={`${activeQuestion.id}:${optionValue}`}
                        type="button"
                        disabled={disabled || isResponding}
                        onClick={() => {
                          handleOptionSelection(activeQuestion.id, optionValue);
                        }}
                        className={className}
                      >
                        {content}
                      </button>
                    );
                  })}
                </div>
              </ComposerBanner.Body>
            </ComposerBanner.Scroll>
          </div>
        )}
      </div>
    );
  },
);
