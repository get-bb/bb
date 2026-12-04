import type {
  ClientTurnRequestId,
  DynamicTool,
  InstructionMode,
  PendingInteractionPayload,
  PendingInteractionResolution,
  PromptInput,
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
  instructionMode: InstructionMode;
}

/** `thread/start` as a function call: the host bridge's params without `cwd`. */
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
}

/** `thread/stop` as a function call. `activeTurnId` is bb's turn id. */
export interface PluginServerBridgeThreadStopParams {
  threadId: string;
  providerThreadId: string;
  intent: "interrupt";
  activeTurnId: string | null;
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

/**
 * What core hands a server-placed bridge. The directions a host bridge writes
 * to stdout arrive here as function calls.
 */
export interface PluginServerBridgeHost {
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
}

export interface PluginServerBridgeModelList {
  models: readonly PluginServerBridgeModel[];
}

export interface PluginServerBridge {
  threadStart(
    params: PluginServerBridgeThreadStartParams,
  ): Promise<PluginServerBridgeThreadIdentity>;
  threadResume(
    params: PluginServerBridgeThreadResumeParams,
  ): Promise<PluginServerBridgeThreadIdentity>;
  /** Resolves once the turn is accepted, like a host bridge's `turn/start`
   * response; the turn's output follows on `host.emit`. */
  turnStart(params: PluginServerBridgeTurnStartParams): Promise<void>;
  threadStop(
    params: PluginServerBridgeThreadStopParams,
  ): Promise<{ providerCheckpointId?: string }>;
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
