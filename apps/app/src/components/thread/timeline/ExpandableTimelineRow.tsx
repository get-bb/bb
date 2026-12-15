import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { TimelineTitle } from "@bb/thread-view";
import {
  COLLAPSIBLE_HEADER_STATIC_TONE_CLASS,
  ExpandablePanel,
  getCollapsibleHeaderToneClass,
  type ExpandablePanelIntentHandlers,
} from "../../ui/disclosure.js";
import type { IconName } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { useTimelinePositionKeeper } from "./TimelineWindowedItems.js";
import { useTimelineReasoningExpansion } from "./TimelineReasoningExpansion.js";
import {
  TIMELINE_ROW_HEADER_CONTENT_CLASS_NAME,
  TimelineLeadingIcon,
  timelineRowHeaderClassName,
  timelineRowHorizontalPaddingClassName,
  type TimelineRowHorizontalPadding,
} from "./TimelineRowHeader.js";
import {
  TimelineTitleView,
  type TimelineTitleActionResolver,
} from "./TimelineTitleView.js";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";

interface ExpandableTimelineRowProps {
  reasoningExpansionKey?: string;
  autoExpanded?: boolean;
  forceExpanded?: boolean;
  terminalAutoExpanded?: boolean;
  renderBody: () => ReactNode;
  title: TimelineTitle;
  titleContent?: ReactNode;
  collapsedPreview?: ReactNode;
  expandable?: boolean;
  horizontalPadding?: TimelineRowHorizontalPadding;
  leadingIcon?: IconName;
  leadingIconFallback?: IconName;
  leadingIconUrl?: string;
  leadingIconStyle?: CSSProperties;
  headerClassName?: string;
  summaryClassName?: string;
  onTitleAction?: TimelineTitleActionResolver;
  onIntent?: () => void;
}

type CollapsedPreviewClickEvent = MouseEvent<HTMLDivElement>;
type CollapsedPreviewFocusEvent = FocusEvent<HTMLDivElement>;
type CollapsedPreviewKeyboardEvent = KeyboardEvent<HTMLDivElement>;

interface InteractivePreviewTargetArgs {
  currentTarget: HTMLDivElement;
  target: EventTarget | null;
}

function headerToneClass(title: TimelineTitle, isExpanded: boolean): string {
  if (title.tone === "summary") {
    return "text-subtle-foreground transition-colors hover:text-muted-foreground focus-visible:text-muted-foreground";
  }
  return getCollapsibleHeaderToneClass(isExpanded);
}

function isInteractivePreviewTarget({
  currentTarget,
  target,
}: InteractivePreviewTargetArgs): boolean {
  if (!(target instanceof Element) || target === currentTarget) {
    return false;
  }
  return target.closest("a,button,input,select,textarea") !== null;
}

const HOVER_INTENT_DELAY_MS = 80;

function useRowIntentHandlers(
  onIntent: (() => void) | undefined,
): ExpandablePanelIntentHandlers | undefined {
  const hoverTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    },
    [],
  );
  if (onIntent === undefined) {
    return undefined;
  }
  const cancelHover = (): void => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };
  return {
    onPointerEnter: (event) => {
      if (event.pointerType !== "mouse") {
        return;
      }
      cancelHover();
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        onIntent();
      }, HOVER_INTENT_DELAY_MS);
    },
    onPointerLeave: cancelHover,
    onPointerDown: () => {
      cancelHover();
      onIntent();
    },
    onFocus: onIntent,
  };
}

