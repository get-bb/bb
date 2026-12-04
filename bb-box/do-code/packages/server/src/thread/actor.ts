import {
  type AuditRecord,
  type Caller,
  fail,
  type Op,
  type PluginDefinition,
  SYSTEM_CALLER,
  type ThreadApi,
  type ThreadFlight,
  OpError,
  threadHost,
  threads,
  timeline,
  Type,
  type StoreApi,
} from "@do-code/plugin";
import {
  type ChatState,
  DEFAULT_INTERACTION_MODE,
  DEFAULT_THINKING,
  diffChat,
  type InteractionMode,
  type Plan,
  PLAN_TOOL,
  planModeAllows,
  planModeRefusal,
  isThinkingLevel,
  formatFileSize,
  type MessageFile,
  messageFileKey,
  messageFilePrefix,
  messageFilesNote,
  messageFilesOf,
  type MessageImage,
  type MessageIntent,
  MAX_MESSAGE_FILE_BYTES,
  MESSAGE_FILE_ID,
  MAX_MESSAGE_IMAGE_CHARS,
  MESSAGE_IMAGE_TYPES,
  type ModelOption,
  type PendingRequest,
  type Resource,
  type ThreadEvent,
  threadFacts,
  type ThreadFacts,
  type ThreadInfo,
  type ThreadPanel,
  type ThreadState,
  type ThreadStatus,
  type WhereHint,
  whereHintNote,
  whereHintOf,
} from "@do-code/protocol";
import type { Actor, ActorHost, ActorNamespace, BlobStore } from "@do-code/runtime";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  AgentDoc,
  type Conversation,
  createRegistry,
  type Cursor,
  defineExtension,
  defineTool,
  type Extension,
  GenerationTask,
  Harness,
  hook,
  InboxDoc,
  LiveDoc,
  type LiveState,
  type Report,
  type Submission,
  type SubmissionId,
  type TaskId,
  type ToolRegistration,
  ToolTask,
} from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { readCaller, sentMeta } from "../caller.ts";
import { DocStore, remoteDoc, serveDocs } from "../docs.ts";
import { parseModel, threadModels } from "../models.ts";
import { maskedRecord } from "../audit.ts";
import { createRealm, type RealmHost, realmLog, type Wake } from "../realm.ts";
import { callActor, pluginCaller, serveOp, tell } from "../rpc.ts";
import { DEFAULT_THREAD_TITLE, isSetUp, ThreadDoc, type ThreadRecord } from "./docs.ts";
import { personStore, SERVER_STORE } from "../store/ids.ts";
import { generateTitle, type TitleSource } from "./title.ts";
import {
  MESSAGE_ENTRY,
  type MessageEntryData,
  activeEntries,
  chatProjector,
  projectChat,
  projectPast,
  type RowRenderer,
  STALL_ENTRY,
  type StallEntryData,
  STOP_ENTRY,
  type StopEntryData,
} from "./project.ts";
import { type QueuedMessage, queuedInputs, type Steer, ThreadQueue } from "./queue.ts";
import { SharedWatch } from "./shared-watch.ts";
import { eventStream } from "./stream.ts";
import { type PublishThreadItem, PublisherStopped, ThreadPublisher } from "./publish.ts";
import { checkpointStoredDocuments } from "../document-checkpoints.ts";
import { transcriptEntry } from "./transcript.ts";
import { formatTime, isValidTimezone } from "./time.ts";
import { flightOf, StallRecord, verdict } from "./watchdog.ts";
import { envWithin, PREPARE_WAITS, type PrepareWaits, withDeadlines } from "./deadlines.ts";
import { calledIn, deferredTools, keepLoaded, withLoaded } from "./deferred.ts";
import { afterTick } from "../overdue-wake.ts";
import { uploadHere } from "../uploads.ts";
import { HARNESS_CACHE } from "../harness-cache.ts";
import type { Drain } from "../drain.ts";
import {
  CUT_OFF_TEXT,
  REQUEST_TRIES,
  RequestStarts,
  type SentMessage,
  shapeRequest,
  shouldStart,
} from "./limits.ts";
import {
  CACHE_RETENTION,
  IDLE_TOKENS,
  IdleCompaction,
  type IdleCompactionRecord,
  isIdleCompaction,
} from "./idle-compaction.ts";

const context = BACKGROUND_CONTEXT;

/**
 * While work is live the actor wakes itself this often. The wake-up keeps the actor from being
 * unloaded mid-run, and if it was unloaded or crashed anyway, the next one reopens the store and
 * resumes the run from its last checkpoint.
 */
const KEEPALIVE_MS = 20_000;
/**
 * How often a page sees a reply that is being written, and the output of a call that is running,
 * grow. They are shown from memory and not stored as they grow (`progress` in the harness's
 * settings), so this is no longer what a second of a reply costs in rows written.
 */
const PROGRESS_INTERVAL_MS = 1_000;
/**
 * How long a stop waits for the run to end. A call that was told to stop and ends in its own
 * time (a command being killed on a machine) is done well inside it.
 */
const STOP_WAIT_MS = 10_000;
/**
 * How long a thread has live work and nothing running before its actor is replaced to take the
 * work up again, and how long after that before the run is ended in words.
 */
const STALLED_MS = 90_000;

/** How many times a wake-up is decided again for having been asked for meanwhile. */
const REARM_ROUNDS = 3;
/** The longest a thread whose store could not be read waits before it looks again. */
const REARM_FAILED_MAX_MS = 5 * 60_000;

/** How long a thread that was due to settle by itself, and was not at rest, waits to look again. */
const SETTLE_RETRY_MS = 10 * 60_000;

/** The doors a person comes through themselves, as opposed to the agent's and the host's. */
const isPersonDoor = (door: Caller["door"]) => door === "app" || door === "cli" || door === "http";
const MAX_TITLE_CHARS = 80;
const HISTORY_PAGE = 50;
/** How many entries past its limit a page of history reads back for the turn it ends in. */
const HISTORY_TURN_REACH = 1_000;

/** A message someone sent, or the start of a context: what a turn of the transcript begins at. */
const beginsTurn = (
  entry: { kind: string; head?: unknown; model?: readonly { role?: string }[] } | undefined,
) =>
  entry === undefined ||
  entry.head !== undefined ||
  ((entry.kind === "pi.user" || entry.kind === MESSAGE_ENTRY) && entry.model?.[0]?.role === "user");
/** How often, while a run is going, the directory is told what a list shows of the thread. */
const FACTS_MS = 3_000;

/** A message on its way into the harness, from `threads.send` or out of the queue. */
type Delivery = {
  /** The id its sender gave it, or the one it had in the queue. */
  clientId: string | undefined;
  text: string;
  images: readonly MessageImage[];
  /** The files sent with it that are not pictures: among the thread's blobs by now. */
  files?: readonly MessageFile[];
  userId: string | null;
  timezone: string | null;
  requestId: string;
  intent: MessageIntent;
  queuedAt?: number;
  /** The proposed plan this message asks to have carried out. */
  plan?: { title?: string; markdown: string };
  /** Where its sender would have the thread work: told to the model with it, and no more. */
  where?: WhereHint;
};

type SendResult = { submissionId: string; messageId?: string; queued?: boolean };

/** What the thread's actor asks the deployment for: the directory it is listed in. */
export type ThreadDirectory = {
  /**
   * Write what a list shows of the thread, and tell the open pages. Called whenever
   * one of these changes, so that a list never has to wake a thread to ask.
   */
  update(
    threadId: string,
    change: {
      title?: string;
      status?: ThreadStatus;
      model?: string;
      thinking?: string;
      interactionMode?: string;
      updatedAt?: number;
      /** What a list shows of the thread beyond its status. */
      facts?: ThreadFacts;
      /**
       * The facts as the thread last told them, beside new ones: what changed between the two
       * is what a person is notified of. Absent for a thread that has told none before.
       */
      factsWere?: ThreadFacts;
      /** Someone who has seen the thread as of this change: whoever just wrote in it. */
      readBy?: string;
    },
  ): Promise<void>;
  /** A person by id: their name, for what the model is told about who is speaking. */
  person(
    userId: string,
  ): Promise<
    | { id: string; name: string; email?: string; member?: boolean; role?: "owner" | "member" }
    | undefined
  >;
  /** Whether someone is a member here: the platform said so and has not removed them. */
  member(userId: string): Promise<boolean>;
  /** Whether there is such a thread, for a call from one thread to another. */
  exists(threadId: string): Promise<boolean>;
  /**
   * Why a call from a thread's agent may not reach another thread, or null when it may: what
   * the person it answers cannot read (`agentRefusal`).
   */
  agentRefusal(
    caller: Caller,
    threadId: string,
  ): Promise<{ code: "not_found" | "forbidden"; message: string } | null>;
  /**
   * Whether a person has a stream of this thread open, said when that changes: it is how the
   * gateway knows which threads to tell when someone may no longer read.
   */
  streaming(threadId: string, userId: string, open: boolean): Promise<void>;
};

/** Runs operations that belong to the gateway, for an actor that needs one. */
export type AppCalls = {
  call(caller: Caller, op: Op, input: unknown, signal?: AbortSignal): Promise<unknown>;
};

