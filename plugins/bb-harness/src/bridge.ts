import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  AgentChange,
  Conversation,
  ConversationId,
  ConversationView,
  Extension,
  Harness,
  ModelRef,
  Report,
  SettledSubmissionRecord,
  Submission,
  SubmissionId,
} from "@earendil-works/pi-durable";
import type {
  experimental_PluginServerBridge,
  experimental_PluginServerBridgeHost,
} from "@get-bb/plugin-sdk";
import {
  ECHO_CONTEXT_WINDOW,
  ECHO_MODEL_ID,
  ECHO_PROVIDER,
} from "./echo-model.js";
import type { MessageOf } from "./attachments.js";
import { PI_CONTEXT, type ServerHarness } from "./harness.js";
import type { StopLedger } from "./machine-tools.js";
import type { NestedCalls } from "./nested-calls.js";
import type { PluginTools } from "./plugin-tools.js";
import {
  DEFAULT_TOOL_PRESENTER,
  RunTranslator,
  STEER_ENTRY_KIND,
  steerRequestIdOf,
  type RunOutcome,
  type RunView,
  type ToolPresenter,
} from "./translate.js";

const WHOLE_WINDOW = 1_000_000_000;
const STEER_ATTEMPTS = 3;

type TurnStartParams = Parameters<
  experimental_PluginServerBridge["turnStart"]
>[0];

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

export interface PiBridge extends experimental_PluginServerBridge {
  threadDeleted(threadId: string): Promise<void>;
  reconcileAfterLateReopen(): Promise<void>;
  disposed(): boolean;
}

export interface PiBridgeArgs {
  harness: ServerHarness;
  host: experimental_PluginServerBridgeHost;
  log: (message: string, detail?: unknown) => void;
  presenters: ReadonlyMap<string, ToolPresenter>;
  stops?: StopLedger;
  stopLeftover?(memos: Readonly<Record<string, unknown>> | undefined): void;
  agent?: AgentChoices;
  nested?: NestedCalls;
  pluginTools?: PluginTools;
  agentChange?(turn: TurnAgentInput): Promise<AgentChange>;
  messageFor?(params: TurnStartParams, model: ModelRef): Promise<MessageOf>;
}

export interface TurnAgentInput {
  pluginToolExtensions: readonly Extension[];
  instructions: string;
}

export interface AgentChoices {
  settingsFor(options: TurnStartParams["options"]): {
    model: ModelRef;
    thinkingLevel?: ModelThinkingLevel;
    instructions?: string;
  };
  contextWindowOf(model: ModelRef): number | null;
}

