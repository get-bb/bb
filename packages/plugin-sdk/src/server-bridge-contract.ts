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
}

/**
 * A provider bridge that runs in the bb server process. The commands a host
 * bridge receives as JSON-RPC requests arrive as these calls; a rejected
 * promise is the request's error.
 */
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
  /** Called when the provider's registration is replaced or removed. */
  dispose?(): void | Promise<void>;
}

export type PluginServerBridgeFactory = (
  host: PluginServerBridgeHost,
) => PluginServerBridge;
