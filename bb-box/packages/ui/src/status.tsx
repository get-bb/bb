/**
 * A thread's status, drawn as BB draws it in production: BB's `ThreadStatusGlyph`
 * (apps/app/src/components/thread/ThreadStatusGlyph.tsx in the repository's root) in its
 * `ThreadTrailingIndicator` slot (plugins/thread-list/app/rows/ThreadRow.tsx), with the states,
 * labels and order of packages/plugin-sdk/src/internal/thread-status.ts and the sizes and tones
 * of packages/shared-ui/src/components/ui/sidebar-row-classes.ts. The icons are the Hugeicons
 * BB's `Icon` maps each name to, at their own 1.5 stroke. The working ring spins and the
 * activity glyphs carry BB's shine; with reduced motion both stop.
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

/** A thread's state as BB names it (`PluginSidebarThreadIndicator`), "none" for none. */
export type ThreadIndicator =
  | "none"
  | "unread-error"
  | "waiting-for-input"
  | "working-draft"
  | "plan-mode"
  | "runtime"
  | "workflow"
  | "queued-failed"
  | "unread-success"
  | "background-agent"
  | "background-command"
  | "queued-waiting"
  | "draft";

/** BB's labels: what a screen reader hears for each, and a tooltip's words. */
export const threadIndicatorLabels: Readonly<
  Record<Exclude<ThreadIndicator, "none">, string>
> = {
  "unread-error": "Unread thread failed",
  "waiting-for-input": "Thread needs user input",
  "working-draft": "Thread working with unsubmitted draft",
  "plan-mode": "Plan mode active",
  runtime: "Thread working",
  workflow: "Workflow running",
  "queued-failed": "Queued message failed to send",
  "unread-success": "Unread thread succeeded",
  "background-agent": "Background agent running",
  "background-command": "Background command running",
  "queued-waiting": "Thread has a message waiting to send",
  draft: "Thread has unsubmitted draft",
};

/** What is true of a thread, for `threadIndicator`. Each is false when left out. */
export interface ThreadState {
  /** It failed and has not been read since. */
  readonly unreadError?: boolean;
  /** It asks the person something (a question, an approval). */
  readonly waitingForInput?: boolean;
  /** Its composer holds words not sent. */
  readonly draft?: boolean;
  readonly planMode?: boolean;
  /** Its agent is working. */
  readonly working?: boolean;
  readonly workflow?: boolean;
  /** A message queued behind the turn: failed to send, or waiting to. */
  readonly queued?: "failed" | "waiting";
  /** It finished and has not been read since. */
  readonly unreadSuccess?: boolean;
  readonly backgroundAgent?: boolean;
  readonly backgroundCommand?: boolean;
}

/**
 * The one state a thread's row shows, by BB's order: when a thread is in more than one, the
 * earlier wins (a failure over a question, a question over work, work over an unread finish).
 */
export function threadIndicator(state: ThreadState): ThreadIndicator {
  const busy =
    state.working === true ||
    state.workflow === true ||
    state.planMode === true ||
    state.backgroundAgent === true ||
    state.backgroundCommand === true;
  if (state.unreadError) return "unread-error";
  if (state.waitingForInput) return "waiting-for-input";
  if (state.draft && busy) return "working-draft";
  if (state.planMode) return "plan-mode";
  if (state.working) return "runtime";
  if (state.workflow) return "workflow";
  if (state.queued === "failed") return "queued-failed";
  if (state.unreadSuccess) return "unread-success";
  if (state.backgroundAgent) return "background-agent";
  if (state.backgroundCommand) return "background-command";
  if (state.queued === "waiting") return "queued-waiting";
  if (state.draft) return "draft";
  return "none";
}

/** How BB draws each: its icon, its tone, and its motion. */
const glyphs: Record<
  Exclude<ThreadIndicator, "none" | "unread-success">,
  {
    readonly icon: IconSvgElement;
    readonly tone: "working" | "waiting" | "error" | "idle";
    readonly motion?: "spin" | "shine";
  }
> = {
  "unread-error": { icon: CancelCircleIcon, tone: "error" },
  "waiting-for-input": { icon: HelpCircleIcon, tone: "waiting" },
  "working-draft": { icon: Edit02Icon, tone: "working", motion: "shine" },
  "plan-mode": { icon: CheckListIcon, tone: "working", motion: "shine" },
  runtime: { icon: Loading03Icon, tone: "working", motion: "spin" },
  workflow: { icon: WorkflowCircle03Icon, tone: "working", motion: "shine" },
  "queued-failed": { icon: CancelCircleIcon, tone: "error" },
  "background-agent": { icon: UserAdd01Icon, tone: "working", motion: "shine" },
  "background-command": {
    icon: ComputerTerminal01Icon,
    tone: "working",
    motion: "shine",
  },
  "queued-waiting": { icon: Clock01Icon, tone: "waiting" },
  draft: { icon: Edit02Icon, tone: "idle" },
};

/**
 * The glyph alone: 16px, or BB's 5px dot for a thread that finished unread; nothing for
 * "none". It is an image named by BB's label (`label` replaces it).
 */
export function ThreadStatusGlyph({
  indicator,
  label,
}: {
  readonly indicator: ThreadIndicator;
  readonly label?: string;
}) {
  if (indicator === "none") return null;
  const name = label ?? threadIndicatorLabels[indicator];
  if (indicator === "unread-success") {
    return (
      <span
        className="bbx-status-dot"
        role="img"
        aria-label={name}
        data-thread-status={indicator}
      />
    );
  }
  const glyph = glyphs[indicator];
  return (
    <span
      className="bbx-status"
      data-tone={glyph.tone}
      data-motion={glyph.motion}
      data-thread-status={indicator}
      role="img"
      aria-label={name}
    >
      <HugeiconsIcon icon={glyph.icon} size={16} aria-hidden />
    </span>
  );
}

/**
 * The glyph in BB's trailing slot: a 28px box flush with the end of a 28px row, the glyph
 * centred in it. `SidebarLink`'s `status` draws one.
 */
export function ThreadStatusSlot({
  indicator,
  label,
}: {
  readonly indicator: ThreadIndicator;
  readonly label?: string;
}) {
  if (indicator === "none") return null;
  return (
    <span className="bbx-status-slot">
      <ThreadStatusGlyph
        indicator={indicator}
        {...(label === undefined ? {} : { label })}
      />
    </span>
  );
}
