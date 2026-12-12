import { useEffect, type CSSProperties, type RefObject } from "react";
import type { ThreadTimelineViewRow } from "@bb/thread-view";
import { isIOSWebKit } from "@/lib/ios-webkit";
import { supportsScrollAnchoring } from "@/lib/scroll-anchoring-support";

export const TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME =
  "max-md:[contain-intrinsic-block-size:auto_1.25rem]";
export const TOP_LEVEL_TIMELINE_ROW_CONTAINMENT_CLASS_NAME =
  "max-md:[contain:layout_paint_style]";
export const TOP_LEVEL_TIMELINE_ROW_LAYOUT_CONTAINMENT_CLASS_NAME =
  "max-md:[contain:layout_style]";
const ARMABLE_TOP_LEVEL_TIMELINE_ROW_CLASS_NAME = `${TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME} ${TOP_LEVEL_TIMELINE_ROW_CONTAINMENT_CLASS_NAME}`;
const LAYOUT_CONTAINED_TOP_LEVEL_TIMELINE_ROW_CLASS_NAME = `${TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME} ${TOP_LEVEL_TIMELINE_ROW_LAYOUT_CONTAINMENT_CLASS_NAME}`;
const CONTENT_VISIBILITY_CLASS_NAME = "max-md:[content-visibility:auto]";
const TABLE_OR_HTML_MARKDOWN = /[|<]/u;
const FENCED_CODE_MARKDOWN = /```|~~~/u;
const INDENTED_CODE_MARKDOWN = /^(?: {4}| {0,3}\t)/mu;
const DIRECTIVE_MARKDOWN = /:[A-Za-z]/u;
const UNCONTAINED_MARKDOWN = [
  TABLE_OR_HTML_MARKDOWN,
  FENCED_CODE_MARKDOWN,
  INDENTED_CODE_MARKDOWN,
  DIRECTIVE_MARKDOWN,
];

type TopLevelRowContainment = "content-visibility" | "layout" | "none";

function topLevelRowContainment(): TopLevelRowContainment {
  if (typeof navigator !== "undefined" && isIOSWebKit(navigator)) {
    return "layout";
  }
  return supportsScrollAnchoring() ? "content-visibility" : "none";
}

interface TopLevelTimelineRowState {
  live: boolean;
  streaming: boolean;
}

export function topLevelTimelineRowClassName(
  row: ThreadTimelineViewRow,
  { live, streaming }: TopLevelTimelineRowState,
): string {
  if (live) {
    return TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME;
  }
  switch (topLevelRowContainment()) {
    case "content-visibility":
      return ARMABLE_TOP_LEVEL_TIMELINE_ROW_CLASS_NAME;
    case "layout":
      return isSettledPlainConversationRow(row, streaming)
        ? LAYOUT_CONTAINED_TOP_LEVEL_TIMELINE_ROW_CLASS_NAME
        : TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME;
    case "none":
      return TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME;
  }
}

function isSettledPlainConversationRow(
  row: ThreadTimelineViewRow,
  streaming: boolean,
): boolean {
  if (row.kind !== "conversation" || streaming) {
    return false;
  }
  if (row.role === "user" && row.turnRequest.status === "pending") {
    return false;
  }
  return !UNCONTAINED_MARKDOWN.some((pattern) => pattern.test(row.text));
}

export function useArmTopLevelTimelineRowContainment(
  wrapperRef: RefObject<HTMLElement | null>,
  enabled = true,
): void {
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (
      !enabled ||
      wrapper === null ||
      topLevelRowContainment() !== "content-visibility"
    ) {
      return;
    }
    const frames: { cancelled: boolean; secondFrame: number | null } = {
      cancelled: false,
      secondFrame: null,
    };
    const firstFrame = requestAnimationFrame(() => {
      if (frames.cancelled) {
        return;
      }
      frames.secondFrame = requestAnimationFrame(() => {
        if (!frames.cancelled) {
          wrapper.classList.add(CONTENT_VISIBILITY_CLASS_NAME);
        }
      });
    });
    return () => {
      frames.cancelled = true;
      cancelAnimationFrame(firstFrame);
      if (frames.secondFrame !== null) {
        cancelAnimationFrame(frames.secondFrame);
      }
    };
  }, [enabled, wrapperRef]);
}

const CONVERSATION_ROW_BASE_PX = 48;
const CONVERSATION_ROW_LINE_PX = 23;
const COMPACT_CHARS_PER_LINE = 44;
const CONVERSATION_ROW_BUCKET_PX = 24;
const USER_MESSAGE_MAX_LINES = 15;

export function estimateTimelineRowIntrinsicBlockSizePx(
  row: ThreadTimelineViewRow,
): number | null {
  if (row.kind !== "conversation") {
    return null;
  }
  let lines = Math.max(1, Math.ceil(row.text.length / COMPACT_CHARS_PER_LINE));
  if (row.role === "user") {
    lines = Math.min(lines, USER_MESSAGE_MAX_LINES);
  }
  const estimate = CONVERSATION_ROW_BASE_PX + lines * CONVERSATION_ROW_LINE_PX;
  return (
    Math.ceil(estimate / CONVERSATION_ROW_BUCKET_PX) *
    CONVERSATION_ROW_BUCKET_PX
  );
}

export function timelineRowContainmentStyle(
  row: ThreadTimelineViewRow,
): CSSProperties | undefined {
  const estimate = estimateTimelineRowIntrinsicBlockSizePx(row);
  if (estimate === null) {
    return undefined;
  }
  return { containIntrinsicBlockSize: `auto ${estimate}px` };
}
