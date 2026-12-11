import { extractThinkingStatusLine } from "@bb/thread-view";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { cn } from "@bb/shared-ui/lib/utils";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow.js";
import { TimelineReasoningDetail } from "./TimelineReasoningDetail.js";
import { TimelineStatusIndicator } from "./TimelineStatusIndicator.js";

const INDICATOR_HEADER_CLASS_NAME = "min-h-7 items-center";

interface TimelineWorkingIndicatorProps {
  label?: string;
  isThinking?: boolean;
  details?: string;
  reasoningId?: string;
}

export function workingIndicatorLabel({
  label,
  isThinking = false,
  details,
}: Pick<
  TimelineWorkingIndicatorProps,
  "label" | "isThinking" | "details"
>): string {
  if (label !== undefined) {
    return label;
  }
  if (isThinking) {
    return extractThinkingStatusLine(details) ?? "Thinking…";
  }
  return "Working...";
}

export function TimelineWorkingIndicator({
  label,
  isThinking = false,
  details,
  reasoningId,
}: TimelineWorkingIndicatorProps) {
  const resolvedLabel = workingIndicatorLabel({ label, isThinking, details });
  const hasDetails = (details?.trim().length ?? 0) > 0;

  if (isThinking || hasDetails) {
    return (
      <div className="mt-4">
        <ExpandableTimelineRow
          reasoningExpansionKey={reasoningId}
          expandable={hasDetails}
          headerClassName={INDICATOR_HEADER_CLASS_NAME}
          title={{
            segments: [
              { text: resolvedLabel, em: false, shimmer: true, truncate: true },
            ],
            decorations: [],
            tone: "default",
            action: null,
            plain: resolvedLabel,
          }}
          renderBody={() => (
            <TimelineReasoningDetail
              text={details ?? ""}
              streaming={isThinking}
            />
          )}
        />
      </div>
    );
  }

  return (
    <TimelineStatusIndicator
      label={<ActivityMotion motion="shine">{resolvedLabel}</ActivityMotion>}
      className={cn("mt-4 flex", INDICATOR_HEADER_CLASS_NAME)}
    />
  );
}
