import type {
  ClientTurnRequestId,
  DynamicTool,
  DynamicToolNamespace,
  InstructionMode,
  PendingInteractionPayload,
  PendingInteractionResolution,
  PromptInput,
  ThreadSessionOption,
  ToolCallResponse,
} from "@bb/domain";
import type {
  BridgeExecutionOptions,
  ThreadDelta,
} from "@bb/provider-bridge-protocol";

/**
 * Where a provider's agent runs. `"host"` (the default) is the
 * `experimental_providerBridge` export of the plugin's `bb.host` artifact, run
 * by the host daemon of the thread's environment. `"server"` is
 * {@link PluginServerBridgeFactory}: the agent lives in the bb server process,
 * its threads need no environment and no machine, and it reaches machines only
 * through tool calls.
 */
export type PluginProviderPlacement = "host" | "server";

interface PluginServerBridgeSessionParams {
  threadId: string;
  options: BridgeExecutionOptions;
  dynamicTools: DynamicTool[];
  /** Every namespace of the thread's tool sources, sorted by name, also those
   * no tool in `dynamicTools` has right now. A bridge that groups its tools
   * can keep a group's place while its tools change. */
  dynamicToolNamespaces?: DynamicToolNamespace[];
  instructionMode: InstructionMode;
}

/**
 * `thread/start` as a function call: the host bridge's params without `cwd`.
 * bb also starts a thread again after its context was cleared; the provider
 * thread it gets then must hold none of the old one's messages.
 */
export type PluginServerBridgeThreadStartParams =
  PluginServerBridgeSessionParams;

/** `thread/resume` as a function call. */
export interface PluginServerBridgeThreadResumeParams extends PluginServerBridgeSessionParams {
  providerThreadId: string;
  providerThreadPrompted: boolean;
}

/** `turn/start` as a function call. */
export interface PluginServerBridgeTurnStartParams {
  threadId: string;
  providerThreadId: string;
  input: PromptInput[];
  clientRequestId: ClientTurnRequestId;
  options: BridgeExecutionOptions;
  /** The thread's dynamic tools as they are at this turn. `thread/start` and
   * `thread/resume` reach a server bridge once per session, and its session
   * outlives turns, so this is how a list that changed (a plugin loaded,
   * reloaded or disabled) reaches a thread that is already open. */
  dynamicTools: DynamicTool[];
  /** As in `thread/start`, as they are at this turn. */
  dynamicToolNamespaces?: DynamicToolNamespace[];
}

/**
 * `turn/steer` as a function call: a message for the turn that is running.
 * `expectedTurnId` is bb's id of that turn, as in `thread/stop`.
 */
export interface PluginServerBridgeTurnSteerParams extends PluginServerBridgeTurnStartParams {
  expectedTurnId: string;
}

/** `thread/stop` as a function call. `activeTurnId` is bb's turn id. */
export interface PluginServerBridgeThreadStopParams {
  threadId: string;
  providerThreadId: string;
  intent: "interrupt";
  activeTurnId: string | null;
}

export interface PluginServerBridgeBackgroundScriptStopParams {
  threadId: string;
  /** The `script.jobId` of the background task's item. */
  jobId: string;
}

/** One thread core held as working when the bridge registered. */
export interface PluginServerBridgeRecoverableThread {
  threadId: string;
  providerThreadId: string;
  /** The message core was waiting on an answer to, when it knows one. */
  clientRequestId: ClientTurnRequestId | null;
}

export interface PluginServerBridgeRecoverThreadsParams {
  threads: PluginServerBridgeRecoverableThread[];
}

export interface PluginServerBridgeRecoverThreadsResult {
  /** The threads whose work the bridge still has and will carry to its end. */
  inFlight: string[];
}

export interface PluginServerBridgeThreadIdentity {
  providerThreadId: string;
}

export interface PluginServerBridgeInteractionRequest {
  /** Withdraw just this request if a different client already answered. */
  signal?: AbortSignal;
  threadId: string;
  /** The bridge's own turn id as it vouched for it on a delta, or null for
   * the turn that is open now. */
  providerTurnId: string | null;
  payload: PendingInteractionPayload;
}

