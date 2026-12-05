import { checkpointDocument } from "../document-checkpoints.ts";
import type { CompactionFact } from "@bb-box/agents-plugin";
import type { ActorHost } from "@bb-box/agents-runtime";
import type { Context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import type {
  AssistantMessage,
  CacheRetention,
  Message,
  Model,
  Models,
  Usage,
} from "@earendil-works/pi-ai";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
  type Agent,
  CompactionTask,
  type CompactionHooks,
  type ContextView,
  defineDoc,
  defineExtension,
  type EntryId,
  type Extension,
  GenerationTask,
  type Harness,
  hook,
  type HookApi,
  ProviderDoc,
  ROOT_CONVERSATION_ID,
  type TaskId,
  type TaskInspection,
  UsageDoc,
} from "@earendil-works/pi-durable";
import type { SentMessage } from "./limits.ts";

/**
 * Compacting a thread while the provider still has it in its cache.
 *
 * A thread that comes to rest holding a large context is summarized about ten minutes after its
 * last answer, while reading it is still cheap, so that whatever comes next starts from a small
 * context instead of carrying hundreds of thousands of tokens into every request, or paying to
 * write them all into the cache again once it has gone. pi-durable compacts on its own only when
 * a request would come near the model's window, or past 400,000 tokens on a window of 1M or more
 * (`compact-at.ts`), and its
 * summarizer sends the conversation as a new prompt of its own, which the cache never has.
 *
 * So the summary here is asked for the way the thread's own requests are made: the same messages
 * (`shapeRequest` in `limits.ts`), the same provider session and the same cache retention, with
 * one more message at the end that asks for the summary. Everything before that message is read
 * from the cache. pi-durable still does the rest (choosing what is kept word for word and placing
 * the summary) through `conversation.compact()` and its `beforeCompact` hook.
 *
 * The same hook answers for pi-durable's own compactions at its threshold, where the model keeps
 * a long cache and the thread's last request was recent enough for it still to hold: those are
 * then read from the cache too. Where asking fails, a quiet thread is left as it is, since it is
 * not in the way of anything; a thread at its threshold is left to pi-durable's own summarizer,
 * since its next request needs the room.
 *
 * Ported from Do Computer (`packages/agent/src/idle-compaction.ts`, its #169). There it was the
 * agent's main chat, at 70% of the model's window; here it is every thread and sub-thread, at a
 * size the deployment sets (`AGENTS_IDLE_COMPACT_TOKENS`), since a 1M window would seldom be 70%
 * full and the cost of a thread is in what it carries long before that.
 */

/** How long after a thread's last answer it is looked at. */
export const IDLE_AFTER_MS = 10 * 60_000;
/**
 * How large a thread's last request must have been for it to be compacted, in tokens, where the
 * deployment says nothing. See `idleThreshold`.
 */
export const IDLE_TOKENS = 250_000;
/**
 * The most of a model's window the size may be. A model with a small window is compacted at
 * this share of it, as Do Computer compacts its chats, instead of at a size it can barely hold.
 */
export const IDLE_SHARE = 0.7;
/**
 * How long before the cache's lifetime runs out a thread is no longer compacted: the summary
 * request takes a while itself, and the lifetime is counted from when the provider last read it.
 */
export const CACHE_MARGIN_MS = 10 * 60_000;
/** The shortest cache that is worth compacting on. A five-minute cache is gone before the check. */
const MIN_CACHE_MS = 60 * 60_000;
/** How long a thread someone has open is left before it is looked at again. */
const WATCHED_AGAIN_MS = 2 * 60_000;
/** How many compactions are kept on record, newest last. */
const RECORDS = 20;
/** How long a thread whose cached summary failed is not asked for one again. */
export const BACKOFF_MS = 60 * 60_000;
/**
 * The least room past the whole thread a threshold compaction's cached request needs, for the
 * summary and any thinking before it. pi-durable gives its own summarizer up to 13,107.
 */
const SUMMARY_ROOM = 16_384;
/** What pi-ai leaves free of the window when it fits a request's output to it. */
const PI_AI_MARGIN = 4_096;

/**
 * The cache retention every request of a thread asks for (the harness's `stream` settings). The
 * summary is asked for with the same, since a request that asks for another is not read from the
 * same cache.
 */
export const CACHE_RETENTION: CacheRetention = "long";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The size at which a thread at rest is compacted, for a model's window: `tokens`, or 70% of the
 * window where that is less.
 */
export function idleThreshold(tokens: number, contextWindow: number): number {
  return Math.min(tokens, IDLE_SHARE * contextWindow);
}

/**
 * What `AGENTS_IDLE_COMPACT_TOKENS` says: a number of tokens, or 0 (also `off`) for never.
 * Anything else, or nothing, is the default.
 */
