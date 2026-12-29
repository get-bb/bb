import type { ComponentType } from "react";
import type { ThreadTimelinePendingTodos } from "@bb/domain";
import type { TimelineWorkflowWorkRow } from "@bb/server-contract";

/** Where entries for the cards of what a thread is doing are stored. */
export const threadActivity = "bb--core:thread-activity";

/** What a thread is doing now. The thread page shows it above the composer. */
export interface ThreadActivityProps {
  readonly threadId: string;
  /** Running workflows, the newest first. */
  readonly workflows: readonly TimelineWorkflowWorkRow[];
  /** Commands, scripts and agents that run in the background, the newest first. */
  readonly backgroundTasks: readonly TimelineWorkflowWorkRow[];
  readonly todos: ThreadTimelinePendingTodos | null;
  /** Set while the agent only plans. */
  readonly plan: ThreadActivityPlan | null;
}
export interface ThreadActivityPlan {
  readonly prompt: string;
  exit(): Promise<void>;
}
export interface ThreadActivityEntry {
  readonly id: string;
  readonly order?: number;
  readonly component: ComponentType<ThreadActivityProps>;
}