export interface PluginServerBridgeToolCallRequest {
  threadId: string;
  providerTurnId: string | null;
  /** The `providerItemId` of the tool item the bridge opened for this call. */
  callId: string;
  tool: string;
  arguments: unknown;
  /** Aborts the call when the bridge no longer waits for it (the agent's own
   * tool call was cancelled). Stopping the thread and the end of the turn
   * abort it without this. A call that detached from its request is not
   * aborted by it, as for a host bridge. */
  signal?: AbortSignal;
}

/** A file attached to a message of a thread, asked for by its input's
 * `path`. */
export interface PluginServerBridgeAttachmentRequest {
  threadId: string;
  /** The `path` of a `localImage` or `localFile` input item that is not on a
   * machine. */
  path: string;
  /** Read from this byte on; 0 when absent. */
  offset?: number;
  /** Read at most this many bytes; the rest of the file when absent. */
  length?: number;
}

export interface PluginServerBridgeAttachment {
  /** The name the file had when it was attached. */
  name: string;
  mimeType: string | null;
  /** The size of the whole file. */
  sizeBytes: number;
  /** The bytes asked for. */
  bytes: Uint8Array;
}

/** A file the agent read or made, to keep with a thread so that the person
 * can see it: a picture a tool showed the model, say. */
export interface PluginServerBridgeAttachmentWriteRequest {
  threadId: string;
  /** The name to keep it under; only its last part is used, made safe for
   * any file system. */
  name: string;
  mimeType: string | null;
  bytes: Uint8Array;
}

export interface PluginServerBridgeWrittenAttachment {
  /** Where core keeps it, among the attachments of the thread's project: the
   * `path` an `imageView` item names to show it. The same bytes under the
   * same name give the same path, so writing again is safe. */
  path: string;
}

export interface ExternalSessionIdentity {
  threadId: string;
  providerThreadId: string;
}

export type ExternalSessionEntry = {
  id: string;
  createdAt: number;
} & (
  | { role: "user"; text: string; author?: string }
  | { role: "assistant"; text: string }
  | {
      role: "tool";
      name: string;
      result: string;
      status: "completed" | "failed" | "interrupted";
    }
);

/** Only for personal instances. Bound to the registering server provider. */
export interface ExternalSessionHost {
  /** Validate the RPC caller, or the server owner for background work, on a personal instance. */
  assertOwner(userId?: string): void;
  /** Create one private, checkout-free project. Pass its saved ID on subsequent calls. */
  project(input: { name: string; projectId?: string }): string;
  /** Attach an existing session without sending anything. A draft ID must belong to this provider. */
  bind(input: {
    projectId: string;
    providerThreadId: string;
    threadId?: string;
    title: string;
    createdAt: number;
    archived: boolean;
  }): string;
  /** Appends previously unseen history quietly. A live provider item with this ID counts too. */
  replay(
    input: ExternalSessionIdentity & {
      entries: readonly ExternalSessionEntry[];
    },
  ): number;
  /** Mirror a confirmed state without stopping work or echoing the action. */
  reflect(
    input: ExternalSessionIdentity & {
      archived: boolean;
      title?: string;
      previousTitle?: string;
    },
  ): void;
  /** Invalidate a session after confirmed loss of read access. */
  revoke(input: ExternalSessionIdentity): void;
}

export interface ExternalSessionProvider {
  /** In a draft show only one of these two registrations at a time. Both must belong to this plugin. */
  pickerParentId?: string;
  /** Validate and bind a draft before accepting its first prompt. */
  prepare(input: {
    threadId: string;
    projectId: string;
    gitRemoteUrl: string | null;
    input: PromptInput[];
  }): Promise<void>;
  checkSend(input: ExternalSessionIdentity & { input: PromptInput[] }): void;
  /** Only direct archive commands arrive here. The provider owns any deferred write and Undo. */
  archive(
    input: ExternalSessionIdentity,
  ): Promise<{ deadline: number; notice: string; operationId: string }>;
  unarchive(input: ExternalSessionIdentity): Promise<void>;
}

