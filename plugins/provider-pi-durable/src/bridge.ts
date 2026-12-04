import type {
  ConversationView,
  ModelRef,
  Report,
  SettledSubmissionRecord,
  Submission,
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
import {
  PI_CONTEXT,
  type ThreadHarness,
  type ThreadHarnesses,
} from "./harness.js";
import type { PermissionMode } from "./machines.js";
import {
  DEFAULT_TOOL_PRESENTER,
  RunTranslator,
  type RunOutcome,
  type RunView,
  type ToolPresenter,
} from "./translate.js";

const WHOLE_WINDOW = 1_000_000_000;

type TurnStartParams = Parameters<
  experimental_PluginServerBridge["turnStart"]
>[0];

interface Run {
  submission: Submission;
  translator: RunTranslator;
  done: Promise<void>;
  startEntryId: number;
}

export interface PiBridge extends experimental_PluginServerBridge {
  syncNow(threadId: string): Promise<void>;
  opened(threadId: string): ThreadHarness | undefined;
  disposed(): boolean;
}

export interface PiBridgeArgs {
  harnesses: ThreadHarnesses;
  host: experimental_PluginServerBridgeHost;
  log: (message: string, detail?: unknown) => void;
  permissionModes: Map<string, PermissionMode>;
  presenters: ReadonlyMap<string, ToolPresenter>;
}

export function providerThreadIdFor(threadId: string): string {
  return `pi-durable:${threadId}`;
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
    | { models?: RunView["usageByModel"] }
    | undefined;
  return {
    entries: view.entries as unknown as RunView["entries"],
    live,
    usageByModel: usage?.models ?? {},
  };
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
    from: startEntryId as Parameters<
      ThreadHarness["conversation"]["watch"]
    >[1] extends { from?: infer From } | undefined
      ? From
      : never,
    min: WHOLE_WINDOW,
    max: WHOLE_WINDOW,
  };
}

export function createPiBridge(args: PiBridgeArgs): PiBridge {
  const { harnesses, host } = args;
  const runs = new Map<string, Run>();
  let disposed = false;

  function presenterFor(toolName: string): ToolPresenter {
    return args.presenters.get(toolName) ?? DEFAULT_TOOL_PRESENTER;
  }

  async function follow(
    threadId: string,
    thread: ThreadHarness,
    run: Omit<Run, "done">,
  ): Promise<void> {
    const window = windowFrom(run.startEntryId);
    const watch = await thread.conversation.watch(PI_CONTEXT, window);
    const emit = (view: ConversationView): void => {
      if (disposed) {
        return;
      }
      const deltas = run.translator.sync(toRunView(view));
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
    let settled: SettledSubmissionRecord;
    try {
      settled = await run.submission.wait(PI_CONTEXT);
    } finally {
      await watch.stop().catch(() => undefined);
    }
    if (disposed) {
      return;
    }
    const last = await thread.conversation.watch(PI_CONTEXT, window);
    const view = toRunView(last.value);
    await last.stop().catch(() => undefined);
    host.emit(threadId, run.translator.finish(view, outcomeOf(settled, view)));
  }

  function track(
    threadId: string,
    thread: ThreadHarness,
    run: Omit<Run, "done">,
  ): Run {
    const done = follow(threadId, thread, run)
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
    const tracked: Run = { ...run, done };
    runs.set(threadId, tracked);
    return tracked;
  }

  async function recover(
    threadId: string,
    clientRequestId: string | null,
  ): Promise<boolean> {
    if (!harnesses.exists(threadId)) {
      return false;
    }
    const thread = await harnesses.open(threadId, null);
    const { conversation, harness } = thread;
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
    const submission = await harness.submission(record.id, PI_CONTEXT);
    if (submission === undefined) {
      return false;
    }
    const agent = await conversation.agent(PI_CONTEXT);
    track(threadId, thread, {
      submission,
      translator: new RunTranslator({
        clientRequestId: record.requestId ?? clientRequestId,
        contextWindow:
          agent.model === undefined ? null : contextWindowFor(agent.model),
        presenterFor,
        startEntryId: record.entry,
      }),
      startEntryId: record.entry,
    });
    harness.resume();
    return true;
  }

  return {
    async threadStart(params) {
      await harnesses.open(params.threadId, modelRefFor(params.options.model));
      return { providerThreadId: providerThreadIdFor(params.threadId) };
    },

    async threadResume(params) {
      if (!harnesses.exists(params.threadId)) {
        throw new Error(
          `The conversation of thread ${params.threadId} is not in this server's storage`,
        );
      }
      await harnesses.open(params.threadId, null);
      return { providerThreadId: providerThreadIdFor(params.threadId) };
    },

    async turnStart(params) {
      args.permissionModes.set(params.threadId, params.options.permissionMode);
      const thread = await harnesses.open(params.threadId, null);
      const model = modelRefFor(params.options.model);
      await thread.conversation.configure({ model }, PI_CONTEXT);
      const submission = await thread.conversation.submit(
        {
          type: "input",
          content: promptText(params.input),
          requestId: params.clientRequestId,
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
      track(params.threadId, thread, {
        submission,
        translator: new RunTranslator({
          clientRequestId: params.clientRequestId,
          contextWindow: contextWindowFor(model),
          presenterFor,
          startEntryId: record.entry,
        }),
        startEntryId: record.entry,
      });
    },

    async recoverThreads(params) {
      const inFlight: string[] = [];
      for (const candidate of params.threads) {
        try {
          if (await recover(candidate.threadId, candidate.clientRequestId)) {
            inFlight.push(candidate.threadId);
          }
        } catch (error) {
          args.log(
            `thread ${candidate.threadId} could not be recovered`,
            error,
          );
        }
      }
      return { inFlight };
    },

    async threadStop(params) {
      const thread = harnesses.opened(params.threadId);
      if (thread === undefined) {
        return {};
      }
      await thread.conversation.abort(PI_CONTEXT);
      await runs.get(params.threadId)?.done;
      return {};
    },

    async dispose() {
      disposed = true;
      runs.clear();
      await harnesses.closeAll();
    },

    async syncNow(threadId) {
      const run = runs.get(threadId);
      const thread = harnesses.opened(threadId);
      if (disposed || run === undefined || thread === undefined) {
        return;
      }
      const watch = await thread.conversation.watch(
        PI_CONTEXT,
        windowFrom(run.startEntryId),
      );
      const deltas = run.translator.sync(toRunView(watch.value));
      await watch.stop().catch(() => undefined);
      if (deltas.length > 0 && !disposed) {
        host.emit(threadId, deltas);
      }
    },

    opened(threadId) {
      return harnesses.opened(threadId);
    },

    disposed() {
      return disposed;
    },
  };
}

export function reportProblem(
  log: (message: string, detail?: unknown) => void,
): (threadId: string, report: Report) => void {
  return (threadId, report) => {
    log(
      `pi-durable reported ${report.kind} for thread ${threadId}`,
      report.error,
    );
  };
}
