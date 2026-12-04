export type PlanStatus = "active" | "completed" | "superseded";
export type PlanStep = {
  id: string;
  text: string;
  status: "pending" | "running" | "completed";
};

/** A to-do list a thread's agent keeps: the steps of the work in hand, kept as it goes. */
export type Plan = {
  id: string;
  kind: "todo";
  status: PlanStatus;
  /** The assistant message whose tool call last wrote it. Empty if it can no longer be found. */
  messageId: string;
  /** The latest tool call that wrote it. */
  toolCallId: string;
  createdAt: number;
  updatedAt: number;
  steps: PlanStep[];
  explanation?: string;
};

/** A plan as it is kept: which message its tool call is in is read from the transcript. */
export type StoredPlan = Omit<Plan, "messageId">;

export const TODO_TOOL = "todo";