export function providerThreadIdFor(conversationId: ConversationId): string {
  return `pi-conversation:${conversationId}`;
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

function promptText(input: TurnStartParams["input"]): string {
  return input.map((item) => (item.type === "text" ? item.text : "")).join("");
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
    return { status: "completed" };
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
  const settingsFor =
    args.agent?.settingsFor ??
    ((options: TurnStartParams["options"]) => ({
      model: modelRefFor(options.model),
    }));
  const windowOf = args.agent?.contextWindowOf ?? contextWindowFor;
  let disposed = false;

  async function piInputFor(params: TurnStartParams, model: ModelRef) {
    const message = await args.messageFor?.(params, model);
    return {
      input: {
        type: "input" as const,
        content: message?.content ?? promptText(params.input),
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
      .map((entry) => steerRequestIdOf(entry))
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
      host.emit(
        threadId,
        run.translator.finish(ended.view, outcomeOf(ended.settled, ended.view)),
      );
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
    const agent = await conversation.agent(PI_CONTEXT);
    await args.nested?.preload(harness, conversation.id);
    track(threadId, {
      conversationId: conversation.id,
      submissionId: record.id,
      translator: new RunTranslator({
        clientRequestId: record.requestId ?? clientRequestId,
        contextWindow: agent.model === undefined ? null : windowOf(agent.model),
        presenterFor: presentersOf(conversation.id),
        startEntryId: record.entry,
        nested: args.nested?.of(conversation.id),
      }),
      startEntryId: record.entry,
    });
    return true;
  }

  async function abortUnfollowedWork(harness: Harness): Promise<void> {
    const inspection = await harness.inspect(PI_CONTEXT);
    const working = new Set<ConversationId>([
      ...inspection.submissions
        .filter((submission) => submission.status !== "queued")
        .map((submission) => submission.conversationId),
      ...inspection.tasks.map((task) => task.record.conversationId),
    ]);
    for (const conversationId of working) {
      const threadId = await server.threadOf(conversationId);
      if (threadId === undefined || runs.has(threadId)) {
        continue;
      }
      args.log(
        `thread ${threadId} had work in the agent's storage that bb no longer waits for; it is being stopped`,
      );
      args.stops?.request(conversationId);
      for (const task of inspection.tasks) {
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
              data: { requestId: params.clientRequestId },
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
      await runs.get(params.threadId)?.done;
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

  const started: PiBridge = {
    async threadStart(params) {
      const conversation = await server.ensureConversation(
        params.threadId,
        settingsFor(params.options).model,
      );
      return { providerThreadId: providerThreadIdFor(conversation.id) };
    },

    async threadResume(params) {
      const conversation = await server.conversationOf(params.threadId);
      if (conversation === undefined) {
        throw new Error(
          `The conversation of thread ${params.threadId} is not in this server's storage`,
        );
      }
      return { providerThreadId: providerThreadIdFor(conversation.id) };
    },

    async turnStart(params) {
      const conversation = await server.conversationOf(params.threadId);
      if (conversation === undefined) {
        throw new Error(
          `The conversation of thread ${params.threadId} is not in this server's storage`,
        );
      }
      const settings = settingsFor(params.options);
      const { model } = settings;
      args.stops?.clear(conversation.id);
      args.nested?.clear(conversation.id);
      await conversation.configure(
        {
          ...settings,
          ...(await args.agentChange?.({
            pluginToolExtensions:
              args.pluginTools?.use(conversation.id, params.dynamicTools) ?? [],
            instructions: params.options.instructions ?? "",
          })),
        },
        PI_CONTEXT,
      );
      await args.pluginTools?.remember(await server.current(), conversation);
      const message = await piInputFor(params, model);
      const submission = await conversation.submit(
        {
          ...message.input,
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
          clientRequestId: params.clientRequestId,
          contextWindow: windowOf(model),
          presenterFor: presentersOf(conversation.id),
          startEntryId: record.entry,
          nested: args.nested?.of(conversation.id),
          warnings: message.warnings,
        }),
        startEntryId: record.entry,
      });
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
      harness.resume();
      return { inFlight };
    },

    async threadStop(params) {
      const conversation = await server.conversationOf(params.threadId);
      if (conversation === undefined) {
        return {};
      }
      args.stops?.request(conversation.id);
      await conversation.abort(PI_CONTEXT);
      await runs.get(params.threadId)?.done;
      return {};
    },

    async dispose() {
      disposed = true;
      runs.clear();
      await server.close();
    },

    async threadDeleted(threadId) {
      const conversation = await server.conversationOf(threadId);
      if (conversation !== undefined) {
        args.stops?.request(conversation.id);
      }
      const forgotten = await server.forget(threadId);
      if (forgotten === undefined) {
        return;
      }
      await runs.get(threadId)?.done;
      args.log(
        `thread ${threadId} was deleted: its work was stopped and its conversation ${forgotten.conversationId} is no longer mapped; pi-durable cannot delete a conversation, so its rows stay in ${server.storagePath}`,
      );
    },

    async reconcileAfterLateReopen() {
      const harness = await server.current();
      await abortUnfollowedWork(harness);
    },

    disposed() {
      return disposed;
    },
  };

  return {
    ...started,
    turnStart: (params) =>
      runs.has(params.threadId) ? steer(params) : started.turnStart(params),
    turnSteer: steer,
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
