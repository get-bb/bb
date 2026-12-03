import { definePlugin, doc, type ServerApi, threadHost, threads } from "@do-code/plugin";
import { defineTool, section, Type } from "@do-code/plugin/agent";
import { PLAN_TOOL, type PlanStep, type StoredPlan, TODO_TOOL } from "@do-code/protocol";

/** Plans kept for the record. The oldest that nobody can act on go first. */
const MAX_PLANS = 40;
const MAX_MARKDOWN = 60_000;
const MAX_TITLE = 120;
const MAX_STEPS = 50;
const MAX_STEP = 300;
const MAX_EXPLANATION = 600;

/** What a thread's agent has planned, oldest first. */
const PlansDoc = doc<{
  plans: StoredPlan[];
  /** The to-do list of the run that is going. Null at rest: the next list is a new one. */
  todo: string | null;
}>("plans.list", () => ({ plans: [], todo: null }));

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });
const refuse = (text: string) => ({ ...reply(text), isError: true });
const line = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

const STATUSES: readonly PlanStep["status"][] = ["pending", "running", "completed"];

/** Drop the oldest plans nobody can act on, beyond what is kept for the record. */
function trim(plans: StoredPlan[]): void {
  while (plans.length > MAX_PLANS) {
    const old = plans.findIndex((plan) => plan.status !== "active");
    if (old === -1) return;
    plans.splice(old, 1);
  }
}

/**
 * Plans, as a thread's agent writes them down. A proposed plan is what plan mode ends with: the
 * whole plan as markdown, for a person to read and have carried out. A to-do list is the steps
 * of the work in hand, replaced as the work goes on.
 *
 * What a thread in plan mode may call is not decided here: the thread itself refuses a call
 * that could change something, and says why, and the approvals guard does the same.
 */
export const plansPlugin = definePlugin({
  manifest: {
    id: "plans",
    name: "Plans",
    description: "The agent proposes a plan before it works, and keeps a to-do list as it goes.",
    core: true,
  },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const plans = thread.doc(PlansDoc);
    const planning = async () => (await thread.info()).interactionMode === "plan";

    bb.add(threadHost.plans, {
      list: async () => [...(await plans.get()).plans],
      watch: async (listener) => (await plans.watch?.(listener)) ?? (() => {}),
      async implement(planId) {
        const now = bb.now();
        const done = await plans.update((state) => {
          const plan = state.plans.find((one) => one.id === planId);
          if (plan === undefined || plan.kind !== "proposed" || plan.status !== "active") {
            return null;
          }
          plan.status = "completed";
          plan.updatedAt = now;
          return { ...plan };
        });
        return done;
      },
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
            if (list === undefined || list.kind !== "todo" || list.status !== "active") return;
            if (list.steps.length === 0 || list.steps.some((step) => step.status !== "completed")) {
              return;
            }
            list.status = "completed";
            list.updatedAt = now;
          })
          .catch((error: unknown) => bb.log.warn("The to-do list could not be closed", { error }));
      });
    });

    bb.agent.extend({
      tools: [
        defineTool({
          name: PLAN_TOOL,
          description:
            "Propose your plan to the people in this thread, when the thread is in plan mode. `markdown` is the whole plan, written to be read by itself: what will change and where, in what order, and how it will be checked. `title` is a few words for it. " +
            "Calling it ends your turn: the plan is shown as a card, and the work starts when someone asks for it to be carried out. A later plan takes the place of an earlier one.",
          parameters: Type.Object({
            markdown: Type.String({ description: "The whole plan, as markdown" }),
            title: Type.Optional(Type.String({ description: "A few words naming the plan" })),
          }),
          // Named by the thread when it is planning, and not offered otherwise.
          deferred: true,
          // The same call again is the same plan.
          replay: "safe",
          execute: async (args, api) => {
            if (!(await planning())) {
              return refuse(
                "This thread is not in plan mode, so there is nobody waiting for a plan: do the work, or say what you would do in your answer.",
              );
            }
            const markdown = typeof args.markdown === "string" ? args.markdown.trim() : "";
            if (markdown === "") return refuse("Give the whole plan as markdown, in `markdown`.");
            if (markdown.length > MAX_MARKDOWN) {
              return refuse(`A plan is at most ${MAX_MARKDOWN} characters.`);
            }
            const title = line(args.title, MAX_TITLE);
            const now = bb.now();
            // Made out here: the change below may run more than once.
            const id = `p${crypto.randomUUID().slice(0, 8)}`;
            await plans.update((state) => {
              if (state.plans.some((plan) => plan.toolCallId === api.callId)) return;
              // A new plan takes the place of the one that was waiting.
              for (const plan of state.plans) {
                if (plan.kind !== "proposed" || plan.status !== "active") continue;
                plan.status = "superseded";
                plan.updatedAt = now;
              }
              state.plans.push({
                id,
                kind: "proposed",
                markdown,
                ...(title === "" ? {} : { title }),
                status: "active",
                toolCallId: api.callId,
                createdAt: now,
                updatedAt: now,
              });
              trim(state.plans);
            });
            return {
              ...reply(
                "Proposed. The plan is in front of the people in this thread. Stop here: the work starts when someone asks for it to be carried out.",
              ),
              control: { terminate: true as const },
            };
          },
        }),
        defineTool({
          name: TODO_TOOL,
          description:
            "Keep a to-do list for work with several steps. Each call replaces the whole list: send every step each time, with its status (`pending`, `running`, `completed`). Keep exactly one step `running` while you work, and mark a step `completed` as soon as it is done. `explanation` is a sentence on why the list changed, if it did.",
          parameters: Type.Object({
            steps: Type.Array(
              Type.Object({
                id: Type.Optional(Type.String({ description: "A short id that stays the same" })),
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
                return refuse(`A step's status is one of: ${STATUSES.join(", ")}.`);
              }
              const wanted = line(given.id, 60);
              const stepId =
                wanted !== "" && !steps.some((step) => step.id === wanted)
                  ? wanted
                  : `s${index + 1}`;
              steps.push({ id: stepId, text, status: given.status });
            }
            if (steps.length === 0) return refuse("Give the steps of the work, in `steps`.");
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
            const left = steps.filter((step) => step.status !== "completed").length;
            return reply(
              left === 0 ? "Noted: every step is done." : `Noted: ${left} of ${steps.length} left.`,
            );
          },
        }),
      ],
      sections: [
        section("plans", async () =>
          [
            `For work with several steps, keep a to-do list with the \`${TODO_TOOL}\` tool and update it as you go: exactly one step running at a time.`,
            ...((await planning())
              ? [
                  `This thread is in plan mode: you are planning, not doing. Investigate with the tools that read, ask what you need to know, and end by calling \`${PLAN_TOOL}\` with the whole plan as markdown. Do not change files and do not run commands: those calls are refused until someone asks for the plan to be carried out.`,
                ]
              : []),
          ].join("\n"),
        ),
      ],
    });
  },
});
