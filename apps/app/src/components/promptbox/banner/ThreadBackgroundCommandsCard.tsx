import { useLayoutEffect, useRef, useState } from "react";
import {
  isBackgroundAgentTaskType,
  isBackgroundScriptTaskType,
} from "@bb/domain";
import type { TimelineWorkflowWorkRow } from "@bb/server-contract";
import {
  PROMPT_STACK_CARD_HEADER_BUTTON_CLASS,
  PROMPT_STACK_CARD_ROW_HEIGHT,
  PromptStackCard,
} from "@/components/promptbox/banner/PromptStackCard";
import { ExpandableLine } from "@/components/ui/expandable-line";
import { LiveDurationText } from "@/components/thread/timeline/LiveDurationText";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { ActivityRowIcon, ActivityRowText } from "@bb/shared-ui/activity-row";
import {
  activityMetaClass,
  activityRowClass,
} from "@bb/shared-ui/activity-row-styles";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
  PromptStackHoverChevron,
  useDisclosureFocusHandoff,
  AnimatedDisclosureBody,
} from "@bb/shared-ui/prompt-stack-disclosure";

const BODY_ID = "thread-background-commands-card-body";
const TOGGLE_ID = "thread-background-commands-card-toggle";
const COMPACT_PROMPT_SHELL_MAX_WIDTH_REM = 34;
const DEFAULT_ROOT_FONT_SIZE_PX = 16;

function isCompactPromptShellWidth(width: number): boolean {
  const parsedRootFontSize =
    typeof window === "undefined"
      ? Number.NaN
      : Number.parseFloat(
          window.getComputedStyle(document.documentElement).fontSize,
        );
  const rootFontSize = Number.isFinite(parsedRootFontSize)
    ? parsedRootFontSize
    : DEFAULT_ROOT_FONT_SIZE_PX;
  return width <= COMPACT_PROMPT_SHELL_MAX_WIDTH_REM * rootFontSize;
}

type BackgroundActivityKind = "agent" | "command" | "script";

interface BackgroundActivityDisplay {
  icon: "Code" | "Terminal" | "UserRoundPlus";
  label: string;
  runningPrefix: string;
}

const BACKGROUND_ACTIVITY_DISPLAY: Record<
  BackgroundActivityKind,
  BackgroundActivityDisplay & { groupLabel: string; noun: string }
> = {
  agent: {
    icon: "UserRoundPlus",
    label: "Background agent",
    runningPrefix: "Running background agent:",
    groupLabel: "Background agents",
    noun: "background agent",
  },
  command: {
    icon: "Terminal",
    label: "Background command",
    runningPrefix: "Running background command:",
    groupLabel: "Background commands",
    noun: "background command",
  },
  script: {
    icon: "Code",
    label: "Background script",
    runningPrefix: "Running background script:",
    groupLabel: "Background scripts",
    noun: "background script",
  },
};

function backgroundActivityKind(
  row: TimelineWorkflowWorkRow,
): BackgroundActivityKind {
  if (isBackgroundAgentTaskType(row.taskType)) {
    return "agent";
  }
  return isBackgroundScriptTaskType(row.taskType) ? "script" : "command";
}

function backgroundActivityDisplay(
  row: TimelineWorkflowWorkRow,
): BackgroundActivityDisplay {
  return BACKGROUND_ACTIVITY_DISPLAY[backgroundActivityKind(row)];
}

function sharedBackgroundActivityKind(
  rows: readonly TimelineWorkflowWorkRow[],
): BackgroundActivityKind | null {
  const kinds = new Set(rows.map(backgroundActivityKind));
  const [only] = kinds;
  return kinds.size === 1 && only !== undefined ? only : null;
}

function backgroundActivityGroupLabel(
  rows: readonly TimelineWorkflowWorkRow[],
): string {
  const kind = sharedBackgroundActivityKind(rows);
  return kind === null
    ? "Background activity"
    : BACKGROUND_ACTIVITY_DISPLAY[kind].groupLabel;
}

