import {
  type ChatMessage,
  type ChatState,
  type ChatUsage,
  errorClassOf,
  type Json,
  type MessageFile,
  messageFilesOf,
  type MessageIntent,
  type MessagePart,
  type QueuedInput,
  type ToolPart,
  type WhereHint,
  whereHintOf,
} from "@bb-box/agents-protocol";
import type {
  AssistantMessage,
  ImageContent,
  TextContent,
  ToolResultMessage,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type {
  EntryRecord,
  InboxState,
  LiveState,
  UsageState,
} from "@earendil-works/pi-durable";
import { type Sender, senderOf, threadSenderOf } from "../caller.ts";
import { CUT_OFF_TEXT } from "./limits.ts";

type UserContent = UserMessage["content"];

/**
 * The kind of entry a message sent through `threads.send` is placed as. It is a user message to
 * the model like any other; the entry also carries what the message's sender and the thread's
 * actor know of it, which is then the same for every watcher and after every reload.
 */
export const MESSAGE_ENTRY = "agents.message";

export type MessageEntryData = {
  /** The id the sender gave it. */
  clientId?: string;
  intent: MessageIntent;
  /** When it was sent, for showing it while the running work has not taken it in yet. */
  sentAt?: number;
  /** When it was put in the thread's queue, for one that waited there. */
  queuedAt?: number;
  /** Where its sender would have the thread work, as it was told to the model. */
  where?: WhereHint;
  /** The files sent with it that are not pictures, which the thread keeps. */
  files?: MessageFile[];
};

/** What a message's entry says of it, read leniently: it is stored JSON. */
export function messageEntryData(data: unknown): Partial<MessageEntryData> {
  if (typeof data !== "object" || data === null) return {};
  const { clientId, intent, sentAt, queuedAt } = data as Record<
    string,
    unknown
  >;
  const where = whereHintOf((data as Record<string, unknown>).where);
  const files = messageFilesOf((data as Record<string, unknown>).files);
  return {
    ...(typeof clientId === "string" ? { clientId } : {}),
    ...(intent === "start" || intent === "steer" || intent === "queued"
      ? { intent }
      : {}),
    ...(typeof sentAt === "number" ? { sentAt } : {}),
    ...(typeof queuedAt === "number" ? { queuedAt } : {}),
    ...(where === undefined ? {} : { where }),
    ...(files.length === 0 ? {} : { files }),
  };
}

/**
 * The kind of entry the thread's actor writes when a person stops a run, just before it is
 * stopped. Nothing in pi-durable's transcript says when a run was stopped, and where a tool was
 * running its call's message had ended as any other, so the stop is an entry of its own: read
 * back, it marks the latest reply of the run it is in `aborted` and gives it the time. Never
 * shown, and nothing the model reads.
 */
export const STOP_ENTRY = "agents.stopped";

export type StopEntryData = {
  /** When the person stopped it. */
  at: number;
};

/**
 * The kind of entry the thread's actor writes when it ends a run that had stopped making
 * progress: shown as a reply that failed, in words that say what to do. Nothing the model reads.
 */
export const STALL_ENTRY = "agents.stalled";
export const STALLED_TEXT =
  "This run stopped making progress. Send a message to continue.";

export type StallEntryData = {
  /** When the run was ended. */
  at: number;
  /**
   * Why: absent for a run with nothing running, `cut-off` for one whose request to the model kept
   * being cut off before it could be sent (`limits.ts`).
   */
  reason?: "cut-off";
  /** What was unfinished and not running then, a line each: kept for whoever looks into it. */
  tasks?: string[];
  submissions?: number[];
};

/**
 * A stop that has been read, and where in the messages the run it stopped begins (`from`) and
 * where it was written (`to`). `id` is its entry's.
 */
type Stop = { id: string; at: number; from: number; to: number };

/** What pi-durable calls the result of a call that was stopped, in the result entry's diagnostics. */
const ABORTED_CODE = "aborted";

/** Whether a tool result's entry says the call was stopped, and not that it failed by itself. */
function wasAborted(entry: EntryRecord): boolean {
  const diagnostics = (
    entry.data as { diagnostics?: unknown } | null | undefined
  )?.diagnostics;
  return (
    Array.isArray(diagnostics) &&
    diagnostics.some(
      (one) => (one as { code?: unknown } | null)?.code === ABORTED_CODE,
    )
  );
}

/**
 * What pi-durable calls a call it never ran, in the result entry's diagnostics: one a hook
 * refused (approvals, a switched-off tool), one of no tool there is, and one whose
 * arguments do not fit.
 */
const NOT_RUN_CODES = new Set([
  "blocked",
  "tool_unavailable",
  "invalid_arguments",
]);

/** Whether a call did nothing: pi-durable never ran it, or its tool says so (`notRun`). */
function didNotRun(data: unknown, details: unknown): boolean {
  const diagnostics = (data as { diagnostics?: unknown } | null | undefined)
    ?.diagnostics;
  return (
    (details as { notRun?: unknown } | null | undefined)?.notRun === true ||
    (Array.isArray(diagnostics) &&
      diagnostics.some((one) =>
        NOT_RUN_CODES.has((one as { code?: unknown } | null)?.code as string),
      ))
  );
}

/**
 * Whether a message begins a run, as `threadFacts` counts runs: one that was sent, and did not
 * steer a run already going. A plugin's row does not: it can be written in the middle of a run.
 */
const beginsRun = (message: ChatMessage) =>
  message.role === "user" && message.intent !== "steer";

/**
 * Mark a run that was stopped: its latest reply. A reply that had already failed keeps its error.
 * It ended when it was stopped, or when the call that was running had been, which is a moment
 * later. A run stopped before it had a reply (the model had not begun to answer) is given an
 * empty one, stopped, where the stop was written: the person sees that it was stopped.
 */
function markStopped(
  messages: ChatMessage[],
  stop: Stop,
  /** The message at an index, to be changed: a copy put in its place where it must not be. */
  own: (index: number) => ChatMessage = (index) => messages[index]!,
): void {
  if (
    !messages.slice(stop.from).some((message) => message.role === "assistant")
  ) {
    messages.splice(Math.min(stop.to, messages.length), 0, {
      id: `${stop.id}:stopped`,
      role: "assistant",
      parts: [],
      status: "aborted",
      createdAt: stop.at,
      endedAt: stop.at,
    });
    return;
  }
  for (let index = messages.length - 1; index >= stop.from; index--) {
    if (messages[index]!.role !== "assistant") continue;
    if (messages[index]!.status === "error") return;
    const message = own(index);
    message.status = "aborted";
    message.endedAt = Math.max(
      stop.at,
      ...message.parts.map((part) =>
        part.type === "tool" ? (part.endedAt ?? 0) : 0,
      ),
    );
    return;
  }
}

/**
 * A plugin's own entry as a row: the template the host draws. Returns undefined for a kind
 * nothing draws, which is then not shown.
 */
export type RowRenderer = (
  kind: string,
  data: unknown,
) =>
  | {
      title: string;
      detail?: string;
      status?: "pending" | "done" | "error";
      fields?: { label: string; value: string }[];
    }
  | undefined;

/**
 * The note the server adds for the model, such as the send time. It is always the last block of
 * a message and never shown. Only the last block is read as one, so that words a person typed
 * cannot pass for it.
 */
function metaOf(content: UserContent): string | undefined {
  if (typeof content === "string") return undefined;
  const last = content.at(-1);
  return last?.type === "text" && last.text.startsWith("<meta ")
    ? last.text
    : undefined;
}

/** The blocks of a message that someone wrote: all of them but the server's note. */
function written<Block extends TextContent | ImageContent>(
  content: readonly Block[],
): Block[] {
  const last = content.at(-1);
  return last?.type === "text" && last.text.startsWith("<meta ")
    ? (content.slice(0, -1) as Block[])
    : (content as Block[]);
}

/** Who sent a message, from the note that travelled with it. */
function contentAuthor(content: UserContent): Sender | undefined {
  const meta = metaOf(content);
  return meta === undefined ? undefined : senderOf(meta);
}

/** Which thread sent a message, where it came from another thread. */
function contentThread(content: UserContent): Sender | undefined {
  const meta = metaOf(content);
  return meta === undefined ? undefined : threadSenderOf(meta);
}

/**
 * Whether a message is a plugin's nudge: the note of a report, which gives the agent a turn that
 * nobody sent a message for. It is written by the thread itself (`#reportEntry`) and never shown.
 */
function isNudge(content: UserContent): boolean {
  return metaOf(content)?.startsWith('<meta kind="report">') === true;
}

function contentParts(
  content: UserContent | (TextContent | ImageContent)[],
): MessagePart[] {
  if (typeof content === "string")
    return content === "" ? [] : [{ type: "text", text: content }];
  return written(content).flatMap((block): MessagePart[] => {
    if (block.type === "image")
      return [{ type: "image", mimeType: block.mimeType, data: block.data }];
    return block.text === "" ? [] : [{ type: "text", text: block.text }];
  });
}

export function contentText(
  content: UserContent | (TextContent | ImageContent)[],
): string {
  if (typeof content === "string") return content;
  return written(content)
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("");
}

/**
 * The tool an agent tells its user how the work is going with. A call to it is something the
 * agent said, so it is shown as words of its own and not as a step it took.
 */
export const PROGRESS_TOOL = "progress";

/** What a call to the progress tool says. Empty while its words are still on their way. */
function progressText(block: {
  name: string;
  arguments?: unknown;
}): string | undefined {
  if (block.name !== PROGRESS_TOOL) return undefined;
  const message = (block.arguments as { message?: unknown } | undefined)
    ?.message;
  return typeof message === "string" ? message : "";
}

const plain = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Adds what a progress call says. Some models write the same words as text in the same reply;
 * said twice, they are shown once, in whichever form says more.
 */
function addSaid(parts: MessagePart[], text: string): void {
  const said = plain(text);
  if (said === "") return;
  for (const part of parts) {
    if (part.type !== "text") continue;
    const written = plain(part.text);
    if (written.includes(said)) return;
    if (said.includes(written)) {
      part.text = text;
      return;
    }
  }
  parts.push({ type: "text", text });
}

function assistantParts(message: AssistantMessage): MessagePart[] {
  const parts: MessagePart[] = [];
  for (const block of message.content) {
    if (block.type === "text") {
      if (block.text !== "") parts.push({ type: "text", text: block.text });
    } else if (block.type === "thinking") {
      // Redacted thinking carries only an opaque payload for the provider; there is nothing to show.
      if (!block.redacted && block.thinking !== "") {
        parts.push({ type: "thinking", text: block.thinking });
      }
    } else if (progressText(block) !== undefined) {
      addSaid(parts, progressText(block)!);
    } else {
      parts.push({
        type: "tool",
        toolCallId: block.id,
        name: block.name,
        args: (block.arguments ?? {}) as Json,
        status: "pending",
      });
    }
  }
  return parts;
}

function assistantMessage(
  id: string,
  message: AssistantMessage,
  live: boolean,
): ChatMessage {
  const result: ChatMessage = {
    id,
    role: "assistant",
    parts: assistantParts(message),
    status: live
      ? "streaming"
      : message.stopReason === "error"
        ? "error"
        : message.stopReason === "aborted"
          ? "aborted"
          : "done",
    createdAt: message.timestamp,
    model: `${message.provider}/${message.model}`,
  };
  // The provider's answer is timed from the request to its end, which is when it was finished.
  if (!live && message.durationMs !== undefined) {
    result.endedAt = message.timestamp + Math.round(message.durationMs);
  }
  if (
    !live &&
    message.stopReason === "error" &&
    message.errorMessage !== undefined
  ) {
    result.error = message.errorMessage;
    result.errorClass = errorClassOf(message.errorMessage);
  }
  return result;
}

function notice(
  id: string,
  kind: "reset" | "compaction",
  text: string,
  at: number | undefined,
): ChatMessage {
  return {
    id,
    role: "notice",
    parts: [{ type: "notice", kind, text }],
    status: "done",
    ...(typeof at === "number" && at > 0 ? { createdAt: at } : {}),
  };
}

export function addUsage(total: ChatUsage, usage: Usage): void {
  total.inputTokens += usage.input + usage.cacheRead + usage.cacheWrite;
  total.outputTokens += usage.output;
  total.cost += usage.cost.total;
}

/** What the conversation held when a model last answered: everything it read plus its answer. */
function contextTokens(entries: readonly EntryRecord[]): number | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    const first = entry.model?.[0];
    if (entry.kind !== "pi.assistant" || first?.role !== "assistant") continue;
    const used = (first as AssistantMessage).usage as Usage | undefined;
    if (used === undefined) continue;
    const held = used.input + used.cacheRead + used.cacheWrite + used.output;
    // An answer that was cut off before the provider counted anything says nothing.
    if (Number.isFinite(held) && held > 0) return held;
  }
  return undefined;
}

