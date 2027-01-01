import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  AgentChange,
  CompactionResult,
  Conversation,
  ConversationId,
  ConversationCreateOptions,
  ConversationView,
  EntryId,
  Extension,
  Harness,
  HarnessInspection,
  ModelRef,
  Report,
  SettledSubmissionRecord,
  Submission,
  SubmissionId,
  TaskId,
} from "@earendil-works/pi-durable";
import type { ServerBridge, ServerBridgeHost } from "@get-bb/plugin";
import {
  isStandaloneBuiltinCompactCommand,
  type ThreadDelta,
} from "@get-bb/plugin/provider-bridge";
import {
  ECHO_CONTEXT_WINDOW,
  ECHO_MODEL_ID,
  ECHO_PROVIDER,
} from "./echo-model.js";
import { promptText, type MessageOf } from "./attachments.js";
import type { AgentProfile } from "../contract.js";
import {
  ConversationThreadDoc,
  PI_CONTEXT,
  type ServerHarness,
} from "./harness.js";
import {
  estimateTokens,
  isIdleCompaction,
  REQUESTED_INSTRUCTIONS,
  type IdleCompaction,
} from "./idle-compaction.js";
import type { StopLedger } from "./machine-tools.js";
import type { NestedCalls } from "./nested-calls.js";
import type { PluginTools } from "./plugin-tools.js";
import { attachEnvironmentUpdate } from "./prompt-sections.js";
import { jobViewDeltas } from "./job-view.js";
import {
  scriptJobTaskIds,
  type JobView,
  type ScriptJobs,
} from "./script-jobs.js";
import type { ScriptOutputs } from "./script-outputs.js";
import {
  AGENT_ONLY_ENTRY_KIND,
  isForAgentOnly,
  COMPACTION_ENTRY_KIND,
  compactionClosed,
  compactionOpened,
  DEFAULT_TOOL_PRESENTER,
  RunTranslator,
  STEER_ENTRY_KIND,
  joinedRequestIdOf,
  NOTICE_ENTRY_KIND,
  NOTICE_REQUEST_PREFIX,
  type RunOutcome,
  type RunView,
  type ToolPresenter,
} from "./translate.js";

const WHOLE_WINDOW = 1_000_000_000;
const STEER_ATTEMPTS = 3;
const NOTICE_ATTEMPTS = 5;
const NOTICE_RETRY_MS = 200;
const CHECKPOINT_LOOKAHEAD = 8;

