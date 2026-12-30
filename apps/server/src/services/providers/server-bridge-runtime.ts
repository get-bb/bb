import { randomUUID } from "node:crypto";
import {
  externalSessionHost,
  serverItemId,
  requirePersonalSession,
} from "./external-sessions.js";
import { performance } from "node:perf_hooks";
import {
  findLastRootStoredTurnStarted,
  findLatestUnresolvedClientTurnRequestIdAfterSequence,
  getLastStoredProviderThreadId,
  getThread,
  hasOtherPeople,
  hasStoredTurnCompleted,
  listStoredEventRows,
} from "@bb/db";
import {
  clientTurnRequestIdSchema,
  getThreadEventScopeTurnId,
  normalizeProviderThreadNameEvent,
  threadEventSchema,
  threadSessionOptionSchema,
  type AvailableModel,
  type ClientTurnRequestId,
  type DynamicTool,
  type DynamicToolNamespace,
  type InstructionMode,
  type PendingInteractionResolution,
  type PromptInput,
  type RuntimeThreadExecutionOptions,
  type ThreadEvent,
  type ToolCallResponse,
} from "@bb/domain";
import {
  THREAD_EVENT_GRAMMAR_RULES,
  ThreadEventGrammar,
  threadDeltaSchema,
  type BridgeExecutionOptions,
  type ThreadDelta,
} from "@bb/provider-bridge-protocol";
import { createDeltaAssembler } from "@bb/provider-bridge-protocol/assembler";
import type {
  experimental_PluginServerBridge as PluginServerBridge,
  experimental_PluginServerBridgeAttachmentRequest as PluginServerBridgeAttachmentRequest,
  experimental_PluginServerBridgeAttachmentWriteRequest as PluginServerBridgeAttachmentWriteRequest,
  experimental_PluginServerBridgeFactory as PluginServerBridgeFactory,
  experimental_PluginServerBridgeInteractionRequest as PluginServerBridgeInteractionRequest,
  experimental_PluginServerBridgeToolCallRequest as PluginServerBridgeToolCallRequest,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  ingestThreadEvents,
  withoutMutedMcpSignIns,
} from "../../internal/events.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  readAttachmentRange,
  storeThreadAttachment,
} from "../projects/attachments.js";
import { listOpenThreadBackgroundTasks } from "../threads/background-task-reconciliation.js";
import {
  runThreadPluginToolCall,
  unsupportedToolCallResponse,
} from "../plugins/thread-tool-call.js";
import { projectDeclaredModels } from "./plugin-provider-registration.js";
import {
  createReplayLedger,
  type ReplayLedger,
} from "./server-bridge-replay.js";

export const SERVER_PLACEMENT_HOST_ID = "bb-server";

interface ServerBridgeSessionArgs {
  dynamicTools: DynamicTool[];
  dynamicToolNamespaces: DynamicToolNamespace[];
  instructionMode: InstructionMode;
  instructions: string;
  options: RuntimeThreadExecutionOptions;
  threadId: string;
}

export interface ServerBridgeTurnArgs extends ServerBridgeSessionArgs {
  clientRequestId: ClientTurnRequestId;
  input: PromptInput[];
  providerThreadId: string | null;
  providerThreadPrompted: boolean;
}

export interface ServerBridgeSteerArgs extends ServerBridgeSessionArgs {
  clientRequestId: ClientTurnRequestId;
  expectedTurnId: string;
  input: PromptInput[];
}

export interface ServerBridgeRuntime {
  readonly externalSessions?: PluginServerBridge["externalSessions"];
  interruptExternalThread?(threadId: string): Promise<void>;
  readonly providerId: string;
  readonly steerable: boolean;
  readonly prepareMessageEdit: PluginServerBridge["prepareMessageEdit"];
  readonly threadFork: PluginServerBridge["threadFork"];
  dispose(): Promise<void>;
  hasSession(threadId: string): boolean;
  listModels(): Promise<{
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
  } | null>;
  recoverThreads(threadIds: readonly string[]): Promise<Set<string>>;
  resolveInteraction(args: {
    providerRequestId: string;
    resolution: PendingInteractionResolution;
  }): boolean;
  steerTurn(args: ServerBridgeSteerArgs): Promise<void>;
  /** Null when the provider cannot stop a single background script. */
  stopBackgroundScript(args: {
    jobId: string;
    threadId: string;
  }): Promise<{ stopped: boolean } | null>;
  stopThread(args: {
    threadId: string;
  }): Promise<{ providerCheckpointId: string | null }>;
  submitTurn(args: ServerBridgeTurnArgs): Promise<{ providerThreadId: string }>;
  whenEventsStored(): Promise<void>;
}