export function idleTokensOf(value: string | undefined): number {
  const text = (value ?? "").trim().toLowerCase();
  if (text === "off" || text === "false" || text === "none") return 0;
  if (!/^\d+$/.test(text)) return IDLE_TOKENS;
  return Number(text);
}

/**
 * Whether an OpenAI model is of a family OpenAI keeps the extended (24-hour) cache for: GPT-5 and
 * GPT-4.1. Others keep it in memory, for an hour at most.
 */
function extendedOpenAi(id: string): boolean {
  const name = id.replace(/^openai\//, "");
  return name.startsWith("gpt-5") || name.startsWith("gpt-4.1");
}

/**
 * How long a model's provider keeps the long cache a thread asks for, or undefined where that is
 * only minutes or is not known. Only providers known to keep it are given a lifetime: Anthropic
 * (an hour), Claude through OpenRouter (an hour), and OpenAI's GPT-5 and GPT-4.1, directly or
 * through OpenRouter (a day), except a model with an explicit cache mode, which pi-ai asks to keep
 * for 30 minutes. Azure is not among them: pi-ai never asks it for a long cache. Others behind the
 * same interfaces (MiniMax, Vercel's gateway and the like) are not known to keep one, whatever
 * pi-ai sends them, so they have only what the model itself says, where it says an hour or more.
 */
export function cacheLifetimeMs(model: Model<string>): number | undefined {
  const compat = model.compat as
    | {
        supportsLongCacheRetention?: boolean;
        supportsExplicitPromptCacheMode?: boolean;
      }
    | undefined;
  if (compat?.supportsLongCacheRetention === false) return undefined;
  const openRouter =
    model.provider === "openrouter" || model.baseUrl.includes("openrouter.ai");
  if (
    model.provider === "anthropic" ||
    model.baseUrl.includes("api.anthropic.com")
  )
    return HOUR_MS;
  if (openRouter && model.id.startsWith("anthropic/")) return HOUR_MS;
  if (model.provider === "openai" || model.baseUrl.includes("api.openai.com")) {
    return compat?.supportsExplicitPromptCacheMode !== true &&
      extendedOpenAi(model.id)
      ? DAY_MS
      : undefined;
  }
  if (openRouter && model.id.startsWith("openai/")) {
    return extendedOpenAi(model.id) ? DAY_MS : undefined;
  }
  const stated = model.promptCache?.long;
  return stated !== undefined && stated * 1000 >= MIN_CACHE_MS
    ? stated * 1000
    : undefined;
}

/** What is known of a thread's work when it is looked at, which is cheap to find out. */
export type RestFacts = {
  /**
   * It is at rest: no run going or about to start, nothing queued, no approval or question
   * waiting on a person, no background work a plugin still has live.
   */
  readonly resting: boolean;
  /** Someone has the thread open: a stream of it, or a socket that follows it. */
  readonly watched: boolean;
  /**
   * The thread is settled: its owner put it away, or it settled by itself. Nobody is coming
   * back to it soon, so a summary would only be paid for.
   */
  readonly settled: boolean;
};

/** What is known of a thread's context and its cache, which takes reading the thread. */
export type CacheFacts = {
  /**
   * Its last answer, or undefined where it has none since it was last compacted: there is then
   * nothing to compact.
   */
  readonly last:
    | { readonly inputTokens: number; readonly at: number }
    | undefined;
  /** The model it would be compacted with is the one that gave that answer. */
  readonly sameModel: boolean;
  /** The size at which it is compacted (`idleThreshold`). */
  readonly threshold: number;
  readonly cacheLifetimeMs: number | undefined;
  readonly now: number;
};

export type IdleFacts = RestFacts & CacheFacts;

/** What is done with a thread that was looked at, and why. */
export type IdleDecision =
  | "compact"
  /** Someone has it open: it is looked at again shortly. */
  | "later"
  /** It is at work, has work waiting, or waits on a person; its next answer is looked at instead. */
  | "busy"
  /** It is settled: left as it is, until someone writes in it again. */
  | "settled"
  /** Nothing since it was last compacted, or it has never been answered. */
  | "nothing"
  /** Its last request was smaller than is worth a summary. */
  | "small"
  /** Its model keeps no cache long enough, or it was answered by another model. */
  | "uncached"
  /** The cache has gone, or is about to: its next request compacts it if it needs to. */
  | "cold"
  /** A cached summary of it failed lately, so none is asked for a while. */
  | "backoff";

/** Whether a thread's work keeps it from being compacted now. Asked first, as it reads nothing. */
export function restDecision(
  facts: RestFacts,
): "busy" | "settled" | "later" | undefined {
  if (!facts.resting) return "busy";
  if (facts.settled) return "settled";
  if (facts.watched) return "later";
  return undefined;
}

/** Whether a resting thread is worth compacting from the cache now. */
export function cacheDecision(
  facts: CacheFacts,
): Exclude<IdleDecision, "busy" | "settled" | "later" | "backoff"> {
  if (facts.last === undefined) return "nothing";
  if (facts.last.inputTokens < facts.threshold) return "small";
  if (!facts.sameModel || facts.cacheLifetimeMs === undefined)
    return "uncached";
  if (facts.now - facts.last.at >= facts.cacheLifetimeMs - CACHE_MARGIN_MS)
    return "cold";
  return "compact";
}

/** Whether a thread that has been quiet for a while is compacted now. */
export function decide(facts: IdleFacts): IdleDecision {
  return restDecision(facts) ?? cacheDecision(facts);
}

/** How many tokens a request's input was: what was read from the cache, written to it, or neither. */
export const inputTokens = (usage: Usage) =>
  usage.input + usage.cacheRead + usage.cacheWrite;

/** The part of a request's input that was read from the cache, from 0 to 1. */
export function cacheReadShare(usage: Usage): number {
  const total = inputTokens(usage);
  return total === 0 ? 0 : usage.cacheRead / total;
}

/**
 * The newest answer in a thread's context that says what its request cost, after the summary or
 * fresh start it begins with: an answer from before that describes a context that is gone.
 */
export function lastAnswer(view: ContextView): AssistantMessage | undefined {
  const head = view.head?.id;
  for (let index = view.entries.length - 1; index >= 0; index--) {
    const entry = view.entries[index]!;
    if (head !== undefined && entry.id <= head) return undefined;
    const message = view.contributions[index]!.findLast(
      (candidate): candidate is AssistantMessage =>
        candidate.role === "assistant" &&
        candidate.stopReason !== "error" &&
        candidate.stopReason !== "aborted" &&
        inputTokens(candidate.usage) > 0,
    );
    if (message !== undefined) return message;
  }
  return undefined;
}

/**
 * What the summary keeps beyond pi-durable's form, for a coding thread that goes on after it. It
 * is also how a compaction started here is known, when its hook is asked.
 */
export const IDLE_INSTRUCTIONS =
  "This thread goes on after this summary, with the same people and the same machines. Keep in particular: where the work is (the machine, the repository, the worktree or directory and its branch, and any pull request with its number and state); what was asked for and is not done yet; anything you said you would do, check or report; sub-threads still at work and commands left running in the background, with what each is for and its id; and decisions made and preferences stated, with their reason.";

/** Where what is kept word for word starts: how many messages it is, and how the first begins. */
export type Kept = { readonly count: number; readonly opening: string };

/**
 * The form a thread's summary takes: pi-durable's own (`SUMMARIZATION_PROMPT` in its
 * `harness/compaction.js`, which it does not export), with a section for where the work is and
 * for what is still running, which a coding thread that goes on needs.
 */
const FORM = `If the conversation starts with an earlier summary, preserve its information and fold the newer messages into it.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Where the work is
- [Machine, repository, worktree or directory, branch, pull requests with their numbers and state]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Still running
- [Sub-threads and background commands still at work: what each is for, its id, what it is expected to report]
- [Or "(none)"]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next, including anything you said you would do]

## Critical Context
- [Any data, examples, or references needed to continue: exact file paths, function names, commands, ids, links and error messages]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.

${IDLE_INSTRUCTIONS}`;

/** The words that ask for the summary, after the conversation itself. */
export function summaryRequest(kept: Kept | undefined): string {
  const where =
    kept === undefined
      ? "Summarize the conversation above."
      : `The conversation above is about to be compacted. Its last ${kept.count === 1 ? "message stays" : `${kept.count} messages stay`} as they are, from the one that begins "${kept.opening}"; summarize everything before ${kept.count === 1 ? "it" : "them"}, and refer to what follows only where the summary needs it.`;
  return `${where} Write a checkpoint that you will continue from, in place of what it summarizes. Do not continue the conversation, do not answer anything in it, and do not call any tool: write only the summary, in this form.

${FORM}`;
}

/**
 * Whether text has the form a summary was asked in: it begins with a goal and ends with the
 * critical context. A model that answered the conversation instead of summarizing it, as one can
 * where a message is still open, writes something else, which must not replace the thread.
 */
export function isSummary(text: string): boolean {
  return /^## Goal\b/m.test(text) && /^## Critical context\b/im.test(text);
}

/** The message that asks for the summary of a thread, cut at `firstKept`. */
function askFor(view: ContextView, firstKept: EntryId, now: number): Message {
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: summaryRequest(keptFrom(keptMessages(view, firstKept))),
      },
    ],
    timestamp: now,
  };
}