export type ThreadActorOptions = {
  readonly models: Models;
  /** How the deployment's own model key is read, where it has one. */
  readonly modelsAuth?: import("@earendil-works/pi-ai").AuthContext;
  /** `provider/modelId` for a thread started without one. */
  readonly defaultModel: string;
  readonly modelOptions: readonly ModelOption[];
  /** The plugins compiled into the deployment. */
  readonly plugins: readonly PluginDefinition[];
  readonly directory: ThreadDirectory;
  /** The stores: the server's, and each person's own (`store/ids.ts`). */
  readonly stores: ActorNamespace;
  /** The threads' own namespace, for a thread that calls another. A function: it holds this actor. */
  readonly threads: () => ActorNamespace;
  readonly app: () => AppCalls;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Where people's uploads wait for the message they are sent with (`Platform.uploads`). */
  readonly uploads?: BlobStore;
  /** Receives failures that did not fail a request. */
  readonly onReport?: (error: unknown) => void;
  /** How often the actor wakes itself while work is live. */
  readonly keepAliveMs?: number;
  /** How long a stop waits for the run to end before the actor is replaced to end it. */
  readonly stopWaitMs?: number;
  /** How many times one request to the model is started without an answer before the run ends. */
  readonly requestTries?: number;
  /** How long a request to the model may go with nothing coming of it (`MODEL_IDLE_MS`). */
  readonly modelIdleMs?: number;
  /** How long a plugin's part in a run between requests is waited for (`PREPARE_WAITS`). */
  readonly prepareWaits?: PrepareWaits;
  /** The server's drain, which holds new requests and calls once it is stopping (`drain.ts`). */
  readonly drain?: Drain;
  /**
   * How large a thread's last request must have been, in tokens, for it to be compacted once it
   * has been at rest a while (`idle-compaction.ts`): `DOCODE_IDLE_COMPACT_TOKENS`. 0: never.
   * Absent: `IDLE_TOKENS`.
   */
  readonly idleCompactTokens?: number;
  /** How long after its last answer a thread at rest is looked at. Ten minutes if left out. */
  readonly idleCompactMs?: number;
  /**
   * Where the thread's events go for the people following it (bb box's `thread` topic, keyed
   * by the thread's id). Left out, they go nowhere and `threads.state` says no position.
   */
  readonly publish?: (threadId: string, item: Parameters<PublishThreadItem>[0]) => Promise<unknown>;
  /**
   * Whether the thread's topic must say nothing for now, because who may read it is changing
   * (`gateway/holds.ts`): undefined when it may speak, else what to wait for before asking again.
   */
  readonly held?: (threadId: string) => Promise<void> | undefined;
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (value: unknown, status = 200) => Response.json(value, { status });

/** A plan as the model is shown it, with the message that asks for it to be carried out. */
const planNote = (plan: { title?: string; markdown: string }) =>
  `[The plan to carry out${plan.title === undefined ? "" : `: ${plan.title}`}]\n${plan.markdown}`;

/** Facts as they were kept with the thread, where they can still be read. */
function factsOf(stored: string | null | undefined): ThreadFacts | undefined {
  if (stored === null || stored === undefined) return undefined;
  try {
    return JSON.parse(stored) as ThreadFacts;
  } catch {
    return undefined;
  }
}

function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > MAX_TITLE_CHARS ? `${line.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : line;
}

/** Tells a follower of the thread: `emit` for each event, `close` if it ends by itself. Resolves with what stops it. */
type Follow = (emit: (value: unknown) => Promise<void>, close: () => void) => Promise<() => void>;

type Opened = {
  harness: Harness;
  /** The thread's kernel and its plugins. */
  realm: RealmHost;
  docs: DocStore;
};

/** An answer that took this long is said in the log. */
const SLOW_ANSWER_MS = 250;
/** The most of an attached file read from its store for one request: the front asks a piece at a time. */
const ATTACHMENT_PIECE_BYTES = 1024 * 1024;

/** A window of a conversation's view that never lets an entry go. */
const WHOLE_WINDOW = 1_000_000_000;

/**
 * A watch of the conversation whose window holds its active transcript: from where the newest
 * head marker starts it (or the transcript's start) on, never dropping an entry, as pi-durable's
 * views did before they were windows. `activeEntries` takes the active transcript out of it, also
 * after a later compaction or fresh start.
 */
async function watchActive(conversation: Conversation) {
  // The head marker alone, one row: the whole context read to learn it would load the active
  // transcript once more, beside the window that is about to load it.
  const from = (await conversation.commit((tx) => tx.latestHeadMarker(conversation.id), context))
    ?.head;
  return conversation.watch(context, {
    ...(from === undefined ? {} : { from }),
    min: WHOLE_WINDOW,
    max: WHOLE_WINDOW,
  });
}

/** What a watch of the active transcript holds. */
type ActiveView = Awaited<ReturnType<typeof watchActive>>["value"];

/**
 * One thread: one piece of work, with the pi-durable harness that runs it. The thread is the
 * agent; there is nothing called an agent that owns threads or outlives them. The actor trusts
 * its caller: the gateway in front of it authenticates and decides who may reach which thread.
 */
export class ThreadActor implements Actor {
  readonly #host: ActorHost;
  readonly #options: ThreadActorOptions;
  #opened: Promise<Opened> | undefined;
  /** The models this thread runs on, once its session is open. */
  #models: ReturnType<typeof threadModels> | undefined;
  /** When the earliest task asleep wakes, as `#wakeTime` last saw it (`harness.wake().at`). */
  #sleepEnds: number | undefined;
  /** What the facts timer tells the facts of, while a run is waited for. */
  #factsOf: { harness: Harness; realm: RealmHost } | undefined;
  /** When the actor next wakes itself to keep live work going, while that is still to come. */
  #wake: number | undefined;
  /**
   * Set while the alarm that just did what was due decides the next wake-up: a time that is
   * still due then is woken for a while later, not at once (`overdue-wake.ts`).
   */
  #ticked = false;
  /**
   * What the alarm just looked at that still named a time already passed right after it was
   * looked at: a plugin's wake-up after its tick, or the settling after the thread tried to
   * settle. It did not deal with what it was woken for. Only these are put off a while, and not
   * a time that came due later in the alarm: a pull request tracked meanwhile, a look or a
   * settling whose time went by while the rest of the alarm ran.
   */
  #overdue = new Set<Wake | "settle">();
  /** How many times the wake-up was asked to be set, and the one setting it now. */
  #armAsked = 0;
  #arming: Promise<void> | undefined;
  /** The actor failed to open, or its store failed: a wake-up is left until it has been read. */
  #failed = false;
  #armFailures = 0;
  /**
   * When the thread would settle by itself, as the directory last said: null for never as things
   * stand, undefined for not asked since something it hangs on changed.
   */
  #settleAt: number | null | undefined;
  /** The window over the active transcript that the thread's followers share, per harness. */
  #shared: { harness: Harness; watch: SharedWatch<ActiveView> } | undefined;
  /** Open event streams, each told when the thread's status changes. */
  readonly #statusListeners = new Set<(status: ThreadStatus) => void>();
  readonly #people = new Map<string, { id: string; name: string }>();
  /** The messages that wait to start runs of their own. */
  readonly #queue: ThreadQueue;
  #takingBack: Promise<void> = Promise.resolve();
  /** The requests of steers this actor is handing to the harness now. */
  readonly #steering = new Set<string>();
  /** Open event streams, each told when the queue changes. */
  readonly #queueListeners = new Set<() => void>();
  /** Whether the queue's next message is being started, so that it is started once. */
  #draining = false;
  /** The facts the directory was last told by this actor, as JSON, so that it is told only of changes. */
  #factsTold: string | undefined;
  /** How many runs are being waited for, and the timer that tells the facts while any is. */
  #live = 0;
  /** How many times the end of a run is being followed up right now, which is not to be cut off. */
  #resting = 0;
  #factsTimer: ReturnType<typeof setInterval> | undefined;
  /** The facts being told now, which the next telling waits for. Never rejects. */
  #factsTelling: Promise<void> = Promise.resolve();
  /** Stops the watch on what the thread tracks that tells the directory its facts. */
  #unwatchTracked: (() => void) | undefined;
  /** What was noted of live work with nothing running, in the thread's own store. */
  readonly #stall: StallRecord;
  /** How many times the request being made has been started, in the thread's own store. */
  readonly #starts: RequestStarts;
  /**
   * When each tool call's task began running, by task id, as its record says. A task starts once,
   * so it is read once; only the current round's are kept.
   */
  readonly #toolStarts = new Map<string, number>();
  /** Whether this actor has looked at its work on waking before: its first look judges nothing. */
  #watched = false;
  /** The title being written by a model, and what stops it: one at a time, the latest. */
  #titling: AbortController | undefined;
  /** Since when a new title has been on its way because someone asked for one. */
  #retitlingSince: number | undefined;
  /** When the thread at rest is next looked at to be compacted, and the hooks that do it. */
  readonly #idle: IdleCompaction;

  constructor(host: ActorHost, options: ThreadActorOptions) {
    this.#host = host;
    this.#options = options;
    this.#queue = new ThreadQueue(host.sql);
    this.#stall = new StallRecord(host.sql);
    this.#starts = new RequestStarts(host.sql);
    this.#idle = new IdleCompaction({
      sql: host.sql,
      now: () => host.now(),
      context,
      models: () => {
        if (this.#models === undefined) throw new Error("The thread is not open yet");
        return this.#models.models;
      },
      tokens: options.idleCompactTokens ?? IDLE_TOKENS,
      ...(options.idleCompactMs === undefined ? {} : { afterMs: options.idleCompactMs }),
      resting: async () => {
        const { harness, realm } = await this.#open();
        return this.#atRest(harness, realm);
      },
      watched: () => this.#lookedAt(),
      settled: () => this.#isSettled(),
      shape: async (messages) => {
        const { harness } = await this.#open();
        return this.#shape(harness, messages);
      },
      armed: () => void this.#rearm().catch(this.#report),
      started: (taskId) => void this.#compacting(taskId),
      recorded: (record) => this.#logCompaction(record),
      onReport: (error) => this.#report(error),
    });
  }

  get #id(): string {
    return this.#host.name;
  }

  /** Whether this actor was let go of for another: what it still has under way then fails. */
  #replaced = false;
  #report = (error: unknown) => {
    if (!this.#replaced) this.#options.onReport?.(error);
  };

  #open(): Promise<Opened> {
    const fresh = this.#opened === undefined;
    this.#opened ??= (async () => {
      const registry = createRegistry();
      const ready = Promise.withResolvers<Harness>();
      // Nothing may be left unhandled if opening fails before anyone asked.
      ready.promise.catch(() => undefined);
      const docs = new DocStore(() => ready.promise);
      // eslint-disable-next-line prefer-const
      let harness: Harness;
      const record = async () => (await (await ready.promise).snapshot(ThreadDoc, context))!;
      const serverStore = this.#options.stores.get(SERVER_STORE);
      // What every thread shares: the server's store, reached from here.
      const store: StoreApi = {
        id: SERVER_STORE,
        person: null,
        doc: (def) => remoteDoc(() => serverStore, def),
      };
      /** What the plugins put into the registry, to be taken out again when they are unloaded. */
      const installed: Extension[] = [];
      const thread: ThreadApi = {
        id: this.#id,
        info: async () => {
          const doc = await record();
          return {
            id: this.#id,
            title: doc.title,
            createdBy: doc.createdBy,
            parentId: doc.parentId,
            private: doc.private,
            interactionMode: doc.interactionMode ?? DEFAULT_INTERACTION_MODE,
            model: doc.model,
          };
        },
        doc: (def) => docs.handle(def),
        report: (input) => this.#reportEntry(input),
        watched: () => this.#lookedAt(),
        tools: async () => {
          const realm = current.realm;
          if (realm === undefined) return [];
          const sources = new Map(realm.sources().map((source) => [source.id, source]));
          // A plugin that extended the agent again stands once, as it last did.
          const latest = new Map(installed.map((extension) => [extension.name, extension]));
          const offered = [...latest.values()].flatMap((extension) =>
            (extension.tools ?? []).map((tool) => ({
              name: tool.name,
              description: tool.description,
              // A tool that is an operation's door comes from the plugin whose operation it is.
              source: sources.get(
                extension.name === "doors" ? (this.#doorOf.get(tool.name) ?? "") : extension.name,
              ) ?? { kind: "builtin" as const, id: "core", name: "Do Code" },
            })),
          );
          // A later plugin's tool takes the place of an earlier one of the same name (the
          // commands plugin's `bash` over the plain one). The model is offered one, so one is
          // listed: as the later describes it, where the first put it.
          const byName = new Map<string, (typeof offered)[number]>();
          for (const tool of offered) {
            byName.set(tool.name, {
              ...tool,
              source: byName.get(tool.name)?.source ?? tool.source,
            });
          }
          return [...byName.values()];
        },
      };
      // The session is opened first: which plugins the thread runs with depends on what it
      // says about itself, and they may be installed into a registry that is already in use.
      const current: { realm?: RealmHost } = {};
      // The deployment's models and those of sign-ins, which the thread's plugins answer for.
      const reach = threadModels(
        {
          models: this.#options.models,
          ...(this.#options.modelsAuth === undefined
            ? {}
            : { authContext: this.#options.modelsAuth }),
        },
        () => current.realm?.kernel.pick(threadHost.modelAccess) ?? null,
        {
          ...(this.#options.modelIdleMs === undefined ? {} : { idleMs: this.#options.modelIdleMs }),
        },
      );
      this.#models = reach;
      const waits = this.#options.prepareWaits ?? PREPARE_WAITS;
      const storage = await SqliteStorage.open(this.#host.sql);
      await checkpointStoredDocuments(this.#host.sql, storage);
      harness = await Harness.open(
        storage,
        {
          models: reach.models,
          registry,
          now: () => this.#host.now(),
          onReport: (report: Report) => this.#report(report.error),
          // The alarm wakes the actor for a task's sleep (a retry's backoff, a deferred reply's
          // poll), so pi-durable keeps no timer for it: a timer would hold the actor in memory
          // until then, and one that was unloaded would never fire. Told whenever what
          // `harness.wake()` says changes, the actor sets its alarm again (`#wakeTime`).
          onWake: () => void this.#rearm().catch(this.#report),
          settings: {
            toolExecution: "parallel",
            // A run that ends in a model error starts the next one for what was queued behind it;
            // left queued (pi-durable's default), an input kept the thread at work with nothing
            // running until the watchdog ended it.
            afterFailedRun: "continue",
            // The longest cache a provider keeps: an hour on Claude where five minutes is usual.
            // It costs twice the input price to write rather than 1.25 times, and the same to
            // read. A thread picked up again within the hour, after a person's answer or a
            // command or sub-thread that took a while, then reads its prompt from the cache
            // instead of writing all of it again.
            // The summary an idle compaction asks for is asked with the same, so that it is read
            // from the same cache (`idle-compaction.ts`).
            stream: { cacheRetention: CACHE_RETENTION },
            // Once a second (pi-durable's default is ten times a second): see PROGRESS_INTERVAL_MS.
            // A reply that is being written, and a running call's output, are stored as
            // pi-durable stores them, a second after each change: a server that dies comes back
            // with all but the last second of what it had shown.
            progress: {
              partialIntervalMs: PROGRESS_INTERVAL_MS,
              outputIntervalMs: PROGRESS_INTERVAL_MS,
            },
            ...HARNESS_CACHE,
          },
          // Never waited for without end: a run that cannot have it runs without it.
          env: async (target, c) =>
            envWithin(
              waits.envMs,
              Promise.resolve(
                current.realm?.kernel.pick(threadHost.environment)?.(
                  { threadId: this.#id, cwd: target.cwd },
                  c,
                ),
              ),
            ),
        },
        context,
      );
      // First of every extension, so that a request or call held at its start does nothing else.
      const drained = this.#options.drain?.join(harness, context);
      if (drained !== undefined) {
        registry.install(drained.extension);
        void harness.closed.then(drained.leave, drained.leave);
      }
      await this.#queue.open();
      this.#idle.attach(harness);
      ready.resolve(harness);
      const install = (extension: Extension) => {
        installed.push(extension);
        // What it does for a run between one request and the next is waited for only so long.
        registry.install(withDeadlines(extension, waits));
      };
      const build = async (): Promise<RealmHost> => {
        const realm = createRealm({
          realm: "thread",
          plugins: this.#options.plugins,
          now: () => this.#host.now(),
          log: realmLog((error) => this.#report(error)),
          record: (entry) => void this.#audit(entry),
          home: (op, input) =>
            op.scope === "thread" &&
            (input as { threadId?: unknown } | null)?.threadId === this.#id,
          forward: async (op, input, call) => {
            if (op.scope === "app") {
              return this.#options.app().call(call.caller, op, input, call.signal);
            }
            if (op.scope === "store") {
              // The server's store, or the own one of whoever started the thread: what that
              // person keeps for themselves goes with the threads they start.
              const own = op.own?.(input as never) ?? false;
              if (own === false) return callActor(serverStore, op, input, call);
              const person =
                typeof own === "string" && op.internal ? own : (await record()).createdBy;
              if (person === null) {
                fail("not_found", "Nobody started this thread, so it has no person's own store");
              }
              return callActor(this.#options.stores.get(personStore(person!)), op, input, call);
            }
            // Another thread.
            const other = (input as { threadId?: unknown } | null)?.threadId;
            if (typeof other !== "string") fail("invalid", `${op.name} needs a threadId`);
            if (!(await this.#options.directory.exists(other as string))) {
              fail("not_found", "There is no such thread");
            }
            const refused = await this.#options.directory.agentRefusal(
              call.caller,
              other as string,
            );
            if (refused !== null) throw new OpError(refused.code, refused.message);
            return callActor(this.#options.threads().get(other as string), op, input, call);
          },
          changed: (name, audience) =>
            void tell(serverStore, "/changed", { name, ...audience }, this.#report),
          emitted: (event, payload, audience) =>
            void tell(
              serverStore,
              "/emit",
              { name: event.name, payload, ...audience },
              this.#report,
            ),
          thread,
          store,
          harness: () => ready.promise,
          actor: { name: this.#id, sql: this.#host.sql, blobs: this.#host.blobs },
          // The name is looked up once; whether they are a member here is asked each time.
          person: async (userId) => {
            const known = await this.#person(userId);
            return known && { ...known, member: await this.#options.directory.member(userId) };
          },
          ...(this.#options.env === undefined ? {} : { env: this.#options.env }),
          // Tools that come and go while the thread runs are installed as they change.
          extended: install,
          agentCaller: () => this.#agentCaller(),
        });
        this.#implement(realm, () => ready.promise, docs);
        await realm.start(async () => {
          // Every operation with an agent door is a tool, whichever plugin implements it.
          install(this.#doors(realm));
          // What a thread that is planning may not do is refused here, whatever plugins it has.
          install(this.#modes(harness));
          // The tools that are described to the model only once it loads them. One switched
          // off for the thread is not named, and the plan tool is the mode's to offer.
          install(
            deferredTools(
              async () =>
                new Set([
                  PLAN_TOOL,
                  ...((await harness.snapshot(ThreadDoc, context))?.withheld ?? []),
                ]),
            ),
          );
          // A thread at rest that holds a large context is compacted while it is still cached.
          install(this.#idle.extension);
          // Last, so that what plugins add to a request is counted with the rest. Its hook is
          // the one place a request is changed (`shapeRequest`), which the idle compaction's
          // summary request repeats so as to be read from the cache: another `beforeRequest`
          // hook, a plugin's included, would make the two differ.
          install(this.#limits(harness));
        });
        // What a list shows of the thread follows what the thread tracks, whoever changed it
        // and whether or not anybody is watching: a pull request found merged by a look that
        // no run made, or a branch that changed under the thread, is told at once, and the
        // thread wakes to settle if that made it due. Before this such a change waited for
        // the thread's next run, or for somebody to open it.
        this.#unwatchTracked?.();
        this.#unwatchTracked = await realm.kernel.pick(threadHost.resources)?.watch(
          () =>
            void this.#tellFacts(harness, realm)
              .then(() => this.#rearm())
              .catch(this.#report),
        );
        return realm;
      };
      current.realm = await build();
      reach.sync();
      // A thread from before some tools were described only on demand keeps those it used.
      await this.#keepUsed(harness).catch(this.#report);
      // Pick up whatever a previous process left unfinished, now that its tools are back: only
      // for a creator who is a member here now. Opened to be read, the thread of someone who is
      // gone does nothing (removal stopped what it had under way).
      const here = await this.#creatorHere(harness);
      if (here) harness.resume();
      const opened: Opened = {
        harness,
        realm: current.realm,
        docs,
      };
      // Work that was under way when the actor was last unloaded has nobody waiting for it to
      // end. Someone has to say so when it does, or the list would show it working for good.
      if (here) void this.#resumed(opened);
      // Whoever follows it on the platform hears from here on.
      void this.#publishFrom(opened);
      return opened;
    })();
    this.#opened.catch(() => {
      this.#opened = undefined;
      this.#failed = true;
    });
    if (fresh) this.#reopenAfterFailure(this.#opened);
    return this.#opened;
  }

  /**
   * An error from the store ends the harness for good: it closes itself and its database, and
   * every later call on it is refused. The host is asked for a new actor then, so the next call
   * opens the store again (its commits are atomic, so what it holds is consistent) instead of
   * meeting a dead harness for as long as this actor stays in memory.
   */
  #reopenAfterFailure(opening: Promise<Opened>): void {
    void opening
      .then(async (opened) => {
        const end = await opened.harness.closed;
        if (end.kind !== "failed") return;
        this.#failed = true;
        if (this.#opened === opening) this.#opened = undefined;
        try {
          await this.#host.reset();
        } finally {
          await opened.realm.dispose();
        }
      })
      // An open that failed is let go where it was started, and the store's own error has
      // been reported by the harness; what is left is a plugin that could not be unloaded.
      .catch(() => undefined);
  }

  /**
   * The operations that have an agent door, as tools. One definition serves the app, the REST
   * API and the agent: a tool here calls the same operation a person's click does.
   */
  /** The plugin each door's tool belongs to: the one whose contract its operation is in. */
  readonly #doorOf = new Map<string, string>();

  #doors(realm: RealmHost): Extension {
    const tools: ToolRegistration[] = [];
    for (const { op, offered } of realm.kernel.ops()) {
      const door = op.doors.agent;
      if (door === undefined) continue;
      const context_ = { threadId: this.#id };
      if (door.enabledFor?.(context_) === false || offered?.(context_) === false) continue;
      // The thread a tool is called in is known, so the model is not asked to name it.
      const properties = (op.input as { properties?: Record<string, unknown> }).properties ?? {};
      const parameters = "threadId" in properties ? Type.Omit(op.input, ["threadId"]) : op.input;
      this.#doorOf.set(door.name, op.name.slice(0, op.name.indexOf(".")));
      tools.push(
        defineTool({
          name: door.name,
          description: door.description,
          parameters,
          execute: async (args) => {
            const caller = await this.#agentCaller();
            const input = { ...(args as object), threadId: this.#id };
            try {
              const result = await realm.call(caller, op, input as never);
              const text = typeof result === "string" ? result : JSON.stringify(result ?? null);
              return { output: [{ type: "text", text }] };
            } catch (error) {
              return {
                output: [
                  { type: "text", text: error instanceof Error ? error.message : String(error) },
                ],
                isError: true,
              };
            }
          },
        }),
      );
    }
    return defineExtension({ name: "doors", tools });
  }

  /**
   * Plan mode, held: a call that could change something does not run while the thread is
   * planning, whoever makes it, the model or another tool. The mode is read at each call, so a
   * change holds from the next one, and the refusal says why and what to do instead. A call that
   * cannot be looked at is refused too: a hook that fails blocks.
   */
  #modes(harness: Harness): Extension {
    return defineExtension({
      name: "modes",
      hooks: [
        // What is switched off for the thread is left out of each request by `#limits`.
        hook(ToolTask, {
          beforeTool: async (call) => {
            const doc = await harness.snapshot(ThreadDoc, context);
            if ((doc?.interactionMode ?? DEFAULT_INTERACTION_MODE) !== "plan") return undefined;
            const args = (call.arguments ?? {}) as Record<string, unknown>;
            return planModeAllows(call.name, args)
              ? undefined
              : { block: planModeRefusal(call.name) };
          },
        }),
      ],
    });
  }

  /**
   * What a request of the thread's carries, from its context (`shapeRequest`): the tools switched
   * off for it left out, and its oldest pictures past the limits.
   */
  async #shape(
    harness: Harness,
    messages: readonly SentMessage[],
  ): Promise<readonly SentMessage[]> {
    const withheld = (await harness.snapshot(ThreadDoc, context))?.withheld ?? [];
    return shapeRequest(messages, withheld);
  }

  /**
   * What one request to the model may carry, and how often it may be started (`limits.ts`): a
   * request too large for the actor's memory takes the actor down with it, and the run, taken up
   * again by the next one, would make it again. Pictures past a size are left out of it, and a
   * request started over and over without an answer is not started again: the run ends, and the
   * thread says why. What is switched off for the thread is left out of what each request offers
   * the model; the conversation still has the tool, so a call to it is not one to a tool that
   * does not exist: it reaches the tool hooks, where its rule refuses it.
   */
  #limits(harness: Harness): Extension {
    return defineExtension({
      name: "limits",
      hooks: [
        hook(GenerationTask, {
          beforeRequest: async ({ messages }, api, invocation) => {
            const starts = await this.#starts.start(String(api.taskId));
            if (!shouldStart(starts, this.#options.requestTries ?? REQUEST_TRIES)) {
              await this.#starts.clear();
              await this.#cutOff(harness, String(api.taskId), starts, invocation.abortSignal);
              // A hook's failure is only reported, and the request made all the same, unless the
              // run was stopped by then: it has been, so this ends the request and the run.
              throw new Error(CUT_OFF_TEXT);
            }
            const kept = await this.#shape(harness, messages);
            return kept === messages ? undefined : { messages: kept };
          },
          afterResponse: async () => {
            await this.#starts.clear();
          },
        }),
      ],
    });
  }

  /**
   * End the run of a request that kept being cut off, and say why in the thread. The stop is not
   * waited for, since it waits for the request, which is waiting here: only for the request's own
   * signal, which the stop sets as soon as it is marked.
   */
  async #cutOff(
    harness: Harness,
    taskId: string,
    starts: number,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const at = this.#host.now();
    const tasks = [`${taskId} pi.generation request started ${starts} times`];
    console.log(
      `[thread] request kept being cut off, ended ${JSON.stringify({ thread: this.#id, tasks })}`,
    );
    await this.#stall.ended(at, { tasks, submissions: [] }).catch(this.#report);
    const root = await this.#root(harness);
    const data: StallEntryData = { at, tasks, reason: "cut-off" };
    await root.submit({ type: "write", entry: { kind: STALL_ENTRY, data } }, context);
    if (signal === undefined || signal.aborted) return;
    const stopped = new Promise<void>((done) => {
      signal.addEventListener("abort", () => done(), { once: true });
    });
    root.abort(context).catch(this.#report);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      stopped,
      new Promise<void>((done) => {
        timer = setTimeout(done, this.#options.stopWaitMs ?? STOP_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  /**
   * Who the agent acts as: the thread's creator, through the agent's door. A thread acts as the
   * person who created it, whatever it is doing; only they write in it.
   */
  async #agentCaller(): Promise<Caller> {
    const { harness } = await this.#open();
    const doc = await harness.snapshot(ThreadDoc, context);
    return {
      user: doc?.createdBy ?? null,
      role: "member",
      door: "agent",
      thread: this.#id,
      // Only a conversation with a person can start what costs money or widens the agent's reach.
      person: doc?.kind === "chat" && (doc.createdBy ?? null) !== null,
      via: [],
    };
  }

  async #record(harness: Harness): Promise<Readonly<ThreadRecord>> {
    const doc = await harness.snapshot(ThreadDoc, context);
    if (!isSetUp(doc)) {
      fail("conflict", "The thread is not set up", { reason: "not_initialized" });
    }
    return doc as Readonly<ThreadRecord>;
  }

  /** Whether a model of a provider someone signed in to can look at images. */
  #sees(model: string): boolean {
    const ref = parseModel(model);
    return (
      this.#models?.models.getModel(ref.provider, ref.modelId)?.input.includes("image") === true
    );
  }

  /**
   * That there is such a model: the deployment's, or one of a provider someone could be signed
   * in to. Whether this person is offered it is the gateway's to say, and whether anyone is
   * signed in is found out when it is asked.
   */
  #requireModel(model: string): void {
    this.#models?.sync();
    const ref = parseModel(model);
    const models = this.#models?.models ?? this.#options.models;
    if (models.getModel(ref.provider, ref.modelId) === undefined) {
      fail("invalid", `Unknown model "${model}"`);
    }
  }

  async #root(harness: Harness): Promise<Conversation> {
    const doc = await this.#record(harness);
    return harness.root(context, {
      agent: { model: parseModel(doc.model), thinkingLevel: doc.thinking },
    });
  }

  /** What core itself implements here, with the verbs any plugin has. */
  #implement(realm: RealmHost, opened: () => Promise<Harness>, _docs: DocStore): void {
    const core = realm.core;

    core.implement(threads.init, async (input) => {
      const harness = await opened();
      const model = input.model === "" ? this.#options.defaultModel : input.model;
      this.#requireModel(model);
      await harness.commit(async (tx) => {
        const doc = await tx.doc(ThreadDoc);
        // Setting a thread up twice changes nothing.
        if (doc.createdAt !== 0) return;
        doc.kind = input.kind;
        doc.createdBy = input.createdBy;
        doc.parentId = input.parentId;
        doc.private = input.private;
        doc.model = model;
        doc.thinking = input.thinking as ThreadRecord["thinking"];
        doc.interactionMode = input.interactionMode ?? DEFAULT_INTERACTION_MODE;
        doc.createdAt = this.#host.now();
      }, context);
      if (input.interactionMode === "plan") await this.#withhold(harness, realm, "plan");
      // Whoever follows it hears from here on: there was nothing to tell before it was set up.
      void this.#publishFrom({ harness, realm });
      return { ok: true as const };
    });

    core.implement(threads.state, async (_input, { caller }) => {
      const at = await opened();
      // A person's page is answered as published, with where it is on the topic: what it
      // applies the topic's events to. The thread's own code and other threads' (a sub-thread's
      // report, a schedule's run) read what is so now, a moment ahead of what went out.
      const page = caller.door === "app" && caller.person && caller.via.length === 0;
      if (page && this.#options.publish !== undefined) {
        // Never the state of now with no position: a page could not tell which events it holds.
        // A publisher that stops while it is asked (its actor going) is asked of the next.
        for (let tries = 0; tries < 2; tries++) {
          if (this.#publisher === undefined) await this.#publishFrom({ harness: at, realm });
          const publisher = this.#publisher;
          if (publisher === undefined) break;
          try {
            const published = await publisher.state();
            return { ...published.state, at: published.at };
          } catch (error) {
            if (!(error instanceof PublisherStopped)) throw error;
          }
        }
        throw new OpError("unavailable", "The thread is not ready to be read yet; read it again.");
      }
      return { ...(await this.#state(at, realm)), at: null };
    });
    core.implement(threads.flight, async () => this.#flight(await opened()));

    core.implement(threads.send, async (input, { caller }): Promise<SendResult> => {
      // How long each step of taking a message took, for one line of the deployment's log: a
      // message waits for all of them before its run starts.
      const began = this.#host.now();
      const steps: Record<string, number> = {};
      let last = began;
      const took = (step: string) => {
        const now = this.#host.now();
        steps[step] = now - last;
        last = now;
      };
      const harness = await opened();
      const doc = await this.#record(harness);
      // Before anything is taken or queued: a message for a thread whose creator is gone is
      // refused here, and never waits in its queue.
      await this.#requireCreator(doc);
      took("open");
      // A thread that another thread started is written in by the host and by that thread.
      if (doc.kind !== "chat" && caller.door !== "system" && caller.thread !== doc.parentId) {
        fail("conflict", "Only the thread that started this one writes in it");
      }
      // What is switched off for this thread is not offered to the model for this message.
      await this.#withhold(harness, realm);
      took("withhold");
      // A message that was taken before is not taken again, however it was delivered then.
      const keys = [
        `r:${input.requestId}`,
        ...(input.messageId === undefined ? [] : [`m:${input.messageId}`]),
      ];
      const before = await this.#queue.accepted<SendResult>(keys);
      if (before !== undefined) return before;
      const timezone =
        input.timezone !== undefined && isValidTimezone(input.timezone) ? input.timezone : null;
      const images = this.#images(input.images, doc.model);
      const files = await this.#files(input.files, caller.user);
      const hint = whereHintOf(input.where);
      // Carrying out a plan: the plan is done with and the thread stops planning, before the
      // message that says so starts its run.
      const plan =
        input.planId === undefined
          ? undefined
          : await this.#implementPlan(harness, realm, input.planId);
      // The computer picked for a new thread: the thread is put on it now that its first
      // message is known to be new and good, and before that message runs. Not later: then
      // the thread's computer is its agent's to change.
      let where = hint;
      if (hint?.machineId !== undefined) {
        if (await this.#queue.acceptedAny()) {
          fail(
            "conflict",
            "A thread is put on a computer with its first message. After that, its agent changes the computer it works on.",
          );
        }
        const place = realm.kernel.pick(threadHost.place);
        if (place !== null) where = await place.bind(hint);
      }
      // A person writing here themselves brings the thread back from settled, for them and for
      // everyone. A queued message starting later, a report or a schedule is not that.
      // It is written down while the message is taken, which does not wait for it; the call
      // answers once both are done. `#wrote` never fails.
      const wroteFrom = this.#host.now();
      const writing =
        caller.user !== null && caller.person && isPersonDoor(caller.door)
          ? this.#wrote(caller.user).then(() => {
              steps.wrote = this.#host.now() - wroteFrom;
            })
          : undefined;
      try {
        const going = await this.#going(harness);
        const delivery = input.delivery ?? "auto";
        const waits =
          delivery === "queue" || (delivery === "auto" && input.whenBusy === "followUp");
        // It waits behind a run that is going. With no run going, only one that asked for the
        // queue waits, behind what is there already: held, or about to start.
        // A plan being carried out does not wait: it was asked for now, of a thread at rest.
        const queue =
          plan === undefined && (going ? waits : delivery === "queue" && (await this.#queue.any()));
        if (queue) {
          const id = input.messageId ?? `q_${crypto.randomUUID()}`;
          const from = caller.user === null ? undefined : await this.#person(caller.user);
          const now = this.#host.now();
          await this.#queue.add({
            id,
            text: input.text,
            images,
            files,
            userId: caller.user,
            ...(from === undefined ? {} : { author: { id: from.id, name: from.name } }),
            timezone,
            createdAt: now,
          });
          const result: SendResult = { submissionId: `queued:${id}`, messageId: id, queued: true };
          await this.#queue.accept(keys, result);
          // Whoever wrote it has seen the thread, though the thread has not turned to them yet.
          if (caller.user !== null) {
            await this.#options.directory
              .update(this.#id, { readBy: caller.user, updatedAt: now })
              .catch(this.#report);
          }
          await this.#queueChanged(harness, realm);
          return result;
        }
        const submission = await this.#deliver(harness, realm, {
          clientId: input.messageId,
          text: input.text,
          images,
          files,
          userId: caller.user,
          timezone,
          requestId: input.requestId,
          intent: going ? "steer" : "start",
          ...(plan === undefined ? {} : { plan }),
          ...(where === undefined ? {} : { where }),
        });
        took("deliver");
        const result: SendResult = {
          submissionId: String(submission.id),
          ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
        };
        await this.#queue.accept(keys, result);
        took("accept");
        await writing;
        console.log(
          `[thread] message ${JSON.stringify({ thread: this.#id, ms: this.#host.now() - began, ...steps })}`,
        );
        return result;
      } finally {
        await writing;
      }
    });

    core.implement(threads.stop, async (input) => {
      const harness = await opened();
      // Held before the run is stopped: its coming to rest is what would start the next one.
      if (input.holdQueue === true) {
        await this.#queue.hold(true);
        await this.#queueChanged(harness, realm);
      }
      // What was sent into the run and not taken in yet is taken out of it now, before it is
      // stopped, and put first in the queue, held with the rest: the hold is of what waits when
      // Stop is pressed, so a steer that comes back after the run has rested would meet nothing
      // held and start a run of its own.
      await this.#takeBack(harness, realm, input.holdQueue === true, true);
      const root = await this.#root(harness);
      // Only a run that is going is stopped: an input that has not begun one has no reply.
      const running = (await harness.snapshot(LiveDoc, root.id, context))?.run !== undefined;
      // A run that is stopped says so in the transcript, with the time: the reply it was on is
      // then shown as stopped, after a reload too. Written first (an entry the model does not
      // read is appended at once, run or no run), so that the run comes to rest as a stopped
      // one and is at no moment taken for one that ended by itself.
      if (running) {
        const data: StopEntryData = { at: this.#host.now() };
        await root.submit({ type: "write", entry: { kind: STOP_ENTRY, data } }, context);
      }
      // The run is marked as stopped in the store, and then waited for: a call that does not
      // end when it is told to (one whose machine never answers, say) would hold the stop, and
      // the thread, for as long as this actor lived. Past the wait the actor is replaced, as a
      // restart would replace it: the next one finds the mark with nothing running under it and
      // ends the run there.
      if (!(await this.#halt(root))) {
        console.log(`[thread] stop replaced ${JSON.stringify({ thread: this.#id })}`);
        await this.#replace({ harness, realm });
        return { ok: true as const };
      }
      await this.#rest(harness, realm);
      return { ok: true as const };
    });

    const queued = async (queuedId: string): Promise<QueuedMessage> => {
      const message = await this.#queue.get(queuedId);
      // Gone already: it started its run, or someone else took it out.
      return message ?? fail("not_found", "There is no such message in the queue");
    };

    core.implement(threads.queueEdit, async (input) => {
      const harness = await opened();
      await queued(input.queuedId);
      await this.#queue.edit(input.queuedId, input.text);
      await this.#queueChanged(harness, realm);
      return { ok: true as const };
    });

    core.implement(threads.queueRemove, async (input) => {
      const harness = await opened();
      await queued(input.queuedId);
      await this.#queue.remove(input.queuedId);
      await this.#queueChanged(harness, realm);
      // What was first may have been the one thing in the way of the next.
      await this.#drain(harness, realm);
      return { ok: true as const };
    });

    core.implement(threads.queueReorder, async (input) => {
      const harness = await opened();
      await queued(input.queuedId);
      if (input.beforeId !== null && input.beforeId !== input.queuedId)
        await queued(input.beforeId);
      if (input.beforeId !== input.queuedId) await this.#queue.move(input.queuedId, input.beforeId);
      await this.#queueChanged(harness, realm);
      return { ok: true as const };
    });

    core.implement(threads.queuePromote, async (input) => {
      const harness = await opened();
      const message = await queued(input.queuedId);
      // A held queue stays held: nothing in it goes until it is let go.
      if (message.held) {
        fail("conflict", "The queue is held. Let it go first, and what waits goes in its turn.");
      }
      await this.#deliver(harness, realm, {
        clientId: message.id,
        text: message.text,
        images: message.images,
        files: message.files,
        userId: message.userId,
        timezone: message.timezone,
        requestId: `queue:${message.id}`,
        intent: (await this.#going(harness)) ? "steer" : "start",
        queuedAt: message.createdAt,
      });
      await this.#queue.remove(message.id);
      await this.#queueChanged(harness, realm);
      return { ok: true as const };
    });

    core.implement(threads.queueResume, async () => {
      const harness = await opened();
      await this.#queue.hold(false);
      await this.#queueChanged(harness, realm);
      await this.#drain(harness, realm);
      return { ok: true as const };
    });

    core.implement(threads.configure, async (input) => {
      const harness = await opened();
      await this.#record(harness);
      if (input.model !== undefined) this.#requireModel(input.model);
      if (input.thinking !== undefined && !isThinkingLevel(input.thinking)) {
        fail("invalid", "Unknown reasoning level");
      }
      // The app sends what the thread is set to along with every message. Asked for what it
      // already is, nothing changes and nobody is told: the message behind it does not wait for
      // a write to the thread's record, its conversation and the directory.
      const set = await harness.snapshot(ThreadDoc, context);
      if (
        set !== undefined &&
        (input.model === undefined || input.model === set.model) &&
        (input.thinking === undefined || input.thinking === set.thinking) &&
        (input.interactionMode === undefined ||
          input.interactionMode === (set.interactionMode ?? DEFAULT_INTERACTION_MODE))
      ) {
        return { ok: true as const };
      }
      // Writing the record is what tells the open tabs, and the guard reads it before each call.
      await harness.commit(async (tx) => {
        const doc = await tx.doc(ThreadDoc);
        if (input.model !== undefined) doc.model = input.model;
        if (input.thinking !== undefined) doc.thinking = input.thinking as ThreadRecord["thinking"];
        if (input.interactionMode !== undefined) doc.interactionMode = input.interactionMode;
      }, context);
      // The change applies from the thread's next request.
      const root = await this.#root(harness);
      await root.configure(
        {
          ...(input.model === undefined ? {} : { model: parseModel(input.model) }),
          ...(input.thinking === undefined
            ? {}
            : { thinkingLevel: input.thinking as ThreadRecord["thinking"] }),
        },
        context,
      );
      if (input.interactionMode !== undefined) {
        await this.#withhold(harness, realm, input.interactionMode);
      }
      await this.#options.directory.update(this.#id, {
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.thinking === undefined ? {} : { thinking: input.thinking }),
        ...(input.interactionMode === undefined ? {} : { interactionMode: input.interactionMode }),
      });
      // Whether a plan is ready depends on the mode.
      if (input.interactionMode !== undefined) await this.#tellFacts(harness, realm);
      return { ok: true as const };
    });

    core.implement(threads.sync, async (input) => {
      // Whatever changed in the directory, when the thread settles by itself may have too.
      this.#settleAt = undefined;
      const harness = await opened();
      await this.#record(harness);
      // Writing the record is what tells the tabs that follow this thread: they watch it.
      await harness.commit(async (tx) => {
        const doc = await tx.doc(ThreadDoc);
        if (input.title !== undefined) doc.title = input.title;
        if (input.private !== undefined) doc.private = input.private;
      }, context);
      return { ok: true as const };
    });

    core.implement(threads.retitle, async () => {
      const harness = await opened();
      const chat = await this.#chat(harness, realm);
      const conversation = chat.messages.flatMap((message) => {
        if (message.role === "notice") return [];
        const text = message.parts
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");
        return text.trim() === "" ? [] : [{ role: message.role, text }];
      });
      const previous = (await this.#record(harness)).title;
      // Nothing to title, or nobody to ask: the menu's item does nothing, and says nothing.
      if (conversation.length > 0) {
        void this.#retitle(harness, realm, { previous, conversation }, previous, true);
      }
      return { ok: true as const };
    });

    core.implement(threads.reset, async () => {
      const harness = await opened();
      // Starts the thread's context over. What was said stays readable as earlier messages.
      await (await this.#root(harness)).reset(undefined, context);
      return { ok: true as const };
    });

    core.implement(threads.history, async (input) => {
      const harness = await opened();
      const root = await this.#root(harness);
      const limit = Math.min(Math.max(Math.trunc(input.limit ?? HISTORY_PAGE), 1), 200);
      // The cursor is pi-durable's own, which callers only hand back: it travels as JSON text.
      let cursor: Cursor | undefined;
      if (input.before !== undefined) {
        try {
          cursor = JSON.parse(input.before) as Cursor;
        } catch {
          fail("invalid", "before is not a cursor this thread handed out");
        }
      }
      let page = await root.entries({}, limit, cursor, context);
      const newestFirst = [...page.items];
      // A page begins where a turn does: a tool call and its result are then on the same page,
      // where cut between two the earlier page showed the call as interrupted, with no output.
      while (
        page.next !== undefined &&
        newestFirst.length < limit + HISTORY_TURN_REACH &&
        !beginsTurn(newestFirst.at(-1))
      ) {
        page = await root.entries({}, limit, page.next, context);
        newestFirst.push(...page.items);
      }
      const entries = newestFirst.reverse();
      return {
        messages: projectPast(entries, this.#rows(realm)),
        before: page.next === undefined ? null : JSON.stringify(page.next),
      };
    });

    core.implement(threads.transcript, async (input) => {
      const harness = await opened();
      const root = await this.#root(harness);
      const limit = Math.min(Math.max(Math.trunc(input.limit ?? HISTORY_PAGE), 1), 200);
      if (input.after !== undefined && input.before !== undefined) {
        fail("invalid", "Read a transcript either before a cursor or after an entry, not both");
      }
      if (input.after !== undefined) {
        const after = input.after;
        // `minEntryId` takes the entry itself too, so one more is asked for and it is dropped.
        const page = await root.entries(
          { minEntryId: after as never, order: "ascending" },
          limit + 1,
          undefined,
          context,
        );
        const items = page.items.filter((entry) => String(entry.id) !== after);
        const entries = items.slice(0, limit);
        const more = items.length > limit || page.next !== undefined;
        return {
          entries: entries.map(transcriptEntry),
          next: more && entries.length > 0 ? String(entries.at(-1)!.id) : null,
        };
      }
      let cursor: Cursor | undefined;
      if (input.before !== undefined) {
        try {
          cursor = JSON.parse(input.before) as Cursor;
        } catch {
          fail("invalid", "before is not a cursor this thread handed out");
        }
      }
      const page = await root.entries({}, limit, cursor, context);
      return {
        entries: [...page.items].reverse().map(transcriptEntry),
        next: page.next === undefined ? null : JSON.stringify(page.next),
      };
    });

    core.implement(threads.refresh, async () => {
      const harness = await opened();
      await this.#refresh(harness, realm);
      await this.#tellFacts(harness, realm);
      return { ok: true as const };
    });

    core.implement(threads.destroy, async () => {
      const harness = await opened();
      await (await harness.root(context)).abort(context, { background: true }).catch(this.#report);
      // Release the database before the host removes it.
      await this.close();
      await this.#host.destroy();
      return { ok: true as const };
    });
  }

  /** Whether a run is going, or an input is about to start one. */
  async #going(harness: Harness): Promise<boolean> {
    const root = await this.#root(harness);
    const [live, inbox] = await Promise.all([
      harness.snapshot(LiveDoc, root.id, context),
      harness.snapshot(InboxDoc, root.id, context),
    ]);
    return live?.run !== undefined || (inbox?.items ?? []).some((item) => item.mode !== "write");
  }

  /**
   * Hand a message to the harness: it starts a run, or joins the one that is going. The entry it
   * is placed as carries its id and how it was delivered, so that every watcher is shown the
   * same, now and after the thread is loaded again.
   */
  async #deliver(harness: Harness, realm: RealmHost, message: Delivery): Promise<Submission> {
    // Who wrote it is looked up (once for each person, on the thread's first message from them)
    // while the conversation is got ready. `#person` never fails.
    const sender = message.userId === null ? undefined : this.#person(message.userId);
    const doc = await this.#record(harness);
    // The thread acts as its creator, so it does nothing once they are no longer a member here:
    // not a queued message, a schedule's run, nor what another thread sends it.
    await this.#requireCreator(doc);
    const root = await this.#root(harness);
    // A thread from when it thought differently catches up here.
    if ((await root.agent(context)).thinkingLevel !== doc.thinking) {
      await root.configure({ thinkingLevel: doc.thinking }, context);
    }
    const from = await sender;
    const now = this.#host.now();
    // The send time travels with the message, where it stays put; a clock in the system prompt
    // would change on every request and defeat the provider's prompt cache. Who is speaking is
    // told too, since a thread may be several people's.
    const meta = sentMeta(formatTime(now, message.timezone ?? doc.timezone), from);
    const files = [...(message.files ?? [])];
    const data: MessageEntryData = {
      ...(message.clientId === undefined ? {} : { clientId: message.clientId }),
      intent: message.intent,
      sentAt: now,
      ...(message.queuedAt === undefined ? {} : { queuedAt: message.queuedAt }),
      ...(message.where === undefined ? {} : { where: message.where }),
      ...(files.length === 0 ? {} : { files }),
    };
    // What rides with the message for the model alone, after the note of when and who: the
    // plan being carried out, and where its sender would have the thread work.
    const notes = [
      meta,
      ...(message.plan === undefined ? [] : [planNote(message.plan)]),
      ...(message.where === undefined ? [] : [whereHintNote(message.where)]),
      ...(files.length === 0 ? [] : [messageFilesNote(files)]),
    ].join("\n");
    await this.#armForWork();
    // A message sent into the run that is going is noted first, by its request: a run stopped
    // before it takes it in leaves it untaken, and it goes back to the queue then. Noted before
    // the harness has it, so that a process that dies once it has finds it there by that request.
    const steering =
      message.intent === "steer"
        ? {
            id: message.clientId ?? `q_${crypto.randomUUID()}`,
            text: message.text,
            images: [...message.images],
            files,
            userId: message.userId,
            ...(from === undefined ? {} : { author: { id: from.id, name: from.name } }),
            timezone: message.timezone,
            createdAt: message.queuedAt ?? now,
          }
        : undefined;
    if (steering !== undefined) {
      this.#steering.add(message.requestId);
      await this.#queue.steering(message.requestId, steering);
    }
    let submission: Submission;
    try {
      submission = await root.submit(
        {
          type: "input",
          content: [
            { type: "text", text: message.text },
            ...message.images.map((image) => ({ type: "image" as const, ...image })),
            // Last, and only read as the server's note when it is last. The plan being carried
            // out rides in it, for the model alone: it is in the transcript as the call that made
            // it, but not after the context has started over or been summarized.
            { type: "text", text: notes },
          ],
          entry: { kind: MESSAGE_ENTRY, data },
          requestId: message.requestId,
          // What is to wait is kept in the thread's own queue, so nothing is left to follow up here.
          whenBusy: "steer",
        },
        context,
      );
      if (steering !== undefined)
        await this.#queue.steered(message.requestId, String(submission.id));
    } finally {
      // Refused or not, a note left without its submission is settled by the harness's word.
      if (steering !== undefined) this.#steering.delete(message.requestId);
    }
    // Its first message's first line, at once; a model's few words follow when they come.
    const untitled = doc.title === DEFAULT_THREAD_TITLE;
    const title = untitled ? titleFrom(message.text) || DEFAULT_THREAD_TITLE : doc.title;
    await harness.commit(async (tx) => {
      const record = await tx.doc(ThreadDoc);
      record.title = title;
      if (message.timezone !== null) record.timezone = message.timezone;
    }, context);
    await this.#tell(harness, "working", {
      title,
      ...(message.userId === null ? {} : { readBy: message.userId }),
      updatedAt: now,
    });
    if (untitled && title !== DEFAULT_THREAD_TITLE) {
      void this.#retitle(harness, realm, { message: message.text }, title);
    }
    realm.core.emit(threads.active, { threadId: this.#id });
    void this.#settled(harness, realm, submission);
    // A run has begun, or been added to: a list shows that at once.
    void this.#tellFacts(harness, realm);
    return submission;
  }

  /**
   * Have a small model title the thread, and take its title if the thread still has the one it
   * had when the model was asked: a title someone gave meanwhile stays. Whatever goes wrong,
   * the thread keeps its title and nothing is said in it.
   */
  async #retitle(
    harness: Harness,
    realm: RealmHost,
    source: TitleSource,
    from: string,
    asked = false,
  ): Promise<void> {
    const doc = await this.#record(harness);
    const model = parseModel(doc.model);
    const named = this.#options.env?.DOCODE_TITLE_MODEL?.trim() ?? "";
    // The echo model has nothing to say about a thread, and its answers are a test's script.
    if (model.provider === "echo" || this.#models === undefined || named === "off") return;
    this.#titling?.abort();
    const titling = (this.#titling = new AbortController());
    if (asked) {
      this.#retitlingSince = this.#host.now();
      await this.#tellFacts(harness, realm);
    }
    try {
      this.#models.sync();
      const title = await generateTitle({
        models: this.#models.models,
        model,
        source,
        override: named === "" ? undefined : parseModel(named),
        signal: titling.signal,
      });
      if (title === undefined || title === from || titling.signal.aborted) return;
      if (this.#opened === undefined) return;
      const taken = await harness.commit(async (tx) => {
        const record = await tx.doc(ThreadDoc);
        if (record.title !== from) return false;
        record.title = title;
        return true;
      }, context);
      if (taken) await this.#options.directory.update(this.#id, { title });
    } catch (error) {
      // Unloaded meanwhile: the thread keeps the title it has.
      if (this.#opened !== undefined) this.#report(error);
    } finally {
      if (this.#titling === titling) {
        this.#titling = undefined;
        if (this.#retitlingSince !== undefined) {
          this.#retitlingSince = undefined;
          await this.#tellFacts(harness, realm);
        }
      }
    }
  }

  /**
   * Start the queue's first message as a run, if no run is going and the queue is not held.
   * Called whenever a run comes to rest, when the actor is loaded and when it wakes, so a message
   * waits no longer than that. The message leaves the queue only once the harness has it, under
   * a request id of its own: started twice, it is still one message.
   */
  async #drain(harness: Harness, realm: RealmHost): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      await this.#takeBack(harness, realm, false);
      if (!(await this.#creatorHere(harness))) return;
      const next = await this.#queue.first();
      if (next === undefined || next.held) return;
      if (await this.#going(harness)) return;
      await this.#deliver(harness, realm, {
        clientId: next.id,
        text: next.text,
        images: next.images,
        files: next.files,
        userId: next.userId,
        timezone: next.timezone,
        requestId: `queue:${next.id}`,
        intent: "queued",
        queuedAt: next.createdAt,
      });
      await this.#queue.remove(next.id);
      await this.#queueChanged(harness, realm);
    } finally {
      this.#draining = false;
    }
  }

  /**
   * Messages sent into a run that ended without taking them in go back to the queue, first and
   * in the order they were sent, held if `held`: nothing lost. One the run placed in its
   * transcript is not: nothing sent twice. One the run is yet to take stays where it is, unless
   * `withdraw` (a stop): it is taken out of the run first, unless the run has placed it already.
   * A run that ended some other way (a stall, a failure, an actor replaced while stopping) left
   * its steers withdrawn: they come back when the queue is next looked at, held as the queue is.
   */
  #takeBack(harness: Harness, realm: RealmHost, held: boolean, withdraw = false): Promise<void> {
    const taking = this.#takingBack.then(async () => {
      // A stop says first what it is doing, held or not: a process that dies before the steers
      // are back in the queue leaves the next one to finish it so, and not send them unheld.
      if (withdraw) await this.#queue.takingBack(held);
      const steers = await this.#steers(harness);
      if (steers.length === 0) return;
      const taken: string[] = [];
      const back: typeof steers = [];
      for (const steer of steers) {
        const id = Number(steer.submission) as SubmissionId;
        if (withdraw || steer.back !== null) await harness.abortSubmission(id, context);
        const status = await (await harness.submission(id, context))?.status(context);
        if (status?.status === "queued") continue;
        if (status?.status === "unanswered" && status.entry === undefined) back.push(steer);
        else taken.push(steer.submission);
      }
      if (taken.length === 0 && back.length === 0) return;
      await this.#queue.takeBack(taken, back, held);
      if (back.length > 0) await this.#queueChanged(harness, realm);
    });
    this.#takingBack = taking.catch(() => undefined);
    return taking;
  }

  /**
   * The thread's notes of its steers, each with the harness's submission. One noted without it
   * (the process died after the harness took it, or before) is looked up by the request it was
   * sent under: kept if the harness has it, forgotten if not, since then it was never sent. One
   * this actor is sending now is left until it has its answer.
   */
  async #steers(harness: Harness): Promise<(Steer & { submission: string })[]> {
    const found: (Steer & { submission: string })[] = [];
    for (const steer of await this.#queue.steers()) {
      if (steer.submission !== null) {
        found.push({ ...steer, submission: steer.submission });
        continue;
      }
      const request = steer.request!;
      if (this.#steering.has(request)) continue;
      const root = await this.#root(harness);
      const record = await harness.commit(
        (tx) => tx.submissionByRequest(root.id, request),
        context,
      );
      if (record === undefined) {
        await this.#queue.unsteered(request);
        continue;
      }
      await this.#queue.steered(request, String(record.id));
      found.push({ ...steer, submission: String(record.id) });
    }
    return found;
  }

  /** The queue changed: the open streams show it, and so does a list. */
  async #queueChanged(harness: Harness, realm: RealmHost): Promise<void> {
    this.#settleAt = undefined;
    for (const listener of this.#queueListeners) listener();
    await this.#tellFacts(harness, realm);
  }

  /**
   * Tell the directory what a list shows of the thread, if that is not what it was last told:
   * when a run begins or ends, when a request comes or goes, when the queue changes, and every
   * few seconds while a run is going. Never on each word of an answer.
   */
  #tellFacts(harness: Harness, realm: RealmHost): Promise<void> {
    // One at a time, each from what is there when it starts. Two at once (the few seconds' tick
    // of a run and its end) each read the facts, then wrote and announced them in whichever
    // order their requests came back: a list was told "running" after "completed", and kept
    // saying so, though the directory had the run as over.
    const telling = this.#factsTelling.then(() => this.#tellFactsNow(harness, realm));
    this.#factsTelling = telling;
    return telling;
  }

  async #tellFactsNow(harness: Harness, realm: RealmHost): Promise<void> {
    try {
      const change = await this.#factsChange(harness, realm);
      if (change !== undefined) {
        const { facts, were } = change;
        await this.#options.directory.update(this.#id, {
          facts,
          ...(were === undefined ? {} : { factsWere: were }),
        });
        // A pull request that was merged may have made the thread due to settle by itself.
        if ((facts.pullRequests ?? []).length > 0) this.#settleAt = undefined;
      }
    } catch (error) {
      // Unloaded meanwhile: the next load tells them.
      if (this.#opened !== undefined) this.#report(error);
    }
  }

  /**
   * The facts, if they are not what the directory was last told, with what it was last told.
   * They count as told from here on.
   */
  async #factsChange(
    harness: Harness,
    realm: RealmHost,
  ): Promise<{ facts: ThreadFacts; were: ThreadFacts | undefined } | undefined> {
    if (this.#opened === undefined) return undefined;
    const chat = await this.#chat(harness, realm);
    const facts = threadFacts({
      ...chat,
      requests: await this.#requests(realm),
      plans: await this.#plans(realm, chat),
      interactionMode: (await this.#record(harness)).interactionMode ?? DEFAULT_INTERACTION_MODE,
      resources: await this.#resources(realm),
    });
    if (this.#retitlingSince !== undefined) facts.retitling = { startedAt: this.#retitlingSince };
    // Kept with the thread, so that being loaded again is not taken for a change.
    this.#factsTold ??= await this.#queue.note("facts");
    const were = factsOf(this.#factsTold);
    // What a compaction summarized is no longer in the chat the facts are read from: a long last
    // run may have begun there, and the last message a person wrote with it. A thread compacted
    // at rest keeps them as they were before it, and not "none". (One compacted in the middle of
    // a run told that run as running, which is not carried past its end.)
    const first = chat.messages[0]?.parts[0];
    if (first?.type === "notice" && first.kind === "compaction" && !chat.busy) {
      const run = were?.latestRun ?? null;
      if (facts.latestRun === null && run !== null && run.status !== "running") {
        facts.latestRun = run;
      }
      if (facts.lastUserMessageAt === null && (were?.lastUserMessageAt ?? null) !== null) {
        facts.lastUserMessageAt = were!.lastUserMessageAt;
      }
    }
    const told = JSON.stringify(facts);
    if (told === this.#factsTold) return undefined;
    this.#factsTold = told;
    await this.#queue.setNote("facts", told);
    return { facts, were };
  }

  /** While a run is waited for, the facts are told every few seconds. */
  async #whileLive<T>(harness: Harness, realm: RealmHost, wait: () => Promise<T>): Promise<T> {
    this.#live++;
    this.#factsOf = { harness, realm };
    this.#syncFacts();
    try {
      return await wait();
    } finally {
      this.#live--;
      this.#syncFacts();
    }
  }

  /** The facts timer runs while a run is waited for. */
  #syncFacts(): void {
    const wanted = this.#live > 0;
    if (wanted && this.#factsTimer === undefined && this.#factsOf !== undefined) {
      const { harness, realm } = this.#factsOf;
      this.#factsTimer = setInterval(() => void this.#tellFacts(harness, realm), FACTS_MS);
    } else if (!wanted && this.#factsTimer !== undefined) {
      clearInterval(this.#factsTimer);
      this.#factsTimer = undefined;
    }
    if (this.#live <= 0) this.#factsOf = undefined;
  }

  /** What follows a run coming to rest: the list is told, and the queue's next message starts. */
  async #rest(harness: Harness, realm: RealmHost): Promise<void> {
    this.#resting++;
    try {
      // The status first, and nothing else before it: plugins that wait for a run's end (the
      // spend limit, for one) get their turn as soon as they did before there were facts to
      // tell. The facts follow in a write of their own, a moment after the status.
      await this.#refresh(harness, realm);
      await this.#drain(harness, realm);
      await this.#tellFacts(harness, realm);
    } finally {
      this.#resting--;
    }
  }

  /** A person's name, looked up once. */
  /**
   * That the thread's creator is still a member here, or a refusal that says so in words a
   * reader of the thread sees. Asked before every piece of work the thread starts.
   */
  async #requireCreator(doc: Readonly<ThreadRecord>): Promise<void> {
    const creator = doc.createdBy;
    if (creator === null || (await this.#memberNow(creator))) return;
    const name = (await this.#person(creator))?.name ?? "The person who created it";
    fail(
      "unavailable",
      `${name} created this thread and is no longer a member here, so it cannot run.`,
    );
  }

  /**
   * Whether this creator is a member here now: the one question asked wherever the thread's
   * work is admitted (a message, the queue, a wake-up and the retries and plugins it resumes, a
   * plugin's word that gives the agent a turn), and of its keep-going judge.
   */
  #memberNow(creator: string | null): Promise<boolean> {
    return creator === null ? Promise.resolve(true) : this.#options.directory.member(creator);
  }

  /** `#memberNow` for this thread's creator. A thread not set up yet has no work to admit. */
  async #creatorHere(harness: Harness): Promise<boolean> {
    const doc = await harness.snapshot(ThreadDoc, context);
    return !isSetUp(doc) || (await this.#memberNow(doc.createdBy));
  }

  async #person(userId: string): Promise<{ id: string; name: string; email?: string } | undefined> {
    const known = this.#people.get(userId);
    if (known !== undefined) return known;
    const person = await this.#options.directory.person(userId).catch(() => undefined);
    if (person !== undefined) this.#people.set(userId, person);
    return person;
  }

  /**
   * The pictures of a message that can be shown to the model: none if the thread's model does
   * not take pictures. What is sent must be a few small pictures of a kind a model reads.
   */
  /**
   * The files of a message, taken into the thread's own keeping: each is read from where its
   * sender uploaded it and written among this thread's blobs, where it stays for as long as the
   * thread does. One that is here already (the message is being sent again) is left as it is.
   */
  async #files(
    sent: readonly MessageFile[] | undefined,
    userId: string | null,
  ): Promise<MessageFile[]> {
    const files = messageFilesOf(sent);
    if (files.length === 0) return [];
    if (new Set(files.map((file) => file.id)).size !== files.length) {
      fail("invalid", "A file is attached twice");
    }
    const uploads = this.#options.uploads;
    const taken: MessageFile[] = [];
    for (const file of files) {
      const here = (await this.#host.blobs.list(messageFilePrefix(file.id)))[0];
      if (here !== undefined) {
        taken.push({ ...file, size: here.size });
        continue;
      }
      const key = `${userId ?? ""}/${file.id}`;
      // One whose time is up is gone, though the sweep may not have let go of it yet. One made
      // to be saved by its link becomes, taken here, a file of its message like any other.
      const upload =
        userId === null ? undefined : uploadHere(await uploads?.get(key), this.#host.now());
      if (upload === undefined) {
        fail(
          "invalid",
          `"${file.name}" is no longer on the server. Attach it again and send once more.`,
        );
      }
      if (upload.size <= 0 || upload.size > MAX_MESSAGE_FILE_BYTES) {
        fail(
          "invalid",
          `"${file.name}" is over the ${formatFileSize(MAX_MESSAGE_FILE_BYTES)} limit for an attached file.`,
        );
      }
      const mimeType = upload.contentType ?? file.mimeType;
      await this.#host.blobs.put(messageFileKey(file), await upload.bytes(), {
        contentType: mimeType,
      });
      await uploads?.delete(key).catch(this.#report);
      taken.push({ ...file, mimeType, size: upload.size });
    }
    return taken;
  }

  #images(sent: readonly MessageImage[] | undefined, model: string): MessageImage[] {
    if (sent === undefined) return [];
    let total = 0;
    for (const { mimeType, data } of sent) {
      if (
        !(MESSAGE_IMAGE_TYPES as readonly string[]).includes(mimeType) ||
        data === "" ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
      ) {
        fail("invalid", "A picture must be a PNG, JPEG, WebP or GIF, as base64");
      }
      total += data.length;
    }
    if (total > MAX_MESSAGE_IMAGE_CHARS) {
      fail("invalid", "Those pictures are too large to send with a message");
    }
    const sees =
      this.#options.modelOptions.find((option) => option.id === model)?.images === true ||
      this.#sees(model);
    return sees ? [...sent] : [];
  }

  /** How a plugin's own entries are drawn, as the plugins of this thread say. */
  #rows(realm: RealmHost): RowRenderer {
    return (kind, data) => {
      try {
        return realm.kernel.find(timeline.row, kind)?.render(data);
      } catch (error) {
        this.#report(error);
        return undefined;
      }
    };
  }

  async #resources(realm: RealmHost): Promise<Resource[]> {
    return (await realm.kernel.pick(threadHost.resources)?.list()) ?? [];
  }

  async #panels(realm: RealmHost): Promise<ThreadPanel[]> {
    return (await realm.kernel.pick(threadHost.panels)?.list()) ?? [];
  }

  async #requests(realm: RealmHost): Promise<PendingRequest[]> {
    const lists = await Promise.all(
      realm.kernel.read(threadHost.requests).map((source) => source.list()),
    );
    return lists.flat().sort((a, b) => a.createdAt - b.createdAt);
  }

  /** The thread's plans, each with the message its tool call is in. */
  async #plans(realm: RealmHost, chat: ChatState): Promise<Plan[]> {
    const stored = (await realm.kernel.pick(threadHost.plans)?.list()) ?? [];
    const messageOf = new Map<string, string>();
    for (const message of chat.messages) {
      for (const part of message.parts) {
        if (part.type === "tool") messageOf.set(part.toolCallId, message.id);
      }
    }
    return stored.map((plan) => ({ ...plan, messageId: messageOf.get(plan.toolCallId) ?? "" }));
  }

  /**
   * What the model is offered, by the thread's mode: planning, the tool that proposes a plan
   * beside everything else; doing, everything but that. Nothing is taken away, planning or
   * not: a tool the conversation does not have is refused as one that does not exist, which
   * tells the agent nothing, where a call the mode or a rule does not allow is refused with
   * the reason (see `#modes`). It holds from the next request.
   */
  async #offer(harness: Harness, root: Conversation, mode: InteractionMode): Promise<void> {
    // Only the name is kept, so a tool need not be loaded to be named.
    const named = (names: readonly string[]) =>
      names.map((name) => ({ name }) as unknown as ToolRegistration);
    // The filter is replaced as a whole, and the tools the model loaded are in it: they stay.
    const stored = (await harness.snapshot(AgentDoc, root.id, context))?.modelTools;
    const wanted = keepLoaded(stored, PLAN_TOOL, mode === "plan");
    await root.configure(
      { modelTools: wanted === null ? null : { add: named(wanted.add) } },
      context,
    );
  }

  /**
   * The deferred tools a thread's conversation called are loaded for it, so that a thread from
   * before a tool was deferred goes on being offered what it used, as one that loaded it with
   * `load_tools` is. Each tool is looked for once per thread: the transcript is read only when
   * a tool is deferred that it was not yet looked at for, and a new thread has called nothing.
   */
  async #keepUsed(harness: Harness): Promise<void> {
    const doc = await harness.snapshot(ThreadDoc, context);
    if (doc === undefined) return;
    const root = await this.#root(harness);
    const seen = new Set(doc.deferredSeen ?? []);
    const unseen = new Set(
      (await root.agent(context)).deferred
        .map((tool) => tool.name)
        .filter((name) => name !== PLAN_TOOL && !seen.has(name)),
    );
    if (unseen.size === 0) return;
    const used = calledIn((await root.context(context)).messages, unseen);
    if (used.length > 0) {
      const stored = (await harness.snapshot(AgentDoc, root.id, context))?.modelTools;
      const wanted = withLoaded(stored, used);
      const named = (names: readonly string[]) =>
        names.map((name) => ({ name }) as unknown as ToolRegistration);
      await root.configure(
        {
          modelTools: {
            add: named(wanted.add),
            ...(wanted.remove === undefined ? {} : { remove: named(wanted.remove) }),
          },
        },
        context,
      );
    }
    await harness.commit(async (tx) => {
      const record = await tx.doc(ThreadDoc);
      record.deferredSeen = [...new Set([...(record.deferredSeen ?? []), ...unseen])].sort();
    }, context);
  }

  /**
   * Keep from the model the tools that are switched off for this thread, as the rules stand
   * now: the model is not to know of them. They are written down here and left out of each
   * request (see `#modes`); the conversation keeps them, so that a call that comes anyway
   * reaches the guard that switched the tool off, which refuses it and says why.
   */
  async #withhold(harness: Harness, realm: RealmHost, mode?: InteractionMode): Promise<void> {
    const doc = await harness.snapshot(ThreadDoc, context);
    const before = doc?.withheld ?? [];
    // Each plugin's list; one that cannot be asked now stays as it was: the guard refuses a
    // call either way.
    const lists = await Promise.all(
      realm.kernel.read(threadHost.withheld).map((source) => source.list().catch(() => undefined)),
    );
    const now = [
      ...new Set(lists.some((list) => list === undefined) ? before : (lists.flat() as string[])),
    ].sort();
    // A thread from when the tools were taken from the conversation itself: they are given
    // back to it, once.
    const taken = before.length > 0 && doc?.withheldByRequest !== true;
    if (now.join("\n") !== before.join("\n") || taken) {
      await harness.commit(async (tx) => {
        const record = await tx.doc(ThreadDoc);
        record.withheld = now;
        record.withheldByRequest = true;
      }, context);
    }
    if (!taken && mode === undefined) return;
    await this.#offer(
      harness,
      await this.#root(harness),
      mode ?? doc?.interactionMode ?? DEFAULT_INTERACTION_MODE,
    );
  }

  /**
   * Carry out a proposed plan: it is marked completed and the thread stops planning, in one
   * step as far as anyone watching can tell. Returns what the model is shown of it.
   */
  async #implementPlan(
    harness: Harness,
    realm: RealmHost,
    planId: string,
  ): Promise<{ title?: string; markdown: string }> {
    const plan = await realm.kernel.pick(threadHost.plans)?.implement(planId);
    if (plan === undefined || plan === null) {
      fail("conflict", "That is not a plan waiting to be carried out in this thread");
    }
    await harness.commit(async (tx) => {
      const doc = await tx.doc(ThreadDoc);
      doc.interactionMode = "default";
    }, context);
    await this.#withhold(harness, realm, "default");
    await this.#options.directory.update(this.#id, { interactionMode: "default" });
    return {
      markdown: plan!.markdown,
      ...(plan!.title === undefined ? {} : { title: plan!.title }),
    };
  }

  async #info(harness: Harness, realm: RealmHost): Promise<ThreadInfo> {
    const doc = await this.#record(harness);
    return {
      id: this.#id,
      title: doc.title,
      kind: doc.kind,
      private: doc.private,
      createdBy: doc.createdBy,
      parentId: doc.parentId,
      model: doc.model,
      thinking: doc.thinking ?? DEFAULT_THINKING,
      interactionMode: doc.interactionMode ?? DEFAULT_INTERACTION_MODE,
      createdAt: doc.createdAt,
      plugins: realm.plugins.map((plugin) => plugin.manifest.id),
    };
  }

  /** What the thread is doing, from what is live in it and what it waits on a person for. */
  async #status(harness: Harness, realm: RealmHost, chat?: ChatState): Promise<ThreadStatus> {
    const inspection = await harness.inspect(context);
    // A compaction of a thread at rest is its housekeeping, not work anyone asked for: the
    // thread is not shown working for it, and is not made unread by it.
    const working = inspection.tasks.filter((task) => !isIdleCompaction(task));
    if (working.length > 0 || inspection.submissions.length > 0) return "working";
    if ((await this.#requests(realm)).length > 0) return "waiting";
    const state = chat ?? (await this.#chat(harness, realm));
    const last = state.messages.findLast((message) => message.role !== "notice");
    return last?.role === "assistant" && last.status === "error" ? "error" : "idle";
  }

  /**
   * When each call of the current round that is running began, by call id: the view says which
   * are running and the task records when they started, which the view does not carry.
   */
  async #started(
    harness: Harness,
    view: { docs: Readonly<Record<string, unknown>> },
  ): Promise<ReadonlyMap<string, number>> {
    const live = view.docs["pi.live"] as LiveState | undefined;
    const started = new Map<string, number>();
    const round = new Set<string>();
    for (const slot of live?.tools ?? []) {
      if (slot.status !== "running" || slot.taskId === undefined) continue;
      const key = String(slot.taskId);
      round.add(key);
      let at = this.#toolStarts.get(key);
      if (at === undefined) {
        // Not worth failing a view for: the call is then shown without its time.
        at = (await harness.getTask(slot.taskId, context).catch(() => undefined))?.startedAt;
        if (at !== undefined) this.#toolStarts.set(key, at);
      }
      if (at !== undefined) started.set(slot.callId, at);
    }
    for (const key of this.#toolStarts.keys()) if (!round.has(key)) this.#toolStarts.delete(key);
    return started;
  }

  /**
   * The watch of the active transcript the thread's followers share. A window that a newer head
   * marker (a compaction, a fresh start) left behind is not joined again: it never lets an entry
   * go, and the next follower starts a window from where the new head starts.
   */
  #activeWatch(harness: Harness): SharedWatch<ActiveView> {
    if (this.#shared?.harness !== harness) {
      const newestHead = (view: ActiveView) =>
        view.entries.findLast((entry) => entry.head !== undefined)?.id;
      this.#shared = {
        harness,
        watch: new SharedWatch(
          async () => watchActive(await this.#root(harness)),
          (first, now) => newestHead(now) !== newestHead(first),
          this.#report,
        ),
      };
    }
    return this.#shared.watch;
  }

  async #chat(harness: Harness, realm: RealmHost): Promise<ChatState> {
    const watch = await watchActive(await this.#root(harness));
    // Read at once, of one commit; nothing more is wanted of it.
    const view = watch.value;
    void watch.stop();
    const started = await this.#started(harness, view);
    return this.#withQueue(
      projectChat(
        { entries: activeEntries(view.entries), docs: view.docs },
        this.#rows(realm),
        started,
      ),
      await this.#queue.list(),
    );
  }

  /** A chat with the thread's own queue after what the running work has yet to take in. */
  #withQueue(chat: ChatState, queue: readonly QueuedMessage[]): ChatState {
    return { ...chat, queued: [...chat.queued, ...queuedInputs(queue, chat.queued.length)] };
  }

  async #state(harness: Harness, realm: RealmHost): Promise<ThreadState> {
    const chat = await this.#chat(harness, realm);
    return {
      ...chat,
      info: await this.#info(harness, realm),
      status: await this.#status(harness, realm, chat),
      resources: await this.#resources(realm),
      requests: await this.#requests(realm),
      plans: await this.#plans(realm, chat),
      panels: await this.#panels(realm),
    };
  }

  /** Tell the directory, and every open stream, what the thread is doing now. */
  async #tell(
    harness: Harness,
    status: ThreadStatus,
    also: Parameters<ThreadDirectory["update"]>[1] = {},
  ): Promise<void> {
    this.#tells++;
    const changed = await harness.commit(async (tx) => {
      const doc = await tx.doc(ThreadDoc);
      if (doc.told === status) return false;
      doc.told = status;
      return true;
    }, context);
    if (changed) for (const listener of this.#statusListeners) listener(status);
    if (!changed && Object.keys(also).length === 0) return;
    await this.#options.directory
      .update(this.#id, { ...also, ...(changed ? { status } : {}) })
      .catch(this.#report);
  }

  /** How many times what the thread is doing has been said: a look that overlapped one is stale. */
  #tells = 0;

  /**
   * Work the status out again and say so if it changed. What is said meanwhile (a run beginning
   * as a request is answered) is newer than what this read: it looks again rather than say what
   * it found over it.
   */
  async #refresh(harness: Harness, realm: RealmHost): Promise<void> {
    for (let tries = 0; tries < 3; tries++) {
      const said = this.#tells;
      const before = (await harness.snapshot(ThreadDoc, context))?.told;
      const status = await this.#status(harness, realm);
      if (said !== this.#tells) continue;
      if (status === before) return;
      this.#settleAt = undefined;
      await this.#tell(harness, status, { updatedAt: this.#host.now() });
      // The directory is told before the thread says it is at rest, and a run that began while
      // it was (`#tell` again) is newer: its own end says so then.
      if (status !== "working" && this.#tells === said + 1) {
        realm.core.emit(threads.idle, { threadId: this.#id });
      }
      return;
    }
  }

  /** Wait out work found under way when the actor was loaded, then say the thread is at rest. */
  async #resumed({ harness, realm }: Opened): Promise<void> {
    try {
      const record = await harness.snapshot(ThreadDoc, context);
      if (!isSetUp(record)) return;
      if (record.told === "working") {
        await this.#whileLive(harness, realm, () => harness.waitForIdle(context));
        await this.#rest(harness, realm);
      } else {
        // A message may have been left waiting with nothing going, when the actor was unloaded
        // between a run's end and the next one's start.
        await this.#drain(harness, realm);
        // What a list shows of the thread can have changed while nothing ran in it: a newer
        // server makes more of the same thread (a place's repository, say), or what it tracks
        // was looked at again. A thread that is loaded says so once; a list is not left
        // showing what was true before until the thread's next run.
        await this.#tellFacts(harness, realm);
      }
      await this.#rearm();
    } catch (error) {
      // Unloaded again before it ended: the next load waits in its turn.
      if (this.#opened !== undefined) this.#report(error);
    }
  }

  /** What follows a run coming to rest: the list is told, and so is anyone who listens for it. */
  async #settled(harness: Harness, realm: RealmHost, submission: Submission): Promise<void> {
    try {
      await this.#whileLive(harness, realm, () => submission.wait(context));
      await this.#rest(harness, realm);
      await this.#rearm();
    } catch (error) {
      // The actor was unloaded while the run was going. It carries on when it is next loaded,
      // and that load is what waits for it then.
      if (this.#opened !== undefined) this.#report(error);
    }
  }

  /**
   * Report and nudge: write an entry of a plugin's own kind into the thread and, where it has a
   * note for the agent, give the agent a turn. Keyed, so that it happens once.
   */
  async #reportEntry(input: {
    kind: string;
    data: unknown;
    note?: string;
    key: string;
  }): Promise<void> {
    const { harness, realm } = await this.#open();
    // Nothing more is written, nor any turn given, in the thread of a creator who is gone.
    if (!(await this.#creatorHere(harness))) return;
    const root = await this.#root(harness);
    await root.submit(
      {
        type: "write",
        entry: { kind: input.kind, data: input.data as never },
        requestId: `report:${input.key}`,
      },
      context,
    );
    if (input.note !== undefined) {
      await this.#armForWork();
      const submission = await root.submit(
        {
          type: "input",
          // A note for the model alone: nobody said it, so it is not shown as a message.
          content: [{ type: "text", text: `<meta kind="report">${input.note}</meta>` }],
          requestId: `nudge:${input.key}`,
          whenBusy: "followUp",
        },
        context,
      );
      await this.#tell(harness, "working", { updatedAt: this.#host.now() });
      // A run began, or was added to, as it does for a message. The thread that started this
      // one hears it and looks again: the request that was just answered is listed there, and
      // would stay until this thread came to rest.
      realm.core.emit(threads.active, { threadId: this.#id });
      void this.#settled(harness, realm, submission);
    } else {
      await this.#options.directory
        .update(this.#id, { updatedAt: this.#host.now() })
        .catch(this.#report);
    }
    await this.#rearm();
  }

  /** Hand a line of the audit log to the server's store, which keeps it. */
  async #audit(given: AuditRecord): Promise<void> {
    try {
      const { harness, realm } = await this.#open();
      if (!isSetUp(await harness.snapshot(ThreadDoc, context))) return;
      // Masked here with all the thread could hold, its owner's own among it, which the
      // server's store that keeps the line cannot open; it masks it again with its own.
      const entry = await maskedRecord(given, realm, this.#report);
      await tell(this.#options.stores.get(SERVER_STORE), "/audit", { entry }, this.#report);
    } catch (error) {
      this.#report(error);
    }
  }

  /**
   * The streams people have open here, by person: what ends each one. A stream of the thread's
   * events is held here, and so is the leash of one the gateway feeds (a terminal's output).
   */
  readonly #streams = new Map<string, Set<(cut: boolean) => void>>();
  #streamsSaid: Promise<void> = Promise.resolve();

  /** Tell the directory whether the person has a stream open here, as it is when this is told. */
  #sayStreaming(userId: string): Promise<void> {
    this.#streamsSaid = this.#streamsSaid
      .then(async () => {
        await this.#options.directory.streaming(this.#id, userId, this.#streams.has(userId));
      })
      .catch(this.#report);
    return this.#streamsSaid;
  }

  /**
   * A stream that ends when the person it is for may no longer read the thread: the gateway says
   * so (`/cut`), the stream says `{ type: "closed", reason: "access" }` and ends. It is known
   * here, and to the directory, before the response is given, so that no change of who reads
   * falls between the gateway's check and the stream.
   */
  async #held(
    userId: string | null,
    setup: (emit: (value: unknown) => Promise<void>, close: () => void) => Promise<() => void>,
  ): Promise<Response> {
    if (userId === null) return eventStream(setup);
    let end: ((cut: boolean) => void) | undefined;
    let ended: boolean | undefined;
    const mine = (cut: boolean) => {
      ended ??= cut;
      end?.(cut);
    };
    let set = this.#streams.get(userId);
    const first = set === undefined;
    if (set === undefined) this.#streams.set(userId, (set = new Set()));
    set.add(mine);
    const release = () => {
      const theirs = this.#streams.get(userId);
      if (theirs === undefined || !theirs.delete(mine) || theirs.size > 0) return;
      this.#streams.delete(userId);
      void this.#sayStreaming(userId);
    };
    await (first ? this.#sayStreaming(userId) : this.#streamsSaid);
    return eventStream(async (emit, close) => {
      const finish = (cut: boolean) => {
        // The frame is queued before the close, so a client that is slow to read still gets it.
        if (cut) void emit({ type: "closed", reason: "access" } satisfies ThreadEvent);
        close();
      };
      try {
        if (ended !== undefined) {
          finish(ended);
          return release;
        }
        end = finish;
        const teardown = await setup(emit, close);
        return () => {
          release();
          teardown();
        };
      } catch (error) {
        release();
        throw error;
      }
    });
  }

  /** End the streams of people who may no longer read the thread. */
  async #cut(userIds: readonly string[]): Promise<number> {
    let count = 0;
    for (const userId of userIds) {
      for (const end of [...(this.#streams.get(userId) ?? [])]) {
        end(true);
        count++;
      }
    }
    return count;
  }

  /**
   * What a follower of the thread is told: a snapshot, then every change as an event, until
   * what this resolves with is called.
   *
   * Every source of change (the transcript, the queue, the status, the thread's document, each
   * plugin's list) is watched before anything is read, and a change only marks what it changed.
   * One loop reads what is marked and says the difference, a pass at a time, each pass's events
   * in order: so a change made while the snapshot was being read is said after it, two changes
   * can never be said in the order opposite to the one they were read in, and a burst of them
   * comes to one pass, not one queued read each.
   */
  #following(harness: Harness, realm: RealmHost): Follow {
    return async (emit, close) => {
      type Part =
        | "chat"
        | "queue"
        | "info"
        | "status"
        | "resources"
        | "requests"
        | "plans"
        | "panels";
      const dirty = new Set<Part>();
      let ended = false;
      // Until the first pass is done, a change only marks: the pass reads it, or the next does.
      let running = true;
      // What it made of the transcript is used again while only the documents change.
      const project = chatProjector(this.#rows(realm));
      // One window over the active transcript for all of the thread's followers, not one each.
      const watch = await this.#activeWatch(harness).join();
      let transcript = watch.value;
      /** The newest status the thread said of itself (`#tell`). */
      let toldStatus: ThreadStatus | undefined;
      const stops: (() => void)[] = [];
      const teardown = () => {
        ended = true;
        this.#statusListeners.delete(statusChanged);
        this.#queueListeners.delete(queueChanged);
        watch.release();
        for (const stop of stops) stop();
      };
      const mark = (part: Part) => {
        dirty.add(part);
        if (running || ended) return;
        running = true;
        void passes().then((failed) => {
          running = false;
          // A pass that failed is tried again in a moment, with what it had marked.
          if (failed) setTimeout(() => dirty.size > 0 && mark([...dirty][0]!), 1000).unref?.();
        });
      };
      const queueChanged = () => mark("queue");
      const statusChanged = (next: ThreadStatus) => {
        toldStatus = next;
        mark("status");
      };
      try {
        watch.listen(async (value) => {
          transcript = value;
          mark("chat");
        });
        this.#queueListeners.add(queueChanged);
        this.#statusListeners.add(statusChanged);
        const info = await harness.watchDoc(ThreadDoc, context);
        if (info !== undefined) {
          info.start(async () => mark("info"));
          stops.push(() => void info.stop());
        }
        const resources = realm.kernel.pick(threadHost.resources);
        if (resources !== null) {
          // What a list shows of where the thread works is told by the thread's own watch
          // (`#unwatchTracked`), once, however many are following.
          stops.push(await resources.watch(() => mark("resources")));
        }
        const plans = realm.kernel.pick(threadHost.plans);
        if (plans !== null) stops.push(await plans.watch(() => mark("plans")));
        const panels = realm.kernel.pick(threadHost.panels);
        if (panels !== null) stops.push(await panels.watch(() => mark("panels")));
        for (const source of realm.kernel.read(threadHost.requests)) {
          stops.push(
            await source.watch(() => {
              mark("requests");
              // A request that came or went changes what the thread is doing.
              void this.#refresh(harness, realm)
                .then(() => this.#tellFacts(harness, realm))
                .catch(this.#report);
            }),
          );
        }
      } catch (error) {
        teardown();
        throw error;
      }

      // The first pass: the snapshot, read once everything is watched.
      dirty.clear();
      let view: ChatState;
      let queue: QueuedMessage[];
      let chat: ChatState;
      let said: Omit<ThreadState, keyof ChatState>;
      try {
        view = project(transcript, await this.#started(harness, transcript));
        queue = await this.#queue.list();
        chat = this.#withQueue(view, queue);
        said = {
          info: await this.#info(harness, realm),
          status: await this.#status(harness, realm, chat),
          resources: await this.#resources(realm),
          requests: await this.#requests(realm),
          plans: await this.#plans(realm, chat),
          panels: await this.#panels(realm),
        };
      } catch (error) {
        teardown();
        throw error;
      }
      const snapshot: ThreadEvent = { type: "snapshot", state: { ...chat, ...said } };
      await emit(snapshot);

      /**
       * Read what is marked, and say what differs from what was said, until nothing is marked.
       * True if a read failed.
       */
      const passes = async (): Promise<boolean> => {
        while (dirty.size > 0 && !ended) {
          const now = new Set(dirty);
          dirty.clear();
          try {
            const events: ThreadEvent[] = [];
            const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
            if (now.has("chat"))
              view = project(transcript, await this.#started(harness, transcript));
            if (now.has("queue")) queue = await this.#queue.list();
            if (now.has("chat") || now.has("queue")) {
              const next = this.#withQueue(view, queue);
              events.push(...diffChat(chat, next));
              chat = next;
              // A plan is written while its call runs, before the message it is in has its own id.
              if (
                said.plans.some(
                  (plan) => plan.messageId === "" || plan.messageId.startsWith("live:"),
                )
              ) {
                now.add("plans");
              }
            }
            if (now.has("info")) {
              // The thread's document holds more than its info (what was last told, the
              // timezone): most of its changes leave the info as it was, and that is not said.
              const info = await this.#info(harness, realm);
              if (differs(info, said.info)) events.push({ type: "info", info: (said.info = info) });
            }
            if (now.has("status") && toldStatus !== undefined && toldStatus !== said.status) {
              events.push({ type: "status", status: (said.status = toldStatus) });
            }
            if (now.has("resources")) {
              const resources = await this.#resources(realm);
              if (differs(resources, said.resources)) {
                events.push({ type: "resources", resources: (said.resources = resources) });
              }
            }
            if (now.has("requests")) {
              const requests = await this.#requests(realm);
              if (differs(requests, said.requests)) {
                events.push({ type: "requests", requests: (said.requests = requests) });
              }
            }
            let planned = false;
            if (now.has("plans")) {
              const plans = await this.#plans(realm, chat);
              if (differs(plans, said.plans)) {
                events.push({ type: "plans", plans: (said.plans = plans) });
                planned = true;
              }
            }
            if (now.has("panels")) {
              const panels = await this.#panels(realm);
              if (differs(panels, said.panels)) {
                events.push({ type: "panels", panels: (said.panels = panels) });
              }
            }
            if (ended) return false;
            for (const event of events) await emit(event);
            // A plan that was made or carried out changes what a list says of the thread.
            if (planned) void this.#tellFacts(harness, realm).catch(this.#report);
          } catch (error) {
            // Read again at the next change; what this pass did not say is still marked.
            for (const part of now) dirty.add(part);
            if (!ended) this.#report(error);
            return true;
          }
        }
        return false;
      };
      // What changed while the snapshot was read.
      running = false;
      if (dirty.size > 0) mark([...dirty][0]!);
      void watch.closed.then(close);
      return teardown;
    };
  }

  /** Whoever follows the thread on the platform, told from this actor's view of it. */
  #publisher: ThreadPublisher | undefined;
  #unpublish: (() => void) | undefined;

  /** Publish the thread's events from now on, from a snapshot, as long as this actor is loaded. */
  async #publishFrom({ harness, realm }: Pick<Opened, "harness" | "realm">): Promise<void> {
    const publish = this.#options.publish;
    if (publish === undefined || this.#publisher !== undefined) return;
    const held = this.#options.held;
    const publisher = new ThreadPublisher(
      (event) => publish(this.#id, event),
      this.#report,
      held === undefined ? undefined : () => held(this.#id),
    );
    this.#publisher = publisher;
    const end = () => {
      publisher.stop();
      if (this.#publisher === publisher) {
        this.#publisher = undefined;
        this.#unpublish = undefined;
      }
    };
    try {
      const stop = await this.#following(harness, realm)(publisher.emit, end);
      if (this.#publisher !== publisher) stop();
      else
        this.#unpublish = () => {
          stop();
          end();
        };
    } catch (error) {
      end();
      // A thread that is not set up yet has nothing to say: it starts once it is.
      const unset = error instanceof OpError && error.reason === "not_initialized";
      if (this.#opened !== undefined && !unset) this.#report(error);
    }
  }

  /** Stop telling the sockets, which stay open: an actor that is going leaves them to the next. */
  #untell(): void {
    if (this.#unpublish !== undefined) this.#unpublish();
    else {
      this.#publisher?.stop();
      this.#publisher = undefined;
    }
  }

  /**
   * Store the wake-up that keeps live work going, before the work itself is stored: a run must
   * never be in the store with no wake-up beside it, or an actor that is replaced before its
   * request ends (when the wake-up used to be set first) would leave the run with nothing to
   * bring it back. One that turns out not to be needed is cleared the next time it is looked at.
   */
  async #armForWork(): Promise<void> {
    // Whoever is deciding the wake-up now read the store before this work was in it.
    this.#armAsked++;
    const now = this.#host.now();
    if (this.#wake !== undefined && this.#wake > now) return;
    const at = now + (this.#options.keepAliveMs ?? KEEPALIVE_MS);
    this.#wake = at;
    // Set as live even where an earlier one is pending: a server that starts again wakes the
    // actor at once for it (`ActorHost.setAlarm`), and not when the earlier one was due.
    const pending = await this.#host.getAlarm();
    await this.#host.setAlarm(pending === null ? at : Math.min(pending, at), { live: true });
  }

  /**
   * Set the one wake-up to the sooner of two needs: keeping live work going, and the next time
   * a plugin asked to be woken. Clear it when there is neither.
   */
  #rearm(): Promise<void> {
    this.#armAsked++;
    this.#arming ??= this.#arm().finally(() => {
      this.#arming = undefined;
    });
    return this.#arming;
  }

  /**
   * One at a time, and decided from what is stored when it is written: whoever asks while one
   * is deciding makes it decide again, so that a look taken before a run was stored cannot
   * clear, or put off, the wake-up that was set for the run.
   */
  async #arm(): Promise<void> {
    for (let round = 0; ; round++) {
      const asked = this.#armAsked;
      let wake: number | null;
      try {
        if (this.#opened === undefined) {
          // Not opened here, or closed on purpose: nothing to decide. One that failed to open,
          // or whose store failed, may hold a run all the same, and is looked at again.
          if (!this.#failed) return;
          throw new Error("The thread could not be opened to set its wake-up");
        }
        const { harness, realm } = await this.#opened;
        wake = await this.#wakeTime(harness, realm);
        this.#failed = false;
        this.#armFailures = 0;
      } catch (error) {
        // Asked for again meanwhile: it is decided again, and the failure with it.
        if (asked !== this.#armAsked && round < REARM_ROUNDS) continue;
        await this.#armAfterFailure();
        throw error;
      }
      // Something was asked of the thread while this was being worked out: what was read may
      // be older than what is stored now.
      const stale = asked !== this.#armAsked;
      if (stale && round < REARM_ROUNDS) continue;
      const now = this.#host.now();
      if (stale) {
        // Still being asked after several rounds: a wake-up is left, never cleared or put off,
        // and the next round looks again.
        const soon = now + (this.#options.keepAliveMs ?? KEEPALIVE_MS);
        if (wake === null || wake > soon) wake = soon;
      }
      // Work under way (a run) wakes the actor as soon as a server starts again, whenever its
      // wake-up was due (`ActorHost.setAlarm`).
      const live = stale || this.#wake !== undefined;
      // One that is due, and set for that time already, is left to go off: set again, its timer
      // starts over, and it would be put off for as long as requests kept coming (`#sleepEnds`).
      const pending = await this.#host.getAlarm();
      if (wake !== null) {
        if (wake !== pending || pending > now) await this.#host.setAlarm(wake, { live });
      } else if (pending !== null) {
        // Asked for while the pending one was read: a run stored then has set its own.
        if (asked !== this.#armAsked) continue;
        await this.#host.setAlarm(null);
      }
      if (asked === this.#armAsked) return;
    }
  }

  /**
   * The store could not be read, so nobody knows whether work is live: a wake-up is left, a
   * little later each time, and what was not looked at now is looked at then.
   */
  async #armAfterFailure(): Promise<void> {
    const keepAlive = this.#options.keepAliveMs ?? KEEPALIVE_MS;
    const at = this.#host.now() + Math.min(keepAlive * 2 ** this.#armFailures, REARM_FAILED_MAX_MS);
    this.#armFailures = Math.min(this.#armFailures + 1, 16);
    this.#wake = undefined;
    // Live: whether work is under way is what could not be read.
    const pending = await this.#host.getAlarm();
    await this.#host.setAlarm(pending === null ? at : Math.min(pending, at), { live: true });
  }

  /** When the actor is next to wake, from what is stored now. Null when it need not. */
  async #wakeTime(harness: Harness, realm: RealmHost): Promise<number | null> {
    if (!(await this.#creatorHere(harness))) return null;
    const inspection = await harness.inspect(context);
    // Tasks that can run now or are running. One asleep is not live work: the actor wakes when
    // its sleep is over, and is not kept loaded meanwhile. Nor is one that cannot run until
    // something changes (a plugin that is gone, a task parked after crashing it over and over):
    // `onWake` says when that changes.
    const harnessWake = harness.wake();
    // The end of the earliest sleep, kept once it has passed until the alarm has resumed it.
    const sleptAt = this.#host.now();
    if (harnessWake.at !== undefined && (this.#sleepEnds ?? Infinity) > sleptAt) {
      this.#sleepEnds = harnessWake.at;
    } else if (harnessWake.at === undefined && !harnessWake.active) this.#sleepEnds = undefined;
    let live = harnessWake.active || inspection.submissions.length > 0 || realm.busy();
    // A message that could start and has not is looked at again when the actor next wakes.
    const startable = (await this.#queue.first())?.held === false;
    if (!live) live = startable;
    let scheduled: number | null = harnessWake.at ?? null;
    // Work a plugin has in flight somewhere else (a command on a machine) is not running in
    // this actor: nothing here is lost by being unloaded meanwhile, so the actor is woken when
    // the plugin next wants to look, and not kept in memory until then. A plugin that says it
    // is at work and names no time is woken as live work is.
    let elsewhere = false;
    /** The times judged each right after the alarm looked at it (`#overdue`). */
    let looked: number | null = null;
    const judged = (at: number | null, what: Wake | "settle") => {
      if (this.#ticked && this.#overdue.has(what)) at = afterTick(at, this.#host.now());
      if (at !== null && (looked === null || at < looked)) looked = at;
      return at;
    };
    for (const wake of realm.wakes) {
      try {
        const working = (await wake.working?.()) === true;
        const next = judged((await wake.next?.()) ?? null, wake);
        if (working && next === null) live = true;
        else if (working) elsewhere = true;
      } catch (error) {
        this.#report(error);
      }
    }
    // A thread at rest wakes once more, when it is due to settle by itself.
    if (!live && !elsewhere && isSetUp(await harness.snapshot(ThreadDoc, context))) {
      judged(await this.#settleTime(), "settle");
    }
    // And when it is to be looked at, to be compacted while its prompt is still cached.
    const idleAt = await this.#idle.nextWake();
    if (idleAt !== null && (scheduled === null || idleAt < scheduled)) scheduled = idleAt;
    // Everything above was just looked at by the alarm deciding this: a time already passed is
    // something that did not go through (a failed stop, a settle the directory refused), and is
    // tried again in a while rather than at once (`overdue-wake.ts`). The plugins' times and the
    // settling were judged each when the alarm looked at it, above.
    if (this.#ticked) scheduled = afterTick(scheduled, this.#host.now());
    if (looked !== null && (scheduled === null || looked < scheduled)) scheduled = looked;
    // A wake-up that is still to come is left where it is. Every request comes through here,
    // and one that put it off each time would keep what is looked at on waking from being
    // looked at for as long as requests kept coming.
    const now = this.#host.now();
    const keepAlive = !live
      ? null
      : this.#wake !== undefined && this.#wake > now
        ? this.#wake
        : now + (this.#options.keepAliveMs ?? KEEPALIVE_MS);
    this.#wake = keepAlive ?? undefined;
    let wake =
      keepAlive === null
        ? scheduled
        : scheduled === null
          ? keepAlive
          : Math.min(keepAlive, scheduled);
    // A task whose sleep (a retry's backoff) is over is resumed by the alarm alone (`#woken`),
    // but `harness.wake()` counts it as live work from the moment the sleep ends. Looked at in
    // between (a request, while the alarm's timer runs late on a busy machine), it would be
    // worth only the keep-alive, and the alarm set for the end of the sleep put off by that long.
    if (
      this.#sleepEnds !== undefined &&
      this.#sleepEnds <= now &&
      harnessWake.active &&
      (wake === null || this.#sleepEnds < wake)
    ) {
      wake = this.#sleepEnds;
    }
    return wake;
  }

  /** The host itself, asking the gateway something on this thread's behalf. */
  #hostCaller(): Caller {
    return { ...SYSTEM_CALLER, thread: this.#id };
  }

  /** Tell the directory a person wrote here themselves, and take when the thread now settles. */
  async #wrote(userId: string): Promise<void> {
    try {
      const answer = (await this.#options.app().call(this.#hostCaller(), threads.wrote, {
        threadId: this.#id,
        userId,
        at: this.#host.now(),
      })) as { settleAt: number | null };
      this.#settleAt = answer.settleAt;
    } catch (error) {
      this.#settleAt = undefined;
      this.#report(error);
    }
  }

  /**
   * Whether the thread is at rest as settling by itself means it: no run going or about to, no
   * request waiting on a person, nothing queued, no background work a plugin still has live.
   */
  async #atRest(harness: Harness, realm: RealmHost): Promise<boolean> {
    const inspection = await harness.inspect(context);
    if (inspection.tasks.length > 0 || inspection.submissions.length > 0 || realm.busy()) {
      return false;
    }
    if (await this.#going(harness)) return false;
    if (await this.#queue.any()) return false;
    if ((await this.#requests(realm)).length > 0) return false;
    for (const wake of realm.wakes) {
      if ((await wake.working?.()) === true) return false;
    }
    return true;
  }

  /**
   * Whether someone has the thread open here: a stream the thread holds (a terminal's output). A
   * thread is not compacted under anyone's eyes. Who follows its topic is the platform's to know,
   * and it does not say (bb box's platform-needs list, "who is subscribed").
   */
  async #lookedAt(): Promise<boolean> {
    return this.#streams.size > 0;
  }

  /**
   * A compaction of the thread at rest was started: once it has ended, what a list shows of the
   * thread is told again (what the summary replaced may have held its last run's start), and the
   * wake-up that kept it going is set again.
   */
  async #compacting(taskId: TaskId): Promise<void> {
    try {
      const { harness, realm } = await this.#open();
      await harness.waitForTask(taskId, context);
      await this.#tellFacts(harness, realm);
    } catch (error) {
      if (this.#opened !== undefined) this.#report(error);
    } finally {
      await this.#rearm().catch(this.#report);
    }
  }

  /** One line of the deployment's log for each compaction asked for from the cache. */
  #logCompaction(record: IdleCompactionRecord): void {
    console.log(
      `[thread] compacted from the cache ${JSON.stringify({ thread: this.#id, ...record })}`,
    );
  }

  /**
   * Settle the thread if its time has come and it is at rest. Run from the alarm, so it happens
   * with every app closed. The directory checks its own half of the rule again as it settles.
   */
  async #settleIfDue(harness: Harness, realm: RealmHost): Promise<void> {
    const settleAt = await this.#settleTime();
    if (settleAt === null || settleAt > this.#host.now()) return;
    if (!(await this.#atRest(harness, realm))) {
      // Looked at again when it next comes to rest, and in a while regardless: what holds it
      // (a background command, a question nobody answers) may end without the thread stirring.
      this.#settleAt = this.#host.now() + SETTLE_RETRY_MS;
      return;
    }
    const answer = (await this.#options
      .app()
      .call(this.#hostCaller(), threads.settleDue, { threadId: this.#id, settle: true })) as {
      settleAt: number | null;
    };
    this.#settleAt = answer.settleAt;
  }

  /**
   * Whether the thread is settled now, asked of the directory each time: its owner can settle it
   * from any tab, which the thread is not told of.
   */
  async #isSettled(): Promise<boolean> {
    const answer = (await this.#options
      .app()
      .call(this.#hostCaller(), threads.settleDue, { threadId: this.#id, settle: false })) as {
      settleAt: number | null;
      threadSettled?: boolean;
    };
    this.#settleAt = answer.settleAt;
    return answer.threadSettled === true;
  }

  /** When the thread would settle by itself, asked of the directory if it is not known. */
  async #settleTime(): Promise<number | null> {
    if (this.#settleAt !== undefined) return this.#settleAt;
    try {
      const answer = (await this.#options
        .app()
        .call(this.#hostCaller(), threads.settleDue, { threadId: this.#id, settle: false })) as {
        settleAt: number | null;
      };
      this.#settleAt = answer.settleAt;
    } catch (error) {
      // Not asked again on every request: the next change or the next load asks.
      this.#settleAt = null;
      this.#report(error);
    }
    return this.#settleAt;
  }

  /** Whether nothing is under way here: no run, no queued message, no plugin's own work. */
  async idle(): Promise<boolean> {
    if (this.#opened === undefined) return true;
    try {
      const { harness, realm } = await this.#opened;
      const inspection = await harness.inspect(context);
      // A run asleep (a retry's backoff) holds nothing in memory: the alarm brings it back
      // (`onWake`), so it can be unloaded meanwhile, with its input and what is queued behind it.
      const asleep =
        inspection.tasks.length > 0 &&
        inspection.tasks.every((task) => task.state.kind === "sleeping") &&
        !harness.wake().active;
      return (
        (asleep || (inspection.tasks.length === 0 && inspection.submissions.length === 0)) &&
        !realm.busy() &&
        this.#resting === 0
      );
    } catch {
      // An actor that failed to open has nothing to cut off.
      return true;
    }
  }

  async alarm(): Promise<void> {
    try {
      await this.#woken();
    } catch (error) {
      // The wake-up that fired is spent, and a runtime gives up on one that keeps failing: a
      // thread whose store could not be read is left with one of its own, to look again.
      this.#report(error);
      if ((await this.#host.getAlarm()) === null) await this.#armAfterFailure();
    }
  }

  async #woken(): Promise<void> {
    const { harness, realm } = await this.#open();
    // A thread whose creator is gone resumes nothing (a retry's sleep, a plugin's tick) and is
    // woken no more: `#wakeTime` says so, and the wake-up is cleared.
    if (!(await this.#creatorHere(harness))) {
      this.#sleepEnds = undefined;
      await this.#rearm();
      return;
    }
    // The tasks whose sleep is over are taken up again (`onWake`).
    harness.resume();
    this.#sleepEnds = undefined;
    this.#overdue = new Set();
    for (const wake of realm.wakes) {
      try {
        await wake.tick();
      } catch (error) {
        this.#report(error);
      }
      // Asked at once: a plugin that still names a time already passed did not deal with what
      // it was woken for. One that names a later time did, though that time may go by before the
      // alarm is set again: the time it takes to set it is not held against the plugin.
      // (One that cannot say is reported when the alarm is set.)
      const next = await (async () => wake.next?.())().catch(() => null);
      if (next != null && next <= this.#host.now()) this.#overdue.add(wake);
    }
    // A run that ended while nobody was watching is told of here at the latest.
    if (isSetUp(await harness.snapshot(ThreadDoc, context))) {
      await this.#rest(harness, realm).catch(this.#report);
      await this.#settleIfDue(harness, realm).catch(this.#report);
      // Asked at once, as a plugin's time is after its tick: a settling still due did not go
      // through (it is not at rest, the directory refused).
      const settleAt = await this.#settleTime();
      if (settleAt !== null && settleAt <= this.#host.now()) this.#overdue.add("settle");
      // After the queue was drained: a message that started a run holds the compaction off.
      await this.#idle.tick();
      if (await this.#watch(harness, realm).catch((error) => (this.#report(error), false))) return;
    }
    this.#ticked = true;
    try {
      await this.#rearm();
    } finally {
      this.#ticked = false;
    }
  }

  /** Stop the run and wait for it to end, for so long. False when it had not ended by then. */
  async #halt(root: Conversation): Promise<boolean> {
    const stopping = root.abort(context).then(() => true);
    stopping.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<boolean>((done) => {
      timer = setTimeout(() => done(false), this.#options.stopWaitMs ?? STOP_WAIT_MS);
    });
    return Promise.race([stopping, waited]).finally(() => clearTimeout(timer));
  }

  /**
   * What is unfinished here and what the newest tasks and inputs came to, read from the thread's
   * own store: kinds, states and error sentences, and nothing that was said. It is how a run
   * that stopped moving is looked into after the fact, the watchdog's log line being gone by then.
   */
  async #flight(harness: Harness): Promise<ThreadFlight> {
    const inspection = await harness.inspect(context);
    const flight = flightOf(inspection);
    const text = (value: unknown, most = 240) =>
      typeof value === "string" ? value.slice(0, most) : null;
    const record = (json: string): Record<string, unknown> => {
      try {
        const parsed: unknown = JSON.parse(json);
        return typeof parsed === "object" && parsed !== null
          ? (parsed as Record<string, unknown>)
          : {};
      } catch {
        return {};
      }
    };
    const part = (value: unknown): Record<string, unknown> =>
      typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
    // The harness keeps its tables in the thread's own database. Where a host keeps them
    // elsewhere there is nothing to read here, and the lists are empty.
    const rows = <T extends object>(sql: string) =>
      this.#host.sql.all<T>(sql).catch(() => [] as T[]);
    const tasks = await rows<{
      id: number;
      kind: string;
      status: string;
      abort_requested: number;
      background: number;
      record: string;
    }>(
      "SELECT id, kind, status, abort_requested, background, record FROM tasks ORDER BY id DESC LIMIT 40",
    );
    const inputs = await rows<{ id: number; status: string; record: string }>(
      "SELECT id, status, record FROM submissions ORDER BY id DESC LIMIT 25",
    );
    return {
      scheduling: inspection.scheduling,
      live: flight.live,
      running: flight.running,
      tasks: flight.tasks,
      submissions: inspection.submissions.map((submission) => {
        const one = part(submission);
        return {
          id: Number(one.id),
          status: String(one.status ?? ""),
          type: String(one.type ?? ""),
        };
      }),
      stall: (await this.#stall.get().catch(() => undefined)) ?? null,
      recent: tasks.map((row) => {
        const whole = record(row.record);
        const state = part(whole.state);
        const outcome = part(state.outcome);
        return {
          id: row.id,
          // The column holds the kind as JSON text; the record has it plain.
          kind: text(whole.kind, 80) ?? row.kind.replace(/^"|"$/g, ""),
          status: row.status,
          abortRequested: row.abort_requested === 1,
          background: row.background === 1,
          phase: text(part(state.checkpoint).phase, 40),
          on: Array.isArray(state.on) ? state.on.map(Number) : [],
          outcome: text(outcome.status, 40),
          error: text(part(outcome.error).message),
        };
      }),
      inputs: inputs.map((row) => {
        const one = record(row.record);
        return {
          id: row.id,
          status: row.status,
          type: String(one.type ?? ""),
          // Why it can no longer be answered: `model_error`, `aborted`, `reset`, ...
          reason: text(one.reason, 80),
          // Whether it ever reached the transcript: one that was only queued never did.
          placed: one.entry !== undefined && one.entry !== null,
        };
      }),
      stalls: await this.#stall.history().catch(() => []),
      compactions: await this.#idle.records(context).catch(() => []),
      now: this.#host.now(),
    };
  }

  /**
   * Look for a run that has stopped making progress: live work, nothing of it running here, and
   * the same work as when that was first seen (see `watchdog.ts` for why that, and only that, is
   * not a slow model, a long command or a person taking their time). Seen so for the whole time,
   * the actor is replaced once, which takes the work up as a restart would. Still so a whole
   * time later, the run is ended and the thread says so, so the next message starts a run.
   * True when this actor was replaced and has nothing more to do.
   */
  async #watch(harness: Harness, realm: RealmHost): Promise<boolean> {
    const first = !this.#watched;
    this.#watched = true;
    const flight = flightOf(await harness.inspect(context));
    const stored = await this.#stall.get();
    const now = this.#host.now();
    const found = verdict(flight, stored, now, STALLED_MS);
    if (found.kind === "clear") {
      if (stored !== undefined) await this.#stall.clear();
      return false;
    }
    // An actor that was only just loaded has not had its turn to take the work up: nothing is
    // running in it yet whatever the work is, so what it sees first is not held against the run.
    if (first || found.kind === "wait") return false;
    if (found.kind === "note") {
      await this.#stall.set(found.stall);
      return false;
    }
    const root = await this.#root(harness);
    const live = await harness.snapshot(LiveDoc, root.id, context);
    const line = JSON.stringify({
      thread: this.#id,
      ms: now - found.stall.since,
      tasks: flight.tasks,
      scheduling: (await harness.inspect(context)).scheduling,
      // What the run last did: the try at the model it was on, and its tool calls as they stood.
      generation: live?.generation === undefined ? null : { attempt: live.generation.attempt },
      tools: (live?.tools ?? []).map((tool) => `${tool.name}:${tool.status}`),
    });
    if (found.kind === "resume") {
      console.log(`[thread] stalled, taken up again ${line}`);
      await this.#stall.set(found.stall);
      await this.#replace({ harness, realm });
      return true;
    }
    console.log(`[thread] stalled, ended ${line}`);
    await this.#stall.clear();
    // What was stuck is kept with the thread: a log line is gone by the time anyone asks.
    await this.#stall.ended(now, flight).catch(this.#report);
    const ended = await this.#halt(root);
    const data: StallEntryData = {
      at: this.#host.now(),
      tasks: flight.tasks,
      submissions: flight.submissions,
    };
    await root.submit({ type: "write", entry: { kind: STALL_ENTRY, data } }, context);
    if (!ended) {
      await this.#replace({ harness, realm });
      return true;
    }
    await this.#rest(harness, realm);
    return false;
  }

  /**
   * Let go of this actor with its work where it is, as a process that ended would: the host
   * builds the next one over the same store, and a wake-up loads it at once. What was running
   * here has nothing running there, so a run marked to stop ends, and one that was not is taken
   * up from its last checkpoint. What this actor still holds is not waited for: closing the
   * harness waits for every call it has under way, and one of them may never end.
   */
  async #replace({ harness, realm }: Pick<Opened, "harness" | "realm">): Promise<void> {
    // A stream held here ends with the actor, without saying why: whoever has it asks again.
    for (const set of [...this.#streams.values()]) for (const end of [...set]) end(false);
    // A socket stays, and the actor that is loaded next tells it from a snapshot.
    this.#untell();
    this.#titling?.abort();
    this.#opened = undefined;
    this.#failed = false;
    this.#wake = undefined;
    clearInterval(this.#factsTimer);
    this.#factsTimer = undefined;
    await this.#host.reset();
    await this.#host.setAlarm(this.#host.now());
    // Its store is closed to it from here on, which is the point, and nothing to report.
    this.#replaced = true;
    void realm.dispose().catch(() => undefined);
    void harness.close(context).catch(() => undefined);
  }

  /** Unfinished runs stay pending in the store; the next process resumes them. */
  async close(): Promise<void> {
    // A stream held here ends with the actor, without saying why: whoever has it asks again.
    for (const set of [...this.#streams.values()]) for (const end of [...set]) end(false);
    this.#untell();
    const opened = this.#opened;
    this.#titling?.abort();
    this.#opened = undefined;
    this.#failed = false;
    clearInterval(this.#factsTimer);
    this.#factsTimer = undefined;
    this.#unwatchTracked?.();
    this.#unwatchTracked = undefined;
    if (opened === undefined) return;
    const { harness, realm } = await opened;
    await realm.dispose();
    await harness.close(context);
  }

  async fetch(request: Request): Promise<Response> {
    const began = this.#host.now();
    // Whether this call is the one that loads the thread, and how long that took it.
    const steps: { open?: number; quiet?: boolean } = {};
    try {
      return await this.#route(request, steps);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      this.#report(error);
      return json({ error: error instanceof Error ? error.message : String(error) }, 500);
    } finally {
      const answered = this.#host.now();
      try {
        if (steps.quiet !== true) await this.#rearm();
      } catch (error) {
        this.#report(error);
      }
      // A panel and the gateway wait for what they ask here: an answer that was slow is one
      // line of the log, with how much of it was loading the thread (on the call that did),
      // how much the answer itself and how much the look at when to be woken next.
      const ended = this.#host.now();
      if (ended - began >= SLOW_ANSWER_MS) {
        const fields = {
          thread: this.#id,
          path: new URL(request.url).pathname,
          ms: ended - began,
          ...steps,
          answer: answered - began - (steps.open ?? 0),
          rearm: ended - answered,
        };
        console.log(`[thread] slow answer ${JSON.stringify(fields)}`);
      }
    }
  }

  async #route(
    request: Request,
    steps: { open?: number; quiet?: boolean } = {},
  ): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);
    // Who may read the thread changed: the gateway names the people whose streams end. The
    // thread itself is not opened for this, nor for a leash.
    if (segments[0] === "cut" && request.method === "POST") {
      const { drop } = (await request.json()) as { drop?: unknown };
      const userIds = Array.isArray(drop) ? drop.filter((id) => typeof id === "string") : [];
      return json({ ok: true, ended: await this.#cut(userIds) });
    }
    // A stream of nothing, for as long as the person may read the thread: the gateway holds one
    // beside a stream it feeds itself, and ends that when this says `closed`.
    if (segments[0] === "leash" && request.method === "GET") {
      const userId = readCaller(request)?.user ?? null;
      if (userId === null) throw new HttpError(400, "A leash is a person's");
      return this.#held(userId, async () => () => {});
    }
    // One of the thread's attached files, as bytes: asked by the front for whoever may read
    // the thread, which it has checked. An operation would carry the bytes as JSON. Only the
    // file's store is read, so the thread is not opened for it. `HEAD` says what the file is,
    // and a `Range` reads only that piece of it: the front sends a large file a piece at a time.
    if (
      segments[0] === "attachments" &&
      segments[1] !== undefined &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      // Nothing of the thread is read or changed: when it wakes next is as it was, and is not
      // worked out again for each piece of a file.
      steps.quiet = true;
      const id = decodeURIComponent(segments[1]);
      const listed = MESSAGE_FILE_ID.test(id)
        ? (await this.#host.blobs.list(messageFilePrefix(id)))[0]
        : undefined;
      if (listed === undefined) throw new HttpError(404, "There is no such file in this thread");
      const headers = {
        "content-type": listed.contentType ?? "application/octet-stream",
        // The name, for whoever downloads it: `messageFileKey` keeps it encoded.
        "x-do-code-file-name": listed.key.slice(messageFilePrefix(id).length),
      };
      if (request.method === "HEAD") {
        return new Response(null, {
          headers: { ...headers, "content-length": String(listed.size) },
        });
      }
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("range") ?? "");
      const start = range === null ? 0 : Number(range[1]);
      const end = range === null ? listed.size - 1 : Math.min(Number(range[2]), listed.size - 1);
      if (range !== null && (start > end || end - start + 1 > ATTACHMENT_PIECE_BYTES)) {
        throw new HttpError(416, "That piece of the file cannot be sent");
      }
      if (range === null && listed.size > ATTACHMENT_PIECE_BYTES) {
        throw new HttpError(416, "A file this large is read a piece at a time");
      }
      const bytes =
        listed.size === 0
          ? new Uint8Array()
          : await this.#host.blobs.getRange(listed.key, start, end - start + 1);
      if (bytes === undefined) throw new HttpError(404, "There is no such file in this thread");
      return new Response(bytes as Uint8Array<ArrayBuffer>, {
        status: range === null ? 200 : 206,
        headers: {
          ...headers,
          "content-length": String(bytes.length),
          ...(range === null ? {} : { "content-range": `bytes ${start}-${end}/${listed.size}` }),
        },
      });
    }
    const loads = this.#opened === undefined;
    const asked = this.#host.now();
    const { realm, docs } = await this.#open();
    if (loads) steps.open = this.#host.now() - asked;
    // Loaded ahead of the call that needs it: the gateway asks while it is still checking a
    // new thread, so that setting it up does not wait for this.
    if (segments[0] === "warm" && request.method === "POST") return json({ ok: true });
    if (segments[0] === "ops" && segments[1] !== undefined && request.method === "POST") {
      return serveOp(realm, request, decodeURIComponent(segments[1]));
    }
    // A document of this thread's, for another actor of the deployment.
    if (segments[0] === "docs" && segments[1] !== undefined) {
      // A reading changes nothing that decides when the thread wakes next. The call that
      // loaded the thread still looks: a run may have been waiting for it.
      if (request.method === "GET" && !loads) steps.quiet = true;
      return serveDocs(docs, request, decodeURIComponent(segments[1]));
    }
    throw new HttpError(404, "Not found");
  }
}

export function createThreadActor(host: ActorHost, options: ThreadActorOptions): Actor {
  return new ThreadActor(host, options);
}

/** A caller for work a thread does with nobody behind it, such as a plugin's wake-up. */
export const threadPluginCaller = (threadId: string) => pluginCaller(threadId);