function entryMessage(
  entry: EntryRecord,
  rows: RowRenderer | undefined,
): ChatMessage | undefined {
  const id = String(entry.id);
  const first = entry.model?.[0];
  switch (entry.kind) {
    case "pi.user":
    case MESSAGE_ENTRY: {
      if (first?.role !== "user") return undefined;
      const sent =
        entry.kind === MESSAGE_ENTRY ? messageEntryData(entry.data) : {};
      const parts = contentParts(first.content);
      // A note to the model alone, such as being set going again, is not something anyone said.
      if (parts.length === 0) return undefined;
      const author = contentAuthor(first.content);
      const thread = contentThread(first.content);
      return {
        id,
        role: "user",
        parts,
        status: "done",
        createdAt: first.timestamp,
        ...(sent.clientId === undefined ? {} : { clientId: sent.clientId }),
        ...(sent.intent === undefined ? {} : { intent: sent.intent }),
        ...(sent.queuedAt === undefined ? {} : { queuedAt: sent.queuedAt }),
        ...(author === undefined ? {} : { author }),
        ...(thread === undefined ? {} : { thread }),
        ...(sent.where === undefined ? {} : { where: sent.where }),
        ...(sent.files === undefined ? {} : { files: sent.files }),
      };
    }
    case "pi.assistant": {
      if (first?.role !== "assistant") return undefined;
      const message = assistantMessage(id, first, false);
      // An attempt that was cut off before it produced anything has nothing to show.
      return message.parts.length === 0 && message.status !== "error"
        ? undefined
        : message;
    }
    case STALL_ENTRY: {
      const data = entry.data as Partial<StallEntryData> | null | undefined;
      const at = data?.at;
      return {
        id,
        role: "assistant",
        parts: [],
        status: "error",
        error: data?.reason === "cut-off" ? CUT_OFF_TEXT : STALLED_TEXT,
        errorClass: "unknown",
        ...(typeof at === "number" ? { createdAt: at, endedAt: at } : {}),
      };
    }
    case "pi.reset":
      return notice(
        id,
        "reset",
        first?.role === "user" ? contentText(first.content) : "",
        first?.timestamp,
      );
    case "pi.compaction":
      // It is the first entry of the transcript it begins, before the older ones it kept, so
      // there is no entry before it to take a time from: it has its own.
      return notice(
        id,
        "compaction",
        "Earlier messages were summarized to free up context.",
        first?.timestamp,
      );
    default: {
      // A plugin's own entry, shown as the row its plugin says it is.
      if (entry.kind.startsWith("pi.")) return undefined;
      const row = rows?.(entry.kind, entry.data);
      if (row === undefined) return undefined;
      return {
        id,
        role: "notice",
        parts: [
          {
            type: "row",
            kind: entry.kind,
            title: row.title,
            ...(row.detail === undefined ? {} : { detail: row.detail }),
            ...(row.status === undefined ? {} : { status: row.status }),
            ...(row.fields === undefined ? {} : { fields: row.fields }),
            ...(entry.data === undefined ? {} : { data: entry.data as Json }),
          },
        ],
        status: "done",
        createdAt: first?.role === "user" ? first.timestamp : undefined,
      };
    }
  }
}

