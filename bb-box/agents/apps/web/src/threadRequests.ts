// agents: what a thread waits on a person for, as the composer's approval and question panels
// draw it, read from Agents' own `ThreadState.requests` (`@bb-box/agents-client/requests`: what each
// action decides, what a request is about, the stored credentials it asks about, the sub-thread
// that asked). A request for secrets is answered from its card in the timeline and is not here.
// Answers are the request's own operations (`@bb-box/agents-client/requests`' `planAnswer`). See
// DESIGN.md, "Translating a thread".
import { offeredRequest } from "./offeredRequest"; // agents
import {
  credentialChoices,
  decisionsOf,
  isSecretRequest,
  requestKindOf,
  takesOwnWords,
  raisedRequest,
  type Decision,
  type RequestKind,
} from "@bb-box/agents-client/requests";
import type { PendingRequest, ThreadState } from "@bb-box/agents-protocol";
import type { RuntimeRequestId } from "@bb-box/agents-shared/types";

/** An approval the composer asks for: two buttons, and a menu for any other decision. */
export interface PendingApproval {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: Exclude<RequestKind, "user_input">;
  /** The request's title and detail, where it has either. */
  readonly detail?: string;
  /** Each decision the request offers, with the words of its action. */
  readonly options?: ReadonlyArray<{
    readonly decision: Decision;
    readonly label: string;
  }>;
  /** A page the person opens to answer it (a service's sign-in), drawn as the main button. */
  readonly link?: { readonly url: string; readonly label: string };
}

export interface PendingUserInputQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly description: string;
    readonly value?: string;
  }>;
  readonly multiSelect: boolean;
  /** Whether a person's own words are an answer. */
  readonly allowCustomAnswer?: boolean;
}

/** A question the composer asks, one at a time. */
export interface PendingUserInput {
  readonly requestId: RuntimeRequestId;
  readonly questions: ReadonlyArray<PendingUserInputQuestion>;
  /** Whether it can be closed with no answer: a question with a skip, or credentials to use. */
  readonly dismissible: boolean;
}

export interface PendingThreadRequests {
  readonly approvals: ReadonlyArray<PendingApproval>;
  readonly userInputs: ReadonlyArray<PendingUserInput>;
}

export const NO_PENDING_REQUESTS: PendingThreadRequests = {
  approvals: [],
  userInputs: [],
};

const nonBlank = (text: string, fallback: string): string => {
  const trimmed = text.trim();
  return trimmed === "" ? fallback : trimmed;
};
const promptOf = (request: PendingRequest): string =>
  [request.title, request.detail]
    .filter((line): line is string => line !== undefined && line.trim() !== "")
    .join("\n\n");

/** What one request asks, as the panel that answers it draws it. */
function pendingOf(
  request: PendingRequest,
): { approval: PendingApproval } | { userInput: PendingUserInput } {
  const requestId = request.id as RuntimeRequestId;
  const prompt = promptOf(request);
  const choices = credentialChoices(request);
  if (choices !== undefined) {
    // Several stored credentials: one choice for each, and dismissing it is "use none".
    return {
      userInput: {
        requestId,
        dismissible: true,
        questions: [
          {
            id: "answer",
            header: "Credentials",
            question: nonBlank(prompt, "Use these stored credentials?"),
            options: choices.map((choice) => ({
              label: choice.label,
              description: choice.description,
              value: choice.id,
            })),
            multiSelect: true,
            allowCustomAnswer: false,
          },
        ],
      },
    };
  }
  const kind = requestKindOf(request.kind, request.data);
  if (kind === "user_input") {
    // What skips the question is the panel's own dismiss, so "Skip" is not also a choice.
    const skip = decisionsOf(request).find(
      (one) => one.decision === "cancel",
    )?.actionId;
    const actions = request.actions ?? [];
    return {
      userInput: {
        requestId,
        dismissible: skip !== undefined,
        questions: [
          {
            id: "answer",
            // The request's title is the question itself, so it is said once, as the question.
            header: "Question",
            question: nonBlank(prompt, "Question"),
            // An option's description may not be blank, so it repeats the label.
            options: actions
              .filter((action) => action.id !== skip)
              .map((action) => {
                const label = nonBlank(action.label, action.id);
                return { label, description: label, value: action.id };
              }),
            multiSelect: false,
            allowCustomAnswer: actions.length === 0 || takesOwnWords(request),
          },
        ],
      },
    };
  }
  const options = decisionsOf(request).map(({ decision, label }) => ({
    decision,
    label,
  }));
  return {
    approval: {
      requestId,
      requestKind: kind,
      ...(prompt === "" ? {} : { detail: prompt }),
      ...(options.length === 0 ? {} : { options }),
      ...(request.link === undefined ? {} : { link: request.link }),
    },
  };
}

const made = new WeakMap<
  ReadonlyArray<PendingRequest>,
  PendingThreadRequests
>();

/**
 * The approvals and questions a thread waits on, the oldest first. A sub-thread's request says
 * whose it is. The same list of requests gives back the same answer.
 */
export function pendingRequestsOf(
  state: Pick<ThreadState, "requests">,
): PendingThreadRequests {
  const requests = state.requests;
  if (requests.length === 0) return NO_PENDING_REQUESTS;
  const known = made.get(requests);
  if (known !== undefined) return known;
  const approvals: PendingApproval[] = [];
  const userInputs: PendingUserInput[] = [];
  const ordered = requests
    .filter((request) => !isSecretRequest(request))
    .map((request) => offeredRequest(raisedRequest(request)))
    .toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  for (const request of ordered) {
    const pending = pendingOf(request);
    if ("approval" in pending) approvals.push(pending.approval);
    else userInputs.push(pending.userInput);
  }
  const result =
    approvals.length === 0 && userInputs.length === 0
      ? NO_PENDING_REQUESTS
      : {
          approvals:
            approvals.length === 0 ? NO_PENDING_REQUESTS.approvals : approvals,
          userInputs:
            userInputs.length === 0
              ? NO_PENDING_REQUESTS.userInputs
              : userInputs,
        };
  made.set(requests, result);
  return result;
}
