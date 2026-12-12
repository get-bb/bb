import {
  buildTimelineViewRows,
  createTimelineView,
  type BuildTimelineViewRowsOptions,
  type ThreadTimelineViewRow,
  type TimelineTransform,
  type TimelineViewSettings,
} from "@bb/thread-view";
import type { TimelineRow } from "@bb/server-contract";
import { CORE_TIMELINE_TRANSFORMS } from "@/components/thread/timeline/timeline-transforms";

interface TestViewRowsOptions extends Partial<BuildTimelineViewRowsOptions> {
  activeTurnDisplay?: TimelineViewSettings["activeTurnDisplay"];
  transforms?: readonly TimelineTransform[];
}

export function buildTestViewRows(
  rows: readonly TimelineRow[],
  {
    activeTurnDisplay = "rows",
    running = false,
    scope = "top-level",
    transforms = CORE_TIMELINE_TRANSFORMS,
  }: TestViewRowsOptions = {},
): ThreadTimelineViewRow[] {
  const view = createTimelineView({
    transforms,
    thread: { id: "thr_1", providerId: "codex" },
    activeTurnDisplay,
    onTransformError: (_transform, error) => {
      throw error;
    },
  });
  return buildTimelineViewRows(view, rows, { scope, running });
}
