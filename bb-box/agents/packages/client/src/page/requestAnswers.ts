// A person's answers to what a thread waits on them for (docs/backend-for-front.md,
// "Requests"): an approval's decision, a question's answers or its dismissal, and
// a request for secrets answered from its card, made by the page on the gateway's own operations
// (`@bb-box/agents-client/requests`' `planAnswer`, `planSecretAnswer`) with what the page holds of the
// thread. What a person types for a secret is in this file's hands only between the card and the
// call: no error made here carries the values, a cause or the call.
import {
  planAnswer,
  planSecretAnswer,
  requestIdOfItem,
  safeSentence,
  SECRET_REFUSALS,
  type AnswerCall,
  type Decision,
  type RequestAnswer,
  type SecretAnswer,
} from "../requests.ts";
import type { ThreadState } from "@bb-box/agents-protocol";
import { CallError } from "./calls.ts";

export type AnswerInput = {
  threadId: string;
  requestId: string;
  answer: RequestAnswer;
};

/** A secret's answer refused, in the words its card says (never a typed value). */
export class SecretAnswerRefusal extends Error {
  readonly _tag = "SecretAnswerRefusal";
  constructor(message: string) {
    super(message);
    this.name = "SecretAnswerRefusal";
  }
}

export type RequestAnswers = {
  /** Answer a request: the call it says, then the thread's row read again. */
  answer(input: AnswerInput): Promise<void>;
  /** Answer a request for secrets from its card; refused with a `SecretAnswerRefusal`. */
  answerSecret(input: SecretAnswer): Promise<void>;
};

/** What the answers need of the page. */
export type RequestAnswersDeps = {
  /** The person's threads are read. */
  ready(): Promise<void>;
  /**
   * The thread's state for answering: with `requestId`, a request the page's subscription does
   * not list yet is looked for in the thread itself.
   */
  state(threadId: string, requestId?: string): Promise<ThreadState>;
  /** Whether a request that is not pending was, while the page followed the thread. */
  wasAnswered(threadId: string, requestId: string): boolean;
  /** Make the call on the gateway as the signed-in person. */
  call(call: AnswerCall, options?: { keepalive?: boolean }): Promise<unknown>;
  /**
   * Say how this person answered, so the answered request's row says it; `undefined` takes it
   * back. The thread's view is drawn again.
   */
  note(
    threadId: string,
    requestId: string,
    response:
      | { decision?: Decision; answers?: Record<string, unknown> }
      | undefined,
  ): void;
  /** Read the thread's row again. */
  refresh(threadId: string): Promise<unknown>;
};

export function createRequestAnswers(deps: RequestAnswersDeps): RequestAnswers {
  return {
    async answer({ threadId, requestId, answer }) {
      await deps.ready();
      const state = await deps.state(threadId, requestId);
      const plan = planAnswer(
        threadId,
        state.requests.find((request) => request.id === requestId),
        answer,
      );
      if ("refuse" in plan) throw new Error(plan.refuse);
      // Sent even as the page goes, so an answer given at the last moment is not lost.
      await deps.call(plan, { keepalive: true });
      if ("decision" in answer)
        deps.note(threadId, requestId, { decision: answer.decision });
      if ("answers" in answer)
        deps.note(threadId, requestId, { answers: { ...answer.answers } });
      await deps.refresh(threadId);
    },
    async answerSecret(input) {
      const threadId = String(input.threadId);
      let plan: AnswerCall;
      try {
        await deps.ready();
        const requestId = requestIdOfItem(String(input.turnItemId));
        const state = await deps.state(threadId, requestId);
        const planned = planSecretAnswer(input, state.requests, (id) =>
          deps.wasAnswered(threadId, id),
        );
        if ("refuse" in planned)
          throw new SecretAnswerRefusal(SECRET_REFUSALS[planned.refuse]);
        plan = planned;
      } catch (error) {
        throw error instanceof SecretAnswerRefusal
          ? error
          : new SecretAnswerRefusal(SECRET_REFUSALS.load_failed);
      }
      const requestId = String(plan.input.requestId);
      deps.note(threadId, requestId, {
        decision: input.answer.type === "decline" ? "decline" : "accept",
      });
      try {
        await deps.call(plan);
      } catch (error) {
        deps.note(threadId, requestId, undefined);
        throw refusalOf(error, plan);
      }
      await deps.refresh(threadId).catch(() => undefined);
    },
  };
}

/** A refusal as the card can say it: one of its reasons, or the backend's own sentence. */
function refusalOf(error: unknown, call: AnswerCall): SecretAnswerRefusal {
  if (!(error instanceof CallError))
    return new SecretAnswerRefusal(SECRET_REFUSALS.store_failed);
  if (error.status === 404)
    return new SecretAnswerRefusal(SECRET_REFUSALS.not_found);
  if (error.status === 409)
    return new SecretAnswerRefusal(SECRET_REFUSALS.already_answered);
  // The backend's refusals name a field or a file and never a value; one that did would not be said.
  return new SecretAnswerRefusal(
    safeSentence(error.message, call) ?? SECRET_REFUSALS.store_failed,
  );
}
