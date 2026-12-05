import type { AssistantCitation } from "@bb-box/agents-shared/types";
import {
  assistantCitationLabel,
  serializeAssistantCitation,
} from "@bb-box/agents-shared/assistantCitations";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, PencilIcon, QuoteIcon } from "~/lib/icons";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import {
  findAssistantCitationSourceAnchor,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  assistantCitationHash,
  assistantCitationNavigation,
} from "../../lib/assistantCitationNavigation";
import { cn } from "~/lib/utils";
import {
  ContextChip,
  ContextChipAction,
  ContextChipLabel,
} from "../ContextChip";
import { ContextChipPopover, outsideEditor } from "../contextChipParts";
import { Button } from "@astryxdesign/core/Button";
import { Popover } from "@astryxdesign/core/Popover";
import { createPortal } from "react-dom";
import { getVirtualizedScrollFadeClassName } from "../common/scrollFade";
import { AssistantCitationCommentEditor } from "./AssistantCitationCommentEditor";
import { resolveAssistantCitationCommentDismissal } from "./assistantCitationCommentDismissal";
import { observeAssistantCitationCommentSource } from "./AssistantCitationSource";
import { composerFloatingLayerProps } from "./composerEventScope";
import { observeResize } from "~/lib/observeResize";

export function AssistantCitationChip({
  citation,
  composer = false,
  commentEditor,
}: {
  citation: AssistantCitation;
  composer?: boolean;
  commentEditor?: {
    open: boolean;
    sourceAnchor?: AssistantCitationSourceAnchor | undefined;
    onOpenChange: (open: boolean) => void;
    onCancel?: () => void;
    onSave: (comment: string) => boolean;
    onSaveAndSend?: (comment: string) => boolean;
    onDraftChange?: (comment: string) => void;
    onRestoreFocus?: () => void;
  };
}) {
  const navigate = useNavigate();
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const commentPopupRef = useRef<HTMLDivElement>(null);
  const draftCommentRef = useRef<string | null>(null);
  const [unavailableSourceAnchor, setUnavailableSourceAnchor] =
    useState<AssistantCitationSourceAnchor | null>(null);
  const commentOpen = commentEditor?.open ?? false;
  const sourceAnchor = commentEditor?.sourceAnchor;
  const activeSourceAnchor =
    sourceAnchor === unavailableSourceAnchor ? undefined : sourceAnchor;
  useEffect(() => {
    if (!commentOpen) draftCommentRef.current = null;
  }, [commentOpen]);
  const settleDraftOnClose = (reason: string): boolean => {
    const dismissal = resolveAssistantCitationCommentDismissal({
      reason,
      draft: draftCommentRef.current,
      savedComment: citation.comment,
    });
    if (dismissal.kind === "commit")
      return commentEditor?.onSave(dismissal.comment) ?? true;
    return dismissal.kind !== "keep-open";
  };
  const onSourceUnavailable = useEffectEvent(() => {
    if (!sourceAnchor) return;
    if (settleDraftOnClose("none")) {
      commentEditor?.onOpenChange(false);
    } else {
      setUnavailableSourceAnchor(sourceAnchor);
    }
  });
  useEffect(() => {
    if (!commentOpen || sourceAnchor === unavailableSourceAnchor) return;
    const anchor =
      sourceAnchor ?? findAssistantCitationSourceAnchor(document, citation);
    if (!anchor) return;
    return observeAssistantCitationCommentSource({
      anchor,
      citation,
      onUnavailable: onSourceUnavailable,
    });
  }, [citation, commentOpen, sourceAnchor, unavailableSourceAnchor]);
  // The editor hangs off the cited text while it is on screen, else off the chip's pencil.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sourceAnchorRef = useRef<HTMLSpanElement>(null);
  const sourceRect = useSourceRangeRect(
    commentOpen ? activeSourceAnchor : undefined,
  );
  const settleOnOutsidePress = useEffectEvent(() => {
    if (settleDraftOnClose("outside-press")) commentEditor?.onOpenChange(false);
  });
  const restoreFocus = useEffectEvent(() => commentEditor?.onRestoreFocus?.());
  // A press outside the editor (and its chip) settles the draft: saved, kept open when too
  // long, or dropped.
  useEffect(() => {
    if (!commentOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        commentPopupRef.current?.contains(target) ||
        triggerRef.current?.contains(target)
      )
        return;
      if (
        target instanceof Element &&
        target.closest("[popover], [role='menu'], dialog")
      )
        return;
      settleOnOutsidePress();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", onPointerDown, true);
  }, [commentOpen]);
  // Focus goes to the comment on open, and back to the composer on close when it was left
  // in the editor (or nowhere).
  useEffect(() => {
    if (!commentOpen) return;
    const frame = requestAnimationFrame(() =>
      commentInputRef.current?.focus({ preventScroll: true }),
    );
    return () => {
      cancelAnimationFrame(frame);
      const activeElement = document.activeElement;
      if (
        activeElement === document.body ||
        activeElement === null ||
        (commentPopupRef.current?.contains(activeElement) ?? false)
      ) {
        restoreFocus();
      }
    };
  }, [commentOpen]);
  const label = assistantCitationLabel(citation);
  const sourceLinkProps = {
    to: "/$threadId" as const,
    params: { threadId: citation.threadId },
    hash: assistantCitationHash(citation),
    "data-markdown-copy": serializeAssistantCitation(citation),
    resetScroll: false,
    onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      void navigate(assistantCitationNavigation(citation));
    },
  };
  const composerSourceLink = (
    <Link
      {...sourceLinkProps}
      className="inline-flex h-full min-w-0 items-center gap-[0.33em] rounded-sm text-inherit no-underline focus-visible:outline-2 focus-visible:outline-foreground"
      aria-label={`View cited assistant text: ${label}`}
    >
      <QuoteIcon aria-hidden="true" />
      <ContextChipLabel className="max-w-[16em]">{label}</ContextChipLabel>
    </Link>
  );
  if (!composer) {
    return (
      <ContextChipPopover
        kind="citation"
        icon={<QuoteIcon />}
        label={label}
        accessibleLabel={`Quoted assistant text: ${label}`}
        copyMarkdown={serializeAssistantCitation(citation)}
      >
        <div className="flex max-h-[calc(var(--available-height)_-_1rem_-_2px)] flex-col items-start gap-3 p-1 text-sm">
          <AssistantCitationQuote citation={citation} />
          <Button
            label="Go to source"
            variant="secondary"
            size="sm"
            icon={<ArrowUpRightIcon aria-hidden="true" className="size-3.5" />}
            onClick={() => void navigate(assistantCitationNavigation(citation))}
          />
        </div>
      </ContextChipPopover>
    );
  }
  return (
    <ContextChip
      kind="citation"
      contentEditable={false}
      data-assistant-citation-chip="true"
      data-markdown-copy={serializeAssistantCitation(citation)}
    >
      {composerSourceLink}
      {commentEditor ? (
        <>
          <ContextChipAction
            ref={triggerRef}
            aria-label={
              citation.comment
                ? "Edit citation comment"
                : "Add comment to citation"
            }
            aria-expanded={commentEditor.open}
            data-citation-comment-trigger="true"
            onClick={() => {
              if (!commentEditor.open) commentEditor.onOpenChange(true);
              else if (settleDraftOnClose("trigger-press"))
                commentEditor.onOpenChange(false);
            }}
          >
            <PencilIcon aria-hidden="true" />
          </ContextChipAction>
          {sourceRect
            ? createPortal(
                <span
                  ref={sourceAnchorRef}
                  aria-hidden="true"
                  className="pointer-events-none invisible fixed"
                  style={{
                    left: sourceRect.left,
                    top: sourceRect.top,
                    width: sourceRect.width,
                    height: sourceRect.height,
                  }}
                />,
                document.body,
              )
            : null}
          {outsideEditor(
            <Popover
              anchorRef={
                (sourceRect
                  ? sourceAnchorRef
                  : triggerRef) as RefObject<HTMLElement>
              }
              isOpen={commentEditor.open}
              onOpenChange={(open) => {
                if (!open && !settleDraftOnClose("escape-key")) return;
                commentEditor.onOpenChange(open);
              }}
              hasLightDismiss={false}
              hasAutoFocus={false}
              isModal={false}
              placement={sourceRect ? "below" : "above"}
              alignment="end"
              width={320}
              padding={2}
              label="Citation comment"
              content={
                <div
                  {...composerFloatingLayerProps}
                  ref={commentPopupRef}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  {commentEditor.open ? (
                    <AssistantCitationCommentEditor
                      key={serializeAssistantCitation(citation)}
                      citation={citation}
                      inputRef={commentInputRef}
                      onDraftChange={(comment) => {
                        draftCommentRef.current = comment;
                        commentEditor.onDraftChange?.(comment);
                      }}
                      onSubmit={(comment) => {
                        if (!commentEditor.onSave(comment)) return false;
                        commentEditor.onOpenChange(false);
                        return true;
                      }}
                      {...(commentEditor.onSaveAndSend
                        ? {
                            onSubmitAndSend: (comment: string) => {
                              if (!commentEditor.onSaveAndSend?.(comment))
                                return false;
                              commentEditor.onOpenChange(false);
                              return true;
                            },
                          }
                        : {})}
                      onCancel={() => {
                        if (commentEditor.onCancel) {
                          commentEditor.onCancel();
                        } else {
                          commentEditor.onOpenChange(false);
                        }
                      }}
                    />
                  ) : null}
                </div>
              }
            />,
          )}
        </>
      ) : null}
    </ContextChip>
  );
}

