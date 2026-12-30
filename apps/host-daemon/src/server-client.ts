import { randomUUID } from "node:crypto";
import pRetry, { AbortError } from "p-retry";
import { z } from "zod";
import {
  DAEMON_EVENT_BATCH_ID_HEADER,
  DAEMON_EVENT_SOCKET_HEADER,
  DAEMON_EVENT_SOCKET_LIMIT,
  HOST_DAEMON_PROTOCOL_VERSION,
  SERVER_MOVED_ERROR_CODE,
  serverMovedErrorDetailsSchema,
  hostDaemonEventBatchResponseSchema,
  hostDaemonInteractiveInterruptResponseSchema,
  hostDaemonInteractiveRequestResponseSchema,
  hostDaemonInteractiveWithdrawResponseSchema,
  hostDaemonSessionOpenResponseSchema,
  hostDaemonSkillTreeManifestSchema,
  hostDaemonToolCallResponseSchema,
  type HostDaemonInteractiveInterruptResponse,
  type HostDaemonInteractiveRequestKey,
  type HostDaemonInteractiveRequestResponse,
  type HostDaemonInteractiveWithdrawRequest,
  type HostDaemonInteractiveWithdrawResponse,
  type HostDaemonActiveThread,
  type HostDaemonOpenThreadWork,
  type HostDaemonEventBatchRequest,
  type HostDaemonEventEnvelope,
  groupHostDaemonEvents,
  type HostDaemonInteractiveInterruptRequest,
  type HostDaemonInteractiveRequest,
  type HostDaemonLoadedEnvironment,
  type HostDaemonProjectAttachmentContentQuery,
  type HostDaemonSessionOpenRequest,
  type HostDaemonSessionOpenResponse,
  type HostDaemonToolCallRequest,
  type HostDaemonToolCallResponse,
  type HostDaemonSkillTreeContentRequest,
  type HostDaemonSkillTreeManifest,
} from "@bb/host-daemon-contract";
import { HOST_ARTIFACT_MAX_BYTES } from "@bb/host-daemon-contract/protocol";
import type {
  HostMachineFacts,
  PendingInteractionCreate,
  ToolCallRequest,
} from "@bb/domain";
import type { HostDaemonLogger } from "./logger.js";
import { usesConnect, type ServerRouteTarget } from "./server-routes.js";
import type { EventPostResult } from "./event-sink.js";
import { runtimeErrorLogFields } from "./error-utils.js";
import { resolveHostPlatform } from "./host-platform.js";
import type {
  FetchedProjectAttachment,
  FetchProjectAttachmentArgs,
} from "./project-attachments.js";

interface JsonRecord {
  readonly [key: string]: unknown;
}

const serverMovedResponseDetailsSchema = z.object({
  serverUrl: serverMovedErrorDetailsSchema.shape.serverUrl,
  toHostName: serverMovedErrorDetailsSchema.shape.toHostName,
  movedAt: serverMovedErrorDetailsSchema.shape.movedAt,
  headers: z.record(z.string(), z.string()).optional(),
});

export type ServerMovedResponseDetails = z.infer<
  typeof serverMovedResponseDetailsSchema
>;

interface ApiErrorResponseBody {
  code: string;
  message: string;
  protocolUpdateRetryRequested: boolean;
  retryable?: boolean;
  serverMoved: ServerMovedResponseDetails | null;
}

interface ServerResponseErrorArgs {
  action: string;
  bodyMessage: string | null;
  code: string | null;
  protocolUpdateRetryRequested?: boolean;
  retryable: boolean;
  serverMoved?: ServerMovedResponseDetails | null;
  status: number;
  statusText: string;
}

export class ServerResponseError extends Error {
  readonly action: string;
  readonly bodyMessage: string | null;
  readonly code: string | null;
  readonly protocolUpdateRetryRequested: boolean;
  readonly retryable: boolean;
  readonly serverMoved: ServerMovedResponseDetails | null;
  readonly status: number;
  readonly statusText: string;

  constructor(args: ServerResponseErrorArgs) {
    const detail = args.bodyMessage ? ` - ${args.bodyMessage}` : "";
    super(
      `Failed to ${args.action}: ${args.status} ${args.statusText}${detail}`,
    );
    this.name = "ServerResponseError";
    this.action = args.action;
    this.bodyMessage = args.bodyMessage;
    this.code = args.code;
    this.protocolUpdateRetryRequested =
      args.protocolUpdateRetryRequested ?? false;
    this.retryable = args.retryable;
    this.serverMoved = args.serverMoved ?? null;
    this.status = args.status;
    this.statusText = args.statusText;
  }
}

function isJsonRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toJsonRecord(value: unknown): JsonRecord | null {
  return isJsonRecord(value) ? value : null;
}

function parseApiErrorResponseBody(text: string): ApiErrorResponseBody | null {
  if (text.trim() === "") {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  const record = toJsonRecord(parsed);
  if (
    !record ||
    typeof record.code !== "string" ||
    typeof record.message !== "string"
  ) {
    return null;
  }

  const details = toJsonRecord(record.details);
  const protocolUpdateRetryRequested = details?.retryUpdate === true;
  const serverMoved =
    record.code === SERVER_MOVED_ERROR_CODE
      ? (serverMovedResponseDetailsSchema.safeParse(details).data ?? null)
      : null;

  if (typeof record.retryable === "boolean") {
    return {
      code: record.code,
      message: record.message,
      protocolUpdateRetryRequested,
      retryable: record.retryable,
      serverMoved,
    };
  }

  return {
    code: record.code,
    message: record.message,
    protocolUpdateRetryRequested,
    serverMoved,
  };
}

async function readApiErrorResponseBody(
  response: Response,
): Promise<ApiErrorResponseBody | null> {
  try {
    return parseApiErrorResponseBody(await response.text());
  } catch {
    return null;
  }
}

function defaultRetryableForStatus(status: number): boolean {
  return status < 400 || status >= 500;
}

function toRetryControlError(error: ServerResponseError): Error {
  return error.retryable ? error : new AbortError(error);
}

export type FetchFn = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

interface CreateServerClientOptions {
  target: () => ServerRouteTarget;
  guardedDownloadTarget: () => ServerRouteTarget | null;
  hasMachineCredential: () => boolean;
  machineFacts: () => Promise<HostMachineFacts | null>;
  hostKey: string;
  logger: HostDaemonLogger;
  getSessionId: () => string;
  sendEventBatch?: (
    sessionId: string,
    requestId: string,
    groups: string,
  ) => Promise<Response | undefined> | undefined;
  beforeInteractiveRequestRegistrationAttempt?: () => Promise<void>;
  fetchFn?: FetchFn;
}

interface OpenSessionArgs {
  hostId: string;
  hostName: string;
  dataDir: string;
  instanceId: string;
  localApiPort: number | null;
  turnCommandThreadIds: string[];
  activeThreads: HostDaemonActiveThread[] | Promise<HostDaemonActiveThread[]>;
  openThreadWork: HostDaemonOpenThreadWork[];
  undeliveredEventThreadIds: string[];
  loadedEnvironments:
    | HostDaemonLoadedEnvironment[]
    | Promise<HostDaemonLoadedEnvironment[]>;
  runningTerminalIds: string[];
}

export interface ServerClient {
  openSession(args: OpenSessionArgs): Promise<HostDaemonSessionOpenResponse>;
  fetchProjectAttachment(
    args: FetchProjectAttachmentArgs,
  ): Promise<FetchedProjectAttachment>;
  fetchSkillTreeManifest(
    treeHash: string,
  ): Promise<HostDaemonSkillTreeManifest>;
  fetchSkillTreeContent(
    treeHash: string,
    paths: readonly string[],
  ): Promise<AsyncIterable<Uint8Array>>;
  fetchPluginHostArtifact(args: {
    pluginId: string;
    digest: string;
    expectedByteLength: number;
  }): Promise<AsyncIterable<Uint8Array>>;
  pendingEventBatchId?(event: HostDaemonEventEnvelope): string | undefined;
  postEvents(events: HostDaemonEventEnvelope[]): Promise<EventPostResult>;
  callTool(
    request: ToolCallRequest,
    signal?: AbortSignal,
  ): Promise<HostDaemonToolCallResponse>;
  registerInteractiveRequest(
    request: PendingInteractionCreate,
  ): Promise<HostDaemonInteractiveRequestResponse>;
  interruptInteractiveRequests(args: {
    providerId: string;
    reason: string;
    threadIds: readonly string[];
  }): Promise<HostDaemonInteractiveInterruptResponse>;
  withdrawInteractiveRequest(args: {
    reason: string;
    request: HostDaemonInteractiveRequestKey;
  }): Promise<HostDaemonInteractiveWithdrawResponse>;
}

const INTERACTIVE_REQUEST_REGISTRATION_RETRIES = 5;

export function usesSecureInternalFetchTransport(serverUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(serverUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") {
    return true;
  }

  return (
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "::1"
  );
}

function parseContentLength(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

function validateProjectAttachmentContentLength(
  args: FetchProjectAttachmentArgs,
  contentLength: number,
): void {
  if (
    args.expectedSizeBytes !== undefined &&
    contentLength !== args.expectedSizeBytes
  ) {
    throw new Error(
      `Project attachment size mismatch: expected ${args.expectedSizeBytes} bytes, received ${contentLength}`,
    );
  }
  if (contentLength > args.maxBytes) {
    throw new Error(
      `Project attachment exceeds ${args.maxBytes} byte limit: received ${contentLength}`,
    );
  }
}

export async function* responseContent(
  response: Response,
): AsyncGenerator<Uint8Array> {
  if (response.body) yield* response.body;
}

function assertHostArtifactContentLength(
  response: Response,
  expectedByteLength: number,
): void {
  const contentLength = parseContentLength(
    response.headers.get("content-length"),
  );
  if (contentLength === null) {
    return;
  }
  if (contentLength > HOST_ARTIFACT_MAX_BYTES) {
    throw new Error(
      `Host artifact exceeds the ${HOST_ARTIFACT_MAX_BYTES} byte limit`,
    );
  }
  if (contentLength !== expectedByteLength) {
    throw new Error(
      `Host artifact length mismatch: expected ${expectedByteLength}, received ${contentLength}`,
    );
  }
}

export function createServerClient(
  options: CreateServerClientOptions,
): ServerClient {
  const fetchFn = options.fetchFn ?? fetch;

  let eventSocketSession: string | null = null;
  const pendingBatches = new WeakMap<
    HostDaemonEventEnvelope,
    { id: string; groups: string }
  >();
  function requireSessionId(): string {
    const sessionId = options.getSessionId();
    if (!sessionId) {
      throw new Error("Server session is not open");
    }
    return sessionId;
  }

  function headers(target: ServerRouteTarget): HeadersInit {
    return {
      authorization: `Bearer ${options.hostKey}`,
      "content-type": "application/json",
      ...target.headers,
    };
  }

  function buildInternalUrl(
    target: ServerRouteTarget,
    pathname: string,
    query?: Record<string, string | undefined>,
  ): string {
    const url = new URL(`/internal${pathname}`, target.url);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) {
          url.searchParams.set(key, value);
        }
      }
    }
    return url.toString();
  }

  function fetchActive(
    pathname: string,
    init: RequestInit,
    batchId?: string,
  ): Promise<Response> {
    const target = options.target();
    return fetchFn(buildInternalUrl(target, pathname), {
      ...init,
      headers: batchId
        ? { ...headers(target), [DAEMON_EVENT_BATCH_ID_HEADER]: batchId }
        : headers(target),
    });
  }

  async function createResponseError(
    action: string,
    response: Response,
  ): Promise<ServerResponseError> {
    const body = await readApiErrorResponseBody(response);
    return new ServerResponseError({
      action,
      bodyMessage: body?.message ?? null,
      code: body?.code ?? null,
      protocolUpdateRetryRequested: body?.protocolUpdateRetryRequested ?? false,
      retryable: body?.retryable ?? defaultRetryableForStatus(response.status),
      serverMoved: body?.serverMoved ?? null,
      status: response.status,
      statusText: response.statusText,
    });
  }

  return {
    async openSession(
      args: OpenSessionArgs,
    ): Promise<HostDaemonSessionOpenResponse> {
      const target = options.target();
      const payload: HostDaemonSessionOpenRequest = {
        hostId: args.hostId,
        instanceId: args.instanceId,
        hostName: args.hostName,
        hasMachineCredential: options.hasMachineCredential(),
        platform: resolveHostPlatform(),
        machine: await options.machineFacts(),
        dataDir: args.dataDir,
        localApiPort: args.localApiPort,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        turnCommandThreadIds: args.turnCommandThreadIds,
        activeThreads: await args.activeThreads,
        openThreadWork: args.openThreadWork,
        undeliveredEventThreadIds: args.undeliveredEventThreadIds,
        loadedEnvironments: await args.loadedEnvironments,
        runningTerminalIds: args.runningTerminalIds,
        route: target.route,
      };
      const response = await fetchFn(
        buildInternalUrl(target, "/session/open"),
        {
          method: "POST",
          headers: headers(target),
          body: JSON.stringify(payload),
        },
      );

      if (response.status !== 201) {
        throw await createResponseError("open session", response);
      }

      const session = hostDaemonSessionOpenResponseSchema.parse(
        await response.json(),
      );
      eventSocketSession =
        response.headers.get(DAEMON_EVENT_SOCKET_HEADER) === "v1"
          ? session.sessionId
          : null;
      return session;
    },

    async fetchProjectAttachment(
      args: FetchProjectAttachmentArgs,
    ): Promise<FetchedProjectAttachment> {
      const target = options.guardedDownloadTarget();
      if (target === null) {
        throw new AbortError(
          `Refusing to fetch project attachment over insecure server URL: ${options.target().url}`,
        );
      }

      const query: HostDaemonProjectAttachmentContentQuery = {
        sessionId: requireSessionId(),
        threadId: args.threadId,
        projectId: args.projectId,
        path: args.path,
      };
      const response = await fetchFn(
        buildInternalUrl(target, "/session/project-attachment-content", query),
        {
          method: "GET",
          headers: headers(target),
        },
      );

      if (!response.ok) {
        throw await createResponseError("fetch project attachment", response);
      }

      const contentLength = parseContentLength(
        response.headers.get("content-length"),
      );
      if (contentLength !== null) {
        try {
          validateProjectAttachmentContentLength(args, contentLength);
        } catch (error) {
          await response.body?.cancel().catch(() => undefined);
          throw error;
        }
      }

      const encoding = response.headers.get("content-encoding")?.toLowerCase();
      return {
        content: responseContent(response),
        sizeBytes:
          encoding === undefined || encoding === "identity"
            ? contentLength
            : null,
      };
    },

    async fetchSkillTreeManifest(
      treeHash: string,
    ): Promise<HostDaemonSkillTreeManifest> {
      const response = await fetchActive(
        `/skills/tree/${encodeURIComponent(treeHash)}`,
        { method: "GET" },
      );
      if (!response.ok) {
        throw await createResponseError("fetch skill tree manifest", response);
      }
      return hostDaemonSkillTreeManifestSchema.parse(await response.json());
    },

    async fetchSkillTreeContent(
      treeHash: string,
      paths: readonly string[],
    ): Promise<AsyncIterable<Uint8Array>> {
      const payload: HostDaemonSkillTreeContentRequest = { paths: [...paths] };
      const response = await fetchActive(
        `/skills/tree/${encodeURIComponent(treeHash)}/content`,
        { method: "POST", body: JSON.stringify(payload) },
      );
      if (!response.ok) {
        throw await createResponseError("fetch skill tree content", response);
      }
      return responseContent(response);
    },

    async fetchPluginHostArtifact(args): Promise<AsyncIterable<Uint8Array>> {
      if (args.expectedByteLength > HOST_ARTIFACT_MAX_BYTES) {
        throw new Error(
          `Host artifact exceeds the ${HOST_ARTIFACT_MAX_BYTES} byte limit`,
        );
      }
      const response = await fetchActive(
        `/plugins/${encodeURIComponent(args.pluginId)}/host/${encodeURIComponent(args.digest)}`,
        { method: "GET" },
      );
      if (!response.ok) {
        throw await createResponseError("fetch plugin host artifact", response);
      }
      try {
        assertHostArtifactContentLength(response, args.expectedByteLength);
      } catch (error) {
        await response.body?.cancel().catch(() => undefined);
        throw error;
      }
      return responseContent(response);
    },

    pendingEventBatchId: (event) => pendingBatches.get(event)?.id,
    async postEvents(
      events: HostDaemonEventEnvelope[],
    ): Promise<EventPostResult> {
      const payload: HostDaemonEventBatchRequest = {
        sessionId: requireSessionId(),
        eventGroups: groupHostDaemonEvents(events),
      };
      const first = events[0];
      let pending = first && pendingBatches.get(first);
      let reply: Response | undefined;
      const eligible =
        options.sendEventBatch &&
        eventSocketSession === payload.sessionId &&
        usesConnect(options.target());
      if (first && (pending || eligible)) {
        const groups = JSON.stringify(payload.eventGroups);
        if (pending && pending.groups !== groups) pending = undefined;
        if (
          !pending &&
          eligible &&
          Buffer.byteLength(groups) <= DAEMON_EVENT_SOCKET_LIMIT
        ) {
          const id = randomUUID();
          const sent = options.sendEventBatch?.(payload.sessionId, id, groups);
          if (sent) {
            pending = { id, groups };
            for (const event of events) pendingBatches.set(event, pending);
            reply = await sent;
            if (
              reply?.status === 503 &&
              eventSocketSession === payload.sessionId
            )
              eventSocketSession = null;
          }
        }
      }
      if (!reply && pending && requireSessionId() !== payload.sessionId)
        throw new Error("Event session replaced");
      const response =
        reply ??
        (await fetchActive(
          "/session/events",
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
          pending?.id,
        ));

      if (!response.ok) {
        throw await createResponseError("post events", response);
      }

      const json = await response.json();
      const parsed = hostDaemonEventBatchResponseSchema.parse(json);
      if (pending) for (const event of events) pendingBatches.delete(event);
      return {
        acceptedEvents: parsed.acceptedEvents,
        rejectedEvents: parsed.rejectedEvents,
      };
    },

    async callTool(
      request: ToolCallRequest,
      signal?: AbortSignal,
    ): Promise<HostDaemonToolCallResponse> {
      const payload: HostDaemonToolCallRequest = {
        threadId: request.threadId,
        providerThreadId: request.providerThreadId,
        turnId: request.turnId,
        callId: request.callId,
        tool: request.tool,
        ...(request.arguments !== undefined
          ? { arguments: request.arguments }
          : {}),
        sessionId: requireSessionId(),
      };
      const response = await fetchActive("/session/tool-call", {
        signal,
        method: "POST",
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw await createResponseError("call tool", response);
      }

      return hostDaemonToolCallResponseSchema.parse(await response.json());
    },

    async registerInteractiveRequest(
      request: PendingInteractionCreate,
    ): Promise<HostDaemonInteractiveRequestResponse> {
      return pRetry(
        async () => {
          await options.beforeInteractiveRequestRegistrationAttempt?.();
          const payload: HostDaemonInteractiveRequest = {
            sessionId: requireSessionId(),
            interaction: request,
          };
          const response = await fetchActive("/session/interactive-request", {
            method: "POST",
            body: JSON.stringify(payload),
          });

          if (!response.ok) {
            throw toRetryControlError(
              await createResponseError(
                "register interactive request",
                response,
              ),
            );
          }

          return hostDaemonInteractiveRequestResponseSchema.parse(
            await response.json(),
          );
        },
        {
          retries: INTERACTIVE_REQUEST_REGISTRATION_RETRIES,
          minTimeout: 100,
          maxTimeout: 2_000,
          randomize: true,
          onFailedAttempt(context): void {
            options.logger.warn(
              {
                attempt: context.attemptNumber,
                retriesLeft: context.retriesLeft,
                ...runtimeErrorLogFields(context.error),
              },
              "interactive request registration failed, retrying",
            );
          },
        },
      );
    },

    async interruptInteractiveRequests(
      args,
    ): Promise<HostDaemonInteractiveInterruptResponse> {
      const payload: HostDaemonInteractiveInterruptRequest = {
        sessionId: requireSessionId(),
        providerId: args.providerId,
        threadIds: [...args.threadIds],
        reason: args.reason,
      };
      const response = await fetchActive(
        "/session/interactive-request/interrupt",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );

      if (!response.ok) {
        throw await createResponseError(
          "interrupt interactive requests",
          response,
        );
      }

      return hostDaemonInteractiveInterruptResponseSchema.parse(
        await response.json(),
      );
    },

    async withdrawInteractiveRequest(
      args,
    ): Promise<HostDaemonInteractiveWithdrawResponse> {
      const payload: HostDaemonInteractiveWithdrawRequest = {
        sessionId: requireSessionId(),
        request: args.request,
        reason: args.reason,
      };
      const response = await fetchActive(
        "/session/interactive-request/withdraw",
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );

      if (!response.ok) {
        throw await createResponseError(
          "withdraw interactive request",
          response,
        );
      }

      return hostDaemonInteractiveWithdrawResponseSchema.parse(
        await response.json(),
      );
    },
  };
}