function ExpandableTimelineRowComponent({
  autoExpanded = false,
  collapsedPreview,
  expandable = true,
  forceExpanded = false,
  headerClassName,
  horizontalPadding = "default",
  onIntent,
  leadingIcon,
  leadingIconFallback,
  leadingIconUrl,
  leadingIconStyle,
  onTitleAction,
  renderBody,
  reasoningExpansionKey,
  summaryClassName,
  terminalAutoExpanded = false,
  title,
  titleContent,
}: ExpandableTimelineRowProps) {
  const [manualExpansionOverride, setManualExpansionOverride] =
    useTimelineReasoningExpansion(reasoningExpansionKey);
  const [terminalAutoExpandedLatch, setTerminalAutoExpandedLatch] =
    useState(terminalAutoExpanded);
  const [collapsedPreviewActive, setCollapsedPreviewActive] = useState(false);
  if (terminalAutoExpanded && !terminalAutoExpandedLatch) {
    setTerminalAutoExpandedLatch(true);
  }
  const isExpanded =
    expandable &&
    (forceExpanded ||
      (manualExpansionOverride ??
        (autoExpanded || terminalAutoExpanded || terminalAutoExpandedLatch)));
  const [previewResetExpanded, setPreviewResetExpanded] = useState(isExpanded);
  if (previewResetExpanded !== isExpanded) {
    setPreviewResetExpanded(isExpanded);
    if (isExpanded) {
      setCollapsedPreviewActive(false);
    }
  }
  const intentHandlers = useRowIntentHandlers(onIntent);
  const horizontalPaddingClass =
    timelineRowHorizontalPaddingClassName(horizontalPadding);
  const positionKeeper = useTimelinePositionKeeper();
  const summaryRef = useRef<HTMLSpanElement>(null);
  const handleToggle = useCallback((): void => {
    const row = summaryRef.current?.closest<HTMLElement>(
      "[data-timeline-row-id]",
    );
    if (row && !forceExpanded) positionKeeper?.hold(row, "top");
    setManualExpansionOverride(!isExpanded);
  }, [forceExpanded, isExpanded, positionKeeper, setManualExpansionOverride]);
  const handleCollapsedPreviewClick = useCallback(
    (event: CollapsedPreviewClickEvent): void => {
      if (
        isInteractivePreviewTarget({
          currentTarget: event.currentTarget,
          target: event.target,
        })
      ) {
        return;
      }
      handleToggle();
    },
    [handleToggle],
  );
  const handleCollapsedPreviewKeyDown = useCallback(
    (event: CollapsedPreviewKeyboardEvent): void => {
      if (event.target !== event.currentTarget) {
        return;
      }
      if (!isNonImeKey(event, "Enter") && event.key !== " ") {
        return;
      }
      event.preventDefault();
      handleToggle();
    },
    [handleToggle],
  );
  const handleCollapsedPreviewBlur = useCallback(
    (event: CollapsedPreviewFocusEvent): void => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return;
      }
      setCollapsedPreviewActive(false);
    },
    [],
  );

  return (
    <ExpandablePanel
      animate={manualExpansionOverride !== null || forceExpanded}
      intentHandlers={intentHandlers}
      isExpanded={isExpanded}
      onToggle={expandable ? handleToggle : undefined}
      headerToneClass={
        expandable
          ? headerToneClass(title, isExpanded)
          : COLLAPSIBLE_HEADER_STATIC_TONE_CLASS
      }
      collapsedContent={
        collapsedPreview ? (
          <div
            className={cn(
              horizontalPaddingClass,
              "pb-1 pt-0.5",
              expandable ? "cursor-pointer focus-visible:outline-none" : null,
            )}
            role={expandable ? "button" : undefined}
            tabIndex={expandable ? 0 : undefined}
            aria-expanded={expandable ? isExpanded : undefined}
            onClick={expandable ? handleCollapsedPreviewClick : undefined}
            onMouseEnter={
              expandable ? () => setCollapsedPreviewActive(true) : undefined
            }
            onMouseLeave={
              expandable ? () => setCollapsedPreviewActive(false) : undefined
            }
            onFocus={
              expandable ? () => setCollapsedPreviewActive(true) : undefined
            }
            onBlur={expandable ? handleCollapsedPreviewBlur : undefined}
            onKeyDown={expandable ? handleCollapsedPreviewKeyDown : undefined}
          >
            {collapsedPreview}
          </div>
        ) : null
      }
      summaryContent={
        <span
          ref={summaryRef}
          className={cn(
            "inline-flex min-w-0 max-w-full items-center gap-1.5",
            summaryClassName,
          )}
        >
          <TimelineLeadingIcon
            icon={leadingIcon}
            fallback={leadingIconFallback}
            iconUrl={leadingIconUrl}
            style={leadingIconStyle}
          />
          {titleContent ?? (
            <TimelineTitleView title={title} onTitleAction={onTitleAction} />
          )}
        </span>
      }
      summaryContentClassName={TIMELINE_ROW_HEADER_CONTENT_CLASS_NAME}
      forceHeaderChevronVisible={
        expandable && !isExpanded && collapsedPreviewActive
      }
      className="w-full"
      headerClassName={cn(
        timelineRowHeaderClassName(horizontalPadding),
        headerClassName,
      )}
      contentClassName={cn(horizontalPaddingClass, "pb-1 pt-0.5")}
      renderBody={renderBody}
    />
  );
}

export const ExpandableTimelineRow = memo(ExpandableTimelineRowComponent);
