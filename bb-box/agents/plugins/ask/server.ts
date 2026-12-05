import {
  definePlugin,
  deny,
  doc,
  fail,
  type ServerApi,
  threadHost,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import { defineTool, section, Type } from "@bb-box/agents-plugin/agent";
import type { PendingRequest } from "@bb-box/agents-protocol";
import { ask, DISMISS, type QuestionData } from "./contract.ts";

const TOOL = "ask_user";
/** A person facing a wall of questions answers none of them. */
const MAX_OPEN = 3;
const MIN_CHOICES = 2;
const MAX_CHOICES = 6;
const MAX_QUESTION = 600;
const MAX_DETAIL = 600;
const MAX_CHOICE = 120;
const MAX_ANSWER = 2_000;
/** Ids of questions that are no longer open, kept to say "already answered" and not "no such". */
const MAX_CLOSED = 50;

type StoredQuestion = {
  question: string;
  detail: string;
  choices: string[];
  allowOther: boolean;
  createdAt: number;
};

/** The questions a thread has open. An answered one is in the thread's history, not here. */
const QuestionsDoc = doc<{
  requests: Record<string, StoredQuestion>;
  closed: string[];
}>("ask.questions", () => ({ requests: {}, closed: [] }));

/** What the row of an answered question is drawn from. `answer` is null when it was skipped. */
type Answered = { question: string; answer: string | null; by: string };

const own = <T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** One line of at most `max` characters. */
const line = (value: unknown, max: number): string => {
  const text =
    typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** The same question asked again, whatever its spacing or capitals, is the same question. */
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const reply = (text: string) => ({ output: [{ type: "text" as const, text }] });
const refuse = (text: string) => ({ ...reply(text), isError: true });

/**
 * The agent asks the people of its thread a question, with choices. Nothing is picked in a form
 * before a thread starts: what the agent does not know and cannot find out, it asks.
 *
 * Asking does not hold the agent's work open while people are away. The tool records the question
 * and returns, the question is shown in the thread, and the answer is sent to the thread as a
 * message, which gives the agent its next turn.
 */
export const askPlugin = definePlugin({
  manifest: {
    id: "ask",
    name: "Questions",
    description:
      "The agent asks the people in its thread a question, with choices.",
    core: true,
  },
  contracts: [ask],
  server(bb: ServerApi) {
    bb.add(timeline.row, {
      kind: "ask.answered",
      render(data) {
        const { question, answer, by } = data as Answered;
        return {
          title:
            answer === null
              ? `${by} skipped the question`
              : `${by} answered: ${answer}`,
          detail: question,
          status: "done" as const,
        };
      },
    });

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const questions = thread.doc(QuestionsDoc);

    const pending = async (): Promise<PendingRequest[]> =>
      Object.entries((await questions.get()).requests)
        .map(([id, request]): PendingRequest => {
          const data: QuestionData = {
            choices: [...request.choices],
            allowOther: request.allowOther,
          };
          return {
            id,
            plugin: "ask",
            kind: "question",
            title: request.question,
            ...(request.detail === "" ? {} : { detail: request.detail }),
            data,
            actions: [
              ...request.choices.map((choice, index) => ({
                id: String(index),
                label: choice,
              })),
              { id: DISMISS, label: "Skip" },
            ],
            answer: ask.answer.name,
            createdAt: request.createdAt,
          };
        })
        .sort((a, b) => a.createdAt - b.createdAt);

    bb.add(threadHost.requests, {
      id: "ask",
      list: pending,
      watch: async (listener) =>
        (await questions.watch?.(listener)) ?? (() => {}),
    });

    /**
     * Record a person's answer and tell the agent, in the thread it asked from. Anyone who can
     * see the thread may answer, and the agent and the others are told who did.
     */
    bb.implement(
      ask.answer,
      async ({ requestId, action, text }, { caller }) => {
        // The agent does not answer what it asked.
        if (caller.door === "agent" || caller.user === null) {
          deny("Only a person can answer a question the agent asked.");
        }
        const by = caller.user;
        const typed = (text ?? "").trim();
        if (typed === "" && action === undefined) {
          fail(
            "invalid",
            "Give an answer: `action` for one of the choices, or `text`.",
          );
        }
        if (typed.length > MAX_ANSWER) {
          fail("invalid", `An answer is at most ${MAX_ANSWER} characters.`);
        }
        const asked = await questions.update((state) => {
          const found = own(state.requests, requestId);
          if (found === undefined) {
            return {
              error: (state.closed ?? []).includes(requestId)
                ? "closed"
                : "missing",
            } as const;
          }
          let answer: string | null;
          if (typed !== "") {
            if (!found.allowOther) return { error: "choices" } as const;
            answer = typed;
          } else if (action === DISMISS) {
            answer = null;
          } else {
            // Only the indexes the buttons carry: "01" and "1e0" are not choices.
            const index = /^\d{1,2}$/.test(action ?? "") ? Number(action) : -1;
            const choice =
              String(index) === action ? found.choices[index] : undefined;
            if (choice === undefined) return { error: "action" } as const;
            answer = choice;
          }
          const question = found.question;
          delete state.requests[requestId];
          state.closed = [...(state.closed ?? []), requestId].slice(
            -MAX_CLOSED,
          );
          return { question, answer };
        });
        if ("error" in asked) {
          if (asked.error === "missing")
            fail("not_found", "There is no such question in this thread.");
          if (asked.error === "closed")
            fail("conflict", "That question is no longer open.");
          if (asked.error === "choices") {
            fail(
              "invalid",
              "That question takes one of its choices, not an answer in other words.",
            );
          }
          fail("invalid", "That is not one of the question's choices.");
          throw new Error("unreachable");
        }

        // The name of whoever answered, which is what the others and the agent are told.
        const name = by === null ? null : ((await bb.person(by))?.name ?? null);
        const who = name ?? "A person in this workspace";
        const data: Answered = {
          question: asked.question,
          answer: asked.answer,
          by: who,
        };
        await thread.report({
          kind: "ask.answered",
          data,
          note:
            asked.answer === null
              ? `${who} chose not to answer your question.\nQuestion: ${asked.question}\nDo not ask it again. Decide for yourself and say what you assumed, or carry on with what does not depend on it.`
              : `${who} answered your question.\nQuestion: ${asked.question}\nAnswer: ${asked.answer}\nCarry on with what you were doing. If the answer is a fact you will need again, such as where something lives, remember it so that nobody is asked twice.`,
          key: requestId,
        });
        return { ok: true as const };
      },
    );

    // Take back what the thread asked and was not answered, when its work has been stopped.
    bb.on(threads.stop, async (input, next) => {
      const result = await next(input);
      await questions
        .update((state) => {
          const open = Object.keys(state.requests);
          for (const id of open) delete state.requests[id];
          state.closed = [...(state.closed ?? []), ...open].slice(-MAX_CLOSED);
        })
        .catch((error: unknown) =>
          bb.log.warn("Questions could not be withdrawn", { error }),
        );
      return result;
    });

    bb.agent.extend({
      tools: [
        defineTool({
          name: TOOL,
          description:
            "Ask the people in this thread a question and offer them choices. Use it at a real fork in the road, or for a fact only they have. " +
            "`question` is one clear question ending in a question mark. `choices` are 2 to 6 short, distinct answers, the one you recommend first; leave them out only when no list of answers makes sense. `detail` is a sentence or two of context, if the question needs it. People can also answer in their own words unless `allow_other` is false. " +
            "Asking returns at once and the answer reaches you later as a message: say in a sentence what you asked, then stop and wait. Do not ask again and do not guess in the meantime.",
          parameters: Type.Object({
            question: Type.String({
              description: "The question, as the person will read it",
            }),
            choices: Type.Optional(
              Type.Array(Type.String(), {
                minItems: MIN_CHOICES,
                maxItems: MAX_CHOICES,
                description: "The answers to choose from, each a few words",
              }),
            ),
            detail: Type.Optional(
              Type.String({
                description:
                  "Context shown under the question, if it needs any",
              }),
            ),
            allow_other: Type.Optional(
              Type.Boolean({
                description:
                  "Whether an answer in the person's own words is taken. Default true",
              }),
            ),
          }),
          // Asking the same question again is the same request, so a replayed call asks once.
          replay: "safe",
          execute: async (args) => {
            const question = line(args.question, MAX_QUESTION);
            if (question === "")
              return refuse("Say what you are asking, in `question`.");
            const choices: string[] = [];
            for (const entry of args.choices ?? []) {
              const choice = line(entry, MAX_CHOICE);
              if (
                choice !== "" &&
                !choices.some((other) => same(other, choice))
              ) {
                choices.push(choice);
              }
            }
            if (choices.length === 1 || choices.length > MAX_CHOICES) {
              return refuse(
                `Offer ${MIN_CHOICES} to ${MAX_CHOICES} different choices, or none at all.`,
              );
            }
            // A question with nothing to choose from can only be answered in the person's words.
            const allowOther =
              choices.length === 0 ? true : args.allow_other !== false;

            // There is nobody to ask in a thread that no person stands behind. A thread that
            // another thread started for a person does ask: its question is listed on the thread
            // that started it (plugins/subthreads), and is answered here.
            const info = await thread.info();
            if (info.createdBy === null) {
              return refuse(
                "This thread cannot ask a question: there is nobody here to answer it. Decide for yourself and say what you assumed, or put the question in your answer for whoever reads it.",
              );
            }

            const now = bb.now();
            // Made out here: the change below may run more than once.
            const newId = `q${crypto.randomUUID().slice(0, 8)}`;
            const outcome = await questions.update((state) => {
              const open = Object.values(state.requests);
              if (open.some((request) => same(request.question, question)))
                return "asked";
              if (open.length >= MAX_OPEN) return "full";
              state.requests[newId] = {
                question,
                detail: line(args.detail, MAX_DETAIL),
                choices,
                allowOther,
                createdAt: now,
              };
              return "fresh";
            });
            if (outcome === "full") {
              return refuse(
                `There are already ${MAX_OPEN} questions waiting for an answer in this thread. Do not ask more until they are answered: stop and wait.`,
              );
            }
            return reply(
              outcome === "asked"
                ? "You have already asked this, and nobody has answered yet. Do not ask again: stop and wait. The answer will reach you as a message."
                : "Asked. The question is in front of the people in this thread. Say in a sentence what you asked, then stop and wait: do not guess, and do not ask again. The answer will reach you as a message, which may take a while.",
            );
          },
        }),
      ],
      sections: [
        section("ask", () =>
          [
            `When you reach a real fork in the road, or need a fact only the people in this thread have (where a repository lives, which of two readings of the request they meant, which account to use), ask with the \`${TOOL}\` tool, and offer choices: a question with answers to pick from gets answered faster than an open one. Put the answer you would recommend first.`,
            "Do not ask what you can find out yourself by looking: read the files, run the command, search your memory first. Do not ask for permission to do what you were asked to do, and do not ask several questions where one would settle it. Ask early: a question asked before the work costs less than work done on a guess.",
            "After asking, stop and wait: the answer arrives as a message. When it is a fact you will need again, remember it, so that nobody is asked twice.",
          ].join("\n"),
        ),
      ],
    });
  },
});