/**
 * What core hands a server-placed bridge. The directions a host bridge writes
 * to stdout arrive here as function calls.
 */
export interface PluginServerBridgeHost {
  /** Provider-bound sync for sessions that also run outside bb. */
  externalSessions?: ExternalSessionHost;
  /** `thread/delta`: the same grammar a host bridge emits. A delta batch for
   * a thread with no open turn that opens one is how a bridge wakes a
   * thread by itself. */
  emit(threadId: string, deltas: readonly ThreadDelta[]): void;
  /** `interaction/request`: resolves with the user's answer, rejects when the
   * request is refused, the turn ends, or the thread is stopped. */
  requestInteraction(
    request: PluginServerBridgeInteractionRequest,
  ): Promise<PendingInteractionResolution>;
  /** `item/tool/call` for a bb-injected dynamic tool. */
  callTool(
    request: PluginServerBridgeToolCallRequest,
  ): Promise<ToolCallResponse>;
  /** Say that what `listModels` answers has changed, so that open model
   * pickers ask again. */
  modelsChanged(): void;
  /** The bytes of a file attached to one of the thread's messages. A host
   * bridge finds such a file on its machine; a server bridge has none, so
   * core reads it from where it keeps attachments. Rejects for a path that
   * is not an attachment of the thread's project. */
  readAttachment(
    request: PluginServerBridgeAttachmentRequest,
  ): Promise<PluginServerBridgeAttachment>;
  /** Keep a file with the thread, where core keeps the files attached to its
   * messages, for as long as the thread is kept. A server bridge has no
   * machine to put a picture on, so this is how an `imageView` item of
   * its can show one. Rejects for a file over the attachment size limit. */
  writeAttachment(
    request: PluginServerBridgeAttachmentWriteRequest,
  ): Promise<PluginServerBridgeWrittenAttachment>;
}

/**
 * A provider bridge that runs in the bb server process. The commands a host
 * bridge receives as JSON-RPC requests arrive as these calls; a rejected
 * promise is the request's error.
 */
/** One model as a server bridge offers it; the shape of a declared fallback
 * model, so the picker shows both the same way. */
export interface PluginServerBridgeModel {
  id: string;
  displayName: string;
  /** Underlying provider for a bridge that offers models from multiple sources. */
  routeProviderId?: string;
  /** Human-readable name for the picker; defaults to the route provider ID. */
  routeProviderLabel?: string;
  description: string;
  /** Lowest to highest. Non-empty. */
  supportedReasoningEfforts: readonly {
    reasoningEffort: string;
    description: string;
  }[];
  /** Must be one of `supportedReasoningEfforts`. */
  defaultReasoningEffort: string;
  /** At most one entry is the default; with none, the first is. */
  isDefault: boolean;
  /** The `bb/session-options` this model takes, with `value` as its default,
   * as a host bridge's `model/list` entry carries them: the new-thread
   * picker shows them and sends the choices as `options.sessionOptions` on
   * the thread's first commands. A thread that is running shows the options
   * its bridge last published as `bb/session-options` state. */
  sessionOptions?: readonly ThreadSessionOption[];
}

export interface PluginServerBridgeModelList {
  models: readonly PluginServerBridgeModel[];
  /** Models hidden from the primary dropdown unless already selected or matched
   * by search (for example, dated snapshots shadowed by an alias). */
  selectedOnlyModels?: readonly PluginServerBridgeModel[];
}