/** What has been made of a transcript's entries so far, and what is needed to go on from there. */
type Fold = {
  messages: ChatMessage[];
  tools: Map<string, ToolPart>;
  lastEntryId: string;
  /** Where the run being read begins, and the stop read in it, if any. */
  runFrom: number;
  stop: Stop | undefined;
  /** A nudge has been read and the reply to it has not: that reply begins a turn of its own. */
  woken: boolean;
  /** Messages with no time of their own and none before them: they take the next one's. */
  untimed: ChatMessage[];
  /**
   * The latest reply a close cut (`cutByClose`), and the generation it was: the generation is
   * taken up again when the thread runs next, and its new reply takes this one's place.
   */
  cut: { task: number; id: string } | undefined;
};

/**
 * Whether a reply was cut by the server's close rather than ended: a close leaves the generation
 * it stopped pending (pi-durable: "a close is not a crash") and records the reply so far
 * `aborted`, so the same generation answers again after the restart. A person's stop writes its
 * own entry first, and ends the generation.
 */
function cutByClose(entry: EntryRecord, fold: Fold): boolean {
  const said = entry.model?.[0] as AssistantMessage | undefined;
  return (
    entry.kind === "pi.assistant" &&
    said?.stopReason === "aborted" &&
    entry.byTaskId !== undefined &&
    fold.stop === undefined
  );
}

