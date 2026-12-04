import type { MessageFile } from "./agent.ts";
import type { WhereHint } from "./where.ts";
/** JSON as it travels between server and clients. */
export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export type ToolStatus = "pending" | "running" | "done" | "error";

export type TextPart = { type: "text"; text: string };
export type ThinkingPart = { type: "thinking"; text: string };
export type ToolPart = {
  type: "tool";
  toolCallId: string;
  name: string;
  /** Parsed arguments; while the model is still writing them, the best partial parse. */
  args: Json;
  status: ToolStatus;
  /** Text shown for the call: running output, then the result. */
  output?: string;
  details?: Json;
  /**
   * When the call began and ended, once it has run to an end and the transcript says how long
   * it took. A call that was stopped has only `endedAt`: when it was stopped.
   */
  startedAt?: number;
  endedAt?: number;
  /** The call was stopped before it finished, with the run it was part of. Its status is `error`. */
  aborted?: true;
  /**
   * The call did nothing: it was refused (switched off, waiting for approval, a read-only
   * computer), had no computer to run on, or could not be made (no such tool, arguments that do
   * not fit). Its status is `error`; `output` says why.
   */
  notRun?: true;
};
export type ImagePart = { type: "image"; mimeType: string; data: string };
export type NoticePart = {
  type: "notice";
  /** Where the thread's context started over, where earlier messages were summarized, or a failure. */
  kind: "reset" | "compaction" | "error";
  text: string;
};

/**
 * A row of a plugin's own kind: something that happened in the thread that no person and no
 * model said. The plugin describes it and the app draws it, so it needs no code of the plugin's
 * in the page.
 */
export type RowPart = {
  type: "row";
  /** The entry's kind, `<plugin id>.<kind>`. */
  kind: string;
  title: string;
  detail?: string;
  status?: "pending" | "done" | "error";
  fields?: { label: string; value: string }[];
  /** What the plugin stored, for a renderer of its own. */
  data?: Json;
};

export type MessagePart =
  | TextPart
  | ThinkingPart
  | ToolPart
  | ImagePart
  | NoticePart
  | RowPart;

/**
 * How a person's message reached the agent. `start` began a run on a thread at rest, `steer`
 * joined a run that was going, `queued` waited in the thread's queue and then began a run.
 */
export type MessageIntent = "start" | "steer" | "queued";

/** What kind of failure ended a reply: a usage or rate limit, another answer from the provider, or neither. */
export type ErrorClass =
  | "usage_limit"
  | "provider_error"
  | "sign_in_missing"
  | "unknown";

export type ChatMessage = {
  /** The transcript entry's id; `live:<n>` while the message is still being generated. */
  id: string;
  /** The id its sender gave a user message, kept as it was sent. */
  clientId?: string;
  role: "user" | "assistant" | "notice";
  parts: MessagePart[];
  /**
   * `aborted`: the run was stopped while this reply was its latest, whether the model was still
   * writing it or a tool it called was running. `endedAt` is then when it was stopped.
   */
  status: "streaming" | "done" | "error" | "aborted";
  error?: string;
  /** What kind of failure `error` is, on a reply that failed. */
  errorClass?: ErrorClass;
  /**
   * When it was sent, or when the model was asked. Always there on a message built from the
   * transcript: an entry with no time of its own takes the time of the one before it.
   */
  createdAt?: number;
  /** When a reply was finished, where the transcript says how long it took. */
  endedAt?: number;
  /** How a user message was delivered. */
  intent?: MessageIntent;
  /**
   * On a reply: it is the first of a turn that nobody sent a message for. A plugin's report gave
   * the agent the turn (a command it left running ended, a sub-thread sent word), so it begins a
   * run of its own and the reply before it stays the answer to what was asked.
   */
  wake?: true;
  /** When a message that waited in the queue was put there; `createdAt` is when it began its run. */
  queuedAt?: number;
  /** `provider/model` that produced an assistant message. */
  model?: string;
  /** Who sent a user message, where the agent is shared by a team. */
  author?: { id: string; name: string };
  /** The thread that sent a user message, where it came from another thread and not a person. */
  thread?: { id: string; name: string };
  /** The place its sender picked for the thread before writing: a hint, told to the model with it. */
  where?: WhereHint;
  /** The files sent with a user message that are not pictures. Their bytes are the thread's. */
  files?: MessageFile[];
};

export type QueuedInput = {
  /** The id its sender gave the message, else one the thread made up. */
  id: string;
  /**
   * `followUp` waits in the thread's own queue and starts the next run. `steer` has been handed
   * to the running work, which has not taken it in yet: it can no longer be edited or removed.
   */
  mode: "steer" | "followUp";
  text: string;
  /** When it was sent. Zero for a note of the host's own, which nobody sent. */
  createdAt: number;
  author?: { id: string; name: string };
  /** The files that wait with it. */
  files?: MessageFile[];
  /** Its place in the list, from zero. */
  position: number;
  /** The queue is held: nothing in it starts until it is resumed. */
  held?: boolean;
};

/** Tokens and money spent on models. */
export type ChatUsage = {
  inputTokens: number;
  outputTokens: number;
  /** In US dollars, as the model provider priced it. */
  cost: number;
  /**
   * How many tokens the conversation held at the model's last answer: what a context ring is
   * drawn from. Absent until a model has answered and said so.
   */
  contextTokens?: number;
};

/** Everything a client needs to render one chat. */
export type ChatState = {
  messages: ChatMessage[];
  /** A run is working on an input. */
  busy: boolean;
  queued: QueuedInput[];
  usage: ChatUsage;
};

/**
 * One change to a chat. A stream starts with `snapshot`; a client that falls behind or reconnects
 * gets a fresh `snapshot`, so events never need replaying.
 */
