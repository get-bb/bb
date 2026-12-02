import type { Json } from "./chat.ts";

/** `plan`: the agent reads, asks and ends with a plan. `default`: it does the work. */
export type InteractionMode = "default" | "plan";

export const INTERACTION_MODES: readonly InteractionMode[] = ["default", "plan"];

export const DEFAULT_INTERACTION_MODE: InteractionMode = "default";

export const isInteractionMode = (value: unknown): value is InteractionMode =>
  INTERACTION_MODES.includes(value as InteractionMode);

export type PlanStatus = "active" | "completed" | "superseded";
export type PlanStep = { id: string; text: string; status: "pending" | "running" | "completed" };

type PlanBase = {
  id: string;
  status: PlanStatus;
  /** The assistant message whose tool call made it. Empty if that message can no longer be found. */
  messageId: string;
  /** That tool call: for a to-do list, the latest one that wrote it. */
  toolCallId: string;
  createdAt: number;
  updatedAt: number;
};

/**
 * What a thread's agent has planned. A proposed plan is what plan mode ends with, for a person
 * to read and have carried out. A to-do list is the steps of the work in hand, kept as it goes.
 */
export type Plan =
  | (PlanBase & { kind: "proposed"; markdown: string; title?: string })
  | (PlanBase & { kind: "todo"; steps: PlanStep[]; explanation?: string });

/** A plan as it is kept: which message its tool call is in is read from the transcript. */
export type StoredPlan = Plan extends infer One
  ? One extends Plan
    ? Omit<One, "messageId">
    : never
  : never;

export const PLAN_TOOL = "plan";
export const TODO_TOOL = "todo";

/**
 * The tools a thread in plan mode may call: the ones that read, a way to ask, and the two that
 * write a plan down. `bash` is not among them, since a command can change anything. Every tool
 * is still offered, so that a call to one that is not here is refused with the reason and not
 * as a tool nobody has heard of.
 */
export const PLAN_MODE_TOOLS: readonly string[] = [
  "read",
  "web_search",
  "search_history",
  "ask_user",
  "machines",
  PLAN_TOOL,
  TODO_TOOL,
];

/** Whether a call is one a thread in plan mode may make. Of the machines tool, only `list`. */
export function planModeAllows(name: string, args: Readonly<Record<string, Json | unknown>>) {
  if (!PLAN_MODE_TOOLS.includes(name)) return false;
  return name !== "machines" || args.action === "list";
}

/** What the agent is told when a call is refused because its thread is planning. */
export const planModeRefusal = (name: string) =>
  `This thread is in plan mode: it can read and plan, not change things, so \`${name}\` was not run. Read what you need, ask what you need to know, and call the \`${PLAN_TOOL}\` tool with your plan. The work starts when someone asks for the plan to be carried out.`;

/** The proposed plan a person could have carried out now, if there is one. */
export const activeProposedPlan = (plans: readonly Plan[]) =>
  plans.findLast((plan) => plan.kind === "proposed" && plan.status === "active");