/** Take a message out of a fold, and its calls, keeping the places read in the run right. */
function dropMessage(fold: Fold, id: string): void {
  const index = fold.messages.findIndex((message) => message.id === id);
  if (index < 0) return;
  const [message] = fold.messages.splice(index, 1);
  for (const part of message!.parts)
    if (part.type === "tool") fold.tools.delete(part.toolCallId);
  if (fold.runFrom > index) fold.runFrom--;
  if (fold.stop !== undefined) {
    if (fold.stop.from > index)
      fold.stop = { ...fold.stop, from: fold.stop.from - 1 };
    if (fold.stop.to > index)
      fold.stop = { ...fold.stop, to: fold.stop.to - 1 };
  }
}

const newFold = (): Fold => ({
  messages: [],
  tools: new Map(),
  lastEntryId: "0",
  runFrom: 0,
  stop: undefined,
  woken: false,
  untimed: [],
  cut: undefined,
});

/**
 * Read more entries into a fold, oldest first: each as a message, with each tool call joined to
 * its result. `mine` is what may be changed in place, the messages and calls made during this
 * reading; anything else was handed out by an earlier reading and is copied before it is
 * changed, with the copy put in its place. Without it everything may be changed.
 */
function foldEntries(
  fold: Fold,
  entries: readonly EntryRecord[],
  rows: RowRenderer | undefined,
  mine: Set<object> | null,
): void {
  const { messages, tools } = fold;
  const register = (message: ChatMessage) => {
    mine?.add(message);
    for (const part of message.parts) {
      if (part.type !== "tool") continue;
      tools.set(part.toolCallId, part);
      mine?.add(part);
    }
  };
  const ownMessage = (index: number): ChatMessage => {
    const message = messages[index]!;
    if (mine === null || mine.has(message)) return message;
    const copy = { ...message };
    messages[index] = copy;
    mine.add(copy);
    return copy;
  };
  const ownPart = (part: ToolPart): ToolPart => {
    if (mine === null || mine.has(part)) return part;
    // A result follows its call closely: the message is near the end.
    let index = messages.length - 1;
    while (index >= 0 && !messages[index]!.parts.includes(part)) index--;
    const copy = { ...part };
    mine.add(copy);
    tools.set(part.toolCallId, copy);
    if (index >= 0) {
      const message = ownMessage(index);
      message.parts = message.parts.map((other) =>
        other === part ? copy : other,
      );
    }
    return copy;
  };
  for (const entry of entries) {
    fold.lastEntryId = String(entry.id);
    const said = entry.model?.[0];
    if (
      (entry.kind === "pi.user" || entry.kind === MESSAGE_ENTRY) &&
      said?.role === "user"
    ) {
      // A message someone sent begins a run itself, so the reply after it is not a wake.
      fold.woken =
        isNudge(said.content) && contentParts(said.content).length === 0;
    }
    if (entry.kind === "pi.tool-result") {
      const result = entry.model?.[0] as ToolResultMessage | undefined;
      const called =
        result === undefined ? undefined : tools.get(result.toolCallId);
      if (result === undefined || called === undefined) continue;
      const part = ownPart(called);
      part.status = result.isError ? "error" : "done";
      part.output = contentText(result.content);
      // A call that ran to an end says how long it ran; its result is written when it ends.
      if (result.durationMs !== undefined) {
        part.endedAt = result.timestamp;
        part.startedAt = result.timestamp - Math.round(result.durationMs);
      }
      // A call that was stopped did not run to an end: its result is written when it is stopped.
      if (wasAborted(entry)) {
        part.aborted = true;
        part.endedAt ??= result.timestamp;
      }
      if (result.details !== undefined) part.details = result.details as Json;
      if (didNotRun(entry.data, result.details)) part.notRun = true;
      continue;
    }
    if (entry.kind === STOP_ENTRY) {
      const at = (entry.data as Partial<StopEntryData> | null | undefined)?.at;
      if (typeof at === "number") {
        fold.stop = {
          id: String(entry.id),
          at,
          from: fold.runFrom,
          to: messages.length,
        };
      }
      continue;
    }
    // The generation a close cut, answering again: its reply replaces the cut one, as after a
    // crash, where the reply so far was never recorded.
    if (entry.kind === "pi.assistant" && fold.cut !== undefined) {
      if (entry.byTaskId === fold.cut.task) dropMessage(fold, fold.cut.id);
      fold.cut = undefined;
    }
    const message = entryMessage(entry, rows);
    if (message === undefined) continue;
    if (beginsRun(message)) {
      // The run before it is over, so a stop in it has all it will ever mark.
      if (fold.stop !== undefined) markStopped(messages, fold.stop, ownMessage);
      fold.stop = undefined;
      fold.runFrom = messages.length;
      fold.cut = undefined;
    }
    if (cutByClose(entry, fold))
      fold.cut = { task: entry.byTaskId!, id: message.id };
    if (fold.woken && message.role === "assistant") {
      message.wake = true;
      fold.woken = false;
    }
    // An entry with no time of its own (a notice, a plugin's row) happened after the one before
    // it; one that is first takes the time of the first after it that has one.
    if (message.createdAt === undefined) {
      const before = messages.at(-1)?.createdAt;
      if (before === undefined) fold.untimed.push(message);
      else message.createdAt = before;
    } else if (fold.untimed.length > 0) {
      for (const waiting of fold.untimed) waiting.createdAt = message.createdAt;
      fold.untimed = [];
    }
    register(message);
    messages.push(message);
  }
}