function pauseFor(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

type TurnStartParams = Parameters<ServerBridge["turnStart"]>[0];

interface RunStart {
  conversationId: ConversationId;
  submissionId: SubmissionId;
  translator: RunTranslator;
  startEntryId: number;
}

interface Run extends RunStart {
  done: Promise<void>;
  lastView: RunView | null;
}

export interface PiBridge extends ServerBridge {
  threadDeleted(threadId: string): Promise<void>;
  notice(threadId: string, key: string, text: string): Promise<void>;
  showJob(threadId: string, view: JobView, opening: boolean): Promise<void>;
  working(threadId: string): boolean;
  compactedAtRest(threadId: string, entryId: number): Promise<void>;
  reconcileAfterLateReopen(): Promise<void>;
  disposed(): boolean;
}

export interface PiBridgeArgs {
  delivery?: AgentProfile["delivery"];
  harness: ServerHarness;
  host: ServerBridgeHost;
  log: (message: string, detail?: unknown) => void;
  presenters: ReadonlyMap<string, ToolPresenter>;
  stops?: StopLedger;
  stopLeftover?(memos: Readonly<Record<string, unknown>> | undefined): void;
  agent?: AgentChoices;
  nested?: NestedCalls;
  pluginTools?: PluginTools;
  restorePrompt?(
    harness: Harness,
    conversationId: ConversationId,
  ): Promise<void>;
  agentChange?(turn: TurnAgentInput): Promise<TurnAgentChange>;
  messageFor?(params: TurnStartParams, model: ModelRef): Promise<MessageOf>;
  idle?: Pick<IdleCompaction, "start" | "forget" | "dispose">;
  jobs?: Pick<ScriptJobs, "sweep" | "stopAll" | "list" | "stop" | "show">;
  outputs?: Pick<ScriptOutputs, "removeConversation">;
}

export interface TurnAgentInput {
  conversation: Conversation;
  model: ModelRef;
  pluginToolExtensions: readonly Extension[];
  instructions: string;
}

export interface TurnAgentChange extends AgentChange {
  environmentUpdate?: string | undefined;
}

export interface AgentChoices {
  settingsFor(
    options: TurnStartParams["options"],
    current?: ModelRef,
  ): {
    model: ModelRef;
    thinkingLevel?: ModelThinkingLevel;
    instructions?: string;
  };
  contextWindowOf(model: ModelRef): number | null;
  sessionOptionsFor?(model: ModelRef): readonly object[];
}

const SESSION_OPTIONS_STATE = "bb/session-options";
type ThreadDeltaPayload = Extract<
  ThreadDelta,
  { kind: "extension.state" }
>["payload"];

export function providerThreadIdFor(conversationId: ConversationId): string {
  return `pi-conversation:${conversationId}`;
}

function conversationIdOf(
  providerThreadId: string,
): ConversationId | undefined {
  const match = /^pi-conversation:(\d+)$/u.exec(providerThreadId);
  const id = Number(match?.[1]);
  return Number.isSafeInteger(id) ? (id as ConversationId) : undefined;
}

export function modelRefFor(model: string | null | undefined): ModelRef {
  return {
    provider: ECHO_PROVIDER,
    modelId: model === null || model === undefined ? ECHO_MODEL_ID : model,
  };
}

function contextWindowFor(model: ModelRef): number | null {
  return model.provider === ECHO_PROVIDER ? ECHO_CONTEXT_WINDOW : null;
}

function toRunView(view: ConversationView): RunView {
  const live = (view.docs["pi.live"] ?? {}) as RunView["live"];
  const usage = view.docs["pi.usage"] as
    | {
        models?: RunView["usageByModel"];
        tools?: RunView["usageByModel"];
      }
    | undefined;
  const inbox = view.docs["pi.inbox"] as
    | { items?: RunView["waiting"] }
    | undefined;
  return {
    entries: view.entries as unknown as RunView["entries"],
    live,
    usageByModel: {
      ...usage?.models,
      ...Object.fromEntries(
        Object.entries(usage?.tools ?? {}).map(([tool, spent]) => [
          `tool:${tool}`,
          spent,
        ]),
      ),
    },
    waiting: inbox?.items ?? [],
  };
}

function isNamed(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name;
}

function outcomeOf(
  settled: SettledSubmissionRecord,
  view: RunView,
): RunOutcome {
  if (settled.status === "done") {
    return {
      status: "completed",
      answer: settled.type === "input" ? settled.answer : undefined,
    };
  }
  if (settled.reason === "aborted") {
    return { status: "interrupted" };
  }
  const detail = view.live.runFailure?.detail;
  return {
    status: "failed",
    message:
      typeof detail === "string" && detail.length > 0
        ? detail
        : `The run ended without an answer (${settled.reason})`,
  };
}

function windowFrom(startEntryId: number) {
  return {
    from: startEntryId as Parameters<Conversation["watch"]>[1] extends
      | { from?: infer From }
      | undefined
      ? From
      : never,
    min: WHOLE_WINDOW,
    max: WHOLE_WINDOW,
  };
}

const EMPTY_VIEW: RunView = { entries: [], live: {}, usageByModel: {} };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPiBridge(args: PiBridgeArgs): PiBridge {
  const { host } = args;
  const server = args.harness;
  const runs = new Map<string, Run>();
  const compactions = new Map<string, Promise<void>>();
  const shownCompactions = new Map<string, number>();
  const settingsFor =
    args.agent?.settingsFor ??
    ((options: TurnStartParams["options"]) => ({
      model: modelRefFor(options.model),
    }));
  const windowOf = args.agent?.contextWindowOf ?? contextWindowFor;
  const publishedOptions = new Map<string, string>();
  let disposed = false;

  function publishOptions(threadId: string, model: ModelRef): void {
    const optionsFor = args.agent?.sessionOptionsFor;
    if (optionsFor === undefined) {
      return;
    }
    const said = JSON.stringify({ options: optionsFor(model) });
    if (publishedOptions.get(threadId) === said) {
      return;
    }
    publishedOptions.set(threadId, said);
    host.emit(threadId, [
      {
        kind: "extension.state",
        extensionKind: SESSION_OPTIONS_STATE,
        payload: JSON.parse(said) as ThreadDeltaPayload,
      },
    ]);
  }

  function workOf(threadId: string): Promise<void> | undefined {
    return runs.get(threadId)?.done ?? compactions.get(threadId);
  }

  function noteCompactionsShown(threadId: string, run: Run): void {
    for (const entry of run.lastView?.entries ?? []) {
      if (
        entry.kind === COMPACTION_ENTRY_KIND &&
        entry.id > run.startEntryId &&
        entry.id > (shownCompactions.get(threadId) ?? -1)
      ) {
        shownCompactions.set(threadId, entry.id);
      }
    }
  }

  async function contextAfterCompaction(
    conversation: Conversation,
    attach: "open" | "currentOrLast",
  ): Promise<ThreadDelta[]> {
    try {
      const [view, agent] = await Promise.all([
        conversation.context(PI_CONTEXT),
        conversation.agent(PI_CONTEXT),
      ]);
      return [
        {
          kind: "contextWindow",
          used: estimateTokens(view.messages),
          size: agent.model === undefined ? null : windowOf(agent.model),
          estimated: true,
          attach,
        },
      ];
    } catch {
      return [];
    }
  }

  async function requestedEnd(
    harness: Harness,
    threadId: string,
    conversation: Conversation,
    taskId: TaskId<CompactionResult>,
  ): Promise<ThreadDelta[]> {
    const settled = await harness.waitForTask(taskId, PI_CONTEXT);
    const { outcome } = settled.state;
    if (outcome.status === "aborted") {
      return [
        compactionClosed("interrupted"),
        { kind: "turn.boundary", status: "interrupted" },
      ];
    }
    if (outcome.status !== "completed") {
      const message =
        outcome.status === "orphaned" ? outcome.reason : outcome.error.message;
      return [
        compactionClosed("failed"),
        { kind: "turn.boundary", status: "failed", error: { message } },
      ];
    }
    const skipped = (details: string): ThreadDelta[] => [
      compactionClosed("completed"),
      {
        kind: "provider.warning",
        category: "compaction-skipped",
        summary: "Context compaction skipped",
        details,
        vouchedTurn: true,
      },
      { kind: "turn.boundary", status: "completed" },
    ];
    const { submissionId } = outcome.result;
    if (submissionId === undefined) {
      return skipped(
        "There is nothing to compact yet: the conversation is no longer than what a compaction keeps as it is",
      );
    }
    const submission = await harness.submission(submissionId, PI_CONTEXT);
    const placed = await submission?.wait(PI_CONTEXT);
    if (placed?.status !== "done" || placed.entry === undefined) {
      return skipped(
        "The conversation changed before the summary could take its place, so it was left as it is",
      );
    }
    if (placed.entry > (shownCompactions.get(threadId) ?? -1)) {
      shownCompactions.set(threadId, placed.entry);
    }
    return [
      compactionClosed("completed"),
      { kind: "context.compacted" },
      ...(await contextAfterCompaction(conversation, "open")),
      {
        kind: "turn.boundary",
        status: "completed",
        providerCheckpointId: String(placed.entry),
      },
    ];
  }

  async function piInputFor(
    params: TurnStartParams,
    model: ModelRef,
    environmentUpdate?: string,
  ) {
    const message = await args.messageFor?.(params, model);
    const base = message?.content ?? promptText(params.input);
    return {
      input: {
        type: "input" as const,
        content: attachEnvironmentUpdate(base, environmentUpdate),
        requestId: params.clientRequestId,
      },
      warnings: message?.warnings ?? [],
    };
  }

  function presentersOf(
    conversationId: ConversationId,
  ): (toolName: string) => ToolPresenter {
    return (toolName) =>
      args.presenters.get(toolName) ??
      args.pluginTools?.presenterFor(conversationId, toolName) ??
      DEFAULT_TOOL_PRESENTER;
  }

  async function steeredRunAfter(
    harness: Harness,
    conversation: Conversation,
    settled: SettledSubmissionRecord,
    view: RunView,
  ): Promise<Submission | undefined> {
    if (settled.type !== "input" || settled.status !== "done") {
      return undefined;
    }
    const requestId = view.entries
      .filter((entry) => entry.id > settled.answer)
      .map((entry) => joinedRequestIdOf(entry))
      .find((id) => id !== undefined);
    if (requestId === undefined) {
      return undefined;
    }
    const record = await conversation.commit(
      (tx) => tx.submissionByRequest(conversation.id, requestId),
      PI_CONTEXT,
    );
    return record === undefined
      ? undefined
      : harness.submission(record.id, PI_CONTEXT);
  }

  async function waitThroughSteers(
    harness: Harness,
    conversation: Conversation,
    first: Submission,
    window: ReturnType<typeof windowFrom>,
  ): Promise<{ settled: SettledSubmissionRecord; view: RunView } | undefined> {
    let waited = first;
    for (;;) {
      const settled = await waited.wait(PI_CONTEXT);
      if (disposed) {
        return undefined;
      }
      const last = await conversation.watch(PI_CONTEXT, window);
      const view = toRunView(last.value);
      await last.stop().catch(() => undefined);
      const next = await steeredRunAfter(harness, conversation, settled, view);
      if (next === undefined) {
        return { settled, view };
      }
      waited = next;
    }
  }

  async function followOnce(
    harness: Harness,
    threadId: string,
    run: Run,
  ): Promise<"settled" | "lost"> {
    const window = windowFrom(run.startEntryId);
    try {
      const conversation = await harness.conversation(
        run.conversationId,
        PI_CONTEXT,
      );
      const submission = await harness.submission(run.submissionId, PI_CONTEXT);
      if (conversation === undefined || submission === undefined) {
        throw new Error("the run is no longer in the agent's storage");
      }
      const watch = await conversation.watch(PI_CONTEXT, window);
      const emit = (view: ConversationView): void => {
        if (disposed) {
          return;
        }
        run.lastView = toRunView(view);
        const deltas = run.translator.sync(run.lastView);
        noteCompactionsShown(threadId, run);
        if (deltas.length > 0) {
          host.emit(threadId, deltas);
        }
      };
      emit(watch.value);
      watch.start(async (call) => {
        if (call.kind === "value") {
          emit(call.value);
        }
      });
      let ended: Awaited<ReturnType<typeof waitThroughSteers>>;
      try {
        ended = await waitThroughSteers(
          harness,
          conversation,
          submission,
          window,
        );
      } finally {
        await watch.stop().catch(() => undefined);
      }
      if (disposed || ended === undefined) {
        return "settled";
      }
      run.lastView = ended.view;
      const deltas = run.translator.finish(
        ended.view,
        outcomeOf(ended.settled, ended.view),
      );
      noteCompactionsShown(threadId, run);
      host.emit(threadId, deltas);
      return "settled";
    } catch (error) {
      if (disposed) {
        return "settled";
      }
      if ((await server.ended(harness)) === "failed") {
        return "lost";
      }
      throw error;
    }
  }

  async function drive(threadId: string, run: Run): Promise<void> {
    for (;;) {
      let harness: Harness;
      try {
        harness = await server.current();
      } catch (error) {
        if (!disposed) {
          host.emit(
            threadId,
            run.translator.finish(run.lastView ?? EMPTY_VIEW, {
              status: "failed",
              message: `The agent's storage failed and could not be reopened: ${messageOf(error)}`,
            }),
          );
        }
        return;
      }
      if ((await followOnce(harness, threadId, run)) === "settled") {
        return;
      }
    }
  }

  function track(threadId: string, start: RunStart): Run {
    const tracked: Run = {
      ...start,
      lastView: null,
      done: Promise.resolve(),
    };
    tracked.done = drive(threadId, tracked)
      .catch((error: unknown) => {
        if (!disposed) {
          args.log(`run of thread ${threadId} could not be followed`, error);
        }
      })
      .finally(() => {
        if (runs.get(threadId) === tracked) {
          runs.delete(threadId);
        }
      });
    runs.set(threadId, tracked);
    return tracked;
  }

  async function recover(
    harness: Harness,
    threadId: string,
    clientRequestId: string | null,
  ): Promise<boolean> {
    if (runs.has(threadId)) {
      return true;
    }
    const conversation = await server.conversationOf(threadId);
    if (conversation === undefined) {
      return false;
    }
    const record =
      clientRequestId === null
        ? (await harness.inspect(PI_CONTEXT)).submissions.findLast(
            (submission) =>
              submission.conversationId === conversation.id &&
              submission.type === "input",
          )
        : await conversation.commit(
            (tx) => tx.submissionByRequest(conversation.id, clientRequestId),
            PI_CONTEXT,
          );
    if (
      record === undefined ||
      record.type !== "input" ||
      record.entry === undefined
    ) {
      return false;
    }
    await args.pluginTools?.restore(harness, conversation.id);
    await args.restorePrompt?.(harness, conversation.id);
    const agent = await conversation.agent(PI_CONTEXT);
    await args.nested?.preload(harness, conversation.id);
    track(threadId, {
      conversationId: conversation.id,
      submissionId: record.id,
      translator: new RunTranslator({
        delivery: args.delivery,
        clientRequestId: record.requestId?.startsWith(NOTICE_REQUEST_PREFIX)
          ? null
          : (record.requestId ?? clientRequestId),
        contextWindow: agent.model === undefined ? null : windowOf(agent.model),
        presenterFor: presentersOf(conversation.id),
        startEntryId: record.entry,
        nested: args.nested?.of(conversation.id),
      }),
      startEntryId: record.entry,
    });
    return true;
  }

  function foregroundTasks(tasks: HarnessInspection["tasks"]) {
    const ofJobs = scriptJobTaskIds(tasks);
    return tasks.filter((task) => !ofJobs.has(task.record.id));
  }

  async function requestThreadStop(
    conversationId: ConversationId,
  ): Promise<void> {
    args.stops?.request(conversationId);
    if (!args.stopLeftover) return;
    const harness = await server.current();
    const inspection = await harness.inspect(PI_CONTEXT);
    for (const task of foregroundTasks(inspection.tasks)) {
      if (task.record.conversationId === conversationId) {
        args.stopLeftover(task.record.memos);
      }
    }
  }

  async function endConversation(
    threadId: string,
  ): Promise<ConversationId | undefined> {
    const conversation = await server.conversationOf(threadId);
    if (conversation !== undefined) {
      await requestThreadStop(conversation.id);
      await args.jobs?.stopAll(conversation.id).catch((error: unknown) => {
        args.log(
          `the background scripts of thread ${threadId} were not stopped`,
          error,
        );
      });
      await args.idle?.forget(conversation.id).catch(() => undefined);
    }
    shownCompactions.delete(threadId);
    publishedOptions.delete(threadId);
    const forgotten = await server.forget(threadId);
    if (forgotten === undefined) {
      return undefined;
    }
    await workOf(threadId);
    await args.outputs
      ?.removeConversation(forgotten.conversationId)
      .catch(() => undefined);
    return forgotten.conversationId;
  }

  async function endSpokenConversation(
    threadId: string,
  ): Promise<ConversationId | undefined> {
    const conversation = await server.conversationOf(threadId);
    if (conversation === undefined) {
      return undefined;
    }
    const { messages } = await conversation.context(PI_CONTEXT);
    return messages.length === 0 ? undefined : endConversation(threadId);
  }

  async function entryBefore(
    source: Conversation,
    entryId: EntryId,
  ): Promise<EntryId | undefined> {
    const {
      items: [entry, previous],
    } = await source.entries(
      { maxEntryId: entryId, order: "descending" },
      2,
      undefined,
      PI_CONTEXT,
    );
    if (entry?.id !== entryId) {
      throw new Error("The message has no entry in the harness history");
    }
    return previous?.id;
  }

  async function newestEntry(
    source: Conversation,
  ): Promise<EntryId | undefined> {
    const { items } = await source.entries(
      { order: "descending" },
      1,
      undefined,
      PI_CONTEXT,
    );
    return items[0]?.id;
  }

  async function forkEntry(
    source: Conversation,
    params: { sourceThreadId: string; providerCheckpointId?: string },
  ): Promise<EntryId | undefined> {
    if (params.providerCheckpointId === undefined) {
      const run = runs.get(params.sourceThreadId);
      return run !== undefined &&
        run.conversationId === source.id &&
        !run.translator.finished
        ? entryBefore(source, run.startEntryId as EntryId)
        : newestEntry(source);
    }
    const checkpoint = Number(params.providerCheckpointId) as EntryId;
    const { items } = await source.entries(
      { minEntryId: checkpoint, order: "ascending" },
      CHECKPOINT_LOOKAHEAD,
      undefined,
      PI_CONTEXT,
    );
    if (items[0]?.id !== checkpoint) {
      throw new Error("That point is not in the harness history");
    }
    const onlyCompacted =
      items.length < CHECKPOINT_LOOKAHEAD &&
      items.slice(1).every((entry) => entry.kind === COMPACTION_ENTRY_KIND);
    return onlyCompacted ? items.at(-1)?.id : checkpoint;
  }

  async function prepareCopy(
    harness: Harness,
    source: Conversation,
    through: EntryId | undefined,
    threadId: string,
  ): Promise<{ providerThreadId: string }> {
    const options: ConversationCreateOptions = {
      ownership: { kind: "ownerless" },
      init: async (tx, conversationId) => {
        (await tx.doc(ConversationThreadDoc, conversationId)).threadId =
          threadId;
      },
    };
    const prepared =
      through === undefined
        ? await harness.createConversation(options, PI_CONTEXT)
        : await source.fork(through, options, PI_CONTEXT);
    return { providerThreadId: providerThreadIdFor(prepared.id) };
  }

  async function abortUnfollowedWork(harness: Harness): Promise<void> {
    const inspection = await harness.inspect(PI_CONTEXT);
    const tasks = foregroundTasks(inspection.tasks);
    const working = new Set<ConversationId>([
      ...inspection.submissions
        .filter((submission) => submission.status !== "queued")
        .map((submission) => submission.conversationId),
      ...tasks
        .filter((task) => !isIdleCompaction(task))
        .map((task) => task.record.conversationId),
    ]);
    for (const conversationId of working) {
      const threadId = await server.threadOf(conversationId);
      if (threadId === undefined || workOf(threadId) !== undefined) {
        continue;
      }
      args.log(
        `thread ${threadId} had work in the agent's storage that bb no longer waits for; it is being stopped`,
      );
      args.stops?.request(conversationId);
      for (const task of tasks) {
        if (task.record.conversationId === conversationId) {
          args.stopLeftover?.(task.record.memos);
        }
      }
      for (const submission of inspection.submissions) {
        if (
          submission.conversationId === conversationId &&
          submission.status === "queued"
        ) {
          await harness.abortSubmission(
            submission.id,
            PI_CONTEXT,
            conversationId,
          );
        }
      }
      const conversation = await harness.conversation(
        conversationId,
        PI_CONTEXT,
      );
      void conversation?.abort(PI_CONTEXT).catch((error: unknown) => {
        args.log(
          `the leftover work of thread ${threadId} was not stopped`,
          error,
        );
      });
    }
  }

  async function steer(params: TurnStartParams): Promise<void> {
    const conversation = await server.conversationOf(params.threadId);
    if (conversation === undefined) {
      throw new Error(
        `The conversation of thread ${params.threadId} is not in this server's storage`,
      );
    }
    const message = await piInputFor(params, settingsFor(params.options).model);
    for (let attempt = 0; attempt < STEER_ATTEMPTS; attempt += 1) {
      try {
        await conversation.submit(
          {
            ...message.input,
            whenBusy: "steer",
            whenIdle: "reject",
            onAbort: "keep",
            entry: {
              kind: STEER_ENTRY_KIND,
              data: {
                requestId: params.clientRequestId,
                ...(isForAgentOnly(params.input) && { agentOnly: true }),
              },
            },
          },
          PI_CONTEXT,
        );
        if (message.warnings.length > 0) {
          host.emit(
            params.threadId,
            message.warnings.map((warning) => ({
              kind: "provider.warning" as const,
              ...warning,
              vouchedTurn: true,
            })),
          );
        }
        return;
      } catch (error) {
        if (!isNamed(error, "ConversationIdle")) {
          throw error;
        }
      }
      await workOf(params.threadId);
      try {
        await started.turnStart(params);
        return;
      } catch (error) {
        if (!isNamed(error, "ConversationBusy")) {
          throw error;
        }
      }
    }
    throw new Error(
      `The message for thread ${params.threadId} could be given neither to the running turn nor to a new one`,
    );
  }

  async function notice(
    threadId: string,
    key: string,
    text: string,
  ): Promise<void> {
    const conversation = await server.conversationOf(threadId);
    if (conversation === undefined) {
      throw new Error(
        `The conversation of thread ${threadId} is not in this server's storage`,
      );
    }
    const requestId = `${NOTICE_REQUEST_PREFIX}${key}`;
    const known = await conversation.commit(
      (tx) => tx.submissionByRequest(conversation.id, requestId),
      PI_CONTEXT,
    );
    if (known !== undefined) {
      return;
    }
    for (let attempt = 0; attempt < NOTICE_ATTEMPTS; attempt += 1) {
      const run = runs.get(threadId);
      if (run !== undefined && !run.translator.finished) {
        try {
          await conversation.submit(
            {
              type: "input",
              content: text,
              requestId,
              whenBusy: "steer",
              whenIdle: "reject",
              onAbort: "keep",
              entry: { kind: NOTICE_ENTRY_KIND, data: { requestId, text } },
            },
            PI_CONTEXT,
          );
          return;
        } catch (error) {
          if (!isNamed(error, "ConversationIdle")) {
            throw error;
          }
        }
      }
      await workOf(threadId);
      if (disposed) {
        throw new Error("The server is shutting down");
      }
      if (runs.has(threadId) || compactions.has(threadId)) {
        continue;
      }
      let submission: Submission;
      try {
        submission = await conversation.submit(
          {
            type: "input",
            content: text,
            requestId,
            whenBusy: "reject",
            ...(args.delivery && { entry: { kind: AGENT_ONLY_ENTRY_KIND } }),
          },
          PI_CONTEXT,
        );
      } catch (error) {
        if (!isNamed(error, "ConversationBusy")) {
          throw error;
        }
        await pauseFor(NOTICE_RETRY_MS);
        continue;
      }
      const record = await submission.status(PI_CONTEXT);
      if (record.type !== "input" || record.entry === undefined) {
        throw new Error(
          `The notice was not placed in the conversation (${record.status})`,
        );
      }
      if (runs.has(threadId)) {
        return;
      }
      const agent = await conversation.agent(PI_CONTEXT);
      args.stops?.clear(conversation.id);
      track(threadId, {
        conversationId: conversation.id,
        submissionId: record.id,
        translator: new RunTranslator({
          delivery: args.delivery,
          clientRequestId: null,
          contextWindow:
            agent.model === undefined ? null : windowOf(agent.model),
          presenterFor: presentersOf(conversation.id),
          startEntryId: record.entry,
          nested: args.nested?.of(conversation.id),
          providerInput: text,
        }),
        startEntryId: record.entry,
      });
      return;
    }
    throw new Error(
      `The notice for thread ${threadId} could be given neither to the running turn nor to a new one`,
    );
  }

  async function compactOnRequest(params: TurnStartParams): Promise<void> {
    const { threadId } = params;
    const run = runs.get(threadId);
    if (
      (run !== undefined && !run.translator.finished) ||
      compactions.has(threadId)
    ) {
      throw new Error(
        "The context can only be compacted while the thread is idle",
      );
    }
    await run?.done;
    const conversation = await server.conversationOf(threadId);
    if (conversation === undefined) {
      throw new Error(
        `The conversation of thread ${threadId} is not in this server's storage`,
      );
    }
    args.stops?.clear(conversation.id);
    const harness = await server.current();
    const taskId = await conversation.compact(
      REQUESTED_INSTRUCTIONS,
      PI_CONTEXT,
    );
    host.emit(threadId, [
      { kind: "input.accepted", clientRequestId: params.clientRequestId },
      { kind: "turn.open" },
      compactionOpened(),
    ]);
    const done = requestedEnd(harness, threadId, conversation, taskId)
      .catch((error: unknown): ThreadDelta[] => [
        compactionClosed("failed"),
        {
          kind: "turn.boundary",
          status: "failed",
          error: {
            message: `The compaction could not be followed to its end: ${messageOf(error)}`,
          },
        },
      ])
      .then((deltas) => {
        if (!disposed) {
          host.emit(threadId, deltas);
        }
      })
      .finally(() => {
        if (compactions.get(threadId) === done) {
          compactions.delete(threadId);
        }
      });
    compactions.set(threadId, done);
  }

  const started: PiBridge = {
    async threadStart(params) {
      const ended = await endSpokenConversation(params.threadId);
      const conversation = await server.ensureConversation(
        params.threadId,
        settingsFor(params.options).model,
      );
      if (ended !== undefined) {
        args.log(
          `thread ${params.threadId} started a new conversation ${conversation.id}: its conversation ${ended} was stopped and is no longer mapped`,
        );
      }
      return { providerThreadId: providerThreadIdFor(conversation.id) };
    },

    async prepareMessageEdit({ threadId, providerThreadId, clientRequestId }) {
      const harness = await server.current();
      const id = conversationIdOf(providerThreadId);
      const source =
        id === undefined
          ? undefined
          : await harness.conversation(id, PI_CONTEXT);
      const record = await source?.commit(
        (tx) => tx.submissionByRequest(source.id, clientRequestId),
        PI_CONTEXT,
      );
      if (!source || record?.type !== "input" || record.entry === undefined) {
        throw new Error("The original message is not in the harness history");
      }
      return prepareCopy(
        harness,
        source,
        await entryBefore(source, record.entry),
        threadId,
      );
    },

    async threadFork(params) {
      const harness = await server.current();
      const id = conversationIdOf(params.sourceProviderThreadId);
      const source =
        id === undefined
          ? undefined
          : await harness.conversation(id, PI_CONTEXT);
      if (source === undefined) {
        throw new Error(
          `The conversation of thread ${params.sourceThreadId} is not in this server's storage`,
        );
      }
      return prepareCopy(
        harness,
        source,
        await forkEntry(source, params),
        params.threadId,
      );
    },

    async threadResume({ threadId, providerThreadId }) {
      const conversation = await server.conversationOf(threadId);
      const id = conversationIdOf(providerThreadId);
      if (id === undefined || conversation?.id !== id) {
        const harness = await server.current();
        if (
          id === undefined ||
          (await harness.snapshot(ConversationThreadDoc, id, PI_CONTEXT))
            ?.threadId !== threadId
        ) {
          throw new Error(
            `The conversation of thread ${threadId} is not in this server's storage`,
          );
        }
        await endConversation(threadId);
        await server.activatePrepared(threadId, id);
      }
      return { providerThreadId };
    },

    async turnStart(params) {
      const conversation = await server.conversationOf(params.threadId);
      if (conversation === undefined) {
        throw new Error(
          `The conversation of thread ${params.threadId} is not in this server's storage`,
        );
      }
      const before = await conversation.agent(PI_CONTEXT);
      const settings = settingsFor(params.options, before.model);
      const { model } = settings;
      args.stops?.clear(conversation.id);
      args.nested?.clear(conversation.id);
      const change = await args.agentChange?.({
        conversation,
        model,
        pluginToolExtensions:
          args.pluginTools?.use(
            conversation.id,
            params.dynamicTools,
            params.dynamicToolNamespaces,
          ) ?? [],
        instructions: params.options.instructions ?? "",
      });
      const { environmentUpdate, ...agentPatch } = change ?? {};
      await conversation.configure(
        {
          ...settings,
          ...agentPatch,
        },
        PI_CONTEXT,
      );
      await args.pluginTools?.remember(await server.current(), conversation);
      const message = await piInputFor(params, model, environmentUpdate);
      const submission = await conversation.submit(
        {
          ...message.input,
          ...(args.delivery && isForAgentOnly(params.input)
            ? { entry: { kind: AGENT_ONLY_ENTRY_KIND } }
            : {}),
          whenBusy: "reject",
        },
        PI_CONTEXT,
      );
      const record = await submission.status(PI_CONTEXT);
      if (record.type !== "input" || record.entry === undefined) {
        throw new Error(
          `The message was not placed in the conversation (${record.status})`,
        );
      }
      track(params.threadId, {
        conversationId: conversation.id,
        submissionId: record.id,
        translator: new RunTranslator({
          delivery: args.delivery,
          clientRequestId: params.clientRequestId,
          contextWindow: windowOf(model),
          presenterFor: presentersOf(conversation.id),
          startEntryId: record.entry,
          nested: args.nested?.of(conversation.id),
          warnings: message.warnings,
        }),
        startEntryId: record.entry,
      });
      publishOptions(params.threadId, model);
    },

    async recoverThreads(params) {
      const harness = await server.current();
      const inFlight: string[] = [];
      for (const candidate of params.threads) {
        try {
          if (
            await recover(
              harness,
              candidate.threadId,
              candidate.clientRequestId,
            )
          ) {
            inFlight.push(candidate.threadId);
          }
        } catch (error) {
          args.log(
            `thread ${candidate.threadId} could not be recovered`,
            error,
          );
        }
      }
      await abortUnfollowedWork(harness);
      await args.jobs?.sweep(harness).catch((error: unknown) => {
        args.log("the records of ended scripts were not cleared", error);
      });
      harness.resume();
      void args.idle?.start().catch((error: unknown) => {
        args.log("the threads to compact at rest were not read", error);
      });
      return { inFlight };
    },

    async threadStop(params) {
      const conversation = await server.conversationOf(params.threadId);
      if (conversation === undefined) {
        return {};
      }
      await requestThreadStop(conversation.id);
      await conversation.abort(PI_CONTEXT);
      await workOf(params.threadId);
      return {};
    },

    async dispose() {
      disposed = true;
      args.idle?.dispose();
      runs.clear();
      compactions.clear();
      await server.close();
    },

    notice,

    async showJob(threadId, view, opening) {
      if ((await server.conversationOf(threadId)) === undefined) {
        throw new Error(
          `The conversation of thread ${threadId} is not in this server's storage`,
        );
      }
      if (!disposed) {
        host.emit(threadId, jobViewDeltas(view, opening));
      }
    },

    async backgroundScriptStop(params) {
      const conversation = await server.conversationOf(params.threadId);
      if (conversation === undefined || args.jobs === undefined) {
        return { stopped: false };
      }
      const before = (await args.jobs.list(conversation.id)).find(
        (job) => job.id === params.jobId,
      );
      if (before?.status !== "running") {
        return { stopped: false };
      }
      await args.jobs.stop(conversation.id, params.jobId);
      await args.jobs.show(conversation.id);
      return { stopped: true };
    },

    async threadDeleted(threadId) {
      const ended = await endConversation(threadId);
      if (ended === undefined) {
        return;
      }
      args.log(
        `thread ${threadId} was deleted: its work was stopped and its conversation ${ended} is no longer mapped; pi-durable cannot delete a conversation, so its rows stay in ${server.storagePath}`,
      );
    },

    async reconcileAfterLateReopen() {
      const harness = await server.current();
      await abortUnfollowedWork(harness);
    },

    disposed() {
      return disposed;
    },

    working(threadId) {
      return workOf(threadId) !== undefined;
    },

    async compactedAtRest(threadId, entryId) {
      const run = runs.get(threadId);
      if (run !== undefined && entryId > run.startEntryId) {
        await run.done;
      }
      if (disposed || entryId <= (shownCompactions.get(threadId) ?? -1)) {
        return;
      }
      shownCompactions.set(threadId, entryId);
      const conversation = await server.conversationOf(threadId);
      const size =
        conversation === undefined || runs.has(threadId)
          ? []
          : await contextAfterCompaction(conversation, "currentOrLast");
      if (!disposed) {
        host.emit(threadId, [{ kind: "context.compacted" }, ...size]);
      }
    },
  };

  return {
    ...started,
    turnStart: (params) => {
      if (isStandaloneBuiltinCompactCommand(params.input)) {
        return compactOnRequest(params);
      }
      return runs.has(params.threadId)
        ? steer(params)
        : started.turnStart(params);
    },
    turnSteer: (params) =>
      isStandaloneBuiltinCompactCommand(params.input)
        ? compactOnRequest(params)
        : steer(params),
  };
}

export function reportProblem(
  log: (message: string, detail?: unknown) => void,
): (report: Report, threadId: string | undefined) => void {
  return (report, threadId) => {
    log(
      `pi-durable reported ${report.kind}${threadId === undefined ? "" : ` for thread ${threadId}`}`,
      report.error,
    );
  };
}