/** The messages pi-durable keeps word for word, from `firstKept` on. */
function keptMessages(view: ContextView, firstKept: EntryId): Message[] {
  const at = view.entries.findIndex((entry) => entry.id === firstKept);
  return at < 0 ? [] : view.contributions.slice(at).flat();
}

/**
 * About how many tokens a request of these messages is: the input and output of the newest
 * answer that says, as pi-durable measures it, and an estimate of what came after.
 */
export function estimateRequest(messages: readonly Message[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role !== "assistant" || inputTokens(message.usage) === 0)
      continue;
    return (
      inputTokens(message.usage) +
      message.usage.output +
      tokens(messages.slice(index + 1))
    );
  }
  return tokens(messages);
}

/** Whether a cached summary failed lately, after which it is not asked for a while. */
export function failedLately(
  records: readonly IdleCompactionRecord[],
  now: number,
): boolean {
  return records.some(
    (record) => !record.summarized && now - record.at < BACKOFF_MS,
  );
}

/** How what is kept word for word starts, to say where the summary ends. */
function keptFrom(messages: readonly Message[]): Kept | undefined {
  const said = messages.filter((message) => message.role !== "system");
  for (const message of said) {
    const content: unknown = message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .flatMap(
                (block: { type?: string; text?: unknown; name?: unknown }) =>
                  block.type === "text" && typeof block.text === "string"
                    ? [block.text]
                    : block.type === "toolCall" &&
                        typeof block.name === "string"
                      ? [`[a call to ${block.name}]`]
                      : [],
              )
              .join(" ")
          : "";
    const words = text.replace(/\s+/g, " ").trim();
    if (words === "") continue;
    return {
      count: said.length,
      opening: words.length > 120 ? `${words.slice(0, 120)}…` : words,
    };
  }
  return undefined;
}