export type ChatEvent =
  | { type: "snapshot"; state: ChatState }
  /** Insert the message, or replace the one with its id. `replaces` names a live message it supersedes. */
  | { type: "message"; message: ChatMessage; replaces?: string }
  /** Append to the text or thinking part at `index`. */
  | { type: "delta"; messageId: string; index: number; text: string }
  /** Insert or replace the part at `index`. */
  | { type: "part"; messageId: string; index: number; part: MessagePart }
  | {
      type: "tool";
      toolCallId: string;
      status?: ToolStatus;
      /** Replace the output, or drop `trimStart` characters from its front and then append. */
      output?: { set: string } | { trimStart?: number; append?: string };
      details?: Json;
    }
  | { type: "busy"; busy: boolean }
  | { type: "queued"; queued: QueuedInput[] }
  | { type: "usage"; usage: ChatUsage };

export const EMPTY_CHAT: ChatState = {
  messages: [],
  busy: false,
  queued: [],
  usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
};

function findTool(
  messages: ChatMessage[],
  toolCallId: string,
): { message: number; part: number } | undefined {
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m]!.parts;
    for (let p = parts.length - 1; p >= 0; p--) {
      const part = parts[p]!;
      if (part.type === "tool" && part.toolCallId === toolCallId)
        return { message: m, part: p };
    }
  }
  return undefined;
}

/**
 * Where the message with this id is, or -1. Ids are unique within a chat, and the messages that
 * change are the newest, so the search starts from the end: a streamed token on a long chat
 * finds its message at once.
 */
function messageIndex(messages: readonly ChatMessage[], id: string): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.id === id) return index;
  }
  return -1;
}

function replaceAt<T>(items: readonly T[], index: number, item: T): T[] {
  const next = items.slice();
  next[index] = item;
  return next;
}

/**
 * Apply one event. Returns a new state and never mutates `state`, so it works as a React reducer.
 * An event that refers to something the state does not have is ignored: the next snapshot repairs it.
 */
export function reduceChat(state: ChatState, event: ChatEvent): ChatState {
  switch (event.type) {
    case "snapshot":
      return event.state;
    case "busy":
      return { ...state, busy: event.busy };
    case "queued":
      return { ...state, queued: event.queued };
    case "usage":
      return { ...state, usage: event.usage };
    case "message": {
      let messages = state.messages;
      if (event.replaces !== undefined && event.replaces !== event.message.id) {
        messages = messages.filter((message) => message.id !== event.replaces);
      }
      const index = messageIndex(messages, event.message.id);
      return {
        ...state,
        messages:
          index === -1
            ? [...messages, event.message]
            : replaceAt(messages, index, event.message),
      };
    }
    case "delta": {
      const index = messageIndex(state.messages, event.messageId);
      const message = state.messages[index];
      const part = message?.parts[event.index];
      if (
        message === undefined ||
        (part?.type !== "text" && part?.type !== "thinking")
      ) {
        return state;
      }
      const parts = replaceAt(message.parts, event.index, {
        ...part,
        text: part.text + event.text,
      });
      return {
        ...state,
        messages: replaceAt(state.messages, index, { ...message, parts }),
      };
    }
    case "part": {
      const index = messageIndex(state.messages, event.messageId);
      const message = state.messages[index];
      if (message === undefined || event.index > message.parts.length)
        return state;
      const parts = replaceAt(message.parts, event.index, event.part);
      return {
        ...state,
        messages: replaceAt(state.messages, index, { ...message, parts }),
      };
    }
    case "tool": {
      const found = findTool(state.messages, event.toolCallId);
      if (found === undefined) return state;
      const message = state.messages[found.message]!;
      const part = message.parts[found.part] as ToolPart;
      let output = part.output;
      if (event.output !== undefined) {
        if ("set" in event.output) output = event.output.set;
        else
          output =
            (output ?? "").slice(event.output.trimStart ?? 0) +
            (event.output.append ?? "");
      }
      const next = {
        ...part,
        status: event.status ?? part.status,
        output,
        details: event.details === undefined ? part.details : event.details,
      } as ToolPart;
      const parts = replaceAt(message.parts, found.part, next);
      return {
        ...state,
        messages: replaceAt(state.messages, found.message, {
          ...message,
          parts,
        }),
      };
    }
  }
}

/** A page of a chat's earlier messages: what came before the transcript a client already has. */
export type ChatHistoryPage = {
  /** Oldest first. */
  messages: ChatMessage[];
  /** Pass as `before` to get the page before this one. Null when this is the beginning. */
  before: string | null;
};

/**
 * One entry of a thread's transcript as pi-durable keeps it: its kind (`pi.user`,
 * `pi.assistant`, `pi.toolResult`, `docode.message`, a plugin's row…) and the model messages it
 * contributed, in pi-ai's own `Message` format (`role` `user`, `assistant` or `toolResult`, with
 * `content` blocks of `text`, `thinking`, `toolCall` and `image`). Opaque provider signatures and
 * the bytes of images are left out, and a very long text is cut short with a note saying so.
 */
export type TranscriptEntry = {
  /** The entry's id. Ids sort in the order the entries were written. */
  id: string;
  kind: string;
  /** pi-ai messages, as the model was sent them. Empty for an entry the model never sees. */
  messages: Json[];
  /** The entry's own data, for kinds that carry some (who sent a message, a row's fields). */
  data?: Json;
  /** When the entry's first message was written, in milliseconds since the epoch. */
  at?: number;
};

/** A page of a transcript: oldest first. */
export type TranscriptPage = {
  entries: TranscriptEntry[];
  /**
   * Hand back as `before` for the page before this one (when reading backwards), or as `after`
   * with the last entry's id for what came after it. Null when there is nothing more that way.
   */
  next: string | null;
};
