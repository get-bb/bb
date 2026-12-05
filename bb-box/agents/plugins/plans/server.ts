import {
  definePlugin,
  doc,
  type ServerApi,
  threadHost,
  threads,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import {
  type PlanStep,
  type StoredPlan,
  TODO_TOOL,
} from "@bb-box/agents-protocol";

/** Plans kept for the record. The oldest that nobody can act on go first. */
const MAX_PLANS = 40;
const MAX_STEPS = 50;
const MAX_STEP = 300;
const MAX_EXPLANATION = 600;

/** The to-do lists a thread's agent has kept, oldest first. */
const PlansDoc = doc<{
  plans: StoredPlan[];
  /** The to-do list of the run that is going. Null at rest: the next list is a new one. */
  todo: string | null;
}>("plans.list", () => ({ plans: [], todo: null }));

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });
const refuse = (text: string) => ({ ...reply(text), isError: true });
const line = (value: unknown, max: number) =>
  typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, max)
    : "";

const STATUSES: readonly PlanStep["status"][] = [
  "pending",
  "running",
  "completed",
];

/** Drop the oldest plans nobody can act on, beyond what is kept for the record. */
function trim(plans: StoredPlan[]): void {
  while (plans.length > MAX_PLANS) {
    const old = plans.findIndex((plan) => plan.status !== "active");
    if (old === -1) return;
    plans.splice(old, 1);
  }
}

/**
 * The agent's to-do list: the steps of the work in hand, replaced as the work goes on. A thread
 * from before plan mode was cut may keep a proposed plan here too: it is not listed.
 */
export const plansPlugin = definePlugin({
  manifest: {
    id: "plans",
    name: "Plans",
    description: "The agent keeps a to-do list as it works.",
    core: true,
  },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const plans = thread.doc(PlansDoc);

    bb.add(threadHost.plans, {
      list: async () =>
        (await plans.get()).plans.filter((plan) => plan.kind === "todo"),
      watch: async (listener) => (await plans.watch?.(listener)) ?? (() => {}),
    });

    // A run has come to rest. A to-do list with every step done is completed; one with steps
    // left stays as it was. Either way the next run's list is a new one.
    // Done after the word has been heard by everyone, so that nobody who listens for a thread
    // coming to rest waits on this.
    bb.on(threads.idle, ({ threadId }) => {
      if (threadId !== thread.id) return;
      bb.background(async () => {
        if ((await plans.get()).todo === null) return;
        const now = bb.now();
        await plans
          .update((state) => {
            const list = state.plans.find((plan) => plan.id === state.todo);
            state.todo = null;
            if (
              list === undefined ||
              list.kind !== "todo" ||
              list.status !== "active"
            )
              return;
            if (
              list.steps.length === 0 ||
              list.steps.some((step) => step.status !== "completed")
            ) {
              return;
            }
            list.status = "completed";
            list.updatedAt = now;
          })
          .catch((error: unknown) =>
            bb.log.warn("The to-do list could not be closed", { error }),
          );
      });
    });

    bb.agent.extend({
      tools: [
        defineTool({
          name: TODO_TOOL,
          description:
            "Keep a to-do list for work with several steps. Each call replaces the whole list: send every step each time, with its status (`pending`, `running`, `completed`). Keep exactly one step `running` while you work, and mark a step `completed` as soon as it is done. `explanation` is a sentence on why the list changed, if it did.",
          parameters: Type.Object({
            steps: Type.Array(
              Type.Object({
                id: Type.Optional(
                  Type.String({
                    description: "A short id that stays the same",
                  }),
                ),
                text: Type.String({ description: "The step, in a few words" }),
                status: Type.Union([
                  Type.Literal("pending"),
                  Type.Literal("running"),
                  Type.Literal("completed"),
                ]),
              }),
              { maxItems: MAX_STEPS },
            ),
            explanation: Type.Optional(Type.String()),
          }),
          replay: "safe",
          execute: async (args, api) => {
            const steps: PlanStep[] = [];
            for (const [index, given] of (args.steps ?? []).entries()) {
              const text = line(given.text, MAX_STEP);
              if (text === "") return refuse("Every step needs a `text`.");
              if (!STATUSES.includes(given.status)) {
                return refuse(
                  `A step's status is one of: ${STATUSES.join(", ")}.`,
                );
              }
              const wanted = line(given.id, 60);
              const stepId =
                wanted !== "" && !steps.some((step) => step.id === wanted)
                  ? wanted
                  : `s${index + 1}`;
              steps.push({ id: stepId, text, status: given.status });
            }
            if (steps.length === 0)
              return refuse("Give the steps of the work, in `steps`.");
            const explanation = line(args.explanation, MAX_EXPLANATION);
            const now = bb.now();
            const id = `t${crypto.randomUUID().slice(0, 8)}`;
            await plans.update((state) => {
              const current = state.plans.find(
                (plan) => plan.id === state.todo && plan.kind === "todo",
              );
              if (current !== undefined && current.kind === "todo") {
                // The list of the run that is going: replaced as a whole.
                current.steps = steps;
                if (explanation === "") delete current.explanation;
                else current.explanation = explanation;
                current.status = "active";
                current.toolCallId = api.callId;
                current.updatedAt = now;
                return;
              }
              // A new run's list takes the place of one an earlier run left unfinished.
              for (const plan of state.plans) {
                if (plan.kind !== "todo" || plan.status !== "active") continue;
                plan.status = "superseded";
                plan.updatedAt = now;
              }
              state.plans.push({
                id,
                kind: "todo",
                steps,
                ...(explanation === "" ? {} : { explanation }),
                status: "active",
                toolCallId: api.callId,
                createdAt: now,
                updatedAt: now,
              });
              state.todo = id;
              trim(state.plans);
            });
            const left = steps.filter(
              (step) => step.status !== "completed",
            ).length;
            return reply(
              left === 0
                ? "Noted: every step is done."
                : `Noted: ${left} of ${steps.length} left.`,
            );
          },
        }),
      ],
      sections: [
        section(
          "plans",
          () =>
            `For work with several steps, keep a to-do list with the \`${TODO_TOOL}\` tool and update it as you go: exactly one step running at a time.`,
        ),
      ],
    });
  },
});