/** Transcript entries, oldest first, as messages, with each tool call joined to its result. */
function projectEntries(
  entries: readonly EntryRecord[],
  rows: RowRenderer | undefined,
) {
  const fold = newFold();
  foldEntries(fold, entries, rows, null);
  // Nothing after them had a time either.
  for (const waiting of fold.untimed) waiting.createdAt = 0;
  // A stop in the latest run is the caller's to mark, once that run has come to rest.
  return fold;
}

/**
 * Entries from a chat's past, oldest first, as messages. Nothing in the past is still running, so
 * a tool call with no result was interrupted.
 */
export function projectPast(
  entries: readonly EntryRecord[],
  rows?: RowRenderer,
): ChatMessage[] {
  const { messages, tools, stop } = projectEntries(entries, rows);
  if (stop !== undefined) markStopped(messages, stop);
  for (const part of tools.values()) {
    if (part.status !== "pending") continue;
    part.status = "error";
    part.output ??= "Interrupted before it finished.";
  }
  return messages;
}

/** The words of an entry that a person wrote or read, for searching. Undefined for the rest. */
export function entryText(
  entry: EntryRecord,
):
  | { role: "user" | "assistant"; text: string; at: number | undefined }
  | undefined {
  const first = entry.model?.[0];
  switch (entry.kind) {
    case "pi.user":
    case MESSAGE_ENTRY:
      return first?.role === "user"
        ? {
            role: "user",
            text: contentText(first.content),
            at: first.timestamp,
          }
        : undefined;
    case "pi.assistant": {
      if (first?.role !== "assistant") return undefined;
      const text = first.content
        .flatMap((block) =>
          block.type === "text"
            ? [block.text]
            : block.type === "toolCall"
              ? [progressText(block) ?? ""]
              : [],
        )
        .filter((said) => said !== "")
        .join("\n");
      return { role: "assistant", text, at: first.timestamp };
    }
    default:
      return undefined;
  }
}

