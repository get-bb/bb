/**
 * A thread's status glyph, as BB draws it at the end of a sidebar row: BB's own
 * `ThreadStatusGlyph` (apps/app/src/components/thread/ThreadStatusGlyph.tsx) in its
 * `ThreadTrailingIndicator` slot (plugins/thread-list/app/rows/ThreadRow.tsx), with the
 * indicators, labels and order of packages/plugin-sdk/src/internal/thread-status.ts and the
 * sizes and colors of packages/shared-ui/src/components/ui/sidebar-row-classes.ts. The icons are
 * the Hugeicons BB's `Icon` maps each name to, at its stroke (HugeiconsIcon's 1.5).
 */
import {
  CancelCircleIcon,
  CheckListIcon,
  Clock01Icon,
  ComputerTerminal01Icon,
  Edit02Icon,
  HelpCircleIcon,
  Loading03Icon,
  UserAdd01Icon,
  WorkflowCircle03Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

/** BB's `PluginSidebarThreadIndicator`, all of it. */
export type Indicator =
  | "none"
  | "runtime"
  | "waiting-for-input"
  | "unread-success"
  | "unread-error"
  | "queued-failed"
  | "queued-waiting"
  | "working-draft"
  | "draft"
  | "plan-mode"
  | "workflow"
  | "background-agent"
  | "background-command";

/** BB's labels (`INDICATOR_LABELS`): what a screen reader hears, and the tooltip. */
export const indicatorLabels: Record<Exclude<Indicator, "none">, string> = {
  "unread-error": "Unread thread failed",
  "waiting-for-input": "Thread needs user input",
  "working-draft": "Thread working with unsubmitted draft",
  workflow: "Workflow running",
  "background-agent": "Background agent running",
  "background-command": "Background command running",
  "plan-mode": "Plan mode active",
  runtime: "Thread working",
  "queued-failed": "Queued message failed to send",
  "queued-waiting": "Thread has a message waiting to send",
  draft: "Thread has unsubmitted draft",
  "unread-success": "Unread thread succeeded",
};

/** How BB draws each: its icon, its tone, and its motion. */
const glyphs: Record<
  Exclude<Indicator, "none" | "unread-success">,
  {
    readonly icon: IconSvgElement;
    readonly tone: "working" | "waiting" | "error" | "idle";
    readonly motion?: "spin" | "shine";
  }
> = {
  runtime: { icon: Loading03Icon, tone: "working", motion: "spin" },
  "working-draft": { icon: Edit02Icon, tone: "working", motion: "shine" },
  "plan-mode": { icon: CheckListIcon, tone: "working", motion: "shine" },
  workflow: { icon: WorkflowCircle03Icon, tone: "working", motion: "shine" },
  "background-agent": { icon: UserAdd01Icon, tone: "working", motion: "shine" },
  "background-command": {
    icon: ComputerTerminal01Icon,
    tone: "working",
    motion: "shine",
  },
  "waiting-for-input": { icon: HelpCircleIcon, tone: "waiting" },
  "queued-waiting": { icon: Clock01Icon, tone: "waiting" },
  "unread-error": { icon: CancelCircleIcon, tone: "error" },
  "queued-failed": { icon: CancelCircleIcon, tone: "error" },
  draft: { icon: Edit02Icon, tone: "idle" },
};

/** The glyph alone: 16px, or BB's 5px dot for an unread finished thread. */
export function ThreadStatusGlyph({
  indicator,
}: {
  readonly indicator: Indicator;
}) {
  if (indicator === "none") return null;
  const label = indicatorLabels[indicator];
  if (indicator === "unread-success") {
    return <span className="bbl-status-dot" role="img" aria-label={label} />;
  }
  const glyph = glyphs[indicator];
  return (
    <span
      className="bbl-status"
      data-tone={glyph.tone}
      data-motion={glyph.motion}
      role="img"
      aria-label={label}
    >
      <HugeiconsIcon icon={glyph.icon} size={16} aria-hidden />
    </span>
  );
}

/** BB's trailing slot: a 16px box at the end of the row, in the row's glyph tone. */
export function ThreadStatusSlot({
  indicator,
}: {
  readonly indicator: Indicator;
}) {
  if (indicator === "none") return null;
  return (
    <span className="bbl-status-slot">
      <ThreadStatusGlyph indicator={indicator} />
    </span>
  );
}
