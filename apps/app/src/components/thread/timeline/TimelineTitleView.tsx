import {
  Fragment,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  assertNever,
  durationToCompactString,
  formatDiffStatsText,
  type TimelineTitle,
  type TimelineTitleAction,
  type TimelineTitleDecoration,
  type TimelineTitleSegment,
  type TimelineTitleSegmentAccent,
  type TimelineTitleTone,
} from "@bb/thread-view";
import { useActivityMotion } from "@bb/shared-ui/activity-motion";
import { cn } from "@bb/shared-ui/lib/utils";
import { Icon } from "@bb/shared-ui/icon";
import { DiffStatsTally } from "@bb/shared-ui/diff-stats-tally";
import { RouteAnchor } from "@/components/ui/app-route-anchor.js";
import { LiveDurationText } from "@bb/shared-ui/live-duration-text";
import {
  ThreadTitleMentions,
  useResolveThreadTitle,
  useThreadRoutePath,
} from "@/components/mentions/ThreadTitleMentions";
import {
  ConversationMessageOverflowToggle,
  useIsOverflowing,
} from "./conversation-message-overflow.js";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";

export type TimelineTitleActionResolver = (
  action: TimelineTitleAction,
) => (() => void) | null;

interface TimelineTitleViewProps {
  title: TimelineTitle;
  onTitleAction?: TimelineTitleActionResolver;
  wrap?: boolean;
}

function emToneClass(tone: TimelineTitleTone): string {
  switch (tone) {
    case "default":
      return "font-medium text-foreground opacity-70";
    case "summary":
      return "text-subtle-foreground";
    case "warning":
      return "font-medium text-foreground";
    default:
      return assertNever(tone);
  }
}

function accentToneClass(
  accent: TimelineTitleSegmentAccent,
  em: boolean,
): string {
  switch (accent) {
    case "muted":
      return "text-muted-foreground";
    case "subtle":
      return "text-subtle-foreground";
    case "file":
      return em ? "font-medium text-timeline-accent" : "text-timeline-accent";
    default:
      return assertNever(accent);
  }
}

function plainToneClass(tone: TimelineTitleTone): string {
  switch (tone) {
    case "default":
      return "text-muted-foreground";
    case "summary":
      return "text-subtle-foreground";
    case "warning":
      return "text-foreground";
    default:
      return assertNever(tone);
  }
}

function badgeToneClass(tone: "neutral" | "destructive"): string {
  return tone === "destructive"
    ? "text-destructive-text"
    : "text-muted-foreground";
}

const STATUS_DECORATION_TONE_CLASS = "text-subtle-foreground";
const STATUS_DECORATION_TEXT_CLASS = cn(
  "font-mono text-xs font-normal leading-none",
  STATUS_DECORATION_TONE_CLASS,
);

function renderStatusDecorationText(
  text: string,
  className?: string,
): ReactNode {
  return (
    <span
      className={cn(
        STATUS_DECORATION_TEXT_CLASS,
        "ml-px opacity-75",
        className,
      )}
    >
      {text}
    </span>
  );
}

function segmentContent(segment: TimelineTitleSegment): ReactNode {
  return segment.link?.kind === "thread" ? (
    <ThreadTitleMentions title={segment.text} />
  ) : (
    segment.text
  );
}

function TimelineTitleSegmentView({
  segment,
  tone,
  interactive,
  wrap,
}: {
  segment: TimelineTitleSegment;
  tone: TimelineTitleTone;
  interactive: {
    onClick: (() => void) | null;
    linkHref: string | null;
  };
  wrap: boolean;
}) {
  const {
    attach,
    className: shineClassName,
    "data-motion": dataMotion,
  } = useActivityMotion("shine", segment.shimmer);
  const widthClass = wrap
    ? "whitespace-pre-wrap"
    : segment.truncate
      ? "min-w-0 overflow-hidden text-ellipsis whitespace-pre"
      : "shrink-0 whitespace-pre";
  const toneClass =
    segment.accent !== undefined
      ? accentToneClass(segment.accent, segment.em)
      : segment.em
        ? emToneClass(tone)
        : plainToneClass(tone);
  const baseClass = cn(widthClass, toneClass, shineClassName);

  if (interactive.linkHref !== null) {
    const href = interactive.linkHref;
    return (
      <RouteAnchor
        ref={attach}
        data-motion={dataMotion}
        href={href}
        className={cn(
          baseClass,
          "cursor-pointer text-left underline underline-offset-2 focus-visible:outline-none",
        )}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          event.stopPropagation();
        }}
        onKeyDown={(event: KeyboardEvent<HTMLAnchorElement>) => {
          if (isNonImeKey(event, "Enter") || event.key === " ") {
            event.stopPropagation();
          }
        }}
      >
        {segmentContent(segment)}
      </RouteAnchor>
    );
  }

  if (segment.em && interactive.onClick) {
    const onClick = interactive.onClick;
    return (
      <span
        ref={attach}
        data-motion={dataMotion}
        role="link"
        tabIndex={0}
        className={cn(
          baseClass,
          "cursor-pointer text-left underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none",
        )}
        onClick={(event: MouseEvent<HTMLSpanElement>) => {
          event.stopPropagation();
          onClick();
        }}
        onKeyDown={(event: KeyboardEvent<HTMLSpanElement>) => {
          if (isNonImeKey(event, "Enter") || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            onClick();
          }
        }}
      >
        {segmentContent(segment)}
      </span>
    );
  }

  return (
    <span ref={attach} data-motion={dataMotion} className={baseClass}>
      {segmentContent(segment)}
    </span>
  );
}

