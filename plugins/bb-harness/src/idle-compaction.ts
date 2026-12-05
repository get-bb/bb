import {
  BACKGROUND_CONTEXT,
  type Context,
} from "@earendil-works/chord/context";
import type {
  AssistantMessage,
  CacheRetention,
  Message,
  Model,
  ModelThinkingLevel,
  Usage,
} from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
  CompactionTask,
  defineDoc,
  GenerationTask,
  hook,
  ProviderDoc,
  UsageDoc,
  type CompactionHooks,
  type CompactionResult,
  type ContextView,
  type ConversationId,
  type EntryId,
  type Harness,
  type HookApi,
  type HookRegistration,
  type TaskId,
  type TaskInspection,
} from "@earendil-works/pi-durable";
import { z } from "zod";

export const IDLE_AFTER_MS = 10 * 60_000;
export const IDLE_TOKENS = 250_000;
export const IDLE_SHARE = 0.7;
export const CACHE_MARGIN_MS = 10 * 60_000;
export const BACKOFF_MS = 60 * 60_000;
export const CACHE_RETENTION: CacheRetention = "long";
export const SUMMARY_ASK = "Write a checkpoint that you will continue from";

const MIN_CACHE_MS = 60 * 60_000;
const LOOK_AGAIN_MS = 2 * 60_000;
const RECORDS_KEPT = 20;
const SUMMARY_ROOM = 16_384;
const PI_AI_MARGIN = 4_096;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const MEMO = "bb.cached-summary";
const CONTEXT = BACKGROUND_CONTEXT;

export const idleCompactionSettings = {
  idleCompactTokens: {
    type: "number" as const,
    label: "Compact a resting thread above this many tokens",
    description:
      "A thread whose last request was at least this large is summarized about ten minutes after its last answer, while the provider still has it in its cache, so that its next message starts from a small context. On a model with a smaller window the size is at most 70% of the window. 0 turns this off, and with it the hour-long cache the summary is read from. A change applies from the next answer of a thread.",
    experimental_schema: z.number().int().min(0),
    default: IDLE_TOKENS,
  },
};

export function idleThreshold(tokens: number, contextWindow: number): number {
  return Math.min(tokens, IDLE_SHARE * contextWindow);
}

export function idleTokensOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : IDLE_TOKENS;
}

