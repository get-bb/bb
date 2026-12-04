import { MessageCircle, Trash2 } from "~/lib/icons";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { TextArea } from "@astryxdesign/core/TextArea";

import { isCommentSubmitShortcut } from "./commentSubmitShortcut";

interface DiffCommentSecondaryAction {
  readonly label: string;
  readonly icon?: ReactNode;
  readonly allowEmpty?: boolean;
  readonly onAction: (text: string) => void;
}

interface DiffCommentAnnotationProps {
  kind: "draft" | "comment";
  rangeLabel: string;
  text: string;
  onTextChange?: (text: string) => void;
  onCancel: () => void;
  onComment: (text: string) => void;
  onDelete?: () => void;
  placeholder?: string;
  submitLabel?: string;
  pending?: boolean;
  secondaryAction?: DiffCommentSecondaryAction;
  focusOnMount?: boolean;
}

export function DiffCommentAnnotation({
  kind,
  rangeLabel,
  text,
  onTextChange,
  onCancel,
  onComment,
  onDelete,
  placeholder = "Add a comment…",
  submitLabel = "Comment",
  pending = false,
  secondaryAction,
  focusOnMount = true,
}: DiffCommentAnnotationProps) {
  const [localDraftText, setLocalDraftText] = useState("");
  const displayedText =
    kind === "draft" && !onTextChange ? localDraftText : text;
  const trimmedText = displayedText.trim();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    if (kind !== "draft" || !focusOnMount) return;
    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusOnMount, kind]);

  if (kind === "comment") {
    return (
      <div
        data-diff-comment-annotation
        className="group/comment flex min-w-0 items-start gap-2.5 border-s-2 border-border bg-muted px-3 py-2.5 font-sans text-foreground selection:bg-primary selection:text-primary-foreground"
        contentEditable={false}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <MessageCircle
          className="size-3.5 h-5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm leading-5">
          {displayedText}
        </p>
        {onDelete ? (
          <span className="-my-1 -mr-1 flex shrink-0 opacity-0 transition-opacity group-hover/comment:opacity-100 focus-within:opacity-100 max-sm:opacity-100">
            <IconButton
              label="Delete comment"
              variant="ghost"
              size="sm"
              icon={<Trash2 className="size-3.5" />}
              onClick={onDelete}
            />
          </span>
        ) : null}
      </div>
    );
  }

  // Editable file annotations inherit Pierre's transparent native caret and selection.
  // Comments use a native textarea, so they need their own visible text feedback.
  return (
    <div
      data-diff-comment-annotation
      className="px-3 py-2 font-sans text-foreground caret-foreground selection:bg-primary selection:text-primary-foreground"
      contentEditable={false}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <TextArea
        ref={textareaRef}
        hasAutoFocus={focusOnMount}
        size="sm"
        rows={2}
        value={displayedText}
        placeholder={placeholder}
        label={`Comment on lines ${rangeLabel}`}
        isLabelHidden
        onChange={(value) => (onTextChange ?? setLocalDraftText)(value)}
        onFocus={(event) => {
          const end = event.currentTarget.value.length;
          event.currentTarget.setSelectionRange(end, end);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (isCommentSubmitShortcut(event, trimmedText, pending)) {
            event.preventDefault();
            onComment(trimmedText);
          }
        }}
      />
      <div className="mt-1.5 flex items-center gap-1">
        <span className="mr-auto text-xs text-muted-foreground">
          ⌘/Ctrl Enter to send
        </span>
        <Button label="Cancel" variant="ghost" size="sm" onClick={onCancel} />
        {secondaryAction ? (
          <Button
            label={secondaryAction.label}
            size="sm"
            variant="secondary"
            icon={secondaryAction.icon}
            isDisabled={!secondaryAction.allowEmpty && !trimmedText}
            onClick={() => secondaryAction.onAction(trimmedText)}
          />
        ) : null}
        <Button
          label={submitLabel}
          size="sm"
          variant="primary"
          isLoading={pending}
          isDisabled={!trimmedText}
          onClick={() => onComment(trimmedText)}
        />
      </div>
    </div>
  );
}