/** The summary in an answer, or why the answer is not one. */
function summaryOf(
  message: AssistantMessage,
): { summary: string } | { failure: string } {
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    return {
      failure: `${message.stopReason}: ${message.errorMessage ?? "no message"}`,
    };
  }
  if (message.stopReason === "length")
    return { failure: "it was cut off at its token limit" };
  if (message.content.some((block) => block.type === "toolCall")) {
    return { failure: "it called a tool instead" };
  }
  const text = message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  if (text === "") return { failure: "it had no text" };
  if (!isSummary(text))
    return { failure: "it was not in the form of a summary" };
  return { summary: text };
}

/** How pi-durable puts a summary into the thread, for an estimate of what the thread holds after. */
const SUMMARY_PREFIX =
  "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";

const tokens = (messages: readonly Message[]) =>
  messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);

/** One compaction whose summary was asked for from the provider's cache, as it was recorded. */
export type IdleCompactionRecord = CompactionFact;

/** The compactions done this way, newest last, so that what sets one off can be tuned. */
export const CompactionsDoc = defineDoc<{ records: IdleCompactionRecord[] }>({
  kind: "agents.idle-compactions",
  version: 1,
  scope: "session",
  initial: () => ({ records: [] }),
  checkpointWhen: checkpointDocument,
});

/** What a compaction's hook keeps of its summary, so that a task taken up again asks once. */
type Memo = { summary: string | null };
const MEMO = "agents.idle-summary";

/** Whether a task is a compaction this started: one that is the thread's housekeeping, not work. */
export function isIdleCompaction(task: TaskInspection): boolean {
  const { record } = task;
  if (record.kind !== CompactionTask.definition.name) return false;
  const input = record.input as {
    reason?: unknown;
    instructions?: unknown;
  } | null;
  return input?.reason === "manual" && input.instructions === IDLE_INSTRUCTIONS;
}

type Row = { due: number; cold_at: number };

export type IdleCompactionOptions = {
  readonly sql: ActorHost["sql"];
  readonly now: () => number;
  /** The actor's own context, which outlives any request. */
  readonly context: Context;
  /** The models the thread runs on, as its harness has them. */
  readonly models: () => Models;
  /** The size at which a thread at rest is compacted, before `idleThreshold`. 0: never. */
  readonly tokens: number;
  /** How long after an answer a thread is looked at. */
  readonly afterMs?: number;
  /** Whether the thread is at rest, as settling by itself means it. */
  readonly resting: () => Promise<boolean>;
  /** Whether someone has the thread open. Where it is not known, nobody does. */
  readonly watched: () => Promise<boolean>;
  /** Whether the thread is settled. Where it is not known, it is taken to be. */
  readonly settled: () => Promise<boolean>;
  /**
   * What a request of the thread's carries, from its context: what its own requests are shaped
   * by (`shapeRequest`), so that the summary request starts as they do.
   */
  readonly shape: (
    messages: readonly SentMessage[],
  ) => Promise<readonly SentMessage[]>;
  /** The thread now has a time it is to be looked at, which the actor's wake-up has to cover. */
  readonly armed: () => void;
  /** A compaction was started; it runs as a task of the harness. */
  readonly started?: (taskId: TaskId) => void;
  /** A compaction was recorded: for the deployment's log. */
  readonly recorded?: (record: IdleCompactionRecord) => void;
  readonly onReport: (error: unknown) => void;
};

/**
 * When the thread is to be looked at, kept in the thread's own store so that a new actor has it,
 * and the hooks that compact it then. One row: each answer moves the time later.
 */