/**
 * What a chat is made of: the entries of the active transcript, and the conversation's documents
 * (`pi.live`, `pi.inbox`, `pi.usage`).
 */
export type ChatView = {
  readonly entries: readonly EntryRecord[];
  readonly docs: Readonly<Record<string, unknown>>;
};

/**
 * The active transcript within a window of pi-durable's conversation view, which holds the
 * transcript in entry order with its head markers (compaction summaries, fresh starts) in place:
 * the newest head marker, then the entries from where it starts on that are not head markers,
 * as `Conversation.context()` gives them. Without a marker, every entry. The window has to
 * begin at or before where the newest marker starts.
 */
export function activeEntries(
  window: readonly EntryRecord[],
): readonly EntryRecord[] {
  const head = window.findLast((entry) => entry.head !== undefined);
  if (head === undefined) return window;
  const from = head.head!;
  return [
    head,
    ...window.filter((entry) => entry.head === undefined && entry.id >= from),
  ];
}

/**
 * What a client renders for one conversation, derived from pi-durable's committed state: the
 * active transcript, then the answer being generated. Pure, so two views of the same commit are
 * equal.
 */
export function projectChat(
  view: ChatView,
  rows?: RowRenderer,
  /**
   * When each running call began, by call id: the time its task started, which the view does
   * not carry. A call missing from it is shown without a start.
   */
  started?: ReadonlyMap<string, number>,
): ChatState {
  return finishChat(view, projectEntries(view.entries, rows), started);
}

