import {
  definePlugin,
  doc,
  threadHost,
  threads,
  timeline,
} from "@bb-box/agents-plugin";
import {
  defineTool,
  GenerationTask,
  hook,
  Type,
} from "@bb-box/agents-plugin/agent";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import { withTimeout } from "@bb-box/agents-runtime";
import {
  toolSummary,
  type ThreadState,
  type ToolPart,
} from "@bb-box/agents-protocol";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { commands } from "../commands/contract.ts";
import { type Judged, keepGoing } from "./contract.ts";

export type JudgeOptions = {
  /** OpenRouter model id that judges. A small one that judges well is right for this. */
  readonly model: string;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

/**
 * The model that is asked whether an agent meant to stop. It reads one message against what was
 * asked and answers with a word, but a wrong "carry on" would push an agent past a question it
 * had put to its user, so it has to judge well. Tried on 2026-10-06 on twelve endings: this one
 * was right on all of them, four times over, at about a thirteenth of the search model's
 * price; the still cheaper `openai/gpt-4.1-nano` got a third of them wrong.
 */
export const DEFAULT_JUDGE_MODEL = "mistralai/mistral-small-3.2-24b-instruct";

/**
 * The tool an agent tells its user how the work is going with. The thread's projection knows a
 * call to a tool of this name as the agent's own words (`PROGRESS_TOOL` in
 * `packages/server/src/thread/project.ts`), so the two names must stay the same.
 */
export const PROGRESS_TOOL = "progress";

/**
 * How often the thread has been set going again since the message it is working on, and whether
 * one of those times was for a message with nothing in it. A document and not a variable: the
 * thread's actor may be unloaded between two endings of one run.
 */
const NudgedDoc = doc("keep-going.nudged", () => ({
  since: "",
  count: 0,
  empty: false as boolean,
}));

/**
 * What asking whether the agent meant to stop has cost in this thread, by model. The thread's
 * own usage does not include it.
 */
const SpentDoc = doc("keep-going.spent", () => ({
  judged: {} as Record<string, Judged>,
}));

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
/** How many times in a row a run is set going again. After that, it stops where the agent stops. */
export const MAX_NUDGES = 3;
/** How long the small model is given to answer. Past that, the run ends where the agent stopped. */
const JUDGE_TIMEOUT_MS = 8_000;
/** A message longer than this is an answer, not a word on the way. */
const MAX_PROGRESS_CHARS = 500;

/** Words that go with saying what one is about to do. */
const INTENT =
  /\b(i['’]ll|i will|let me|going to|about to|next|now|then|working on|on it|one moment|one sec|hold on|give me|starting|continuing|carrying on|waiting|checking|looking|searching|making|writing|running|creating|setting up)\b/i;

/** What a run is told when it is set going again. Not shown in the thread. */
const NUDGE = `<meta kind="continue">Your turn ended there, because you replied without calling a tool, and your last message says there is more to do. Carry on now from where you left off. To tell the user something while you work, use the ${PROGRESS_TOOL} tool. Reply on its own only when the work is finished or you need something from them.</meta>`;

/**
 * What a run is told when its last message had nothing in it. Not shown in the thread. It asks
 * for words and not for more work: nobody can tell from an empty message whether there is any.
 */
const EMPTY_NUDGE = `<meta kind="continue">Your last message was empty. Say what you did or found, or what you need.</meta>`;

/** The kind of the row that says an agent ended on nothing, and what the row says. */
export const SILENT_ROW = "keep-going.silent";
export const SILENT_TITLE = "The agent stopped without saying anything.";

/**
 * How an agent says something while it works. A reply would end its turn; a call to this does
 * not. The thread shows what it says as the agent's own words.
 */
const progress = defineTool({
  name: PROGRESS_TOOL,
  description: `Tell the person how the work is going, without ending your turn: what you just finished, what you found, or what you are about to do. They see the message in the chat right away, and you carry on. Use it whenever there is more to do after what you have to say. You can call it in the same reply as other tools. Put the words in the message only: do not also write them as text in that reply. It is not for your final answer, for a question, or for anything you need them to answer: reply normally for those.`,
  parameters: Type.Object({
    message: Type.String({
      description: "What to tell them, in a sentence or two",
    }),
  }),
  execute: async () => ({
    output: [
      { type: "text" as const, text: "Shown to them. Carry on with the work." },
    ],
  }),
});

const INSTRUCTIONS = `You check whether an AI agent stopped in the middle of its work. An agent's turn ends when it sends a message without calling a tool. You are given what the user asked, the steps the agent has taken so far, and the message it just sent, after which it stopped.

Compare what was asked with what has been done, then answer with one word.

CONTINUE: part of what was asked is still not done, and the message shows the agent means to carry on with it by itself. Examples: "b.txt done, making c.txt next", "now doing X", "next I'll check Y", "working on it", "waiting 3 seconds, then the next file", "on it".

DONE: everything asked for has been done, or the agent is asking the user a question, needs the user to answer or do something before it can go on, says it cannot go on, or is handing the matter back.

If the message reports the whole task as finished, answer DONE. If you cannot tell, answer DONE.`;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;

/**
 * Whether a final message could be a word on the way and not an answer, which is what decides
 * if the small model is asked at all. Most answers are not, and are never sent to it.
 */
/**
 * Whether a final message says nothing to the person reading the thread: it has no text but
 * blank space. What a model thought to itself on the way is not something it said, so a message
 * of thinking alone is as empty as one with nothing in it.
 */
export function saidNothing(answer: AssistantMessage): boolean {
  return answer.content.every(
    (block) =>
      block.type === "thinking" ||
      (block.type === "text" && block.text.trim() === ""),
  );
}

export function mightBeMidway(message: string, steps: number): boolean {
  const text = message.trim();
  if (text === "" || text.length > MAX_PROGRESS_CHARS) return false;
  // A question hands the turn to the user.
  if (/\?\s*$/.test(text)) return false;
  return steps > 0 || INTENT.test(text);
}

export type KeepGoingOptions = {
  /**
   * The small model that judges whether the agent meant to stop, for tests to put their own in.
   * Absent: `AGENTS_JUDGE_MODEL`. Either way it is asked with the OpenRouter sign-in the
   * thread's own requests would use (its creator's, or the server's they may use); with none,
   * nothing judges and an agent always may stop.
   */
  readonly judge?: JudgeOptions;
};

/**
 * Keeps an agent working when it stops by accident. A turn ends when the model replies without
 * calling a tool. Some models send a progress update that way, in the middle of a task ("b is
 * done, making c next"), and the work ends there with nobody having decided it should.
 *
 * The agent is given a tool to say such things with, which does not end its turn. Nothing makes
 * a model use it, though. So when a run ends on a short message that could be such an update, a
 * small model is asked whether the agent meant to go on. If so, the run is continued with a note
 * to the agent, which is not shown in the thread. It happens a few times in a row at most, so an
 * agent that keeps announcing and never acting does stop.
 *
 * A run can also end on a message with nothing in it, and the person then sees a thread that
 * just stopped. Nobody needs to be asked what that means: the agent is told once to say
 * something, and if it is silent again, a row in the thread says so.
 */
export function createKeepGoingPlugin(options: KeepGoingOptions = {}) {
  return definePlugin({
    manifest: {
      id: "keep-going",
      name: "Keep going",
      description:
        "A progress tool for the agent, and a small model that sets it going again when it stops on a progress update.",
    },
    contracts: [keepGoing],
    server(bb: TrustedServerApi) {
      // In every realm, as whichever one draws a thread's rows has to know this one.
      bb.add(timeline.row, {
        kind: SILENT_ROW,
        render: () => ({ title: SILENT_TITLE }),
      });

      const thread = bb.thread;
      if (bb.realm !== "thread" || thread === null) return;
      const nudged = thread.doc(NudgedDoc);
      const spent = thread.doc(SpentDoc);

      /**
       * Who judges, and with whose key. The judge reads the conversation, so it is asked as the
       * thread's own requests are: for a creator who is a member here now, with the OpenRouter
       * sign-in the thread would use (`threadHost.modelAccess`), never the deployment's key
       * alone. With none, there is no judge. Read when it is needed.
       */
      const judgeOf = async (): Promise<
        (JudgeOptions & { apiKey: string }) | undefined
      > => {
        const { createdBy } = await thread.info();
        if (createdBy !== null && (await bb.person(createdBy))?.member !== true)
          return undefined;
        const found = await bb
          .pick(threadHost.modelAccess)
          ?.resolve("openrouter");
        const credential = found?.credential;
        const apiKey =
          credential === undefined
            ? undefined
            : credential.type === "api_key"
              ? credential.key
              : credential.access;
        if (apiKey === undefined || apiKey === "") return undefined;
        if (options.judge !== undefined) return { ...options.judge, apiKey };
        const model = bb.env.AGENTS_JUDGE_MODEL?.trim();
        return {
          apiKey,
          model:
            model === undefined || model === "" ? DEFAULT_JUDGE_MODEL : model,
        };
      };

      bb.implement(keepGoing.spent, async () => ({
        judged: (await spent.get()).judged,
      }));

      /** Count what a judgment cost as the thread's, under the model that was asked. */
      const charge = async (model: string, cost: Judged) => {
        const key = `openrouter/${model}`;
        await spent.update((state) => {
          const before = Object.hasOwn(state.judged, key)
            ? state.judged[key]
            : undefined;
          // Assigned whole: a document keeps a copy of what it is given, not the object itself.
          state.judged[key] = {
            input: (before?.input ?? 0) + cost.input,
            output: (before?.output ?? 0) + cost.output,
            cost: (before?.cost ?? 0) + cost.cost,
          };
        });
      };

      /**
       * Whether something the thread set going will give the agent a turn by itself, or the
       * thread is waiting on a person. Stopping to wait for that is not stopping by accident.
       */
      const waiting = async (state: {
        status: string;
        requests: readonly unknown[];
      }) => {
        if (state.status === "waiting" || state.requests.length > 0)
          return true;
        // A command left running in the background: word of its end gives the agent a turn.
        const { jobs } = await bb.call(commands.list, { threadId: thread.id });
        return jobs.some((job) => job.status === "running");
      };

      /**
       * A run ended on a message with nothing in it. The agent is told to say something, once
       * for each thing its user said; the next time, the thread says that it stopped silent.
       * No model is asked, so this works with no model key too.
       */
      const afterSilence = async (
        answer: AssistantMessage,
        state: ThreadState,
        askedId: string,
      ): Promise<string | undefined> => {
        if (await waiting(state)) return undefined;
        const before = await nudged.get();
        const same = before.since === askedId;
        const count = same ? before.count : 0;
        // A document written before this rule was has no `empty` in it.
        if (!(same && before.empty === true) && count < MAX_NUDGES) {
          await nudged.update((doc) => {
            doc.since = askedId;
            doc.count = count + 1;
            doc.empty = true;
          });
          return EMPTY_NUDGE;
        }
        // Keyed by the message, so that a hook that is run again for it writes one row.
        await thread.report({
          kind: SILENT_ROW,
          data: {},
          key: `${SILENT_ROW}.${askedId}.${answer.timestamp}`,
        });
        return undefined;
      };

      /** What the agent is told to set it going again, or undefined to let the run end. */
      const continuation = async (
        answer: AssistantMessage,
        signal: AbortSignal | undefined,
      ): Promise<string | undefined> => {
        // Asked each time: the user may stop the run while something here is waited for.
        const stopped = () => signal?.aborted === true;
        // A round its user stopped does not end this way, and one that is being stopped right
        // now stays stopped. Both come before every rule below.
        if (answer.stopReason !== "stop" || stopped()) return undefined;
        const silent = saidNothing(answer);
        // Only a message with words in it is judged, and silence needs nobody to judge it.
        const judge = silent ? undefined : await judgeOf();
        if (!silent && judge === undefined) return undefined;
        const state = await bb.call(threads.state, { threadId: thread.id });
        // What it is working on: everything since the last thing the user said.
        const asked = state.messages.findLast(
          (message) => message.role === "user",
        );
        // A thread nobody has said anything in can still end on nothing, after a note.
        if (judge === undefined)
          return afterSilence(answer, state, asked?.id ?? "");
        const said = answer.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("\n")
          .trim();
        if (asked === undefined) return undefined;
        const since = state.messages.slice(state.messages.indexOf(asked) + 1);
        const steps = since.flatMap((message) =>
          message.parts.filter(
            (part): part is ToolPart => part.type === "tool",
          ),
        );
        if (!mightBeMidway(said, steps.length)) return undefined;
        if (await waiting(state)) return undefined;

        const before = await nudged.get();
        const count = before.since === asked.id ? before.count : 0;
        if (count >= MAX_NUDGES) return undefined;

        const request = asked.parts
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");
        const send = judge.fetch ?? ((url, init) => fetch(url, init));
        type Verdict = {
          choices?: { message?: { content?: string | null } }[];
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            cost?: number;
          };
          error?: { message?: string };
        };
        // Its own time limit, not the run's signal: that one can be spent by the time a run
        // yields, and the question would then never be asked.
        const { ok, status, body } = await withTimeout(
          JUDGE_TIMEOUT_MS,
          async (signal) => {
            const response = await send(ENDPOINT, {
              method: "POST",
              headers: {
                authorization: `Bearer ${judge.apiKey}`,
                "content-type": "application/json",
                "x-title": "Agents",
              },
              body: JSON.stringify({
                model: judge.model,
                max_tokens: 8,
                temperature: 0,
                usage: { include: true },
                messages: [
                  { role: "system", content: INSTRUCTIONS },
                  {
                    role: "user",
                    content: [
                      `Asked: ${clip(request, 700)}`,
                      `Steps so far (${steps.length}):`,
                      ...steps
                        .slice(-12)
                        .map(
                          (step, index) => `${index + 1}. ${toolSummary(step)}`,
                        ),
                      `The message it just sent: ${clip(said, MAX_PROGRESS_CHARS)}`,
                    ].join("\n"),
                  },
                ],
              }),
              signal,
            });
            const body = (await response.json().catch(() => ({}))) as Verdict;
            return { ok: response.ok, status: response.status, body };
          },
        );
        // Stopped by its user while this was being asked: it stays stopped.
        if (stopped()) return undefined;
        if (!ok || body.error !== undefined) {
          throw new Error(body.error?.message ?? `HTTP ${status}`);
        }
        // Written down before the run goes on, and not on the side: an actor that is unloaded
        // once its run ends would take a tally still on its way with it. One that cannot be
        // written is said, and the verdict stands.
        await charge(judge.model, {
          input: body.usage?.prompt_tokens ?? 0,
          output: body.usage?.completion_tokens ?? 0,
          cost: body.usage?.cost ?? 0,
        }).catch((error: unknown) =>
          bb.log.warn("What a judgment cost could not be counted", {
            reason: String(error),
          }),
        );
        const verdict = (body.choices?.[0]?.message?.content ?? "")
          .trim()
          .toUpperCase();
        if (!verdict.startsWith("CONTINUE")) return undefined;
        await nudged.update((doc) => {
          // A new thing its user said starts both counts again.
          if (doc.since !== asked.id) doc.empty = false;
          doc.since = asked.id;
          doc.count = count + 1;
        });
        return NUDGE;
      };

      bb.agent.extend({
        tools: [progress],
        hooks: [
          hook(GenerationTask, {
            onYield: async (answer, _api, context) => {
              try {
                const note = await continuation(answer, context.abortSignal);
                return note === undefined
                  ? undefined
                  : {
                      kind: "continue" as const,
                      continue: [{ type: "text" as const, text: note }],
                    };
              } catch (error) {
                // Failing to ask must never cost the user their answer: the run just ends.
                bb.log.warn(
                  `Could not check whether the agent meant to stop: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                );
                return undefined;
              }
            },
          }),
        ],
      });
    },
  });
}

export const keepGoingPlugin = createKeepGoingPlugin();
