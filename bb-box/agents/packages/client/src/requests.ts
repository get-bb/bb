// What a thread waits on a person for (`ThreadState.requests`), read the way its views draw it:
// what each of a request's actions decides, what it is about, the stored credentials it asks
// about, and the sub-thread that asked. See DESIGN.md, "Translating a thread".
import type { Json, PendingRequest } from "@bb-box/agents-protocol";

/** The five decisions an approval is answered with. */
export type Decision =
  | "accept"
  | "acceptForSession"
  | "acceptAlways"
  | "decline"
  | "cancel";

/** What a request is about: what the tool call it guards does, else a permission or a question. */
export type RequestKind =
  | "user_input"
  | "command"
  | "file-change"
  | "file-read"
  | "permission";

const nonBlank = (
  text: string | null | undefined,
  fallback: string,
): string => {
  const trimmed = (text ?? "").trim();
  return trimmed === "" ? fallback : trimmed;
};
const record = (value: Json | undefined): Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : {};
const str = (value: Json | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;

/**
 * Which of the five decisions each of a request's actions stands for: by what its id and
 * label say, then by its tone, then by its place (the first accepts, the others decline).
 * Each decision goes to the first action that claims it.
 */
export function decisionsOf(
  request: PendingRequest,
): { decision: Decision; actionId: string; label: string }[] {
  const taken = new Set<Decision>();
  const out: { decision: Decision; actionId: string; label: string }[] = [];
  (request.actions ?? []).forEach((action, index) => {
    const words = `${action.id} ${action.label}`.toLowerCase();
    const decision: Decision = /always/.test(words)
      ? "acceptAlways"
      : /session/.test(words)
        ? "acceptForSession"
        : /cancel|dismiss|skip/.test(words)
          ? "cancel"
          : /deny|decline|reject|refuse|\bno\b|don't|do not/.test(words)
            ? "decline"
            : /allow|approve|accept|yes|\bok\b|run|continue/.test(words) ||
                action.tone === "primary"
              ? "accept"
              : action.tone === "danger" || index > 0
                ? "decline"
                : "accept";
    if (taken.has(decision)) return;
    taken.add(decision);
    out.push({
      decision,
      actionId: action.id,
      label: nonBlank(action.label, action.id),
    });
  });
  // An approval shows two buttons, accept and decline, and puts every other choice in a
  // menu. A request whose only "no" is a "Not now" (a plugin to install, to try) has it as
  // its decline, so it is a button. A question's skip stays the app's dismiss.
  const later = out.find((one) => one.decision === "cancel");
  if (
    request.kind !== "question" &&
    later !== undefined &&
    !taken.has("decline")
  )
    later.decision = "decline";
  return out;
}

/**
 * The stored credentials a request asks about, where there are several: the person may allow
 * some and not others (`credentials.answer { allow }`), so it is asked as a question with one
 * choice for each. One item alone is a plain approval: use it, or don't.
 */
export function credentialChoices(
  request: PendingRequest,
): { id: string; label: string; description: string }[] | undefined {
  if (request.plugin !== "credentials" || request.kind !== "credentials")
    return undefined;
  const items = record(request.data).items;
  if (!Array.isArray(items) || items.length < 2) return undefined;
  return items.map((item) => {
    const one = record(item);
    const name = nonBlank(str(one.name), str(one.id) ?? "Credential");
    // Whose it is and what it is, then the words it was stored with: "Your variable: npm".
    const what = `${one.scope === "workspace" ? "The workspace's" : "Your"} ${one.kind === "file" ? "file" : "variable"}`;
    const label = str(one.label)?.trim() ?? "";
    return {
      id: str(one.id) ?? name,
      label: name,
      description: label === "" ? what : `${what}: ${label}`,
    };
  });
}

/** What a request is about. */
export function requestKindOf(kind: string, data?: Json): RequestKind {
  if (kind === "question") return "user_input";
  // Only the approvals plugin asks about a tool call. Another plugin's request (credentials,
  // a plugin or a skill to install, a computer) is a permission, whatever its data names.
  if (kind !== "approval") return "permission";
  const fields = record(data);
  // The approvals plugin says what a call touches as subjects: `tool:bash`, `tool:files`. A
  // machine's subject is its name, which says nothing about the kind of call.
  const subjects = (
    Array.isArray(fields.subjects) ? fields.subjects : []
  ).filter(
    (subject) => typeof subject === "string" && subject.startsWith("tool:"),
  );
  const about = [
    fields.tool,
    fields.name,
    fields.kind,
    fields.type,
    ...subjects,
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
  if (
    /bash|command|shell|exec/.test(about) ||
    typeof fields.command === "string"
  )
    return "command";
  if (/write|edit|patch|file-change|file_change|tool:files/.test(about))
    return "file-change";
  if (/read/.test(about)) return "file-read";
  return "permission";
}

/** A request for secrets (`plugins/secrets`, the agent's `request_secret`): answered from its card. */
export const isSecretRequest = (
  request: Pick<PendingRequest, "plugin" | "kind">,
) => request.plugin === "secrets" || request.kind === "secret";

/** Whether a question takes a person's own words (the ask plugin's `allowOther`). */
export const takesOwnWords = (request: PendingRequest): boolean =>
  record(request.data).allowOther === true;

/**
 * A request, saying whose it is where a sub-thread asked. The backend lists what a sub-thread
 * waits on a person for on the thread that started it; the views draw each as the thread's own
 * request, so the one line they have for more says which sub-thread asks.
 */
export function raisedRequest(request: PendingRequest): PendingRequest {
  if (request.threadId === undefined) return request;
  const whose = `Asked by the sub-agent "${request.from ?? request.threadId}".`;
  return {
    ...request,
    detail:
      request.detail === undefined || request.detail.trim() === ""
        ? whose
        : `${request.detail}\n\n${whose}`,
  };
}

/** One operation of the gateway to call, by name, with its input. */
export type AnswerCall = { op: string; input: Record<string, unknown> };

/** Why an answer is not sent, in the words a person reads. */
export type AnswerRefusal = { refuse: string };

/**
 * What a person answers a request with: an approval's decision, a question's answers (by
 * question id; `answer` for a request's one question), or dismissing it (the question's skip).
 */
export type RequestAnswer =
  | { readonly decision: Decision }
  | { readonly answers: Readonly<Record<string, unknown>> }
  | { readonly dismiss: true };

/** The text of an answer, wherever the client put it: a string, a list, or an object around one. */
function answerText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return answerText(value[0]);
  if (typeof value === "object" && value !== null) {
    const inner = value as Record<string, unknown>;
    return answerText(
      inner.value ?? inner.answer ?? inner.answers ?? inner.label ?? inner.text,
    );
  }
  return undefined;
}

/** What an answer picks of a request: an action's id, words of the person's own, or stored credentials to allow. */
type Picked = string | { text: string } | { allow: string[] };

function pickOf(
  request: PendingRequest,
  answer: RequestAnswer,
): Picked | undefined {
  const decisions = decisionsOf(request);
  if ("dismiss" in answer) {
    return (
      decisions.find((candidate) => candidate.decision === "cancel") ??
      decisions.find((candidate) => candidate.decision === "decline")
    )?.actionId;
  }
  if ("decision" in answer) {
    const wanted = answer.decision;
    // A choice the request does not offer falls to the nearest one it does.
    const order: Decision[] =
      wanted === "acceptForSession" || wanted === "acceptAlways"
        ? [wanted, "accept"]
        : wanted === "cancel"
          ? ["cancel", "decline"]
          : wanted === "decline"
            ? ["decline", "cancel"]
            : [wanted];
    for (const decision of order) {
      const match = decisions.find(
        (candidate) => candidate.decision === decision,
      );
      if (match !== undefined) return match.actionId;
    }
    return undefined;
  }
  const answers = answer.answers;
  const given = answers.answer ?? Object.values(answers)[0];
  const choices = credentialChoices(request);
  if (choices !== undefined) {
    // The ticked items, by id as the options' values or by name, and no others.
    const ticked = (Array.isArray(given) ? given : [given]).filter(
      (one): one is string => typeof one === "string",
    );
    const allow = choices
      .filter(
        (choice) => ticked.includes(choice.id) || ticked.includes(choice.label),
      )
      .map((choice) => choice.id);
    return allow.length === 0 ? undefined : { allow };
  }
  const text = answerText(given);
  if (text === undefined) return undefined;
  const actions = request.actions ?? [];
  if (actions.length === 0) return text;
  const choice = (
    actions.find((action) => action.id === text) ??
    actions.find((action) => action.label.trim() === text.trim())
  )?.id;
  if (choice !== undefined) return choice;
  return takesOwnWords(request) && text.trim() !== ""
    ? { text: text.trim() }
    : undefined;
}

/**
 * The call that answers a request, as the request says it is answered (`PendingRequest.answer`
 * names the operation): the thread, the request and the action picked; or `text`, where it
 * takes the person's own words; or `allow`, where it asks which stored credentials to use. A
 * sub-thread's request is listed on the thread that started it and answered in the sub-thread.
 */
export function planAnswer(
  threadId: string,
  request: PendingRequest | undefined,
  answer: RequestAnswer,
): AnswerCall | AnswerRefusal {
  if (request === undefined)
    return { refuse: "That request is no longer waiting for an answer." };
  if (request.answer === undefined)
    return { refuse: "That request cannot be answered from here." };
  const picked = pickOf(request, answer);
  if (picked === undefined)
    return { refuse: "That answer is not one of the choices." };
  return {
    op: request.answer,
    input: {
      threadId: request.threadId ?? threadId,
      requestId: request.id,
      ...(typeof picked === "string" ? { action: picked } : picked),
    },
  };
}

/** The request a timeline row is (`request:<id>`), or undefined when the row is not a request's. */
export const requestIdOfItem = (itemId: string): string | undefined =>
  itemId.startsWith("request:") && itemId.length > "request:".length
    ? itemId.slice("request:".length)
    : undefined;

/** A request for secrets answered from its card: the values typed, by name, or no. */
export type SecretAnswer = {
  readonly threadId: string;
  /** The card's row (`request:<id>`). */
  readonly turnItemId: string;
  readonly answer:
    | {
        readonly type: "save";
        readonly values: Readonly<Record<string, string>>;
        readonly keep?: boolean;
      }
    | { readonly type: "decline" };
};

/** Why a secret's answer is not sent, or was refused. */
export type SecretRefusalReason =
  | "load_failed"
  | "not_found"
  | "already_answered"
  | "store_failed";

/** What the card says for each refusal. */
export const SECRET_REFUSALS: Record<SecretRefusalReason, string> = {
  load_failed: "Could not load the secret request.",
  not_found: "This secret request no longer exists.",
  already_answered: "This secret request was already answered.",
  store_failed: "Could not store the secret.",
};

/**
 * The call a secret's answer makes: the request's own answer (`secrets.answer`) with the values
 * and the keep choice, or `decline`. `requests` is the thread's pending list, and `answered`
 * says whether an id not in it was pending earlier.
 */
export function planSecretAnswer(
  input: SecretAnswer,
  requests: readonly PendingRequest[],
  answered: (requestId: string) => boolean = () => false,
): AnswerCall | { refuse: SecretRefusalReason } {
  const requestId = requestIdOfItem(String(input.turnItemId));
  const request =
    requestId === undefined
      ? undefined
      : requests.find((one) => one.id === requestId && isSecretRequest(one));
  if (requestId === undefined || request === undefined) {
    return {
      refuse:
        requestId !== undefined && answered(requestId)
          ? "already_answered"
          : "not_found",
    };
  }
  const op = request.answer ?? "secrets.answer";
  const threadId = String(input.threadId);
  if (input.answer.type === "decline")
    return { op, input: { threadId, requestId, action: "decline" } };
  const { values, keep } = input.answer;
  return {
    op,
    input: {
      threadId,
      requestId,
      values: { ...values },
      ...(keep === undefined ? {} : { keep }),
    },
  };
}

/** A refusal's sentence, unless it repeats something that was typed: then nothing is said. */
export function safeSentence(
  sentence: string,
  call: AnswerCall | undefined,
): string | undefined {
  const given = call?.input.values;
  const values = (
    typeof given === "object" && given !== null && !Array.isArray(given)
      ? Object.values(given as Record<string, unknown>)
      : []
  ).filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  return sentence.trim() === "" ||
    values.some((value) => sentence.includes(value))
    ? undefined
    : sentence;
}
