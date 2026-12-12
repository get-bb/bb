import { CORE_PLUGIN_ID } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import { foldTimelineWork } from "../src/timeline-fold-work.js";
import type { TimelineTransform } from "../src/timeline-transforms.js";
import {
  buildTimelineViewRows,
  createTimelineView,
  type BuildTimelineViewRowsOptions,
  type ThreadTimelineViewRow,
  type TimelineView,
  type TimelineViewSettings,
} from "../src/timeline-view.js";

export const FOLD_WORK_TRANSFORM: TimelineTransform = {
  pluginId: CORE_PLUGIN_ID,
  id: "fold-work",
  transform: foldTimelineWork,
};

export function createTestTimelineView(
  settings: Partial<TimelineViewSettings> = {},
): TimelineView {
  return createTimelineView({
    transforms: [FOLD_WORK_TRANSFORM],
    thread: { id: "thread-1", providerId: "codex" },
    activeTurnDisplay: "rows",
    onTransformError: (_transform, error) => {
      throw error;
    },
    ...settings,
  });
}

interface ViewRowsOptions extends Partial<BuildTimelineViewRowsOptions> {
  activeTurnDisplay?: TimelineViewSettings["activeTurnDisplay"];
  view?: TimelineView;
}

export function viewRows(
  rows: readonly TimelineRow[],
  {
    activeTurnDisplay = "rows",
    running = false,
    scope = "top-level",
    view = createTestTimelineView({ activeTurnDisplay }),
  }: ViewRowsOptions = {},
): ThreadTimelineViewRow[] {
  return buildTimelineViewRows(view, rows, { scope, running });
}