/**
 * `projectChat` for one follower of a thread, which projects view after view of a watch of it
 * (a window of the transcript: `activeEntries`). While the entries are the same (pi-durable
 * keeps the same array while only its documents change, as on every word of an answer) what was
 * made of them is used again, and so are the messages made of it: a message that did not change
 * is the same object as before, which the diff of one chat to the next sees at once instead of
 * comparing it field by field. What it returns is the follower's to read, and not to change.
 */
export function chatProjector(
  rows?: RowRenderer,
): (view: ChatView, started?: ReadonlyMap<string, number>) => ChatState {
  let last:
    | {
        window: readonly EntryRecord[];
        entries: readonly EntryRecord[];
        projected: Projected;
        /** Where the active transcript starts, where a head marker says so. */
        from: EntryRecord["id"] | undefined;
        /** More entries can be read into what was projected: none is still waiting for a time. */
        open: boolean;
      }
    | undefined;
  return (view, started) => {
    if (last?.window !== view.entries) {
      const appended = last?.open
        ? appendedTo(last.window, view.entries, last.from)
        : undefined;
      if (last !== undefined && appended !== undefined) {
        // The same transcript with more at its end, as after every message, call and result:
        // only the new entries are read, and a message they do not change stays the object it
        // was. One they change (a call given its result, a reply marked as stopped) is copied.
        const before = last;
        last = undefined;
        foldEntries(before.projected, appended, rows, new Set());
        const open = before.projected.untimed.length === 0;
        for (const waiting of before.projected.untimed) waiting.createdAt = 0;
        last = {
          window: view.entries,
          entries:
            before.from === undefined
              ? view.entries
              : before.entries.concat(appended),
          projected: before.projected,
          from: before.from,
          open,
        };
      } else {
        const entries = activeEntries(view.entries);
        const fold = newFold();
        foldEntries(fold, entries, rows, null);
        const open = fold.untimed.length === 0;
        for (const waiting of fold.untimed) waiting.createdAt = 0;
        const head = entries[0]?.head;
        last = {
          window: view.entries,
          entries,
          projected: fold,
          from: head ?? undefined,
          open,
        };
      }
    }
    return finishChat(
      { entries: last.entries, docs: view.docs },
      last.projected,
      started,
    );
  };
}

/**
 * The entries a window has after an earlier one's, if it is that window with more at its end
 * and the active transcript still starts where it did (no new head marker). Undefined otherwise.
 */
function appendedTo(
  earlier: readonly EntryRecord[],
  window: readonly EntryRecord[],
  from: EntryRecord["id"] | undefined,
): readonly EntryRecord[] | undefined {
  if (window.length < earlier.length) return undefined;
  for (let index = 0; index < earlier.length; index++) {
    if (window[index] !== earlier[index]) return undefined;
  }
  const appended = window.slice(earlier.length);
  if (appended.some((entry) => entry.head !== undefined)) return undefined;
  return from === undefined
    ? appended
    : appended.filter((entry) => entry.id >= from);
}

type Projected = ReturnType<typeof projectEntries>;

/**
 * The chat, from what was made of the entries and the view's documents. What was made of the
 * entries is left as it was, so that it can be finished again from the next view: what is
 * changed here is a copy.
 */