function AssistantCitationQuote({ citation }: { citation: AssistantCitation }) {
  const [fade, setFade] = useState({ top: false, bottom: false });
  const updateFade = (element: HTMLElement) => {
    const top = element.scrollTop > 1;
    const bottom =
      element.scrollHeight - element.clientHeight - element.scrollTop > 1;
    setFade((current) =>
      current.top === top && current.bottom === bottom
        ? current
        : { top, bottom },
    );
  };
  const observeFade = (element: HTMLDivElement | null) =>
    element ? observeResize(element, () => updateFade(element)) : undefined;
  return (
    <div
      ref={observeFade}
      onScroll={(event) => updateFade(event.currentTarget)}
      className={cn(
        "max-h-64 min-h-0 space-y-3 self-stretch overflow-y-auto whitespace-pre-wrap wrap-break-word",
        getVirtualizedScrollFadeClassName(fade),
      )}
    >
      <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
        {citation.text}
      </blockquote>
      {citation.comment ? <p>{citation.comment}</p> : null}
    </div>
  );
}

/** Where the cited text's last line is on screen, kept current while the page scrolls. */
function useSourceRangeRect(anchor: AssistantCitationSourceAnchor | undefined) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (!anchor) {
      setRect(null);
      return;
    }
    const measure = () => {
      const rects = anchor.range.getClientRects();
      setRect(
        rects.item(rects.length - 1) ?? anchor.range.getBoundingClientRect(),
      );
    };
    measure();
    window.addEventListener("scroll", measure, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, { capture: true });
      window.removeEventListener("resize", measure);
    };
  }, [anchor]);
  return rect;
}
