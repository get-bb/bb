// do-code: the composer's commands on a thread, as the gateway's own `threads.*` operations: send
// (to steer a run, wait in its queue, or start one), start a thread with its first message, make
// one for "Implement in a new thread", change its model, thinking or mode, and edit, move, cancel,
// promote or let go its queue. The page makes the calls
// (packages/client/src/page/threadCommands.ts, `Page.threadCommands`); these are its
// `AtomCommand`s, one thread's commands one after another. See docs/backend-for-front.md,
// "Messages, queue, steer, stop".
import type { Decision, SecretAnswer } from "@do-code/client/requests";
import type { Delivery } from "@do-code/client/threadCommands";
import type { LaunchInput, SendInput, ThreadCommands, ThreadInput } from "@do-code/client/page";
import {
  createAtomCommandScheduler,
  type AtomCommand,
  type AtomCommandResult,
} from "~/model/state/atomCommand";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import { thisPage } from "../page";

let made: Promise<ThreadCommands | undefined> | undefined;
let forTests: ThreadCommands | undefined;

/** The page's commands, once it knows who is signed in. Undefined: nobody is. */
function threadCommandsOfPage(): Promise<ThreadCommands | undefined> {
  if (forTests !== undefined) return Promise.resolve(forTests);
  made ??= thisPage()
    .threadCommands()
    .catch(() => undefined);
  return made;
}

/** For tests: commands of their own, in place of the page's. */
export function setThreadCommandsForTests(commands: ThreadCommands | undefined): void {
  forTests = commands;
}

/** A queued message's id, from the run the queue names it by (`run:<message id>`). */
export const queuedIdOfRun = (runId: string): string =>
  runId.startsWith("run:") ? runId.slice(4) : runId;

const scheduler = createAtomCommandScheduler();
// Answers wait for no message: they keep a lane of their own, one thread's after another.
const answerScheduler = createAtomCommandScheduler();
const perThread = { mode: "serial" as const, key: (input: { threadId: string }) => input.threadId };

/**
 * What watches the composer's commands: the browser specs put theirs in `__doCodeCommandTaps`
 * (harness.ts, `onCommands`), and are told each command's name, its input (JSON, attachments
 * by name) and how it ended. Nothing else reads them.
 */
type CommandTap = (name: string, input: string, outcome: "success" | "failure") => void;
function tapCommand(name: string, input: unknown, outcome: "success" | "failure"): void {
  const taps = (globalThis as { __doCodeCommandTaps?: CommandTap[] }).__doCodeCommandTaps;
  if (taps === undefined || taps.length === 0) return;
  const json = JSON.stringify(input);
  for (const tap of taps) tap(name, json, outcome);
}

function threadCommand<Input extends { readonly threadId: string }>(
  name: string,
  run: (commands: ThreadCommands, input: Input) => Promise<void>,
  options: {
    readonly lane?: ReturnType<typeof createAtomCommandScheduler>;
    /** What the tap is told of the input, where it holds what must not be repeated. */
    readonly tapped?: (input: Input) => unknown;
  } = {},
): AtomCommand<Input, void, Error> {
  const lane = options.lane ?? scheduler;
  const tapped = options.tapped ?? ((input: Input) => input);
  return {
    label: `do-code:composer:${name}`,
    run: (registry, input) =>
      lane.schedule(
        registry,
        perThread,
        input,
        async (): Promise<AtomCommandResult<void, Error>> => {
          try {
            const commands = await threadCommandsOfPage();
            if (commands === undefined) throw new Error("You are signed out. Sign in again.");
            await run(commands, input);
            tapCommand(name, tapped(input), "success");
            return AsyncResult.success(undefined);
          } catch (error) {
            tapCommand(name, tapped(input), "failure");
            return AsyncResult.failure(
              Cause.fail(error instanceof Error ? error : new Error(String(error))),
            );
          }
        },
      ),
  };
}

export const threadCommands = {
  /** A message; `restart` (stop the run and start with this) is not something Do Code does. */
  send: threadCommand<Omit<SendInput, "delivery"> & { readonly delivery: Delivery | "restart" }>(
    "send",
    async (commands, { delivery, ...input }) => {
      if (delivery === "restart") {
        throw new Error("Restarting a run with a new message is not supported; stop it first.");
      }
      await commands.send({ ...input, delivery });
    },
  ),
  launch: threadCommand<LaunchInput>("launch", (commands, input) => commands.launch(input)),
  create: threadCommand<ThreadInput>("create", (commands, input) => commands.create(input)),
  configure: threadCommand<Parameters<ThreadCommands["configure"]>[0]>(
    "configure",
    (commands, input) => commands.configure(input),
  ),
  queueEdit: threadCommand<Parameters<ThreadCommands["queueEdit"]>[0]>(
    "queueEdit",
    (commands, input) => commands.queueEdit(input),
  ),
  queueRemove: threadCommand<Parameters<ThreadCommands["queueRemove"]>[0]>(
    "queueRemove",
    (commands, input) => commands.queueRemove(input),
  ),
  queueReorder: threadCommand<Parameters<ThreadCommands["queueReorder"]>[0]>(
    "queueReorder",
    (commands, input) => commands.queueReorder(input),
  ),
  queuePromote: threadCommand<Parameters<ThreadCommands["queuePromote"]>[0]>(
    "queuePromote",
    (commands, input) => commands.queuePromote(input),
  ),
  queueResume: threadCommand<Parameters<ThreadCommands["queueResume"]>[0]>(
    "queueResume",
    (commands, input) => commands.queueResume(input),
  ),
};

/**
 * A person's answers to what a thread waits on them for: an approval's decision, a question's
 * answers, a question dismissed, and a request for secrets answered from its card (refused with
 * the card's words: `SecretAnswerRefusal`). See docs/backend-for-front.md, "Requests".
 */
export const requestAnswers = {
  answer: threadCommand<{
    readonly threadId: string;
    readonly requestId: string;
    readonly decision?: Decision;
    readonly answers?: Readonly<Record<string, unknown>>;
  }>(
    "answer",
    (commands, { threadId, requestId, decision, answers }) =>
      commands.answer({
        threadId,
        requestId,
        answer: decision !== undefined ? { decision } : { answers: answers ?? {} },
      }),
    { lane: answerScheduler },
  ),
  dismiss: threadCommand<{ readonly threadId: string; readonly requestId: string }>(
    "dismiss",
    (commands, { threadId, requestId }) =>
      commands.answer({ threadId, requestId, answer: { dismiss: true } }),
    { lane: answerScheduler },
  ),
  answerSecret: threadCommand<SecretAnswer>(
    "answerSecret",
    (commands, input) => commands.answerSecret(input),
    {
      lane: answerScheduler,
      // The tap is told which answer it was, never what was typed.
      tapped: ({ threadId, turnItemId, answer }) => ({
        threadId,
        turnItemId,
        answer:
          answer.type === "decline"
            ? answer
            : {
                type: "save",
                names: Object.keys(answer.values),
                ...(answer.keep === undefined ? {} : { keep: answer.keep }),
              },
      }),
    },
  ),
};