export interface PluginServerBridge {
  /** Opt into externally owned sessions. Clearing or silently replacing a session is prohibited. */
  externalSessions?: ExternalSessionProvider;
  /**
   * Opt into sent-message editing. Prepare an independent session ending just
   * before this accepted input. Do not switch the thread yet: bb can still
   * reject the edit. Only threadResume with the new identity activates it.
   */
  prepareMessageEdit?(params: {
    threadId: string;
    providerThreadId: string;
    clientRequestId: ClientTurnRequestId;
  }): Promise<PluginServerBridgeThreadIdentity>;
  /**
   * Opt into forking. Prepare an independent session for the new thread
   * `threadId` with the source session's history through
   * `providerCheckpointId`, which this bridge reported on a `turn.boundary`.
   * Without one, take the history through the last turn that has ended. The
   * source thread may be working and must not notice. Only threadResume with
   * the new identity activates the session, at the fork's first turn.
   */
  threadFork?(params: {
    threadId: string;
    sourceThreadId: string;
    sourceProviderThreadId: string;
    providerCheckpointId?: string;
  }): Promise<PluginServerBridgeThreadIdentity>;
  threadStart(
    params: PluginServerBridgeThreadStartParams,
  ): Promise<PluginServerBridgeThreadIdentity>;
  threadResume(
    params: PluginServerBridgeThreadResumeParams,
  ): Promise<PluginServerBridgeThreadIdentity>;
  /** Resolves once the turn is accepted, like a host bridge's `turn/start`
   * response; the turn's output follows on `host.emit`. */
  turnStart(params: PluginServerBridgeTurnStartParams): Promise<void>;
  /**
   * A message sent while a turn is running, to join that turn instead of
   * waiting for it to end. Resolves once the bridge holds the message, as a
   * host bridge's `turn/steer` response does. The bridge emits
   * `input.accepted` with the `clientRequestId` when the agent has the
   * message, into the turn it joined; until then bb shows the message as
   * sent and not yet read. If the turn has ended by the time the call
   * arrives, the bridge starts a turn with the message, as a host runtime
   * does with a steer whose turn is gone. A rejected promise refuses the
   * message. A bridge without this call cannot be steered: bb holds a
   * message sent to a working thread until the turn ends.
   */
  turnSteer?(params: PluginServerBridgeTurnSteerParams): Promise<void>;
  threadStop(
    params: PluginServerBridgeThreadStopParams,
  ): Promise<{ providerCheckpointId?: string }>;
  /**
   * Stop one background script the bridge reported as a `stoppable`
   * background task (`taskType: "local_script"`), and nothing else of the
   * thread. It is asked for by the `script.jobId` the bridge gave the task,
   * whether or not a turn is running, and also for a thread that has had no
   * turn since the server started. Resolves with whether the script was
   * running; the bridge then closes the task's item itself, as it does when
   * the script ends. A bridge without this call has no background script
   * that can be stopped by itself.
   */
  experimental_backgroundScriptStop?(
    params: PluginServerBridgeBackgroundScriptStopParams,
  ): Promise<{ stopped: boolean }>;
  /**
   * Called once when the bridge registers, with the threads core still holds
   * as working from before the server restarted; the list is empty when there
   * are none. A bridge that keeps its work durable carries each one on and
   * names it in `inFlight`; core ends the rest as interrupted by the restart.
   * Whatever else the bridge still has in flight, core no longer waits for,
   * so this call is also where a bridge stops such leftovers. A bridge without
   * this call has nothing to recover.
   *
   * For a thread in `inFlight` the bridge emits the open turn again from its
   * start, through its end, with the `providerItemId`s it used before the
   * restart. Core keeps the turn and item ids it already stored and drops
   * whatever part of that it already has, so the bridge needs no record of
   * how far its output got. `providerItemId`s must therefore be unique in a
   * thread and the same after a restart.
   */
  recoverThreads?(
    params: PluginServerBridgeRecoverThreadsParams,
  ): Promise<PluginServerBridgeRecoverThreadsResult>;
  /** Called when the provider's registration is replaced or removed. */
  /**
   * The models this provider offers now, asked each time a picker or a new
   * thread needs them: a server bridge has no machine to probe, so core asks
   * it instead and caches nothing. An empty list is a valid answer (nothing
   * is signed in, say). A bridge without this call offers its declared
   * `models.fallback`. A model id is handed back as `options.model` and core
   * does not check it against this list, so the bridge answers for a model it
   * no longer offers.
   */
  listModels?(): Promise<PluginServerBridgeModelList>;
  dispose?(): void | Promise<void>;
}

export type PluginServerBridgeFactory = (
  host: PluginServerBridgeHost,
) => PluginServerBridge;