function BackgroundScriptDetails({ row }: { row: TimelineWorkflowWorkRow }) {
  const script = row.script;
  const outputRef = useRef<HTMLPreElement>(null);
  const output = script?.outputTail ?? null;
  useLayoutEffect(() => {
    const element = outputRef.current;
    if (element !== null) {
      element.scrollTop = element.scrollHeight;
    }
  }, [output]);
  if (script === null) {
    return null;
  }
  const quiet =
    script.currentCall === null &&
    script.lastNotice === null &&
    output === null;
  return (
    <div
      className="flex min-w-0 flex-col gap-0.5 pl-8 pr-3 text-xs text-muted-foreground pointer-coarse:-mt-1"
      aria-label={`What ${row.description} is doing`}
    >
      {script.currentCall === null ? null : (
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 text-subtle-foreground">Waiting for</span>
          <span className="min-w-0 flex-1 font-mono text-2xs">
            <ExpandableLine
              fullText={script.currentCall}
              collapsedClassName="truncate pointer-coarse:-my-1.5 pointer-coarse:py-1.5"
            >
              {script.currentCall}
            </ExpandableLine>
          </span>
        </div>
      )}
      {script.lastNotice === null ? null : (
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="shrink-0 text-subtle-foreground">Said</span>
          <span className="min-w-0 line-clamp-2 break-words">
            {script.lastNotice}
          </span>
        </div>
      )}
      {output === null ? null : (
        <pre
          ref={outputRef}
          className="max-h-24 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-muted/40 px-2 py-1 font-mono text-2xs leading-snug text-muted-foreground"
          aria-label={`Output of ${row.description}`}
        >
          {output}
        </pre>
      )}
      {quiet ? (
        <span className="text-subtle-foreground">Nothing printed yet</span>
      ) : null}
    </div>
  );
}

function backgroundActivityModel(row: TimelineWorkflowWorkRow): string | null {
  return isBackgroundAgentTaskType(row.taskType) ? row.model : null;
}

function backgroundActivityAriaLabel(
  row: TimelineWorkflowWorkRow,
  label = backgroundActivityDisplay(row).label,
): string {
  const model = backgroundActivityModel(row);
  return model
    ? `${label}: ${row.description} · Model ${model}`
    : `${label}: ${row.description}`;
}

function compactBackgroundActivityLabel(
  rows: readonly TimelineWorkflowWorkRow[],
): string {
  const kind = sharedBackgroundActivityKind(rows);
  if (kind === null) {
    return `Running ${rows.length} background activities`;
  }
  return `Running ${rows.length} ${BACKGROUND_ACTIVITY_DISPLAY[kind].noun}${rows.length === 1 ? "" : "s"}`;
}

function BackgroundActivitySummary({ row }: { row: TimelineWorkflowWorkRow }) {
  const display = backgroundActivityDisplay(row);
  const model = backgroundActivityModel(row);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1 text-left">
      <span
        className={cn(
          "shrink-0 whitespace-nowrap",
          activityMetaClass("active"),
        )}
      >
        {display.runningPrefix}
      </span>
      <ActivityRowText
        state="active"
        className="min-w-0 truncate"
        title={row.description}
      >
        {row.description}
      </ActivityRowText>
      {model ? (
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-mono text-2xs",
            activityMetaClass("active"),
          )}
          title={`Model: ${model}`}
        >
          {model}
        </span>
      ) : null}
    </span>
  );
}