export class IdleCompaction {
  readonly extension: Extension;
  readonly #options: IdleCompactionOptions;
  #harness: Harness | undefined;
  #ready: Promise<void> | undefined;

  constructor(options: IdleCompactionOptions) {
    this.#options = options;
    this.extension = defineExtension({
      name: "idle-compaction",
      hooks: [
        hook(GenerationTask, {
          afterResponse: (message, api, context) =>
            this.#answered(message, api, context),
        }),
        hook(CompactionTask, {
          beforeCompact: (compaction, api, context) =>
            this.#summarize(compaction, api, context),
        }),
      ],
    });
  }

  attach(harness: Harness): void {
    this.#harness = harness;
  }

  /** The thread had an answer: note it on the compaction before it, and set when to look at it. */
  async #answered(
    message: AssistantMessage,
    api: HookApi,
    context: Context,
  ): Promise<void> {
    if (message.stopReason === "error" || message.stopReason === "aborted")
      return;
    try {
      // The thread's own conversation: the only one it has, its root.
      if (api.conversationId !== ROOT_CONVERSATION_ID) return;
      await this.#noteNext(message, api, context);
      // Only an answer the run rests on: a round of tool calls is followed by more, and the last
      // answer moves the time on anyway.
      if (message.stopReason !== "stop") return;
      // Most answers leave a thread too small to compact, or come from a model with no long
      // cache. Those are not looked at again, so that the thread is not woken for nothing.
      const model = api.models.getModel(message.provider, message.model);
      const worth =
        this.#options.tokens > 0 &&
        model !== undefined &&
        cacheLifetimeMs(model) !== undefined &&
        inputTokens(message.usage) >=
          idleThreshold(this.#options.tokens, model.contextWindow);
      if (!worth) return await this.#disarm();
      // Past this the cache has gone, or is about to, and a look would find nothing to do.
      const coldAt =
        message.timestamp + cacheLifetimeMs(model)! - CACHE_MARGIN_MS;
      await this.#arm(
        this.#options.now() + (this.#options.afterMs ?? IDLE_AFTER_MS),
        coldAt,
      );
    } catch (error) {
      // Not being able to look must never cost the run its answer.
      this.#options.onReport(error);
    }
  }

  /**
   * Record the first request the thread made after a compaction of it was recorded: how long
   * after, and what it cost the cache, which is what says whether compacting then paid.
   */
  async #noteNext(
    message: AssistantMessage,
    api: HookApi,
    context: Context,
  ): Promise<void> {
    const records =
      (await api.snapshot(CompactionsDoc, context))?.records ?? [];
    const waiting = records.at(-1);
    if (
      waiting === undefined ||
      !waiting.summarized ||
      waiting.next !== undefined
    )
      return;
    if (message.timestamp <= waiting.at) return;
    await this.#harness?.commit(async (tx) => {
      const record = (await tx.doc(CompactionsDoc)).records.findLast(
        (candidate) => candidate.taskId === waiting.taskId,
      );
      if (record === undefined || record.next !== undefined) return;
      record.next = {
        afterMs: message.timestamp - record.at,
        input: message.usage.input,
        cacheRead: message.usage.cacheRead,
        cacheWrite: message.usage.cacheWrite,
      };
    }, this.#options.context);
  }

  #open(): Promise<void> {
    this.#ready ??= this.#options.sql
      .run(
        `CREATE TABLE IF NOT EXISTS agents_idle_compaction (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          due INTEGER NOT NULL,
          cold_at INTEGER NOT NULL
        ) STRICT`,
      )
      .then(() => undefined);
    this.#ready.catch(() => {
      this.#ready = undefined;
    });
    return this.#ready;
  }

  /** Set when the thread is looked at, and when its cache is too old for a look to be worth it. */
  async #arm(due: number, coldAt: number): Promise<void> {
    await this.#open();
    await this.#options.sql.run(
      `INSERT INTO agents_idle_compaction (id, due, cold_at) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET due = excluded.due, cold_at = excluded.cold_at`,
      due,
      coldAt,
    );
    this.#options.armed();
  }

  /** Forget the time, or only the time `due`: an answer since may have set another. */
  async #disarm(due?: number): Promise<void> {
    await this.#open();
    if (due === undefined) {
      await this.#options.sql.run(
        "DELETE FROM agents_idle_compaction WHERE id = 1",
      );
    } else {
      await this.#options.sql.run(
        "DELETE FROM agents_idle_compaction WHERE id = 1 AND due = ?",
        due,
      );
    }
  }

  /** When the thread is next to be looked at, or null where it is not. */
  async nextWake(): Promise<number | null> {
    await this.#open();
    const row = await this.#options.sql.get<{ due: number }>(
      "SELECT due FROM agents_idle_compaction",
    );
    return row?.due ?? null;
  }

  /** Look at the thread if its time has come. Never throws: a failure is reported, and dropped. */
  async tick(): Promise<void> {
    const harness = this.#harness;
    if (harness === undefined) return;
    try {
      await this.#open();
      const row = await this.#options.sql.get<Row>(
        "SELECT due, cold_at FROM agents_idle_compaction WHERE due <= ?",
        this.#options.now(),
      );
      if (row === undefined) return;
      try {
        // A thread someone kept open until its cache went is not looked at again: the cache
        // is the reason to compact now rather than at pi-durable's threshold.
        const decision =
          this.#options.now() >= row.cold_at
            ? "cold"
            : await this.#look(harness);
        if (decision === "later") {
          // Never later than an answer would have it looked at, which a test makes short.
          const again = Math.min(
            WATCHED_AGAIN_MS,
            this.#options.afterMs ?? IDLE_AFTER_MS,
          );
          await this.#arm(this.#options.now() + again, row.cold_at);
          return;
        }
      } catch (error) {
        this.#options.onReport(error);
      }
      await this.#disarm(row.due);
    } catch (error) {
      this.#options.onReport(error);
    }
  }

  /**
   * Look at the thread, and compact it where it should be. What is cheap to ask comes first: the
   * thread's context is read only when it is at rest with nobody looking at it.
   */
  async #look(harness: Harness): Promise<IdleDecision> {
    const { context } = this.#options;
    const resting = await this.#options.resting();
    const watched = resting
      ? await this.#options.watched().catch((error) => {
          // Not known is not nobody: it is looked at again shortly.
          this.#options.onReport(error);
          return true;
        })
      : false;
    const settled = resting
      ? await this.#options.settled().catch((error) => {
          // Not known is left alone: a summary nobody may want is not paid for on a guess.
          this.#options.onReport(error);
          return true;
        })
      : false;
    const rest = restDecision({ resting, watched, settled });
    if (rest !== undefined) return rest;
    if (failedLately(await this.records(context), this.#options.now()))
      return "backoff";
    const conversation = await harness.root(context);
    const [view, agent] = await Promise.all([
      conversation.context(context),
      conversation.agent(context),
    ]);
    const ref = agent.model;
    const model =
      ref === undefined
        ? undefined
        : this.#options.models().getModel(ref.provider, ref.modelId);
    const decision = cacheDecision(this.#cacheFacts(view, model));
    if (decision === "compact") {
      const taskId = await conversation.compact(IDLE_INSTRUCTIONS, context);
      this.#options.started?.(taskId);
    }
    return decision;
  }

  #cacheFacts(view: ContextView, model: Model<string> | undefined): CacheFacts {
    const last = lastAnswer(view);
    return {
      last:
        last === undefined
          ? undefined
          : { inputTokens: inputTokens(last.usage), at: last.timestamp },
      sameModel:
        model !== undefined &&
        last?.provider === model.provider &&
        last.model === model.id,
      threshold:
        this.#options.tokens > 0
          ? idleThreshold(
              this.#options.tokens,
              model?.contextWindow ?? Number.POSITIVE_INFINITY,
            )
          : Number.POSITIVE_INFINITY,
      cacheLifetimeMs: model === undefined ? undefined : cacheLifetimeMs(model),
      now: this.#options.now(),
    };
  }

  /**
   * The summary of a compaction, asked for as the thread's own next request would be made, so
   * that what it repeats is read from the cache: for every idle compaction, and for pi-durable's
   * own at its threshold where the cache should still hold. Undefined leaves it to pi-durable's
   * own summarizer; a decline leaves the thread as it is.
   */
  async #summarize(
    compaction: Parameters<CompactionHooks["beforeCompact"]>[0],
    api: HookApi,
    context: Context,
  ): Promise<
    { kind: "summary"; summary: string } | { kind: "decline" } | undefined
  > {
    if (
      compaction.reason === "manual" &&
      compaction.instructions === IDLE_INSTRUCTIONS
    ) {
      // Where there is no summary, an idle compaction does nothing: the thread is not in the way
      // of anything, and pi-durable's summarizer would send the whole thread uncached.
      try {
        return (
          (await this.#idleSummary(compaction, api, context)) ?? {
            kind: "decline",
          }
        );
      } catch (error) {
        if (context.abortSignal?.aborted) throw error;
        this.#options.onReport(error);
        return { kind: "decline" };
      }
    }
    if (compaction.reason !== "threshold") return undefined;
    // A thread at its threshold needs the room, so anything that goes wrong here leaves it to
    // pi-durable's summarizer, as it was before this hook.
    try {
      return await this.#thresholdSummary(compaction, api, context);
    } catch (error) {
      if (context.abortSignal?.aborted) throw error;
      this.#options.onReport(error);
      return undefined;
    }
  }

  async #idleSummary(
    compaction: Parameters<CompactionHooks["beforeCompact"]>[0],
    api: HookApi,
    context: Context,
  ): Promise<{ kind: "summary"; summary: string } | undefined> {
    const harness = this.#harness;
    if (harness === undefined) return undefined;
    // Asked once for a task: one taken up again after a restart uses what it was told.
    const remembered = await api.memo<Memo>(MEMO, context);
    if (remembered !== undefined) {
      return remembered.summary === null
        ? undefined
        : { kind: "summary", summary: remembered.summary };
    }
    const conversation = await harness.conversation(
      api.conversationId,
      context,
    );
    if (conversation === undefined) return undefined;
    const [view, agent] = await Promise.all([
      conversation.context(context),
      conversation.agent(context),
    ]);
    const ref = agent.model;
    const model =
      ref === undefined
        ? undefined
        : api.models.getModel(ref.provider, ref.modelId);
    if (model === undefined) return undefined;
    return this.#attempt(
      harness,
      compaction,
      view,
      model,
      agent.thinkingLevel,
      api,
      context,
    );
  }

  /**
   * The cached summary for pi-durable's own compaction at its threshold, or undefined to leave
   * it to pi-durable's summarizer. A model without a long cache is known from the agent alone,
   * before anything else is read, so such a thread compacts exactly as it did before this hook.
   */
  async #thresholdSummary(
    compaction: Parameters<CompactionHooks["beforeCompact"]>[0],
    api: HookApi,
    context: Context,
  ): Promise<{ kind: "summary"; summary: string } | undefined> {
    const harness = this.#harness;
    if (harness === undefined) return undefined;
    const conversation = await harness.conversation(
      api.conversationId,
      context,
    );
    if (conversation === undefined) return undefined;
    const agent = await conversation.agent(context);
    const ref = agent.model;
    const model =
      ref === undefined
        ? undefined
        : api.models.getModel(ref.provider, ref.modelId);
    if (model === undefined || cacheLifetimeMs(model) === undefined)
      return undefined;
    const remembered = await api.memo<Memo>(MEMO, context);
    if (remembered !== undefined) {
      return remembered.summary === null
        ? undefined
        : { kind: "summary", summary: remembered.summary };
    }
    if (failedLately(await this.records(context), this.#options.now()))
      return undefined;
    const view = await conversation.context(context);
    // From a cold cache, the whole thread would be paid for in full, where pi-durable's
    // summarizer sends a shorter transcript of it.
    const facts = this.#cacheFacts(view, model);
    const warm =
      facts.last !== undefined &&
      facts.sameModel &&
      facts.cacheLifetimeMs !== undefined &&
      facts.now - facts.last.at < facts.cacheLifetimeMs - CACHE_MARGIN_MS;
    if (!warm) return undefined;
    // The request carries the whole thread, so the room left for the summary is what the window
    // holds past it; pi-ai keeps a further margin of its own. A blocking compaction, which comes
    // only once the thread is within `reserveTokens` of the window, mostly has too little, and a
    // summary cut off would be paid for and then written again by pi-durable.
    const asked = askFor(view, compaction.firstKept, this.#options.now());
    const room =
      model.contextWindow -
      estimateRequest(view.messages) -
      estimateMessageTokens(asked) -
      PI_AI_MARGIN;
    if (room < SUMMARY_ROOM) return undefined;
    return this.#attempt(
      harness,
      compaction,
      view,
      model,
      agent.thinkingLevel,
      api,
      context,
    );
  }

  /** Ask for the summary, and remember and report what came of it. */
  async #attempt(
    harness: Harness,
    compaction: Parameters<CompactionHooks["beforeCompact"]>[0],
    view: ContextView,
    model: Model<string>,
    thinking: Agent["thinkingLevel"],
    api: HookApi,
    context: Context,
  ): Promise<{ kind: "summary"; summary: string } | undefined> {
    const idle = compaction.reason === "manual";
    let outcome: { summary: string } | { failure: string };
    try {
      outcome = await this.#ask(harness, {
        view,
        model,
        thinking,
        firstKept: compaction.firstKept,
        reason: idle ? "idle" : "threshold",
        api,
        context,
      });
    } catch (error) {
      if (context.abortSignal?.aborted) throw error;
      outcome = {
        failure: error instanceof Error ? error.message : String(error),
      };
    }
    const summary = "summary" in outcome ? outcome.summary : null;
    await api.memo<Memo>(MEMO, { summary }, context);
    if ("summary" in outcome)
      return { kind: "summary", summary: outcome.summary };
    this.#options.onReport(
      new Error(
        `The summary asked for from the cache (task ${String(api.taskId)}) failed, so ${idle ? "the thread was left as it is" : "pi-durable's own summarizer writes it"}: ${outcome.failure}`,
      ),
    );
    return undefined;
  }

  async #ask(
    harness: Harness,
    asking: {
      view: ContextView;
      model: Model<string>;
      thinking: Agent["thinkingLevel"];
      firstKept: EntryId;
      reason: IdleCompactionRecord["reason"];
      api: HookApi;
      context: Context;
    },
  ): Promise<{ summary: string } | { failure: string }> {
    const { view, model, api, context } = asking;
    const provider = await api.snapshot(
      ProviderDoc,
      api.conversationId,
      context,
    );
    const kept = keptMessages(view, asking.firstKept);
    const before = lastAnswer(view);
    // Shaped as every request of the thread's is, so that it starts as the last one did.
    const messages = await this.#options.shape(view.messages);
    const now = this.#options.now();
    const asked = askFor(view, asking.firstKept, now);
    // Through the guarded stream, as the thread's own requests are made: its sign-in looked up,
    // and given up on when nothing comes of it (`threadModels` in `models.ts`).
    const answer = await (api.models as Models)
      .streamSimple(
        model,
        { messages: [...messages, asked] as Message[] },
        {
          cacheRetention: CACHE_RETENTION,
          // As much as the model can write: thinking and the summary can share it, the cap is no
          // part of what is cached, and only what is written is paid for. pi-ai fits it to the
          // room left in the window.
          maxTokens: model.maxTokens,
          ...(provider?.sessionId === undefined
            ? {}
            : { sessionId: provider.sessionId }),
          ...(context.abortSignal === undefined
            ? {}
            : { signal: context.abortSignal }),
          ...(asking.thinking === "off" ? {} : { reasoning: asking.thinking }),
        },
      )
      .result();
    context.abortSignal?.throwIfAborted();
    const outcome = summaryOf(answer);
    const system = view.messages.filter((message) => message.role === "system");
    const after =
      "summary" in outcome
        ? tokens(system) +
          estimateMessageTokens({
            role: "user",
            content: [
              {
                type: "text",
                text: `${SUMMARY_PREFIX}${outcome.summary}</summary>`,
              },
            ],
            timestamp: now,
          }) +
          tokens(kept.filter((message) => message.role !== "system"))
        : null;
    const record: IdleCompactionRecord = {
      taskId: String(api.taskId),
      reason: asking.reason,
      at: now,
      model: `${answer.provider}/${answer.model}`,
      before: before === undefined ? 0 : inputTokens(before.usage),
      after,
      input: answer.usage.input,
      cacheRead: answer.usage.cacheRead,
      cacheWrite: answer.usage.cacheWrite,
      output: answer.usage.output,
      cacheReadShare: cacheReadShare(answer.usage),
      cost: answer.usage.cost.total,
      summarized: "summary" in outcome,
      ...("failure" in outcome ? { failure: outcome.failure } : {}),
    };
    // What it cost is the thread's, as any request of the thread's is, under the model it used:
    // the usage plugin counts it against the thread's and the server's limits.
    await harness.commit(async (tx) => {
      const usage = await tx.doc(UsageDoc, api.conversationId);
      const key = record.model;
      const total = Object.hasOwn(usage.models, key)
        ? usage.models[key]
        : undefined;
      if (total === undefined) {
        usage.models[key] = copyJson(answer.usage, {
          omitUndefinedProperties: true,
        }) as unknown as Usage;
      } else {
        addUsage(total as Usage, answer.usage);
      }
      // One record a compaction. A task taken up again after a restart that came before its memo
      // asked again, and paid again: the record is the newer one, with both costs.
      const kept = await tx.doc(CompactionsDoc);
      const earlier = kept.records.findIndex(
        (candidate) => candidate.taskId === record.taskId,
      );
      if (earlier >= 0) {
        record.cost += kept.records[earlier]!.cost;
        kept.records.splice(earlier, 1);
      }
      kept.records.push(record);
      if (kept.records.length > RECORDS)
        kept.records.splice(0, kept.records.length - RECORDS);
    }, this.#options.context);
    this.#options.recorded?.(record);
    return outcome;
  }

  /** The compactions done this way, newest last. */
  async records(context: Context): Promise<IdleCompactionRecord[]> {
    return (
      (await this.#harness?.snapshot(CompactionsDoc, context))?.records ?? []
    );
  }
}

/** Add what one request cost to a total kept in pi-durable's form. */
function addUsage(total: Usage, usage: Usage): void {
  total.input += usage.input;
  total.output += usage.output;
  total.cacheRead += usage.cacheRead;
  total.cacheWrite += usage.cacheWrite;
  total.totalTokens += usage.totalTokens;
  if (usage.cacheWrite1h !== undefined)
    total.cacheWrite1h = (total.cacheWrite1h ?? 0) + usage.cacheWrite1h;
  if (usage.reasoning !== undefined)
    total.reasoning = (total.reasoning ?? 0) + usage.reasoning;
  total.cost.input += usage.cost.input;
  total.cost.output += usage.cost.output;
  total.cost.cacheRead += usage.cost.cacheRead;
  total.cost.cacheWrite += usage.cost.cacheWrite;
  total.cost.total += usage.cost.total;
}
