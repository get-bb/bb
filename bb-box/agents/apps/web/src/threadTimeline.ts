// agents: the rows of a thread's timeline, made from its own state (`ThreadState`), its runs
// (`ThreadChat.runs`, `idOf`) and the requests answered while the page had it open
// (`ThreadChat.answered`), in the shapes the timeline draws (its turn items) (DESIGN.md,
// "Translating a thread"). Every kind of row is made here, and so is their order (`OwnItems.at`);
// the list the timeline draws, with a long thread's window and the pages of its past, is
// threadTimelineList.ts.
import { offeredRequest } from "./offeredRequest"; // agents
import { TOOL_NOT_RUN } from "./toolNotRun"; // agents
import {
  credentialChoices,
  decisionsOf,
  isSecretRequest,
  raisedRequest,
  requestKindOf,
} from "@bb-box/agents-client/requests";
import { userMessageIdOf, type ThreadRuns } from "@bb-box/agents-client/runs";
import {
  subagentsOf,
  SUBTHREAD_TOOL,
  type SubagentFacts,
} from "@bb-box/agents-client/subthreads";
import { hasPast } from "@bb-box/agents-client/thread";
import { toolTitle } from "@bb-box/agents-client/toolTitles";
import {
  fileAttachmentId,
  imageAttachmentId,
  visualAttachmentId,
  type ChatMessage,
  type Json,
  type MessageFile,
  type MessagePart,
  type PendingRequest,
  type Plan,
  type RowPart,
  type ThreadState,
  type ToolPart,
} from "@bb-box/agents-protocol";
// A message's rows are numbered within `ORDINAL_STEP` places, and a thread with a past from
// `PAST_ORDINALS` up, as the projection numbers them (its past's pages go below).
import type { AnsweredRequest } from "@bb-box/agents-client/page/aliases";
import type { OrchestrationV2TurnItem } from "@bb-box/agents-shared/types";
import {
  HTML_RENDER_TOOL_NAME,
  readHtmlRenderReference,
} from "@bb-box/agents-shared/htmlRender";
import * as DateTime from "effect/DateTime";

/** What the rows of a thread are made from: its id, state, runs and the ids its replies keep. */
export type TimelineChat = {
  readonly threadId: string;
  readonly createdAt: number;
  readonly state: ThreadState;
  readonly runs: ThreadRuns;
  readonly idOf: (messageId: string) => string;
  /** The requests that stopped waiting while the page had the thread open (`ThreadChat.answered`). */
  readonly answered: ReadonlyMap<string, AnsweredRequest>;
  /**
   * What every row's ordinal is raised by: `PAST_ORDINALS` for a thread with a past (`hasPast`)
   * unless this says otherwise (a page of its past is numbered below it).
   */
  readonly ordinalBase?: number;
  /** A call's output longer than this is left out of its row (`INLINE_OUTPUT` unless said). */
  readonly inlineOutputLimit?: number;
};

type Item = OrchestrationV2TurnItem;
/**
 * The rows made here: by id, and in order by place. Place 0 holds the requests raised before the
 * first message; place k a message's rows (the k-th) and the requests raised after it; the places
 * after the last message the steers waiting for the run, one each. Every row of place k is
 * numbered within `[ordinalBase + k * ORDINAL_STEP, ordinalBase + (k + 1) * ORDINAL_STEP)`, so the
 * rows of the places one after the other are in order. Each is made when it is first asked for.
 */
export type OwnItems = {
  get(id: string): Item | undefined;
  /** How many places there are. */
  readonly places: number;
  /** The rows of a place, in order: by ordinal, then by id. */
  at(place: number): ReadonlyArray<Item>;
  readonly ordinalBase: number;
};

const dt = (ms: number): DateTime.Utc => DateTime.makeUnsafe(ms);

/** A message's rows are numbered within this many places, in the order of its parts. */
export const ORDINAL_STEP = 10_000;
/**
 * Where a thread with a past numbers its rows from: below it are the messages of that past, each
 * a step, the latest just under it (threadTimelineList.ts). Room for ten million of them.
 */
export const PAST_ORDINALS = ORDINAL_STEP * 10_000_000;

/** The fields every row has: where it is, whose run it is, its status and times. */
function base(
  threadId: string,
  providerThread: boolean,
  id: string,
  ordinal: number,
  status: string,
  runId: string | null,
  startedAt: number,
  endedAt: number | null,
  title: string | null = null,
) {
  return {
    id,
    threadId,
    runId,
    nodeId: null,
    // An item of a run that began is its provider thread's, which is how the web app finds
    // what the thread can do for it (such as "Fork from this response").
    providerThreadId: providerThread ? `provider-thread:${threadId}` : null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status,
    title,
    startedAt: dt(startedAt),
    completedAt: endedAt === null ? null : dt(endedAt),
    updatedAt: dt(endedAt ?? startedAt),
  };
}

/**
 * A picture of a person's message as an attachment: its name, kind and size, never its bytes.
 * Its id is what the page asks a link for (`imageAttachmentId`); `index` counts the message's
 * pictures from zero.
 */