function renderDecoration(
  decoration: TimelineTitleDecoration,
  index: number,
  tone: TimelineTitleTone,
): ReactNode {
  const baseClass = cn("shrink-0 whitespace-pre", plainToneClass(tone));

  switch (decoration.kind) {
    case "duration": {
      const durationClass = decoration.em
        ? cn("shrink-0 whitespace-pre tabular-nums", emToneClass(tone))
        : cn(baseClass, "tabular-nums");
      return (
        <span key={index} className={durationClass}>
          {decoration.completedAt !== null ? (
            durationToCompactString(
              decoration.completedAt - decoration.startedAt,
            )
          ) : (
            <LiveDurationText startedAt={decoration.startedAt} />
          )}
        </span>
      );
    }
    case "status":
    case "summary-status": {
      if (decoration.kind === "status") {
        const durationText =
          decoration.durationMs === null
            ? null
            : durationToCompactString(decoration.durationMs);
        return (
          <span
            key={index}
            className={cn(
              "shrink-0 whitespace-pre",
              STATUS_DECORATION_TONE_CLASS,
              "inline-flex items-baseline gap-1",
            )}
          >
            {durationText ? (
              <span className="tabular-nums">{durationText}</span>
            ) : null}
            {renderStatusDecorationText(
              decoration.status,
              decoration.status === "error" && decoration.emphasis
                ? "text-destructive-text"
                : undefined,
            )}
          </span>
        );
      }

      const parts: string[] = [];
      if (decoration.errorCount > 0) {
        parts.push(
          `${decoration.errorCount} ${
            decoration.errorCount === 1 ? "error" : "errors"
          }`,
        );
      }
      if (decoration.interruptedCount > 0) {
        parts.push(`${decoration.interruptedCount} interrupted`);
      }
      const text = parts.join(", ");
      if (text.length === 0) return null;
      return (
        <span key={index} className="shrink-0 whitespace-pre">
          {renderStatusDecorationText(text)}
        </span>
      );
    }
    case "diff-stats": {
      if (tone === "summary") {
        const text = formatDiffStatsText({
          added: decoration.added,
          removed: decoration.removed,
          hideZero: true,
        });
        if (text.length === 0) return null;
        return (
          <span key={index} className={baseClass}>
            {text}
          </span>
        );
      }
      return (
        <DiffStatsTally
          key={index}
          insertions={decoration.added}
          deletions={decoration.removed}
          hideZero
          className="shrink-0"
        />
      );
    }
    case "badge": {
      const badgeClass = badgeToneClass(decoration.tone);
      return (
        <span
          key={index}
          className="inline-flex shrink-0 items-center self-center align-middle"
          title={decoration.hint}
        >
          <Icon
            name={decoration.glyph}
            className={cn("size-3.5", badgeClass)}
            aria-label={decoration.hint}
          />
        </span>
      );
    }
    default:
      return assertNever(decoration);
  }
}

export function TimelineTitleView({
  title,
  onTitleAction,
  wrap = false,
}: TimelineTitleViewProps) {
  const onClick =
    title.action && onTitleAction ? onTitleAction(title.action) : null;
  const resolveTitle = useResolveThreadTitle();
  const threadRoutePath = useThreadRoutePath();
  const plainTitle = title.segments.some((segment) => segment.link)
    ? resolveTitle(title.plain)
    : title.plain;

  return (
    <span
      className={cn(
        "min-w-0 max-w-full text-sm leading-5",
        wrap
          ? "whitespace-pre-wrap [overflow-wrap:anywhere]"
          : "inline-flex items-baseline gap-1 overflow-hidden whitespace-nowrap",
      )}
      title={plainTitle}
    >
      {title.segments.map((segment, index) => {
        const linkHref = segment.link
          ? threadRoutePath(segment.link.threadId, undefined, null)
          : null;
        return (
          <Fragment key={`segment-${index}`}>
            {index > 0 ? " " : null}
            <TimelineTitleSegmentView
              segment={segment}
              tone={title.tone}
              interactive={{ onClick, linkHref }}
              wrap={wrap}
            />
          </Fragment>
        );
      })}
      {title.decorations.map((decoration, index) => (
        <Fragment key={`decoration-${index}`}>
          {" "}
          {renderDecoration(decoration, index, title.tone)}
        </Fragment>
      ))}
    </span>
  );
}

export function ExpandableTimelineTitle(props: TimelineTitleViewProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const overflowing = useIsOverflowing({
    axis: "vertical",
    elementRef: ref,
    enabled: !expanded,
    measurementKey: props.title.plain,
  });

  return (
    <span className="block min-w-0 flex-1">
      <span
        ref={ref}
        className={cn("block text-sm leading-5", !expanded && "line-clamp-2")}
      >
        <TimelineTitleView {...props} wrap />
      </span>
      {expanded || overflowing ? (
        <ConversationMessageOverflowToggle
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      ) : null}
    </span>
  );
}