function finishChat(
  view: ChatView,
  projected: Projected,
  started: ReadonlyMap<string, number> | undefined,
): ChatState {
  const live = view.docs["pi.live"] as LiveState | undefined;
  const inbox = view.docs["pi.inbox"] as InboxState | undefined;
  const usageDoc = view.docs["pi.usage"] as UsageState | undefined;

  const { lastEntryId, stop, woken } = projected;
  const busy = live?.run !== undefined;
  const stopping = stop !== undefined && !busy;
  const messages = [...projected.messages];
  const tools = new Map(projected.tools);
  // What is changed below: a call with no result yet, and, in a run that was stopped, its
  // latest reply. Those messages are copied first, with their calls.
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    const pending = message.parts.some(
      (part) => part.type === "tool" && part.status === "pending",
    );
    if (!pending && !(stopping && index >= stop!.from)) continue;
    const parts = message.parts.map((part) => {
      if (part.type !== "tool") return part;
      const copy = { ...part };
      if (tools.get(part.toolCallId) === part) tools.set(part.toolCallId, copy);
      return copy;
    });
    messages[index] = { ...message, parts };
  }
  const register = (message: ChatMessage) => {
    for (const part of message.parts)
      if (part.type === "tool") tools.set(part.toolCallId, part);
  };
  // While it is being stopped the run is still going, and is shown as it is: the call that is
  // running and the reply being written are only ended, and marked, once it has come to rest.
  if (stopping) markStopped(messages, stop!);

  const partial = live?.generation?.message;
  // The generation a close cut is answering again: what it writes now takes the cut reply's place.
  const cut = projected.cut;
  if (
    partial !== undefined &&
    cut !== undefined &&
    live?.run?.taskId === cut.task
  ) {
    const index = messages.findIndex((message) => message.id === cut.id);
    if (index >= 0) {
      for (const part of messages[index]!.parts)
        if (part.type === "tool") tools.delete(part.toolCallId);
      messages.splice(index, 1);
    }
  }
  if (partial !== undefined) {
    const message = assistantMessage(
      `live:${lastEntryId}`,
      partial as AssistantMessage,
      true,
    );
    if (message.parts.length > 0) {
      // The reply to a nudge, still being written: a wake from its first word on.
      if (woken) message.wake = true;
      register(message);
      messages.push(message);
    }
  }

  // Calls of the current round take their progress from the live slots.
  const running = new Set<string>();
  for (const slot of live?.tools ?? []) {
    const part = tools.get(slot.callId);
    if (part === undefined) continue;
    running.add(slot.callId);
    if (part.status !== "pending") continue;
    if (slot.status === "running") {
      part.status = "running";
      const at = started?.get(slot.callId);
      if (at !== undefined) part.startedAt = at;
    }
    if (slot.output !== undefined) part.output = slot.output;
    if (slot.details !== undefined) part.details = slot.details as Json;
  }
  // A call with neither a result nor a slot was interrupted, once nothing is generating it anymore.
  for (const [callId, part] of tools) {
    if (
      part.status === "pending" &&
      !running.has(callId) &&
      partial === undefined &&
      !busy
    ) {
      part.status = "error";
      part.output ??= "Interrupted before it finished.";
    }
  }

  const queued: QueuedInput[] = [];
  for (const item of inbox?.items ?? []) {
    if (item.mode === "write") continue;
    const content = item.content as UserContent;
    // A note to the model alone, such as a plugin's nudge, is not a message that waits.
    if (contentParts(content).length === 0) continue;
    const sent =
      item.entry?.kind === MESSAGE_ENTRY
        ? messageEntryData(item.entry.data)
        : {};
    const author = contentAuthor(content);
    queued.push({
      // The id its sender gave it, which is also what its message will carry.
      id: sent.clientId ?? String(item.id),
      mode: item.mode,
      text: contentText(content),
      createdAt: sent.queuedAt ?? sent.sentAt ?? 0,
      ...(author === undefined ? {} : { author }),
      ...(sent.files === undefined ? {} : { files: sent.files }),
      position: queued.length,
    });
  }

  const usage: ChatUsage = { inputTokens: 0, outputTokens: 0, cost: 0 };
  for (const entry of Object.values(usageDoc?.models ?? {}))
    addUsage(usage, entry as Usage);
  for (const entry of Object.values(usageDoc?.tools ?? {}))
    addUsage(usage, entry as Usage);
  const held = contextTokens(view.entries);
  if (held !== undefined) usage.contextTokens = held;

  return { messages, busy, queued, usage };
}