function imageAttachment(
  threadId: string,
  messageId: string,
  index: number,
  part: Extract<MessagePart, { type: "image" }>,
) {
  const padding = part.data.endsWith("==")
    ? 2
    : part.data.endsWith("=")
      ? 1
      : 0;
  const sizeBytes = Math.max(
    0,
    Math.floor((part.data.length * 3) / 4) - padding,
  );
  if (!/^image\//i.test(part.mimeType) || sizeBytes > 10 * 1024 * 1024)
    return [];
  const id =
    imageAttachmentId(threadId, messageId, index) ?? `img${index}-unnamed`;
  const extension = part.mimeType.slice(6).split(/[+;]/)[0] || "png";
  return [
    {
      type: "image" as const,
      id,
      name: `image-${index + 1}.${extension}`,
      mimeType: part.mimeType,
      sizeBytes,
    },
  ];
}

/** The files of a person's message that are not pictures: name, kind and size. */
function fileAttachments(
  threadId: string,
  files: readonly MessageFile[] | undefined,
) {
  return (files ?? []).flatMap((file) => {
    const id = fileAttachmentId(threadId, file.id);
    const name = file.name.trim().slice(0, 255);
    const mimeType = file.mimeType.trim().slice(0, 100);
    if (
      id === undefined ||
      name === "" ||
      mimeType === "" ||
      !Number.isInteger(file.size) ||
      file.size < 1 ||
      file.size > 50 * 1024 * 1024
    )
      return [];
    return [
      { type: "file" as const, id, name, mimeType, sizeBytes: file.size },
    ];
  });
}

/** What a person's message says: its words, and its pictures and files as attachments. */
export function userMessageContent(threadId: string, message: ChatMessage) {
  const id = userMessageIdOf(message);
  return {
    text: message.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n\n"),
    attachments: [
      ...message.parts
        .filter((part) => part.type === "image")
        .flatMap((part, imageIndex) =>
          imageAttachment(threadId, id, imageIndex, part),
        ),
      ...fileAttachments(threadId, message.files),
    ],
  };
}

/** What a message's rows depend on besides the message itself. */
type Placed = {
  readonly threadId: string;
  readonly index: number;
  readonly ordinalBase: number;
  readonly runId: string | null;
  readonly providerThread: boolean;
  readonly at: number;
  readonly intent: string | undefined;
  readonly key: string;
  /** Whether its run failed: a failed reply's error row is its run's. */
  readonly runFailed: boolean;
  /** A call's output longer than this is left out of its row. */
  readonly limit: number;
  /** The plans its calls wrote, by call (`ThreadState.plans`). */
  readonly plans: ReadonlyMap<string, Plan>;
  /**
   * The sub-threads its calls started and its rows of their word speak of, by the call that
   * started each (`subagentsOf`).
   */
  readonly subagents: ReadonlyMap<string, SubagentFacts>;
  /** The requests its rows of answers say, by part (`answeredRows`). */
  readonly answered: ReadonlyMap<number, AnsweredRequest>;
  /**
   * agents: an aborted reply that is the thread's last word while the thread is busy: one cut
   * by a backend that stopped, being taken up again where it was. It is not over, so it has no
   * "Run interrupted" divider.
   */
  readonly takenUp: boolean;
};

const placeKey = (placed: Placed) =>
  `${placed.threadId}\u0000${placed.index}\u0000${placed.ordinalBase}\u0000${placed.runId}\u0000${placed.providerThread}\u0000${placed.at}\u0000${placed.intent}\u0000${placed.key}\u0000${placed.runFailed}\u0000${placed.limit}\u0000${placed.takenUp}`;

/** The plans a message's calls wrote: what its rows depend on of the thread's plans. */
const plansOf = (
  message: ChatMessage,
  plans: ReadonlyMap<string, Plan>,
): Plan[] =>
  message.parts.flatMap((part) => {
    if (part.type !== "tool" || (part.name !== "plan" && part.name !== "todo"))
      return [];
    const plan = plans.get(part.toolCallId);
    return plan === undefined ? [] : [plan];
  });

const NO_SUBAGENTS: ReadonlyMap<string, SubagentFacts> = new Map();

const REPORTED = "subthreads.reported";

/**
 * Whether a message has a call that started a sub-thread, or a row a sub-thread's word came back
 * as: its rows then read the sub-thread's.
 */
const readsSubthreads = (message: ChatMessage): boolean =>
  message.parts.some(
    (part) =>
      (part.type === "tool" &&
        part.name === SUBTHREAD_TOOL &&
        part.status === "done") ||
      (part.type === "row" && part.kind === REPORTED),
  );

/** The sub-thread a row of its word speaks of: the last call that started that child. */
function reportedFacts(
  part: RowPart,
  subagents: ReadonlyMap<string, SubagentFacts>,
): SubagentFacts | undefined {
  if (part.kind !== REPORTED) return undefined;
  const childId = str(record(part.data).childId);
  if (childId === undefined) return undefined;
  let facts: SubagentFacts | undefined;
  for (const one of subagents.values())
    if (one.childId === childId) facts = one;
  return facts;
}

/** What a message's rows depend on of the sub-threads its calls started or its rows speak of. */
const subagentsKeyOf = (
  message: ChatMessage,
  subagents: ReadonlyMap<string, SubagentFacts>,
) =>
  subagents.size === 0
    ? ""
    : message.parts
        .map((part) => {
          const facts =
            part.type === "tool"
              ? subagents.get(part.toolCallId)
              : part.type === "row"
                ? reportedFacts(part, subagents)
                : undefined;
          return facts === undefined
            ? ""
            : [
                facts.childId,
                facts.title,
                facts.prompt,
                facts.model,
                facts.status,
                facts.result,
                facts.completedAt,
                facts.at,
              ].join("\u0000");
        })
        .join("\u0001");

/** A call's output longer than this is left out of its row, and read whole when it is opened. */
const INLINE_OUTPUT = 32_768;

const record = (value: Json | undefined): Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : {};
const str = (value: Json | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;
const firstStr = (args: Record<string, Json>, ...keys: string[]) => {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
};
const nonBlank = (value: string | undefined, fallback: string) =>
  value === undefined || value.trim() === "" ? fallback : value;

const ERROR_CLASSES = [
  "usage_limit",
  "provider_error",
  "transport_error",
  "permission_error",
  "validation_error",
];

/** A failure as an error row says it: its class where the timeline has a name for it. */
function failure(message: string | undefined, errorClass: string | undefined) {
  return {
    class:
      errorClass !== undefined && ERROR_CLASSES.includes(errorClass)
        ? errorClass
        : "unknown",
    message: nonBlank(message, "The run failed.").slice(0, 4096).trim(),
    code: null,
    retryable: null,
  };
}

/**
 * A plugin's row with no card of its own, as the one string a notice row is: its title and
 * detail on the first line ("Door check: Scheduled task"), which is what the row shows closed,
 * then a line for each of its fields ("Report: ..."), shown when it is opened. No mark between
 * them (no "·" in bb box): a field is its own line.
 */
export const rowNotice = (part: {
  title: string;
  detail?: string;
  fields?: readonly { label: string; value: string }[];
}) =>
  [
    [part.title, part.detail]
      .filter((line) => line !== undefined && line !== "")
      .join(": "),
    ...(part.fields ?? [])
      .filter((field) => field.value.trim() !== "")
      .map((field) => `${field.label}: ${field.value}`),
  ].join("\n");

/** The names a secret may have. */
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const trimmed = (value: Json | undefined): string =>
  typeof value === "string" ? value.trim() : "";
const orNull = (value: Json | undefined): string | null =>
  trimmed(value) || null;

/** The secrets a request for them asks for, in order: each one's name and what it is. */
function secretFieldsOf(data: Record<string, Json>) {
  return (Array.isArray(data.fields) ? data.fields : [])
    .map((field) => ({
      name: trimmed(record(field).name),
      description: trimmed(record(field).description),
    }))
    .filter((field) => SECRET_NAME.test(field.name));
}

/** A pending request for secrets, as its card says it (`plugins/secrets`). */
function pendingSecretFields(request: PendingRequest) {
  const data = record(request.data);
  return {
    fields: secretFieldsOf(data),
    purpose: trimmed(data.purpose),
    file: orNull(data.file),
    machine: orNull(data.machine),
    keep: data.keep === true,
  };
}

/**
 * The secrets plugin's row for an answered request (`secrets.answered`): the names, where they
 * went and whether they were saved. `requestId` is absent on a row written before the plugin
 * stored it.
 */
function secretRowOf(part: RowPart) {
  if (part.kind !== "secrets.answered") return undefined;
  const data = record(part.data);
  const names = (Array.isArray(data.names) ? data.names : []).filter(
    (name): name is string =>
      typeof name === "string" && SECRET_NAME.test(name),
  );
  const requestId = trimmed(data.requestId);
  return {
    requestId: requestId === "" ? undefined : requestId,
    fields: names.map((name) => ({ name, description: "" })),
    file: orNull(data.file),
    machine: orNull(data.machine),
    saved: data.saved === true,
  };
}

/**
 * A plugin's row that says how a request was answered: the approvals plugin's and the ask
 * plugin's, by their kinds and what they store (`plugins/approvals`, `plugins/ask`).
 */
function answeredRowOf(part: MessagePart):
  | {
      type: "approval" | "question";
      about: string;
      detail: string;
      declined: boolean;
      answer: string | null;
    }
  | undefined {
  if (part.type !== "row") return undefined;
  const data = record(part.data);
  if (part.kind === "approvals.answered" && typeof data.title === "string") {
    return {
      type: "approval",
      about: data.title,
      detail: str(data.detail) ?? "",
      declined: data.decision === "deny",
      answer: null,
    };
  }
  if (part.kind === "ask.answered" && typeof data.question === "string") {
    const answer = str(data.answer) ?? null;
    return {
      type: "question",
      about: data.question,
      detail: "",
      declined: answer === null,
      answer,
    };
  }
  return undefined;
}

/** How a sub-thread's word reached its parent, as the outcome its notification names. */
const NOTIFIED: Record<string, "completed" | "failed" | "cancelled"> = {
  reported: "completed",
  failed: "failed",
  stopped: "cancelled",
};

/**
 * The row a sub-thread's word came back as, as the notification about that sub-thread the
 * timeline draws as its card again ("Finished", "Failed" or "Stopped", its result, the time):
 * the card where its call was folds away with the rest of its run's work. A row about a
 * sub-thread this thread shows no card for stays a plain row.
 */
function subagentNotification(
  part: RowPart,
  subagents: ReadonlyMap<string, SubagentFacts>,
) {
  const facts = reportedFacts(part, subagents);
  if (facts === undefined) return undefined;
  const data = record(part.data);
  const text = (str(data.text) ?? "").trim();
  const fields = {
    type: "notification",
    source: { kind: "subagent", childThreadId: facts.childId },
    outcome: NOTIFIED[str(data.outcome) ?? ""] ?? "unknown",
    summary:
      part.title.trim() === "" ? `${facts.title} reported` : part.title.trim(),
    ...(text === "" ? {} : { detail: text }),
  };
  // When it came to rest, where the row says: the time the card says.
  return { fields, at: typeof data.at === "number" ? data.at : undefined };
}

/** A call's status as its row says it. */
function toolStatus(part: ToolPart, message: ChatMessage): string {
  if (part.status === "done") return "completed";
  // A call a person's Stop ended is marked by the backend (`ToolPart.aborted`).
  if (part.aborted === true) return "interrupted";
  // A call that did nothing (refused, no computer, no such tool) did not fail: it did not run.
  // Its item says so (`toolNonExecutionKind`); the work log reads it as not run.
  if (part.notRun === true) return "cancelled";
  if (part.status === "error") return "failed";
  // A call that never finished ended with its message.
  if (message.status === "aborted") return "interrupted";
  if (message.status === "error") return "cancelled";
  return part.status;
}

/**
 * The page a `visual` call drew, as the HTML render the timeline draws where the call was.
 * Undefined for a call that failed, has not ended, or says nothing usable about its page: that
 * one is a tool call like any other.
 */
function visualRender(part: ToolPart, threadId: string) {
  if (part.name !== "visual" || part.status !== "done") return undefined;
  const visual = record(record(part.details).visual);
  if (typeof visual.id !== "string") return undefined;
  const attachmentId = visualAttachmentId(threadId, visual.id);
  return attachmentId === undefined
    ? undefined
    : readHtmlRenderReference({
        attachmentId,
        title: visual.title,
        height: visual.height,
      });
}

/** A tool call's row: a command, a file's change, a search, a page drawn, or any other call. */
function toolItem(
  part: ToolPart,
  common: ReturnType<typeof base>,
  threadId: string,
  limit: number,
) {
  const args = record(part.args);
  const details = record(part.details);
  const output = part.output;
  const path = firstStr(args, "path", "file_path", "filePath", "file");
  const htmlRender = visualRender(part, threadId);
  if (htmlRender !== undefined) {
    // The page is read by its attachment id, so its source is not in the row too.
    const input = Object.fromEntries(
      Object.entries(args).filter(([key]) => key !== "html"),
    );
    return {
      ...common,
      type: "dynamic_tool",
      input,
      toolName: HTML_RENDER_TOOL_NAME,
      output: { htmlRender },
    };
  }
  switch (part.name) {
    case "bash": {
      const exitCode = details.exitCode;
      return {
        ...common,
        type: "command_execution",
        input: str(args.command) ?? "",
        ...(output === undefined || output === ""
          ? {}
          : output.length <= limit
            ? { output }
            : { outputOmitted: true }),
        ...(part.status === "error" ? { outputIndicatesFailure: true } : {}),
        ...(typeof exitCode === "number" && Number.isInteger(exitCode)
          ? { exitCode }
          : {}),
      };
    }
    case "write":
    case "edit": {
      const oldStr = firstStr(args, "oldText", "old_string", "oldStr");
      const newStr =
        part.name === "write"
          ? firstStr(args, "content", "text")
          : firstStr(args, "newText", "new_string", "newStr");
      const diffStr = str(details.diff);
      return {
        ...common,
        type: "file_change",
        fileName: nonBlank(path, "file"),
        ...(diffStr === undefined ? {} : { diffStr }),
        ...(oldStr === undefined ? {} : { oldStr }),
        ...(newStr === undefined ? {} : { newStr }),
      };
    }
    case "grep":
    case "find":
    case "glob": {
      const pattern = firstStr(args, "pattern", "query", "glob");
      return {
        ...common,
        type: "file_search",
        ...(pattern === undefined ? {} : { pattern }),
      };
    }
    case "web_search": {
      const query = firstStr(args, "query", "q");
      return {
        ...common,
        type: "web_search",
        ...(query === undefined ? {} : { patterns: [query] }),
      };
    }
    default: {
      // Without a title the timeline would name the row by the tool's raw name ("Ask_user").
      const title =
        part.name === "read"
          ? `Read ${path ?? "a file"}`
          : part.name === "ls"
            ? `List ${path ?? "a folder"}`
            : toolTitle(part.name, part.args, part.details);
      return {
        ...common,
        ...(title === null ? {} : { title }),
        type: "dynamic_tool",
        toolName: part.name.trim() === "" ? null : part.name.trim(),
        input: part.args,
        ...(output === undefined
          ? {}
          : output.length <= limit
            ? { output }
            : { outputOmitted: true }),
      };
    }
  }
}

/** A sub-thread's card, where the call that started it is: it opens the sub-thread. */
function subagentItem(facts: SubagentFacts, common: ReturnType<typeof base>) {
  return {
    ...common,
    title: facts.title,
    updatedAt: dt(facts.at),
    type: "subagent",
    subagentId: `subagent:${facts.childId}`,
    // Stopped by stopping the sub-thread, which the page can do.
    origin: "app_owned",
    childThreadId: facts.childId,
    prompt: facts.prompt,
    result: facts.result,
  };
}

/**
 * The rows of a message: a person's message; each text part of a reply, each part of thinking;
 * its calls: the to-do lists they wrote (which the strip over the composer reads), the
 * sub-threads they started (a sub-thread's card) and the rest as tool
 * calls (the work log's rows); its notices (an error, a compaction, any other) and plugins' rows
 * (a request for secrets answered, a sub-thread's word, an approval or a question answered, any
 * other as a notice); and, for a reply that failed or was stopped, its run's error or its
 * "interrupted" row.
 */
function messageItems(message: ChatMessage, placed: Placed): Item[] {
  const { threadId, runId, providerThread, at } = placed;
  const first = placed.ordinalBase + (placed.index + 1) * ORDINAL_STEP;
  const row = (
    id: string,
    ordinal: number,
    status: string,
    startedAt: number,
    endedAt: number | null,
    title: string | null = null,
  ) =>
    base(
      threadId,
      providerThread,
      id,
      ordinal,
      status,
      runId,
      startedAt,
      endedAt,
      title,
    );
  const common = (
    id: string,
    ordinal: number,
    status: string,
    endedAt: number | null,
  ) => row(id, ordinal, status, at, endedAt);
  if (message.role === "user") {
    const id = userMessageIdOf(message);
    const { text, attachments } = userMessageContent(threadId, message);
    return [
      {
        ...common(id, first, "completed", at),
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId: id,
        ...(message.thread === undefined
          ? {}
          : { senderThreadId: message.thread.id }),
        inputIntent: placed.intent,
        text,
        attachments,
        // Where its sender would have the thread work, as the model was told it.
        ...(message.where === undefined ? {} : { agentsWhere: message.where }),
      } as unknown as Item,
    ];
  }
  const writing = message.status === "streaming";
  const end = writing ? null : (message.endedAt ?? at);
  const items: Item[] = [];
  const push = (item: object) => {
    items.push(item as unknown as Item);
  };
  message.parts.forEach((part, partIndex) => {
    const id = `${placed.key}:${partIndex}`;
    const ordinal = first + partIndex;
    switch (part.type) {
      case "text":
      case "thinking": {
        // Words that are not a reply's (a notice's) are a notice row.
        if (part.type === "text" && message.role !== "assistant") {
          push({
            ...common(id, ordinal, "completed", at),
            type: "system_notice",
            message: part.text,
          });
          return;
        }
        // Only the part at the end of a message still being written is being written.
        const streaming = writing && partIndex === message.parts.length - 1;
        const status = streaming ? "running" : "completed";
        const endedAt = streaming ? null : (end ?? at);
        push(
          part.type === "text"
            ? {
                ...common(id, ordinal, status, endedAt),
                type: "assistant_message",
                messageId: id,
                text: part.text,
                streaming,
              }
            : {
                ...common(id, ordinal, status, endedAt),
                type: "reasoning",
                text: part.text,
                streaming,
              },
        );
        return;
      }
      case "tool": {
        // A to-do list is drawn where the call that wrote it is; the call is not also a tool row.
        const plan =
          part.name === "todo" ? placed.plans.get(part.toolCallId) : undefined;
        if (plan !== undefined) {
          push({
            ...row(id, ordinal, "completed", at, part.endedAt ?? end ?? at),
            type: "todo_list",
            planId: plan.id,
            steps: plan.steps,
            ...(plan.explanation === undefined
              ? {}
              : { explanation: plan.explanation }),
          });
          return;
        }
        // An earlier call that wrote a list since replaced says nothing by itself. One that was
        // refused is shown, as any refused call is.
        if (part.name === "todo" && part.status !== "error") return;
        const startedAt = part.startedAt ?? at;
        // A call that started a sub-thread is the sub-thread's card.
        const facts = placed.subagents.get(part.toolCallId);
        if (facts !== undefined) {
          push(
            subagentItem(
              facts,
              row(id, ordinal, facts.status, startedAt, facts.completedAt),
            ),
          );
          return;
        }
        const endedAt =
          part.endedAt !== undefined
            ? part.endedAt
            : part.status === "done" ||
                part.status === "error" ||
                message.status === "aborted" ||
                message.status === "error"
              ? (end ?? at)
              : null;
        push(
          toolItem(
            part,
            {
              ...row(
                id,
                ordinal,
                toolStatus(part, message),
                startedAt,
                endedAt,
              ),
              ...(part.notRun === true
                ? { toolNonExecutionKind: TOOL_NOT_RUN }
                : {}),
            },
            threadId,
            placed.limit,
          ),
        );
        return;
      }
      case "notice":
        if (part.kind === "error") {
          push({
            ...common(id, ordinal, "failed", at),
            nodeId: runId === null ? null : `node:${runId}`,
            type: "error",
            failure: failure(part.text, message.errorClass),
          });
        } else if (part.kind === "compaction") {
          push({
            ...common(id, ordinal, "completed", at),
            type: "compaction",
            driver: null,
            ...(part.text.trim() === "" ? {} : { summary: part.text }),
          });
        } else {
          push({
            ...common(id, ordinal, "completed", at),
            type: "system_notice",
            message: part.text,
          });
        }
        return;
      case "row": {
        // A request for secrets that was answered: the card it was while pending.
        const secret = secretRowOf(part);
        if (secret !== undefined) {
          push({
            ...row(
              secret.requestId === undefined
                ? id
                : `request:${secret.requestId}`,
              ordinal,
              secret.saved ? "completed" : "cancelled",
              at,
              at,
              nonBlank(part.title, "Secret"),
            ),
            type: "secret_request",
            fields: secret.fields,
            purpose: "",
            file: secret.file,
            machine: secret.machine,
            keep: false,
            secretStatus: secret.saved ? "saved" : "declined",
          });
          return;
        }
        // A sub-thread's word: the notification about it, drawn as its card.
        const notified = subagentNotification(part, placed.subagents);
        if (notified !== undefined) {
          const when = Math.max(at, notified.at ?? at);
          push({
            ...row(id, ordinal, "completed", when, when, part.title),
            ...notified.fields,
          });
          return;
        }
        const answer = answeredRowOf(part);
        if (answer === undefined) {
          push({
            ...row(
              id,
              ordinal,
              part.status === "error"
                ? "failed"
                : part.status === "pending"
                  ? "running"
                  : "completed",
              at,
              part.status === "pending" ? null : at,
              part.title,
            ),
            type: "system_notice",
            message: rowNotice(part),
          });
          return;
        }
        // An answer to a request is the request's row, completed, or cancelled when the answer
        // was no: in the place of the plugin's row, by the request's id where this page saw it
        // waiting.
        const answered = placed.answered.get(partIndex);
        const requestId = answered?.request.id ?? id;
        const title = nonBlank(part.title, "Request");
        const common = row(
          answered === undefined ? id : `request:${requestId}`,
          ordinal,
          answer.declined ? "cancelled" : "completed",
          answered?.request.createdAt ?? at,
          at,
          title,
        );
        if (answer.type === "approval") {
          push({
            ...common,
            type: "approval_request",
            requestId,
            requestKind:
              answered === undefined
                ? requestKindOf("approval", { name: answer.about })
                : requestKindOf(answered.request.kind, answered.request.data),
            // An approval's line is its prompt, so who answered and how leads it.
            prompt: [title, answer.detail]
              .filter((line) => line !== "")
              .join("\n"),
          });
          return;
        }
        const question = nonBlank(answer.about, "Question");
        const questions = [
          {
            id: "answer",
            header: "Question",
            question,
            options: [],
            allowCustomAnswer: true,
          },
        ];
        push({
          ...common,
          type: "user_input_request",
          requestId,
          questions,
          ...(answer.answer === null
            ? // The row says no answer: what this person answered, where they did.
              questionAnswerOf(answered, questions)
            : {
                questionAnswer: {
                  requestId,
                  answers: { answer: answer.answer },
                  attachmentsByQuestionId: {},
                  questionTextById: { answer: question },
                },
              }),
        });
        return;
      }
      case "image":
        // An assistant's picture has no row that carries it without its bytes.
        return;
    }
  });
  if (message.role !== "assistant") return items;
  const endedAt = end ?? at;
  if (message.status === "error" && placed.runFailed) {
    push({
      ...row(
        `${placed.key}:error`,
        first + ORDINAL_STEP - 2,
        "failed",
        endedAt,
        endedAt,
      ),
      nodeId: `node:${runId}`,
      type: "error",
      failure: failure(message.error, message.errorClass),
    });
  }
  if (message.status === "aborted" && !placed.takenUp) {
    // On the run's root node, as its "Run interrupted" divider, which keeps that run's work
    // unfolded above it.
    push({
      ...row(
        `${placed.key}:interrupt`,
        first + ORDINAL_STEP - 1,
        "interrupted",
        endedAt,
        endedAt,
        "Interrupted",
      ),
      nodeId: runId === null ? null : `node:${runId}`,
      type: "run_interrupt_result",
      message: nonBlank(message.error, "Run interrupted by user"),
    });
  }
  return items;
}

const REQUEST = "request:";
/** A request's row comes after the rows of the message before it, within its step. */
const REQUEST_OFFSET = 5_000;
const NO_ANSWERS: ReadonlyMap<number, AnsweredRequest> = new Map();

/**
 * What a question this person answered while the page had the thread open says of the answers,
 * where its row does not already: the answers it was given, by question.
 */
function questionAnswerOf(
  answered: AnsweredRequest | undefined,
  questions: readonly { id: string; question: string }[],
) {
  if (answered?.answers === undefined) return {};
  return {
    questionAnswer: {
      requestId: answered.request.id,
      answers: answered.answers,
      attachmentsByQuestionId: {},
      questionTextById: Object.fromEntries(
        questions.map((question) => [question.id, question.question]),
      ),
    },
  };
}

/**
 * The row of a request waiting on a person, or of one answered while the page had the thread
 * open whose plugin left no row to say so: a request for secrets is its card (answered from
 * there); stored credentials to choose from are a question with a choice for each; a question
 * has its choices and takes the person's own words where it says so; anything else is an
 * approval with its decisions.
 */
function requestItem(
  request: PendingRequest,
  answered: AnsweredRequest | undefined,
  common: ReturnType<typeof base>,
): Item {
  const secret = isSecretRequest(request);
  const choices = credentialChoices(request);
  const declined =
    answered?.decision === "decline" || answered?.decision === "cancel";
  const status =
    answered === undefined
      ? "waiting"
      : declined || (secret && answered.decision !== "accept")
        ? "cancelled"
        : "completed";
  const row = { ...common, status };
  const prompt = [request.title, request.detail]
    .filter((line) => line !== undefined && line.trim() !== "")
    .join("\n\n");
  if (secret) {
    // Gone from the waiting list with no row yet: saved or declined if this person's own answer
    // said so, else ended (the thread was stopped, which takes back what it asked for).
    return {
      ...row,
      type: "secret_request",
      ...pendingSecretFields(request),
      secretStatus:
        answered === undefined
          ? "pending"
          : declined
            ? "declined"
            : answered.decision === "accept"
              ? "saved"
              : "cancelled",
    } as unknown as Item;
  }
  if (choices !== undefined) {
    const questions = [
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
    ];
    return {
      ...row,
      type: "user_input_request",
      requestId: request.id,
      // Dismissing it is "use none", as a question's skip is.
      responseMode: "message",
      questions,
      ...questionAnswerOf(answered, questions),
    } as unknown as Item;
  }
  const kind = requestKindOf(request.kind, request.data);
  if (kind === "user_input") {
    const skip = decisionsOf(request).find(
      (candidate) => candidate.decision === "cancel",
    )?.actionId;
    const questions = [
      {
        id: "answer",
        // The request's title is the question itself, so it is said once, as the question.
        header: "Question",
        question: nonBlank(
          [request.title, request.detail]
            .filter((line) => line !== undefined && line.trim() !== "")
            .join("\n\n"),
          "Question",
        ),
        // An option's description may not be blank, so it repeats the label.
        options: (request.actions ?? [])
          .filter((action) => action.id !== skip)
          .map((action) => ({
            label: nonBlank(action.label, action.id),
            description: nonBlank(action.label, action.id),
            value: action.id,
          })),
        // Their own words are taken where the question says so (the ask plugin's `allowOther`).
        allowCustomAnswer:
          (request.actions ?? []).length === 0 ||
          record(request.data).allowOther === true,
      },
    ];
    return {
      ...row,
      type: "user_input_request",
      requestId: request.id,
      // What skips the question is the dismiss of a request that takes its answer as a
      // message, so "Skip" is not also one of the numbered choices.
      ...(skip === undefined ? {} : { responseMode: "message" }),
      questions,
      ...questionAnswerOf(answered, questions),
    } as unknown as Item;
  }
  const options = decisionsOf(request).map(({ decision, label }) => ({
    decision,
    label,
  }));
  return {
    ...row,
    type: "approval_request",
    requestId: request.id,
    requestKind: kind,
    ...(prompt === "" ? {} : { prompt }),
    ...(options.length === 0 ? {} : { options }),
  } as unknown as Item;
}

/**
 * The rows of a thread, made from its state: each message's (`messageItems`), the steers its run
 * has not taken in yet, and its requests' (`requestItem`). A row is made when it is asked for (a
 * long thread draws its latest rows only), and a message or request that did not change, in the
 * same place of the same run, keeps the rows it had, so the timeline draws again only what
 * changed.
 */
export function createMessageItems() {
  // Each message's rows, with what they were made from besides it: its place, and the plans and
  // answered requests its parts say (kept by identity).
  const made = new WeakMap<
    ChatMessage,
    { place: string; deps: unknown[]; items: Item[] }
  >();
  let planOfCall: {
    plans: ThreadState["plans"] | undefined;
    byCall: Map<string, Plan>;
  } = {
    plans: undefined,
    byCall: new Map(),
  };
  type Steer = {
    place: string;
    text: string;
    files: readonly MessageFile[] | undefined;
    item: Item;
  };
  let steers = new Map<string, Steer>();
  type RequestEntry = {
    place: string;
    request: PendingRequest;
    answered: AnsweredRequest | undefined;
    item: Item;
  };
  let requestEntries = new Map<string, RequestEntry>();
  let previous: { chat: TimelineChat; items: OwnItems } | undefined;
  return (chat: TimelineChat): OwnItems => {
    if (
      previous !== undefined &&
      previous.chat.state === chat.state &&
      previous.chat.runs === chat.runs &&
      previous.chat.idOf === chat.idOf &&
      previous.chat.answered === chat.answered &&
      previous.chat.threadId === chat.threadId &&
      previous.chat.ordinalBase === chat.ordinalBase &&
      previous.chat.inlineOutputLimit === chat.inlineOutputLimit
    )
      return previous.items;
    const { threadId, state, runs, idOf, answered } = chat;
    const ordinalBase =
      chat.ordinalBase ?? (hasPast(state) ? PAST_ORDINALS : 0);
    const limit = chat.inlineOutputLimit ?? INLINE_OUTPUT;
    let started: Set<string> | undefined;
    const startedRuns = () =>
      (started ??= new Set(
        runs.runs
          .filter((run) => run.queued === undefined)
          .map((run) => run.id),
      ));
    if (planOfCall.plans !== state.plans)
      planOfCall = {
        plans: state.plans,
        byCall: new Map(
          (state.plans ?? []).map((plan) => [plan.toolCallId, plan]),
        ),
      };
    const plans = planOfCall.byCall;
    // The sub-threads the thread's calls started, read once the rows of a message that started
    // one are asked for.
    let subagents: Map<string, SubagentFacts> | undefined;
    const subagentsOfState = () => (subagents ??= subagentsOf(state));
    // Which message a row's id is of: a person's message by its id, a reply's rows by the id it
    // keeps (`<id>:<part>`), a steer by its own.
    const byId = new Map<string, number>();
    state.messages.forEach((message, index) => {
      byId.set(
        message.role === "user" ? userMessageIdOf(message) : idOf(message.id),
        index,
      );
    });
    const steerIndex = new Map(
      runs.pendingSteers.map((queued, index) => [queued.id, index]),
    );

    // A request's answer is also a row its plugin leaves in the transcript ("Ada allowed: …"):
    // a request answered while the page had the thread open is said by that row once the row is
    // there, by the request's id, in the row's place. Rows have no time of their own, and answers
    // are written in the order they were given: the latest answer is the latest such row, the
    // one before it the one before, each row once. Read once a row of an answer is asked for.
    let answeredRows:
      | {
          byMessage: Map<number, Map<number, AnsweredRequest>>;
          saidBy: Map<string, number>;
        }
      | undefined;
    const answeredRowsOf = () => {
      if (answeredRows !== undefined) return answeredRows;
      const byMessage = new Map<number, Map<number, AnsweredRequest>>();
      const saidBy = new Map<string, number>();
      const pending = new Set(state.requests.map((request) => request.id));
      for (const one of [...answered.values()].sort((a, b) => b.at - a.at)) {
        const request = one.request;
        if (pending.has(request.id)) continue;
        for (
          let index = state.messages.length - 1;
          index >= 0 && !saidBy.has(request.id);
          index--
        ) {
          const message = state.messages[index]!;
          for (
            let partIndex = message.parts.length - 1;
            partIndex >= 0;
            partIndex--
          ) {
            const row = answeredRowOf(message.parts[partIndex]!);
            if (
              row === undefined ||
              byMessage.get(index)?.has(partIndex) === true
            )
              continue;
            if ((row.type === "question") !== (request.kind === "question"))
              continue;
            if (row.about !== request.title) continue;
            byMessage.set(
              index,
              (byMessage.get(index) ?? new Map()).set(partIndex, one),
            );
            saidBy.set(request.id, index);
            break;
          }
        }
      }
      answeredRows = { byMessage, saidBy };
      return answeredRows;
    };

    // The requests said by a message's row (a request for secrets answered, or one answered
    // while the page had the thread open), by request: their rows are that message's.
    let saidByRow: Map<string, number> | undefined;
    const saidByRowOf = () => {
      if (saidByRow !== undefined) return saidByRow;
      saidByRow = new Map(answered.size === 0 ? [] : answeredRowsOf().saidBy);
      state.messages.forEach((message, index) => {
        for (const part of message.parts) {
          if (part.type !== "row") continue;
          const requestId = secretRowOf(part)?.requestId;
          if (requestId !== undefined && !saidByRow!.has(requestId))
            saidByRow!.set(requestId, index);
        }
      });
      return saidByRow;
    };

    const itemsOf = (index: number): Item[] => {
      const message = state.messages[index]!;
      const runId = runs.runOf[index]?.id ?? null;
      const placed: Placed = {
        threadId,
        index,
        ordinalBase,
        runId,
        providerThread: runId !== null && startedRuns().has(runId),
        at: runs.times[index]!,
        intent: message.role === "user" ? runs.intents[index] : undefined,
        key: message.role === "user" ? "" : idOf(message.id),
        runFailed:
          message.status === "error" && runs.runOf[index]?.status === "failed",
        limit,
        takenUp:
          message.status === "aborted" &&
          state.busy &&
          index === state.messages.length - 1,
        plans,
        subagents:
          message.role !== "user" && readsSubthreads(message)
            ? subagentsOfState()
            : NO_SUBAGENTS,
        answered:
          answered.size !== 0 &&
          message.parts.some((part) => answeredRowOf(part) !== undefined)
            ? (answeredRowsOf().byMessage.get(index) ?? NO_ANSWERS)
            : NO_ANSWERS,
      };
      const place = `${placeKey(placed)}\u0000${subagentsKeyOf(message, placed.subagents)}\u0000${[...placed.answered.keys()].join(",")}`;
      const deps: unknown[] =
        message.role === "user"
          ? []
          : [...plansOf(message, plans), ...placed.answered.values()];
      let entry = made.get(message);
      if (
        entry?.place !== place ||
        entry.deps.length !== deps.length ||
        entry.deps.some((dep, at) => dep !== deps[at])
      ) {
        entry = { place, deps, items: messageItems(message, placed) };
        made.set(message, entry);
      }
      return entry.items;
    };

    // The requests waiting on a person and the ones answered while the page had the thread
    // open, each after the last message there when it was raised (then by its time), and on its
    // anchor's run. Read once a request's row is asked for.
    type RequestPlace = {
      request: PendingRequest;
      answered: AnsweredRequest | undefined;
      ordinal: number;
      runId: string | null;
    };
    let requestPlaces: Map<string, RequestPlace> | undefined;
    const requestPlacesOf = () => {
      if (requestPlaces !== undefined) return requestPlaces;
      const pending = new Set(state.requests.map((request) => request.id));
      const listed: { request: PendingRequest; answered?: AnsweredRequest }[] =
        [
          ...[...answered.values()]
            .filter((one) => !pending.has(one.request.id))
            .map((one) => ({ request: one.request, answered: one })),
          ...state.requests.map((request) => ({ request })),
        ].sort(
          (a, b) =>
            a.request.createdAt - b.request.createdAt ||
            a.request.id.localeCompare(b.request.id),
        );
      const lastRun = runs.runs.findLast((run) => run.queued === undefined);
      const rank = new Map<number, number>();
      requestPlaces = new Map();
      for (const { request, answered: one } of listed) {
        const anchor = runs.times.findLastIndex(
          (time) => time <= request.createdAt,
        );
        const nth = rank.get(anchor) ?? 0;
        rank.set(anchor, nth + 1);
        const anchorRun = anchor === -1 ? undefined : runs.runOf[anchor];
        requestPlaces.set(request.id, {
          request,
          answered: one,
          ordinal:
            ordinalBase + (anchor + 1) * ORDINAL_STEP + REQUEST_OFFSET + nth,
          runId: (anchorRun ?? lastRun)?.id ?? null,
        });
      }
      return requestPlaces;
    };
    const lastRequestEntries = requestEntries;
    requestEntries = new Map();
    const requestOf = (requestId: string): Item | undefined => {
      const said = saidByRowOf().get(requestId);
      if (said !== undefined)
        return itemsOf(said).find((item) => item.id === `request:${requestId}`);
      return placedRequestOf(requestId);
    };
    // A request's own row, in its place after the message before it.
    const placedRequestOf = (requestId: string): Item | undefined => {
      const placed = requestPlacesOf().get(requestId);
      if (placed === undefined) return undefined;
      const providerThread =
        placed.runId !== null && startedRuns().has(placed.runId);
      const place = `${threadId}\u0000${placed.ordinal}\u0000${placed.runId}\u0000${providerThread}`;
      let entry =
        requestEntries.get(requestId) ?? lastRequestEntries.get(requestId);
      if (
        entry?.place !== place ||
        entry.request !== placed.request ||
        entry.answered !== placed.answered
      ) {
        entry = {
          place,
          request: placed.request,
          answered: placed.answered,
          item: requestItem(
            placed.answered === undefined
              ? offeredRequest(raisedRequest(placed.request))
              : placed.request,
            placed.answered,
            base(
              threadId,
              providerThread,
              `request:${requestId}`,
              placed.ordinal,
              "",
              placed.runId,
              placed.request.createdAt,
              placed.answered?.at ?? null,
              nonBlank(placed.request.title, "Request"),
            ),
          ),
        };
      }
      requestEntries.set(requestId, entry);
      return entry.item;
    };

    // Steers still waiting for the run's next step come after everything said so far. The ones
    // kept are those asked for since the thread last changed.
    const lastSteers = steers;
    steers = new Map();
    const steerOf = (index: number): Item => {
      const queued = runs.pendingSteers[index]!;
      const runId = runs.runs[runs.transcriptRuns - 1]!.id;
      const at = queued.createdAt || (runs.times.at(-1) ?? chat.createdAt);
      const ordinal =
        ordinalBase + (state.messages.length + 1 + index) * ORDINAL_STEP;
      const providerThread = startedRuns().has(runId);
      const place = `${threadId}\u0000${ordinal}\u0000${runId}\u0000${providerThread}\u0000${at}`;
      let entry = steers.get(queued.id) ?? lastSteers.get(queued.id);
      if (
        entry?.place !== place ||
        entry.text !== queued.text ||
        entry.files !== queued.files
      ) {
        entry = {
          place,
          text: queued.text,
          files: queued.files,
          item: {
            ...base(
              threadId,
              providerThread,
              queued.id,
              ordinal,
              "completed",
              runId,
              at,
              at,
            ),
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            messageId: queued.id,
            inputIntent: "steer",
            text: queued.text,
            attachments: fileAttachments(threadId, queued.files),
          } as unknown as Item,
        };
      }
      steers.set(queued.id, entry);
      return entry.item;
    };
    const steering = state.busy && runs.transcriptRuns > 0;

    // The requests with a row of their own, by the place they are after. One that a message's
    // row says (a request for secrets answered, or one answered while the page had the thread
    // open) is that row, the message's.
    let requestsByPlace: Map<number, string[]> | undefined;
    const requestsAt = (place: number): readonly string[] => {
      if (requestsByPlace === undefined) {
        requestsByPlace = new Map();
        const places = requestPlacesOf();
        const saidBy = places.size === 0 ? undefined : saidByRowOf();
        for (const [requestId, placed] of places) {
          if (saidBy!.has(requestId)) continue;
          const at = Math.floor((placed.ordinal - ordinalBase) / ORDINAL_STEP);
          const list = requestsByPlace.get(at);
          if (list === undefined) requestsByPlace.set(at, [requestId]);
          else list.push(requestId);
        }
      }
      return requestsByPlace.get(place) ?? NO_IDS;
    };
    const messageCount = state.messages.length;
    const steerCount = steering ? runs.pendingSteers.length : 0;

    const items: OwnItems = {
      places: messageCount + 1 + steerCount,
      ordinalBase,
      at(place) {
        if (place > messageCount)
          return place - messageCount - 1 < steerCount
            ? [steerOf(place - messageCount - 1)]
            : [];
        const own = place === 0 ? [] : itemsOf(place - 1);
        const requests = requestsAt(place);
        if (requests.length === 0) return inOrder(own);
        return [
          ...own,
          ...requests.map((requestId) => placedRequestOf(requestId)!),
        ].sort(byOrdinal);
      },
      get(id) {
        if (id.startsWith(REQUEST)) return requestOf(id.slice(REQUEST.length));
        const steer = steerIndex.get(id);
        if (steer !== undefined && steering) return steerOf(steer);
        let index = byId.get(id);
        if (index === undefined) {
          const colon = id.lastIndexOf(":");
          if (colon === -1) return undefined;
          index = byId.get(id.slice(0, colon));
          if (index === undefined || state.messages[index]!.role === "user")
            return undefined;
        }
        return itemsOf(index).find((item) => item.id === id);
      },
    };
    previous = { chat, items };
    return items;
  };
}

const NO_IDS: readonly string[] = [];

/** Rows in the order the timeline draws them: by ordinal, then by id. */
const byOrdinal = (a: Item, b: Item) =>
  a.ordinal - b.ordinal || String(a.id).localeCompare(String(b.id));
/** The rows in order: the same array where they are already. */
function inOrder(items: Item[]): Item[] {
  for (let index = 1; index < items.length; index += 1)
    if (byOrdinal(items[index - 1]!, items[index]!) > 0)
      return items.toSorted(byOrdinal);
  return items;
}