interface CreateServerBridgeRuntimeArgs {
  factory: PluginServerBridgeFactory;
  providerId: string;
  reportProblem: (message: string) => void;
}

interface Session {
  attached: boolean;
  providerThreadId: string;
}

interface PendingInteractionWaiter {
  reject: (error: Error) => void;
  resolve: (resolution: PendingInteractionResolution) => void;
  threadId: string;
}

const threadDeltasSchema = z.array(threadDeltaSchema);
const threadIdentitySchema = z.object({ providerThreadId: z.string().min(1) });
const sessionOptionsSchema = z.array(threadSessionOptionSchema).max(64);

function toBridgeOptions(
  options: RuntimeThreadExecutionOptions,
  instructions: string,
): BridgeExecutionOptions {
  return { ...options, instructions };
}

export function createServerBridgeRuntime(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: CreateServerBridgeRuntimeArgs,
): ServerBridgeRuntime {
  const { providerId } = args;
  const sessions = new Map<string, Session>();
  const activeTurnIds = new Map<string, string>();
  const interactionWaiters = new Map<string, PendingInteractionWaiter>();
  const toolCallAborts = new Map<string, Set<AbortController>>();
  const ledgers = new Map<string, ReplayLedger>();
  const grammar = new ThreadEventGrammar();
  let disposed = false;
  let personalSessions = false;
  let intake: Promise<void> = Promise.resolve();

  const assembler = createDeltaAssembler({
    providerId,
    stableItemId: serverItemId,
    onDeferredEvents: (threadId, events) => {
      acceptEvents(threadId, events);
    },
  });

  function ownedThreadSession(threadId: string): Session | null {
    if (personalSessions && hasOtherPeople(deps.db)) return null;
    const live = sessions.get(threadId);
    if (live !== undefined) {
      return live;
    }
    const thread = getThread(deps.db, threadId);
    if (
      thread === null ||
      thread.deletedAt !== null ||
      thread.providerId !== providerId
    ) {
      return null;
    }
    const providerThreadId = getLastStoredProviderThreadId(deps.db, threadId);
    if (providerThreadId === null) {
      return null;
    }
    const restored = { attached: false, providerThreadId };
    sessions.set(threadId, restored);
    return restored;
  }

  function isStoredOpenBackgroundTask(
    threadId: string,
    itemId: string,
  ): boolean {
    return listOpenThreadBackgroundTasks(deps.db, { threadId }).some(
      (item) => item.id === itemId,
    );
  }

  function stamp(
    event: ThreadEvent,
    threadId: string,
    providerThreadId: string,
  ): ThreadEvent {
    if ("providerThreadId" in event && !event.providerThreadId) {
      return { ...event, providerThreadId, threadId };
    }
    return { ...event, threadId };
  }

  function observeTurnState(event: ThreadEvent): void {
    if (event.type === "turn/started" && !event.parentToolCallId) {
      const turnId = getThreadEventScopeTurnId(event.scope);
      if (turnId !== undefined) {
        activeTurnIds.set(event.threadId, turnId);
        const session = sessions.get(event.threadId);
        if (session !== undefined) {
          session.attached = true;
        }
      }
      return;
    }
    if (event.type === "turn/completed") {
      const turnId = getThreadEventScopeTurnId(event.scope);
      if (
        turnId !== undefined &&
        activeTurnIds.get(event.threadId) === turnId
      ) {
        activeTurnIds.delete(event.threadId);
        endThreadRequests(
          event.threadId,
          new Error(`Turn ${turnId} ended before the request was answered`),
        );
      }
    }
  }

  function acceptEvents(threadId: string, events: ThreadEvent[]): void {
    if (disposed || events.length === 0) {
      return;
    }
    const session = ownedThreadSession(threadId);
    if (session === null) {
      args.reportProblem(
        `dropped ${events.length} event(s) for thread ${threadId}: it is not a thread of provider "${providerId}" with a provider session`,
      );
      return;
    }
    const accepted: ThreadEvent[] = [];
    for (const assembled of events) {
      const ledger = ledgers.get(threadId);
      const stamped =
        ledger === undefined
          ? stamp(assembled, threadId, session.providerThreadId)
          : ledger.admit(stamp(assembled, threadId, session.providerThreadId));
      if (ledger?.finished === true) {
        ledgers.delete(threadId);
      }
      if (stamped === null) {
        continue;
      }
      let verdict = grammar.observe(stamped);
      if (
        verdict.kind === "violation" &&
        verdict.rule === THREAD_EVENT_GRAMMAR_RULES.itemOpensBeforeDelta &&
        stamped.type === "item/backgroundTask/progress" &&
        isStoredOpenBackgroundTask(threadId, stamped.item.id)
      ) {
        // A background task outlives its turn, a stop of its thread and a
        // restart of the server, all of which empty the grammar's memory.
        grammar.adoptOpenItem(threadId, stamped.item.id);
        verdict = grammar.observe(stamped);
      }
      if (verdict.kind === "violation") {
        args.reportProblem(
          `dropped ${stamped.type} in thread ${threadId} (${verdict.rule}): ${verdict.reason}`,
        );
        continue;
      }
      const parsed = threadEventSchema.safeParse(
        normalizeProviderThreadNameEvent(stamped),
      );
      if (!parsed.success) {
        args.reportProblem(
          `dropped malformed ${stamped.type} in thread ${threadId}: ${parsed.error.message}`,
        );
        continue;
      }
      observeTurnState(parsed.data);
      accepted.push(parsed.data);
    }
    if (accepted.length === 0) {
      return;
    }
    const receivedAt = performance.now();
    intake = intake.then(async () => {
      try {
        await ingestThreadEvents(deps, {
          entries: withoutMutedMcpSignIns(
            deps,
            accepted.map((event, eventIndex) => ({
              envelope: { threadId, event },
              environmentId: null,
              eventIndex,
            })),
          ),
          logFields: { providerId },
          receivedAt,
          sourceHostId: null,
        });
      } catch (error) {
        deps.logger.error(
          { err: error, providerId, threadId },
          "Failed to store server-placed provider events",
        );
      }
    });
  }

  function endThreadRequests(threadId: string, error: Error): void {
    for (const [requestId, waiter] of interactionWaiters) {
      if (waiter.threadId === threadId) {
        interactionWaiters.delete(requestId);
        waiter.reject(error);
      }
    }
    const aborts = toolCallAborts.get(threadId);
    if (aborts !== undefined) {
      toolCallAborts.delete(threadId);
      for (const abort of aborts) {
        abort.abort(error);
      }
    }
  }

  function adoptStoredLastTurn(threadId: string): void {
    if (
      assembler.getOpenTurnId(threadId) !== undefined ||
      assembler.getLastTurnId(threadId) !== undefined
    ) {
      return;
    }
    const started = findLastRootStoredTurnStarted(deps.db, { threadId });
    if (
      started !== null &&
      hasStoredTurnCompleted(deps.db, { threadId, turnId: started.turnId })
    ) {
      assembler.adoptLastTurn(threadId, started.turnId);
    }
  }

  function resolveTurnId(
    threadId: string,
    providerTurnId: string | null,
  ): string | null {
    if (providerTurnId !== null) {
      return assembler.getBbTurnId(threadId, providerTurnId) ?? providerTurnId;
    }
    return activeTurnIds.get(threadId) ?? null;
  }

  async function requestInteraction(
    request: PluginServerBridgeInteractionRequest,
  ): Promise<PendingInteractionResolution> {
    const session = ownedThreadSession(request.threadId);
    if (session === null) {
      throw new Error(
        `Thread ${request.threadId} has no session on provider "${providerId}"`,
      );
    }
    const turnId = resolveTurnId(request.threadId, request.providerTurnId);
    if (turnId === null) {
      throw new Error(
        `Cannot route an interaction for thread ${request.threadId}: no turn is open`,
      );
    }
    const payload =
      request.payload.kind === "approval"
        ? {
            ...request.payload,
            subject: {
              ...request.payload.subject,
              itemId:
                assembler.getBbItemId(
                  request.threadId,
                  request.payload.subject.itemId,
                ) ?? request.payload.subject.itemId,
            },
          }
        : request.payload;
    await intake;
    request.signal?.throwIfAborted();
    if (disposed || activeTurnIds.get(request.threadId) !== turnId)
      throw new Error("This turn is no longer open");
    const providerRequestId = `server:${randomUUID()}`;
    const registered = deps.pendingInteractions.registerPendingInteraction({
      interaction: {
        threadId: request.threadId,
        turnId,
        providerId,
        providerThreadId: session.providerThreadId,
        providerRequestId,
        payload,
      },
    });
    if (registered.outcome === "rejected") {
      throw new Error(registered.reason);
    }
    return new Promise<PendingInteractionResolution>((resolve, reject) => {
      const withdraw = () => {
        if (!interactionWaiters.delete(providerRequestId)) return;
        deps.pendingInteractions.interruptWithdrawnProviderRequest({
          threadId: request.threadId,
          providerId,
          providerThreadId: session.providerThreadId,
          providerRequestId,
          reason: "The provider withdrew this request",
        });
        reject(new Error("Request withdrawn by provider"));
      };
      const cleanup = () =>
        request.signal?.removeEventListener("abort", withdraw);
      interactionWaiters.set(providerRequestId, {
        reject: (error) => {
          cleanup();
          reject(error);
        },
        resolve: (result) => {
          cleanup();
          resolve(result);
        },
        threadId: request.threadId,
      });
      request.signal?.addEventListener("abort", withdraw, { once: true });
      if (request.signal?.aborted) withdraw();
    });
  }

  async function callTool(
    request: PluginServerBridgeToolCallRequest,
  ): Promise<ToolCallResponse> {
    const thread = getThread(deps.db, request.threadId);
    if (thread === null || thread.providerId !== providerId) {
      throw new Error(
        `Thread ${request.threadId} is not a thread of provider "${providerId}"`,
      );
    }
    const abort = new AbortController();
    const aborts = toolCallAborts.get(thread.id) ?? new Set();
    aborts.add(abort);
    toolCallAborts.set(thread.id, aborts);
    const { signal } = request;
    const abandon = (): void => {
      abort.abort(signal?.reason);
    };
    signal?.addEventListener("abort", abandon, { once: true });
    if (signal?.aborted === true) {
      abandon();
    }
    try {
      await intake;
      const response = runThreadPluginToolCall(deps, {
        arguments: request.arguments,
        callId:
          assembler.getBbItemId(thread.id, request.callId) ?? request.callId,
        roundTrip: abort.signal,
        thread,
        tool: request.tool,
      });
      return response === null
        ? unsupportedToolCallResponse(request.tool)
        : await response;
    } finally {
      signal?.removeEventListener("abort", abandon);
      aborts.delete(abort);
    }
  }

  function ownThread(threadId: string) {
    const thread = getThread(deps.db, threadId);
    if (thread === null || thread.providerId !== providerId) {
      throw new Error(
        `Thread ${threadId} is not a thread of provider "${providerId}"`,
      );
    }
    return thread;
  }

  async function writeAttachment(
    request: PluginServerBridgeAttachmentWriteRequest,
  ) {
    const thread = ownThread(request.threadId);
    return storeThreadAttachment(deps.db, deps.config.dataDir, {
      projectId: thread.projectId,
      threadId: thread.id,
      name: request.name,
      mimeType: request.mimeType,
      bytes: request.bytes,
    });
  }

  async function readAttachment(request: PluginServerBridgeAttachmentRequest) {
    const thread = ownThread(request.threadId);
    return readAttachmentRange(
      deps.db,
      deps.config.dataDir,
      thread.projectId,
      request.path,
      request,
    );
  }

  const bridge: PluginServerBridge = args.factory({
    externalSessions: externalSessionHost(
      deps,
      providerId,
      () =>
        !disposed &&
        deps.providerRegistry.get(providerId)?.serverBridge
          ?.externalSessions !== undefined,
      (threadId) => {
        endThreadRequests(
          threadId,
          new Error("Provider session access revoked"),
        );
        sessions.delete(threadId);
        activeTurnIds.delete(threadId);
        ledgers.delete(threadId);
      },
    ),
    emit(threadId: string, deltas: readonly ThreadDelta[]): void {
      const parsed = threadDeltasSchema.safeParse(deltas);
      if (!parsed.success) {
        args.reportProblem(
          `dropped a malformed thread/delta batch for thread ${threadId}: ${parsed.error.message}`,
        );
        return;
      }
      if (ownedThreadSession(threadId) === null) {
        args.reportProblem(
          `dropped a thread/delta batch for thread ${threadId}: it is not a thread of provider "${providerId}" with a provider session`,
        );
        return;
      }
      adoptStoredLastTurn(threadId);
      acceptEvents(
        threadId,
        assembler.assemble({ threadId, deltas: parsed.data }),
      );
    },
    requestInteraction,
    callTool,
    readAttachment,
    writeAttachment,
    modelsChanged(): void {
      if (!disposed) {
        deps.hub.notifySystem(["provider-registrations-changed"]);
      }
    },
  });

  personalSessions = bridge.externalSessions !== undefined;
  const prepareEdit = bridge.prepareMessageEdit?.bind(bridge);
  const fork = bridge.threadFork?.bind(bridge);

  function resetAssembly(threadId: string): void {
    acceptEvents(
      threadId,
      assembler.assemble({ threadId, deltas: [{ kind: "session.reset" }] }),
    );
    grammar.clearThread(threadId);
    ledgers.delete(threadId);
  }

  function adoptStoredOpenTurn(threadId: string): ReplayLedger | null {
    const started = findLastRootStoredTurnStarted(deps.db, { threadId });
    if (
      started === null ||
      hasStoredTurnCompleted(deps.db, { threadId, turnId: started.turnId })
    ) {
      return null;
    }
    const ledger = createReplayLedger({
      turnId: started.turnId,
      rows: listStoredEventRows(deps.db, {
        threadId,
        afterSequence: started.sequence - 1,
      }).filter((row) => row.turnId === started.turnId),
    });
    const itemIds = ledger.itemIds();
    assembler.adoptOpenTurn(threadId, started.turnId);
    grammar.adoptOpenTurn(threadId, {
      turnId: started.turnId,
      openItemIds: itemIds.open,
      settledItemIds: itemIds.settled,
    });
    activeTurnIds.set(threadId, started.turnId);
    ledgers.set(threadId, ledger);
    return ledger;
  }

  function announceIdentity(threadId: string, providerThreadId: string): void {
    sessions.set(threadId, { attached: true, providerThreadId });
    acceptEvents(threadId, [
      {
        type: "thread/identity",
        threadId,
        providerThreadId,
        scope: { kind: "thread" },
      },
    ]);
  }

  return {
    providerId,
    steerable: bridge.turnSteer !== undefined,
    ...(bridge.externalSessions
      ? {
          externalSessions: bridge.externalSessions,
          async interruptExternalThread(threadId: string) {
            requirePersonalSession(deps);
            const session = ownedThreadSession(threadId);
            const activeTurnId = activeTurnIds.get(threadId);
            if (
              !session ||
              !activeTurnId ||
              getLastStoredProviderThreadId(deps.db, threadId) !==
                session.providerThreadId
            )
              throw new Error("No confirmed foreground turn to interrupt");
            await bridge.threadStop({
              threadId,
              providerThreadId: session.providerThreadId,
              activeTurnId,
              intent: "interrupt",
            });
            await intake;
          },
        }
      : {}),
    prepareMessageEdit:
      prepareEdit === undefined
        ? undefined
        : async (params) =>
            threadIdentitySchema.parse(await prepareEdit(params)),
    threadFork:
      fork === undefined
        ? undefined
        : async (params) => threadIdentitySchema.parse(await fork(params)),

    hasSession(threadId) {
      return (
        sessions.get(threadId)?.attached === true || activeTurnIds.has(threadId)
      );
    },

    whenEventsStored() {
      return intake;
    },

    async listModels() {
      if (bridge.listModels === undefined) {
        return null;
      }
      const listed = await bridge.listModels();
      const projectList = (entries: typeof listed.models): AvailableModel[] =>
        projectDeclaredModels(entries).map((model, index) => {
          const offered = entries[index]?.sessionOptions;
          if (offered === undefined) {
            return model;
          }
          const parsed = sessionOptionsSchema.safeParse(offered);
          if (!parsed.success) {
            args.reportProblem(
              `dropped the malformed session options of model "${model.id}": ${parsed.error.message}`,
            );
            return model;
          }
          return { ...model, sessionOptions: parsed.data };
        });
      const models = projectList(listed.models);
      const selectedOnlyModels = projectList(listed.selectedOnlyModels ?? []);
      if (models.length > 0 && !models.some((model) => model.isDefault)) {
        models[0] = { ...models[0]!, isDefault: true };
      }
      return { models, selectedOnlyModels };
    },

    async recoverThreads(threadIds) {
      const recover = bridge.recoverThreads?.bind(bridge);
      if (recover === undefined) {
        return new Set();
      }
      const candidates = new Map<
        string,
        { providerThreadId: string; clientRequestId: string | null }
      >();
      for (const threadId of threadIds) {
        const session = ownedThreadSession(threadId);
        if (session === null || session.attached) {
          continue;
        }
        resetAssembly(threadId);
        const ledger = adoptStoredOpenTurn(threadId);
        candidates.set(threadId, {
          providerThreadId: session.providerThreadId,
          clientRequestId:
            ledger?.clientRequestIds.at(0) ??
            findLatestUnresolvedClientTurnRequestIdAfterSequence(deps.db, {
              afterSequence: 0,
              threadId,
            }),
        });
      }
      let inFlight: Set<string>;
      try {
        const result = await recover({
          threads: [...candidates].map(([threadId, candidate]) => ({
            threadId,
            providerThreadId: candidate.providerThreadId,
            clientRequestId:
              candidate.clientRequestId === null
                ? null
                : clientTurnRequestIdSchema.parse(candidate.clientRequestId),
          })),
        });
        inFlight = new Set(
          result.inFlight.filter((threadId) => candidates.has(threadId)),
        );
      } catch (error) {
        args.reportProblem(
          `could not recover threads after a restart: ${error instanceof Error ? error.message : String(error)}`,
        );
        inFlight = new Set();
      }
      for (const [threadId, candidate] of candidates) {
        if (inFlight.has(threadId)) {
          sessions.set(threadId, {
            attached: true,
            providerThreadId: candidate.providerThreadId,
          });
          continue;
        }
        resetAssembly(threadId);
        activeTurnIds.delete(threadId);
      }
      await intake;
      return inFlight;
    },

    async submitTurn(turn) {
      if (bridge.externalSessions) {
        requirePersonalSession(deps);
        if (
          turn.providerThreadId === null ||
          turn.providerThreadId !==
            getLastStoredProviderThreadId(deps.db, turn.threadId)
        )
          throw new Error("Missing or changed external session");
        bridge.externalSessions.checkSend({
          threadId: turn.threadId,
          providerThreadId: turn.providerThreadId,
          input: turn.input,
        });
      }
      const options = toBridgeOptions(turn.options, turn.instructions);
      let session = sessions.get(turn.threadId);
      if (
        session === undefined ||
        !session.attached ||
        session.providerThreadId !== turn.providerThreadId
      ) {
        resetAssembly(turn.threadId);
        const construction = {
          threadId: turn.threadId,
          options,
          dynamicTools: turn.dynamicTools,
          dynamicToolNamespaces: turn.dynamicToolNamespaces,
          instructionMode: turn.instructionMode,
        };
        const identity =
          turn.providerThreadId === null
            ? await bridge.threadStart(construction)
            : await bridge.threadResume({
                ...construction,
                providerThreadId: turn.providerThreadId,
                providerThreadPrompted: turn.providerThreadPrompted,
              });
        if (identity.providerThreadId !== turn.providerThreadId) {
          if (bridge.externalSessions)
            throw new Error("Cannot switch external sessions");
          announceIdentity(turn.threadId, identity.providerThreadId);
        }
        session = {
          attached: true,
          providerThreadId: identity.providerThreadId,
        };
        sessions.set(turn.threadId, session);
      }
      await bridge.turnStart({
        threadId: turn.threadId,
        providerThreadId: session.providerThreadId,
        input: turn.input,
        clientRequestId: turn.clientRequestId,
        options,
        dynamicTools: turn.dynamicTools,
        dynamicToolNamespaces: turn.dynamicToolNamespaces,
      });
      return { providerThreadId: session.providerThreadId };
    },

    async steerTurn(steer) {
      const session = sessions.get(steer.threadId);
      if (bridge.turnSteer === undefined || session?.attached !== true) {
        throw new Error(
          `Thread ${steer.threadId} has no running turn on provider "${providerId}" to steer`,
        );
      }
      if (bridge.externalSessions) {
        requirePersonalSession(deps);
        if (
          session.providerThreadId !==
          getLastStoredProviderThreadId(deps.db, steer.threadId)
        )
          throw new Error("Changed external session");
        bridge.externalSessions.checkSend({
          threadId: steer.threadId,
          providerThreadId: session.providerThreadId,
          input: steer.input,
        });
      }
      await bridge.turnSteer({
        threadId: steer.threadId,
        providerThreadId: session.providerThreadId,
        input: steer.input,
        clientRequestId: steer.clientRequestId,
        dynamicTools: steer.dynamicTools,
        dynamicToolNamespaces: steer.dynamicToolNamespaces,
        options: toBridgeOptions(steer.options, steer.instructions),
        expectedTurnId: steer.expectedTurnId,
      });
    },

    async stopThread({ threadId }) {
      if (bridge.externalSessions) return { providerCheckpointId: null };
      endThreadRequests(threadId, new Error("Thread stopped"));
      const session = sessions.get(threadId);
      const activeTurnId = activeTurnIds.get(threadId) ?? null;
      if (
        session === undefined ||
        (!session.attached && activeTurnId === null)
      ) {
        return { providerCheckpointId: null };
      }
      const result = await bridge.threadStop({
        threadId,
        providerThreadId: session.providerThreadId,
        intent: "interrupt",
        activeTurnId,
      });
      resetAssembly(threadId);
      sessions.delete(threadId);
      activeTurnIds.delete(threadId);
      await intake;
      return { providerCheckpointId: result.providerCheckpointId ?? null };
    },

    async stopBackgroundScript({ jobId, threadId }) {
      if (bridge.experimental_backgroundScriptStop === undefined) {
        return null;
      }
      const result = await bridge.experimental_backgroundScriptStop({
        threadId,
        jobId,
      });
      await intake;
      return { stopped: result.stopped };
    },

    resolveInteraction({ providerRequestId, resolution }) {
      const waiter = interactionWaiters.get(providerRequestId);
      if (waiter === undefined) {
        return false;
      }
      interactionWaiters.delete(providerRequestId);
      waiter.resolve(resolution);
      return true;
    },

    async dispose() {
      disposed = true;
      const error = new Error(`Provider "${providerId}" was unregistered`);
      for (const threadId of new Set(
        [...interactionWaiters.values()].map((waiter) => waiter.threadId),
      )) {
        endThreadRequests(threadId, error);
      }
      for (const threadId of [...toolCallAborts.keys()]) {
        endThreadRequests(threadId, error);
      }
      sessions.clear();
      await bridge.dispose?.();
      await intake;
    },
  };
}