function StopBackgroundActivityButton({
  row,
  onStop,
}: {
  row: TimelineWorkflowWorkRow;
  onStop: (row: TimelineWorkflowWorkRow) => void;
}) {
  const label = backgroundActivityDisplay(row).label.toLowerCase();
  return (
    <Button
      type="button"
      variant="ghost"
      className="relative -my-1 -mr-1.5 size-6 shrink-0 p-0 text-subtle-foreground hover:text-destructive-text pointer-coarse:-ml-3.5 pointer-coarse:-mr-3 pointer-coarse:size-11 pointer-coarse:justify-end pointer-coarse:pr-3 [&_[data-icon-root]]:size-3"
      aria-label={`Stop ${label}: ${row.description}`}
      onClick={() => onStop(row)}
    >
      <Icon
        name="StopCircle"
        className="[&_circle]:opacity-50 [&_path]:fill-current"
        aria-hidden="true"
      />
    </Button>
  );
}

function BackgroundActivityTrailing({
  row,
  onStop,
}: {
  row: TimelineWorkflowWorkRow;
  onStop: (row: TimelineWorkflowWorkRow) => void;
}) {
  return (
    <span className="flex h-[1lh] shrink-0 items-center gap-1 whitespace-nowrap text-subtle-foreground">
      <span className="font-mono text-2xs tabular-nums">
        <LiveDurationText startedAt={row.script?.startedAt ?? row.startedAt} />
      </span>
      {row.stoppable ? (
        <StopBackgroundActivityButton row={row} onStop={onStop} />
      ) : null}
    </span>
  );
}

interface ThreadBackgroundCommandsCardProps {
  commands: TimelineWorkflowWorkRow[];
  isExpanded: boolean;
  onToggle: () => void;
  onStop: (row: TimelineWorkflowWorkRow) => void;
}

function readIsCompactCard(width: number): boolean | null {
  return width > 0 ? isCompactPromptShellWidth(width) : null;
}

export function ThreadBackgroundCommandsCard({
  commands,
  isExpanded,
  onToggle,
  onStop,
}: ThreadBackgroundCommandsCardProps) {
  const newest = commands[0];
  if (!newest) {
    return null;
  }
  return (
    <BackgroundCommandsCard
      commands={commands}
      newest={newest}
      isExpanded={isExpanded}
      onToggle={onToggle}
      onStop={onStop}
    />
  );
}