function extendedOpenAi(id: string): boolean {
  const name = id.replace(/^openai\//u, "");
  return name.startsWith("gpt-5") || name.startsWith("gpt-4.1");
}

const cacheCompatSchema = z
  .object({
    supportsLongCacheRetention: z.boolean().optional(),
    supportsExplicitPromptCacheMode: z.boolean().optional(),
  })
  .optional()
  .catch(undefined);

export function cacheLifetimeMs(model: Model<string>): number | undefined {
  const compat = cacheCompatSchema.parse(model.compat);
  if (compat?.supportsLongCacheRetention === false) {
    return undefined;
  }
  const openRouter =
    model.provider === "openrouter" || model.baseUrl.includes("openrouter.ai");
  if (
    model.provider === "anthropic" ||
    model.baseUrl.includes("api.anthropic.com")
  ) {
    return HOUR_MS;
  }
  if (openRouter && model.id.startsWith("anthropic/")) {
    return HOUR_MS;
  }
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

export type Rest = "resting" | "busy" | "archived";

export interface CacheFacts {
  last: { inputTokens: number; at: number } | undefined;
  sameModel: boolean;
  threshold: number;
  cacheLifetimeMs: number | undefined;
  now: number;
}

export type IdleDecision =
  | "compact"
  | "busy"
  | "archived"
  | "nothing"
  | "small"
  | "uncached"
  | "cold"
  | "backoff";

export function cacheDecision(
  facts: CacheFacts,
): Exclude<IdleDecision, "busy" | "archived" | "backoff"> {
  if (facts.last === undefined) {
    return "nothing";
  }
  if (facts.last.inputTokens < facts.threshold) {
    return "small";
  }
  if (!facts.sameModel || facts.cacheLifetimeMs === undefined) {
    return "uncached";
  }
  if (facts.now - facts.last.at >= facts.cacheLifetimeMs - CACHE_MARGIN_MS) {
    return "cold";
  }
  return "compact";
}

export function decide(facts: CacheFacts & { rest: Rest }): IdleDecision {
  return facts.rest === "resting" ? cacheDecision(facts) : facts.rest;
}

export function inputTokens(usage: Usage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

export function cacheReadShare(usage: Usage): number {
  const total = inputTokens(usage);
  return total === 0 ? 0 : usage.cacheRead / total;
}

export function lastAnswer(view: ContextView): AssistantMessage | undefined {
  const head = view.head?.id;
  for (let index = view.entries.length - 1; index >= 0; index -= 1) {
    const entry = view.entries[index];
    if (entry === undefined || (head !== undefined && entry.id <= head)) {
      return undefined;
    }
    const message = view.contributions[index]?.findLast(
      (candidate): candidate is AssistantMessage =>
        candidate.role === "assistant" &&
        candidate.stopReason !== "error" &&
        candidate.stopReason !== "aborted" &&
        inputTokens(candidate.usage) > 0,
    );
    if (message !== undefined) {
      return message;
    }
  }
  return undefined;
}

const KEEP_IN_SUMMARY =
  "This thread goes on after this summary, with the same people and the same machines. Keep in particular: where the work is (the machine, the repository, the worktree or directory and its branch, and any pull request with its number and state); what was asked for and is not done yet; anything you said you would do, check or report; sub-threads still at work and commands left running in the background, with what each is for and its id; and decisions made and preferences stated, with their reason.";

export const IDLE_INSTRUCTIONS = KEEP_IN_SUMMARY;
export const REQUESTED_INSTRUCTIONS = `${KEEP_IN_SUMMARY} The person asked for this summary.`;

export type CompactionKind = "idle" | "requested" | "threshold";

export function compactionKind(compaction: {
  reason: string;
  instructions?: string | undefined;
}): CompactionKind | undefined {
  if (compaction.reason === "threshold") {
    return "threshold";
  }
  if (compaction.reason !== "manual") {
    return undefined;
  }
  if (compaction.instructions === IDLE_INSTRUCTIONS) {
    return "idle";
  }
  return compaction.instructions === REQUESTED_INSTRUCTIONS
    ? "requested"
    : undefined;
}

export interface Kept {
  count: number;
  opening: string;
}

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

${KEEP_IN_SUMMARY}`;

export function summaryRequest(kept: Kept | undefined): string {
  const where =
    kept === undefined
      ? "Summarize the conversation above."
      : `The conversation above is about to be compacted. Its last ${kept.count === 1 ? "message stays" : `${kept.count} messages stay`} as they are, from the one that begins "${kept.opening}"; summarize everything before ${kept.count === 1 ? "it" : "them"}, and refer to what follows only where the summary needs it.`;
  return `${where} ${SUMMARY_ASK}, in place of what it summarizes. Do not continue the conversation, do not answer anything in it, and do not call any tool: write only the summary, in this form.

${FORM}`;
}

export function isSummary(text: string): boolean {
  return /^## Goal\b/mu.test(text) && /^## Critical context\b/imu.test(text);
}

function keptMessages(view: ContextView, firstKept: EntryId): Message[] {
  const at = view.entries.findIndex((entry) => entry.id === firstKept);
  return at < 0 ? [] : view.contributions.slice(at).flat();
}

function wordsOf(message: Message): string {
  const content: unknown = message.content;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .flatMap((block: { type?: string; text?: unknown; name?: unknown }) => {
      if (block.type === "text" && typeof block.text === "string") {
        return [block.text];
      }
      return block.type === "toolCall" && typeof block.name === "string"
        ? [`[a call to ${block.name}]`]
        : [];
    })
    .join(" ");
}

function keptFrom(messages: readonly Message[]): Kept | undefined {
  const said = messages.filter((message) => message.role !== "system");
  for (const message of said) {
    const words = wordsOf(message).replace(/\s+/gu, " ").trim();
    if (words !== "") {
      return {
        count: said.length,
        opening: words.length > 120 ? `${words.slice(0, 120)}…` : words,
      };
    }
  }
  return undefined;
}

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

export function estimateTokens(messages: readonly Message[]): number {
  return messages.reduce(
    (sum, message) => sum + estimateMessageTokens(message),
    0,
  );
}

export function estimateRequest(messages: readonly Message[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      message === undefined ||
      message.role !== "assistant" ||
      inputTokens(message.usage) === 0
    ) {
      continue;
    }
    return (
      inputTokens(message.usage) +
      message.usage.output +
      estimateTokens(messages.slice(index + 1))
    );
  }
  return estimateTokens(messages);
}

export type CachedCompactionRecord = {
  taskId: string;
  reason: CompactionKind;
  at: number;
  model: string;
  before: number;
  after: number | null;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  cacheReadShare: number;
  cost: number;
  summarized: boolean;
  failure?: string;
  next?: {
    afterMs: number;
    input: number;
    cacheRead: number;
    cacheWrite: number;
  };
};

export function failedLately(
  records: readonly Pick<CachedCompactionRecord, "summarized" | "at">[],
  now: number,
): boolean {
  return records.some(
    (record) => !record.summarized && now - record.at < BACKOFF_MS,
  );
}

type Outcome = { summary: string } | { failure: string };

export function summaryOf(message: AssistantMessage): Outcome {
  if (message.stopReason === "error" || message.stopReason === "aborted") {
    return {
      failure: `${message.stopReason}: ${message.errorMessage ?? "no message"}`,
    };
  }
  if (message.stopReason === "length") {
    return { failure: "it was cut off at its token limit" };
  }
  if (message.content.some((block) => block.type === "toolCall")) {
    return { failure: "it called a tool instead" };
  }
  const text = message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  if (text === "") {
    return { failure: "it had no text" };
  }
  if (!isSummary(text)) {
    return { failure: "it was not in the form of a summary" };
  }
  return { summary: text };
}

const SUMMARY_PREFIX =
  "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";

type Check = { due: number; coldAt: number; taskId?: number };

const ScheduleDoc = defineDoc<{ checks: Record<string, Check> }>({
  kind: "bb.idle-compaction",
  version: 1,
  scope: "session",
  initial: () => ({ checks: {} }),
  checkpointWhen: () => true,
});

export const CachedCompactionsDoc = defineDoc<{
  records: CachedCompactionRecord[];
}>({
  kind: "bb.cached-compactions",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ records: [] }),
  checkpointWhen: () => true,
});

const idleCompactionInputSchema = z.object({
  reason: z.literal("manual"),
  instructions: z.literal(IDLE_INSTRUCTIONS),
});

export function isIdleCompaction(task: TaskInspection): boolean {
  const { record } = task;
  if (record.kind !== CompactionTask.definition.name) {
    return false;
  }
  return idleCompactionInputSchema.safeParse(record.input).success;
}

type BeforeCompact = Parameters<CompactionHooks["beforeCompact"]>[0];
type CompactDecision = Awaited<ReturnType<CompactionHooks["beforeCompact"]>>;
type Memo = { summary: string | null };

export interface IdleCompactionArgs {
  harness(): Promise<Harness>;
  models(): Models;
  threadOf(conversationId: ConversationId): Promise<string | undefined>;
  tokens(): Promise<number>;
  rest(threadId: string): Promise<Rest>;
  working(threadId: string): boolean;
  shape(
    messages: readonly Message[],
    api: HookApi,
    context: Context,
  ): Promise<readonly Message[]>;
  compacted(threadId: string, entryId: EntryId): Promise<void>;
  log(message: string, detail?: unknown): void;
  afterMs?(): number;
  now?(): number;
}

export interface IdleCompaction {
  readonly hooks: readonly HookRegistration[];
  start(): Promise<void>;
  tick(): Promise<void>;
  forget(conversationId: ConversationId): Promise<void>;
  records(conversationId: ConversationId): Promise<CachedCompactionRecord[]>;
  dueAt(conversationId: ConversationId): number | undefined;
  dispose(): void;
}

function addUsage(total: Usage, usage: Usage): void {
  total.input += usage.input;
  total.output += usage.output;
  total.cacheRead += usage.cacheRead;
  total.cacheWrite += usage.cacheWrite;
  total.totalTokens += usage.totalTokens;
  if (usage.cacheWrite1h !== undefined) {
    total.cacheWrite1h = (total.cacheWrite1h ?? 0) + usage.cacheWrite1h;
  }
  if (usage.reasoning !== undefined) {
    total.reasoning = (total.reasoning ?? 0) + usage.reasoning;
  }
  total.cost.input += usage.cost.input;
  total.cost.output += usage.cost.output;
  total.cost.cacheRead += usage.cost.cacheRead;
  total.cost.cacheWrite += usage.cost.cacheWrite;
  total.cost.total += usage.cost.total;
}

export function createIdleCompaction(args: IdleCompactionArgs): IdleCompaction {
  const now = args.now ?? (() => Date.now());
  const afterMs = args.afterMs ?? (() => IDLE_AFTER_MS);
  const checks = new Map<ConversationId, Check>();
  const looking = new Set<ConversationId>();
  const following = new Set<ConversationId>();
  let loaded: Promise<void> | null = null;
  let started = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function report(message: string, detail?: unknown): void {
    if (!disposed) {
      args.log(message, detail);
    }
  }

  function load(): Promise<void> {
    if (loaded !== null) {
      return loaded;
    }
    const loading = (async () => {
      const harness = await args.harness();
      const stored = await harness.snapshot(ScheduleDoc, CONTEXT);
      for (const [key, check] of Object.entries(stored?.checks ?? {})) {
        const conversationId = Number(key) as ConversationId;
        if (!checks.has(conversationId)) {
          checks.set(conversationId, { ...check });
        }
      }
    })();
    loaded = loading;
    loading.catch(() => {
      if (loaded === loading) {
        loaded = null;
      }
    });
    return loading;
  }

  function schedule(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!started || disposed) {
      return;
    }
    let next: number | null = null;
    for (const [conversationId, check] of checks) {
      const at =
        check.taskId === undefined
          ? check.due
          : following.has(conversationId)
            ? null
            : now() + LOOK_AGAIN_MS;
      if (at !== null && (next === null || at < next)) {
        next = at;
      }
    }
    if (next === null) {
      return;
    }
    timer = setTimeout(
      () => {
        timer = null;
        void tick();
      },
      Math.max(0, next - now()),
    );
    timer.unref();
  }

  async function store(
    conversationId: ConversationId,
    check: Check | undefined,
  ): Promise<void> {
    const harness = await args.harness();
    const key = String(conversationId);
    await harness.commit(async (tx) => {
      const doc = await tx.doc(ScheduleDoc);
      if (check === undefined) {
        delete doc.checks[key];
      } else {
        doc.checks[key] = check;
      }
    }, CONTEXT);
  }

  async function arm(
    conversationId: ConversationId,
    check: Check,
  ): Promise<void> {
    await load();
    checks.set(conversationId, check);
    await store(conversationId, check);
    schedule();
  }

  async function disarm(
    conversationId: ConversationId,
    only?: Check,
  ): Promise<void> {
    await load();
    const current = checks.get(conversationId);
    if (
      current === undefined ||
      (only !== undefined &&
        (current.due !== only.due || current.taskId !== only.taskId))
    ) {
      return;
    }
    checks.delete(conversationId);
    await store(conversationId, undefined);
    schedule();
  }

  async function records(
    conversationId: ConversationId,
  ): Promise<CachedCompactionRecord[]> {
    const harness = await args.harness();
    const stored = await harness.snapshot(
      CachedCompactionsDoc,
      conversationId,
      CONTEXT,
    );
    return [...(stored?.records ?? [])];
  }

  function cacheFacts(
    view: ContextView,
    model: Model<string> | undefined,
    tokens: number,
  ): CacheFacts {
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
        tokens > 0
          ? idleThreshold(
              tokens,
              model?.contextWindow ?? Number.POSITIVE_INFINITY,
            )
          : Number.POSITIVE_INFINITY,
      cacheLifetimeMs: model === undefined ? undefined : cacheLifetimeMs(model),
      now: now(),
    };
  }

  async function noteNext(
    message: AssistantMessage,
    api: HookApi,
    context: Context,
  ): Promise<void> {
    const stored = await api.snapshot(
      CachedCompactionsDoc,
      api.conversationId,
      context,
    );
    const waiting = stored?.records.at(-1);
    if (
      waiting === undefined ||
      !waiting.summarized ||
      waiting.next !== undefined ||
      message.timestamp <= waiting.at
    ) {
      return;
    }
    const harness = await args.harness();
    await harness.commit(async (tx) => {
      const doc = await tx.doc(CachedCompactionsDoc, api.conversationId);
      const record = doc.records.findLast(
        (candidate) => candidate.taskId === waiting.taskId,
      );
      if (record === undefined || record.next !== undefined) {
        return;
      }
      record.next = {
        afterMs: message.timestamp - record.at,
        input: message.usage.input,
        cacheRead: message.usage.cacheRead,
        cacheWrite: message.usage.cacheWrite,
      };
    }, CONTEXT);
  }

  async function answered(
    message: AssistantMessage,
    api: HookApi,
    context: Context,
  ): Promise<void> {
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      return;
    }
    try {
      await noteNext(message, api, context);
      if (message.stopReason !== "stop") {
        return;
      }
      const tokens = await args.tokens();
      const model = api.models.getModel(message.provider, message.model);
      const lifetime = model === undefined ? undefined : cacheLifetimeMs(model);
      if (
        tokens <= 0 ||
        model === undefined ||
        lifetime === undefined ||
        inputTokens(message.usage) < idleThreshold(tokens, model.contextWindow)
      ) {
        await disarm(api.conversationId);
        return;
      }
      await arm(api.conversationId, {
        due: now() + afterMs(),
        coldAt: message.timestamp + lifetime - CACHE_MARGIN_MS,
      });
    } catch (error) {
      report(
        `conversation ${api.conversationId} was not noted to be compacted at rest`,
        error,
      );
    }
  }

  async function follow(
    conversationId: ConversationId,
    threadId: string,
    check: Check,
  ): Promise<void> {
    if (following.has(conversationId)) {
      return;
    }
    following.add(conversationId);
    try {
      await followToEnd(conversationId, threadId, check);
    } finally {
      following.delete(conversationId);
      schedule();
    }
  }

  async function followToEnd(
    conversationId: ConversationId,
    threadId: string,
    check: Check,
  ): Promise<void> {
    try {
      const harness = await args.harness();
      const settled = await harness.waitForTask(
        check.taskId as TaskId<CompactionResult>,
        CONTEXT,
      );
      const { outcome } = settled.state;
      const submissionId =
        outcome.status === "completed"
          ? outcome.result.submissionId
          : undefined;
      if (submissionId !== undefined) {
        const submission = await harness.submission(submissionId, CONTEXT);
        const placed = await submission?.wait(CONTEXT);
        if (placed?.status === "done" && placed.entry !== undefined) {
          await args.compacted(threadId, placed.entry);
        }
      }
    } catch (error) {
      report(
        `the compaction of thread ${threadId} at rest could not be followed to its end`,
        error,
      );
      return;
    }
    await disarm(conversationId, check).catch((error: unknown) => {
      report(
        `the compaction of thread ${threadId} at rest was not cleared`,
        error,
      );
    });
  }

  async function look(
    conversationId: ConversationId,
    check: Check,
  ): Promise<IdleDecision> {
    const threadId = await args.threadOf(conversationId);
    if (threadId === undefined) {
      return "nothing";
    }
    if (args.working(threadId)) {
      return "busy";
    }
    const rest = await args.rest(threadId);
    if (rest !== "resting") {
      return rest;
    }
    if (failedLately(await records(conversationId), now())) {
      return "backoff";
    }
    const harness = await args.harness();
    const inspection = await harness.inspect(CONTEXT);
    if (
      inspection.tasks.some(
        (task) => task.record.conversationId === conversationId,
      ) ||
      inspection.submissions.some(
        (submission) => submission.conversationId === conversationId,
      )
    ) {
      return "busy";
    }
    const conversation = await harness.conversation(conversationId, CONTEXT);
    if (conversation === undefined) {
      return "nothing";
    }
    const [view, agent, tokens] = await Promise.all([
      conversation.context(CONTEXT),
      conversation.agent(CONTEXT),
      args.tokens(),
    ]);
    const ref = agent.model;
    const model =
      ref === undefined
        ? undefined
        : args.models().getModel(ref.provider, ref.modelId);
    const decision = cacheDecision(cacheFacts(view, model, tokens));
    if (decision !== "compact") {
      return decision;
    }
    if (args.working(threadId) || checks.get(conversationId) !== check) {
      return "busy";
    }
    const taskId = await conversation.compact(IDLE_INSTRUCTIONS, CONTEXT);
    const going: Check = { ...check, taskId };
    checks.set(conversationId, going);
    await store(conversationId, going);
    void follow(conversationId, threadId, going);
    return "compact";
  }

  async function lookAt(
    conversationId: ConversationId,
    check: Check,
  ): Promise<void> {
    looking.add(conversationId);
    try {
      let decision: IdleDecision;
      try {
        decision =
          now() >= check.coldAt ? "cold" : await look(conversationId, check);
      } catch (error) {
        report(
          `conversation ${conversationId} could not be looked at to be compacted at rest`,
          error,
        );
        decision = "busy";
      }
      if (decision === "busy" && checks.get(conversationId) === check) {
        await arm(conversationId, {
          due: now() + Math.min(LOOK_AGAIN_MS, afterMs()),
          coldAt: check.coldAt,
        });
      } else if (decision !== "compact") {
        await disarm(conversationId, check);
      }
    } catch (error) {
      report(
        `the time to compact conversation ${conversationId} at rest was not cleared`,
        error,
      );
    } finally {
      looking.delete(conversationId);
    }
  }

  async function tick(): Promise<void> {
    if (disposed) {
      return;
    }
    try {
      await load();
    } catch (error) {
      report("the threads to compact at rest could not be read", error);
      return;
    }
    const at = now();
    const due = [...checks].filter(
      ([conversationId, check]) =>
        check.taskId === undefined &&
        check.due <= at &&
        !looking.has(conversationId),
    );
    await Promise.all(
      due.map(([conversationId, check]) => lookAt(conversationId, check)),
    );
    await takeUp();
    schedule();
  }

  async function takeUp(): Promise<void> {
    const harness = await args.harness();
    for (const [conversationId, check] of [...checks]) {
      if (check.taskId === undefined || following.has(conversationId)) {
        continue;
      }
      const [task, threadId] = await Promise.all([
        harness.getTask(check.taskId as TaskId, CONTEXT),
        args.threadOf(conversationId),
      ]);
      if (task === undefined || threadId === undefined) {
        await disarm(conversationId, check);
        continue;
      }
      void follow(conversationId, threadId, check);
    }
  }

  async function ask(asking: {
    kind: CompactionKind;
    view: ContextView;
    model: Model<string>;
    thinking: ModelThinkingLevel;
    firstKept: EntryId;
    api: HookApi;
    context: Context;
  }): Promise<Outcome> {
    const { view, model, api, context } = asking;
    const harness = await args.harness();
    const provider = await api.snapshot(
      ProviderDoc,
      api.conversationId,
      context,
    );
    const kept = keptMessages(view, asking.firstKept);
    const before = lastAnswer(view);
    const messages = await args.shape(view.messages, api, context);
    const at = now();
    const asked = askFor(view, asking.firstKept, at);
    const answer = await api.models
      .streamSimple(
        model,
        { messages: [...messages, asked] },
        {
          cacheRetention: CACHE_RETENTION,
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
    const after =
      "summary" in outcome
        ? estimateTokens(
            view.messages.filter((message) => message.role === "system"),
          ) +
          estimateMessageTokens({
            role: "user",
            content: [
              {
                type: "text",
                text: `${SUMMARY_PREFIX}${outcome.summary}</summary>`,
              },
            ],
            timestamp: at,
          }) +
          estimateTokens(kept.filter((message) => message.role !== "system"))
        : null;
    const record: CachedCompactionRecord = {
      taskId: String(api.taskId),
      reason: asking.kind,
      at,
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
    await harness.commit(async (tx) => {
      const usage = await tx.doc(UsageDoc, api.conversationId);
      const total = Object.hasOwn(usage.models, record.model)
        ? usage.models[record.model]
        : undefined;
      if (total === undefined) {
        usage.models[record.model] = JSON.parse(
          JSON.stringify(answer.usage),
        ) as (typeof usage.models)[string];
      } else {
        addUsage(total as Usage, answer.usage);
      }
      const doc = await tx.doc(CachedCompactionsDoc, api.conversationId);
      const earlier = doc.records.findIndex(
        (candidate) => candidate.taskId === record.taskId,
      );
      if (earlier >= 0) {
        record.cost += doc.records[earlier]?.cost ?? 0;
        doc.records.splice(earlier, 1);
      }
      doc.records.push(record);
      if (doc.records.length > RECORDS_KEPT) {
        doc.records.splice(0, doc.records.length - RECORDS_KEPT);
      }
    }, CONTEXT);
    const threadId = await args.threadOf(api.conversationId);
    report(
      `thread ${threadId ?? "(none)"} was ${record.summarized ? "summarized" : "not summarized"} from the cache ${JSON.stringify(record)}`,
    );
    return outcome;
  }

  async function cachedSummary(
    kind: CompactionKind,
    compaction: BeforeCompact,
    api: HookApi,
    context: Context,
  ): Promise<string | undefined> {
    const harness = await args.harness();
    const conversation = await harness.conversation(
      api.conversationId,
      context,
    );
    if (conversation === undefined) {
      return undefined;
    }
    const agent = await conversation.agent(context);
    const ref = agent.model;
    const model =
      ref === undefined
        ? undefined
        : api.models.getModel(ref.provider, ref.modelId);
    if (
      model === undefined ||
      (kind !== "idle" &&
        (cacheLifetimeMs(model) === undefined || (await args.tokens()) <= 0))
    ) {
      return undefined;
    }
    const remembered = await api.memo<Memo>(MEMO, context);
    if (remembered !== undefined) {
      return remembered.summary ?? undefined;
    }
    if (
      kind !== "idle" &&
      failedLately(await records(api.conversationId), now())
    ) {
      return undefined;
    }
    const view = await conversation.context(context);
    if (kind !== "idle") {
      const facts = cacheFacts(view, model, 0);
      const warm =
        facts.last !== undefined &&
        facts.sameModel &&
        facts.cacheLifetimeMs !== undefined &&
        facts.now - facts.last.at < facts.cacheLifetimeMs - CACHE_MARGIN_MS;
      const room =
        model.contextWindow -
        estimateRequest(view.messages) -
        estimateMessageTokens(askFor(view, compaction.firstKept, now())) -
        PI_AI_MARGIN;
      if (!warm || room < SUMMARY_ROOM) {
        return undefined;
      }
    }
    let outcome: Outcome;
    try {
      outcome = await ask({
        kind,
        view,
        model,
        thinking: agent.thinkingLevel,
        firstKept: compaction.firstKept,
        api,
        context,
      });
    } catch (error) {
      if (context.abortSignal?.aborted === true) {
        throw error;
      }
      outcome = {
        failure: error instanceof Error ? error.message : String(error),
      };
    }
    await api.memo<Memo>(
      MEMO,
      { summary: "summary" in outcome ? outcome.summary : null },
      context,
    );
    if ("summary" in outcome) {
      return outcome.summary;
    }
    report(
      `the summary asked for from the cache (task ${String(api.taskId)}) failed, so ${kind === "idle" ? "the thread was left as it is" : "pi-durable's own summarizer writes it"}`,
      outcome.failure,
    );
    return undefined;
  }

  async function summarize(
    compaction: BeforeCompact,
    api: HookApi,
    context: Context,
  ): Promise<CompactDecision> {
    const kind = compactionKind(compaction);
    if (kind === undefined) {
      return undefined;
    }
    try {
      const summary = await cachedSummary(kind, compaction, api, context);
      if (summary !== undefined) {
        return { kind: "summary", summary };
      }
    } catch (error) {
      if (context.abortSignal?.aborted === true) {
        throw error;
      }
      report(
        `the summary of task ${String(api.taskId)} could not be asked for from the cache`,
        error,
      );
    }
    return kind === "idle" ? { kind: "decline" } : undefined;
  }

  return {
    hooks: [
      hook(GenerationTask, { afterResponse: answered }),
      hook(CompactionTask, { beforeCompact: summarize }),
    ],

    async start() {
      started = true;
      await load();
      await takeUp();
      schedule();
    },

    tick,

    async forget(conversationId) {
      await disarm(conversationId);
    },

    records,

    dueAt: (conversationId) => checks.get(conversationId)?.due,

    dispose() {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