function BackgroundCommandsCard({
  commands,
  newest,
  isExpanded,
  onToggle,
  onStop,
}: ThreadBackgroundCommandsCardProps & { newest: TimelineWorkflowWorkRow }) {
  const isCompactViewport = useIsCompactViewport();
  const cardRef = useRef<HTMLElement>(null);
  const [isCompactCard, setIsCompactCard] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (card === null || typeof ResizeObserver === "undefined") return;
    setIsCompactCard(readIsCompactCard(card.getBoundingClientRect().width));
    return observeSharedResize(card, {
      read: (entry) =>
        readIsCompactCard(
          entry?.borderBoxSize?.[0]?.inlineSize ??
            card.getBoundingClientRect().width,
        ),
      write: setIsCompactCard,
    });
  }, []);
  const { triggerRef, collapseRef, onTriggerClick, onCollapseClick } =
    useDisclosureFocusHandoff(isExpanded, onToggle);
  const isCompact = isCompactCard ?? isCompactViewport;
  const showRowIcons = sharedBackgroundActivityKind(commands) === null;
  const hasScript = commands.some(
    (row) => backgroundActivityKind(row) === "script",
  );
  const canExpand = commands.length > 1 || isCompact || hasScript;
  const summaryLabel = compactBackgroundActivityLabel(commands);
  const showNewestInSummary = !isCompact && !isExpanded;
  const newestDisplay = backgroundActivityDisplay(newest);
  const groupLabel = backgroundActivityGroupLabel(commands);
  const showNewestTrailing = showNewestInSummary && commands.length === 1;

  return (
    <PromptStackCard
      rootRef={cardRef}
      ariaLabel={groupLabel}
      className="overflow-hidden"
      style={{ minHeight: PROMPT_STACK_CARD_ROW_HEIGHT }}
    >
      <div
        className={activityRowClass(
          "active",
          "flex items-center rounded-none p-0",
        )}
      >
        {canExpand ? (
          <button
            type="button"
            id={TOGGLE_ID}
            aria-expanded={isExpanded}
            aria-controls={BODY_ID}
            aria-label={
              showNewestInSummary
                ? `${summaryLabel}: ${newest.description}`
                : summaryLabel
            }
            ref={triggerRef}
            onClick={onTriggerClick}
            className={cn(
              PROMPT_STACK_CARD_HEADER_BUTTON_CLASS,
              PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
            )}
          >
            <ActivityRowIcon
              state="active"
              name={newestDisplay.icon}
              className="size-3.5 shrink-0"
            />
            <span className="flex min-w-0 flex-1 items-center gap-1 text-left">
              <span
                className={cn(
                  "min-w-0 truncate font-medium",
                  showNewestInSummary && "shrink-0",
                )}
              >
                {summaryLabel}
              </span>
              {showNewestInSummary ? (
                <>
                  <span
                    aria-hidden="true"
                    className={activityMetaClass("active")}
                  >
                    ·
                  </span>
                  <span
                    className={cn(
                      "min-w-0 truncate",
                      activityMetaClass("active"),
                    )}
                    title={newest.description}
                  >
                    {newest.description}
                  </span>
                </>
              ) : null}
            </span>
            <PromptStackHoverChevron isExpanded={isExpanded} />
          </button>
        ) : null}
        {canExpand && showNewestTrailing ? (
          <span className="shrink-0 pr-3 text-xs">
            <BackgroundActivityTrailing row={newest} onStop={onStop} />
          </span>
        ) : null}
        {canExpand ? null : (
          <div
            className="flex min-h-8 w-full min-w-0 cursor-default items-center gap-1.5 rounded-none px-3 py-1.5 text-xs text-foreground"
            aria-label={backgroundActivityAriaLabel(newest)}
          >
            <ActivityRowIcon
              state="active"
              name={newestDisplay.icon}
              className="size-3.5 shrink-0"
            />
            <BackgroundActivitySummary row={newest} />
            <BackgroundActivityTrailing row={newest} onStop={onStop} />
          </div>
        )}
      </div>
      {canExpand ? (
        <AnimatedDisclosureBody
          id={BODY_ID}
          labelledBy={TOGGLE_ID}
          isExpanded={isExpanded}
          collapsedBorder="none"
          collapseLabel={`Collapse ${groupLabel.toLowerCase()}`}
          collapseRef={collapseRef}
          onCollapse={onCollapseClick}
        >
          <div className="flex flex-col gap-1 py-1.5 pointer-coarse:gap-0 pointer-coarse:py-0">
            {commands.map((row) => {
              const display = backgroundActivityDisplay(row);
              const model = backgroundActivityModel(row);
              return (
                <div key={row.id} className="flex min-w-0 flex-col">
                  <div className="flex min-w-0 items-start gap-1.5 px-3 py-0.5 text-xs pointer-coarse:py-3.5">
                    <span className="flex h-[1lh] w-3.5 shrink-0 items-center">
                      {showRowIcons ? (
                        <Icon
                          name={display.icon}
                          className="size-3.5 text-muted-foreground"
                          aria-hidden="true"
                        />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1 text-foreground">
                      <ExpandableLine
                        fullText={row.description}
                        collapsedClassName="truncate pointer-coarse:-my-3.5 pointer-coarse:py-3.5"
                      >
                        {row.description}
                      </ExpandableLine>
                    </span>
                    {model ? (
                      <span
                        className="shrink-0 whitespace-nowrap font-mono text-2xs leading-4 text-subtle-foreground"
                        title={`Model: ${model}`}
                      >
                        {model}
                      </span>
                    ) : null}
                    {isExpanded ? (
                      <BackgroundActivityTrailing row={row} onStop={onStop} />
                    ) : null}
                  </div>
                  {isExpanded ? <BackgroundScriptDetails row={row} /> : null}
                </div>
              );
            })}
          </div>
        </AnimatedDisclosureBody>
      ) : null}
    </PromptStackCard>
  );
}
