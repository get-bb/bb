import {
  ProtocolError,
  ProtocolErrorCode,
  SdkHttpError,
  isInputRequiredResult,
} from "@modelcontextprotocol/client";
import type {
  CallToolResult,
  Client,
  ContentBlock,
  GetPromptResult,
  InputRequiredResult,
  Implementation,
  Prompt,
  ReadResourceResult,
  Resource,
  ResourceTemplateType as ResourceTemplate,
  Tool,
} from "@modelcontextprotocol/client";
import {
  Server,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
} from "@modelcontextprotocol/server";
import type {
  LoggingLevel,
  ServerCapabilities,
  ServerContext,
  ServerEvent,
  ServerEventBus,
} from "@modelcontextprotocol/server";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Scope } from "../access.js";
import { CredentialsRefusedError, NeedsSignInError } from "../oauth/errors.js";
import type { SignInNeed, SignInSubject } from "../oauth/errors.js";
import type { Resolve } from "../oauth/guard.js";
import type { SecretBox } from "../secrets.js";
import { NeedsLaunchApprovalError } from "../stdio/launch.js";
import type { LaunchSubject } from "../stdio/launch.js";
import type { Principal } from "../tokens.js";
import type { HeldKind, ToolReviewResult } from "../tool-review.js";
import {
  BUILT_IN_EXTENSIONS,
  NO_EXTENSIONS,
  TASKS_EXTENSION,
  advertisedExtensions,
  cacheableResult,
  canonicalExtensions,
  extensionMethod,
  forwardedExtensions,
  jsonObjectSchema,
} from "./extensions.js";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { initializeClient } from "./legacy-sessions.js";
import type { LegacySessionStore } from "./legacy-sessions.js";
import type { Skill, SkillFile } from "@modelcontextprotocol/client/ext/skills";
import { SKILLS_EXTENSION } from "./skills.js";
import { callableByApp, visibleToModel, withExposedAppUri } from "./apps.js";
import type {
  ExtensionHandler,
  ExtensionMethod,
  Extensions,
  JsonObject,
} from "./extensions.js";
import {
  CallEndedError,
  Interactor,
  InterruptedByRestartError,
  TokenRevokedError,
  UnanswerableError,
} from "./interact.js";
import {
  LOG_LEVEL_KEY,
  logLevelMeta,
  logLevelSchema,
  prefixedLogger,
  withLogRoute,
} from "./logging.js";
import type { LogMessage, LogRoute } from "./logging.js";
import { failureOutcome, logText, secretsOf, sizeOf } from "./activity.js";
import type {
  CallOutcome,
  CatalogListKind,
  ExposureChoice,
  ServerLogRecord,
  ToolCallRecord,
} from "./activity.js";
import type { AskUser, Caller } from "./interact.js";
import { MissingCapabilityError } from "./deprecated-relay.js";
import {
  exposedName,
  namesOf,
  parseExposedId,
  parseExposedUri,
  slugOfExposedName,
} from "./names.js";
import type { ConnectionNames } from "./names.js";
import { createPager } from "./pages.js";
import { createRequestStateCodec } from "./request-state.js";
import { ResourceSubscriptions } from "./subscriptions.js";
import {
  TASK_METHODS,
  TaskQuestions,
  ThreadTasks,
  UnanswerableTaskError,
  createTaskIds,
  holdTask,
  isTerminal,
  missingTasksCapability,
  parseDetailedTask,
  placeholderNonce,
  taskFields,
  taskNotFound,
  taskSchema,
  toolResultOf,
} from "./tasks.js";
import type { SendTask, TaskAsk, TaskMethod } from "./tasks.js";
import { NO_INPUT, Upstream } from "./upstream.js";
import type {
  CallScope,
  CatalogKind,
  InputCapabilities,
  ProtocolEra,
  UpstreamInfo,
  UpstreamTarget,
} from "./upstream.js";
import {
  paramHeaderMismatch,
  paramHeaderRejection,
  toolCallOf,
} from "./param-headers.js";

export type View = { kind: "aggregate" } | { kind: "connection"; slug: string };

export type AskSignIn = (input: {
  threadId: string;
  connection: SignInSubject;
  need: SignInNeed;
  tool: string;
}) => Promise<boolean>;

export type AskLaunch = (input: {
  threadId: string;
  connection: LaunchSubject;
  tool: string;
  signal: AbortSignal;
}) => Promise<boolean | "asking">;

export interface GatewayOptions {
  connections(scope: Scope | null): UpstreamTarget[];

  disabledTools?(connectionIds: readonly string[]): Map<string, Set<string>>;
  reviewTools?(
    target: UpstreamTarget,
    tools: readonly Tool[],
    complete: boolean,
  ): ToolReviewResult;
  mayCallUnlisted?(target: UpstreamTarget, tool: string): boolean;
  onHeldCall?(input: {
    threadId: string | null;
    target: UpstreamTarget;
    tool: string;
    kind: HeldKind;
  }): void;
  box: SecretBox;
  version: string;
  askUser?: AskUser;

  askSignIn?: AskSignIn;

  askLaunch?: AskLaunch;
  approveCall?: ApproveCall;
  log(event: string, detail?: Record<string, unknown>): void;

  onCatalogChanged?(kind: CatalogKind): void;

  onToolCall?(call: ToolCallRecord): void;

  onServerLog?(message: ServerLogRecord): void;
  onUse?(threadId: string, connectionId: string): void;

  onListed?(
    connectionId: string,
    kind: CatalogListKind,
    count: number,
    bytes: number,
  ): void;

  exposure?(
    principal: Principal,
    connections: readonly { id: string; tools: number }[],
  ): ReadonlyMap<string, ExposureChoice>;

  parkTtlMs?: number;

  callTimeoutMs?: number;

  connectTimeoutMs?: number;

  sessionIdleMs?: number;

  legacySessions?: LegacySessionStore;

  earlyHeadAfterMs?: number;

  taskHoldMs?: number;

  lateAnswerMs?: number;

  toolsPageSize?: number;

  listPageSize?: number;
  extensions?: readonly ExtensionHandler[];

  clientExtensions?: Extensions;
  fetch?: typeof fetch;
  resolve?: Resolve;
  now?: () => number;
}

export type ApproveCall = (input: {
  threadId: string;
  connection: CatalogConnection;
  tool: string;
  definition: Tool | undefined;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
}) => Promise<string | null>;

export interface CatalogConnection {
  id: string;
  slug: string;
  name: string;
}

export interface CatalogTool {
  name: string;
  connection: CatalogConnection;
  tool: Tool;
  enabled: boolean;
}

export interface CatalogEntry<T> {
  connection: CatalogConnection;
  item: T;
}

export interface CatalogHeld {
  connection: CatalogConnection;
  tool: string;
  kind: HeldKind;
  enabled: boolean;
}

export interface CatalogFailure {
  slug: string;
  error: string;
}

export function scopeOf(principal: Principal): Scope {
  return { threadId: principal.threadId, projectId: principal.projectId };
}

export type ProbeResult =
  | {
      ok: true;
      era: ProtocolEra;
      protocolVersion: string;
      server: Implementation;
      toolCount: number;
    }
  | { ok: false; error: string; needsSignIn: boolean; needsApproval: boolean };

export interface Gateway {
  handle(request: Request, view: View, principal: Principal): Promise<Response>;

  listTools(
    scope: Scope | null,
    options?: {
      includeDisabled?: boolean;
      includeAppOnly?: boolean;
      only?: string;
      startNothing?: boolean;
    },
  ): Promise<{
    tools: CatalogTool[];
    held: CatalogHeld[];
    failed: CatalogFailure[];
  }>;

  listResources(scope: Scope | null): Promise<{
    resources: CatalogEntry<Resource>[];
    templates: CatalogEntry<ResourceTemplate>[];
    failed: CatalogFailure[];
  }>;

  listPrompts(scope: Scope | null): Promise<{
    prompts: CatalogEntry<Prompt>[];
    failed: CatalogFailure[];
  }>;

  catalogChanged(): void;

  stopThread(threadId: string): number;

  endToken(tokenId: string): Promise<number>;

  listSkills(
    principal: Principal | null,
    signal?: AbortSignal,
  ): Promise<{ skills: CatalogEntry<Skill>[]; failed: CatalogFailure[] }>;

  getSkill(input: {
    uri: string;
    principal: Principal;
    signal: AbortSignal;
  }): Promise<CatalogEntry<Skill>>;

  readSkill(input: {
    connection: string;
    skill: Skill;
    ref?: string;
    principal: Principal;
    signal: AbortSignal;
  }): Promise<SkillFile>;

  callTool(input: {
    name: string;
    arguments: Record<string, unknown>;
    principal: Principal;
    signal: AbortSignal;
  }): Promise<CallToolResult>;

  describeTool(
    name: string,
    scope: Scope,
  ): Promise<{ connection: CatalogConnection; tool: Tool } | null>;

  callAppTool(input: {
    connectionId: string;
    name: string;
    arguments: Record<string, unknown>;
    principal: Principal;
    confirmed: boolean;
    signal: AbortSignal;
  }): Promise<AppToolAnswer>;

  readAppResource(input: {
    connectionId: string;
    uri: string;
    principal: Principal;
    signal: AbortSignal;
  }): Promise<ReadResourceResult>;

  readResource(input: {
    uri: string;
    principal: Principal;
    signal: AbortSignal;
  }): Promise<ReadResourceResult>;

  getPrompt(input: {
    name: string;
    arguments: Record<string, string>;
    principal: Principal;
    signal: AbortSignal;
  }): Promise<GetPromptResult>;

  probe(target: UpstreamTarget): Promise<ProbeResult>;

  forget(connectionId: string): Promise<void>;

  threadEnded(threadId: string): Promise<void>;
  close(): Promise<void>;
}

const CLIENT_NAME = "bb-mcp-gateway";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const MAX_LEGACY_SESSIONS = 256;
const KEEP_ALIVE_MS = 20_000;
const CATALOG_CHANGE_SETTLE_MS = 50;
const INTERRUPT_WAIT_MS = 1_000;
const MAX_UPSTREAM_SESSIONS = 64;
const RESERVED_META_PREFIX = "io.modelcontextprotocol/";
const LEGACY_RESOURCE_NOT_FOUND = -32002;
const TASK_QUESTIONS_MAX_AGE_MS = 24 * 60 * 60_000;
const TASKS_PER_THREAD = 256;
export const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const NO_QUESTIONS: CallScope = {
  elicit: async () => ({ action: "cancel" }),
};

type CreatedTask = CallToolResult & { resultType: "task" };

function isCreatedTask(value: object): value is CreatedTask {
  return "resultType" in value && value.resultType === "task";
}

function ownerOf(principal: Principal): string {
  return principal.threadId === null
    ? "token:" + principal.tokenId
    : "thread:" + principal.threadId;
}

function withTasks(info: UpstreamInfo, extensions: Extensions): Extensions {
  return info.era === "modern" &&
    info.capabilities.extensions?.[TASKS_EXTENSION] !== undefined
    ? { ...extensions, [TASKS_EXTENSION]: {} }
    : extensions;
}
const CORE_METHODS = new Set([
  "initialize",
  "ping",
  "server/discover",
  "subscriptions/listen",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "resources/subscribe",
  "resources/unsubscribe",
  "prompts/list",
  "prompts/get",
  "completion/complete",
  "logging/setLevel",
  "sampling/createMessage",
  "elicitation/create",
  "roots/list",
]);

const requestContextSchema = z.strictObject({
  view: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("aggregate") }),
    z.strictObject({ kind: z.literal("connection"), slug: z.string() }),
  ]),
  principal: z.strictObject({
    tokenId: z.string(),
    threadId: z.string().nullable(),
    projectId: z.string().nullable(),
    hostId: z.string().nullable(),
  }),
});

export const TOKEN_REVOKED_CODE = -32001;

const REVOKED_ANSWER_WAIT_MS = 2_000;

function tokenRevoked(error: TokenRevokedError): ProtocolError {
  return new ProtocolError(TOKEN_REVOKED_CODE, error.message);
}

function acceptsEventStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/event-stream");
}

function isEventStream(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").startsWith(
    "text/event-stream",
  );
}

const errorCodeSchema = z.object({ error: z.object({ code: z.number() }) });

async function withMethodNotFoundStatus(response: Response): Promise<Response> {
  if (
    response.status !== 200 ||
    !(response.headers.get("content-type") ?? "").includes("application/json")
  ) {
    return response;
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const parsed = errorCodeSchema.safeParse(body);
  return new Response(text, {
    status:
      parsed.success &&
      parsed.data.error.code === ProtocolErrorCode.MethodNotFound
        ? 404
        : response.status,
    headers: response.headers,
  });
}

async function withEarlyHead(
  answer: Promise<Response>,
  afterMs: number,
): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<"waited">((resolve) => {
    timer = setTimeout(() => resolve("waited"), afterMs);
  });
  const first = await Promise.race([answer, waited]);
  clearTimeout(timer);
  if (first !== "waited") return first;

  const encoder = new TextEncoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let beat: ReturnType<typeof setInterval> | undefined;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const comment = encoder.encode(": waiting\n\n");
      controller.enqueue(comment);
      beat = setInterval(() => controller.enqueue(comment), KEEP_ALIVE_MS);
      const relay = async (): Promise<void> => {
        const response = await answer;
        clearInterval(beat);
        if (cancelled) {
          await response.body?.cancel();
          return;
        }
        if (!isEventStream(response) || response.body === null) {
          const text = await response.text();
          if (text !== "") {
            const data = text
              .split("\n")
              .map((line) => `data: ${line}`)
              .join("\n");
            controller.enqueue(encoder.encode(`event: message\n${data}\n\n`));
          }
          controller.close();
          return;
        }
        reader = response.body.getReader();
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          controller.enqueue(chunk.value);
        }
        controller.close();
      };
      relay().catch((error: unknown) => {
        clearInterval(beat);
        if (!cancelled) controller.error(error);
      });
    },
    async cancel() {
      cancelled = true;
      clearInterval(beat);
      await reader?.cancel();
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
    },
  });
}

const declaredInputSchema = z.looseObject({
  elicitation: z.looseObject({ url: z.looseObject({}).optional() }).optional(),
  sampling: z.looseObject({}).optional(),
  roots: z.looseObject({}).optional(),
  extensions: z.record(z.string(), jsonObjectSchema).optional(),
});

function withoutReservedMeta(value: JsonObject): JsonObject {
  const meta = jsonObjectSchema.safeParse(value._meta);
  if (!meta.success) return value;
  const kept = Object.fromEntries(
    Object.entries(meta.data).filter(
      ([key]) => !key.startsWith(RESERVED_META_PREFIX),
    ),
  );
  const { _meta: _dropped, ...rest } = value;
  return Object.keys(kept).length === 0 ? rest : { ...rest, _meta: kept };
}

function forwardedMeta(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (meta === undefined) return undefined;
  const kept = Object.entries(meta).filter(
    ([key]) => key !== "progressToken" && !key.startsWith(RESERVED_META_PREFIX),
  );
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
}

function ownMeta<T extends object>(result: T): T {
  if (isInputRequiredResult(result)) return result;
  return withoutReservedMeta(result as JsonObject) as T;
}

function relayedResult(result: JsonObject): JsonObject {
  const { resultType: _resultType, ...rest } = withoutReservedMeta(result);
  return rest;
}

function namespacedBlock(
  block: ContentBlock,
  names: ConnectionNames,
): ContentBlock {
  if (block.type === "resource_link") {
    return { ...block, uri: names.uri(block.uri) };
  }
  if (block.type === "resource") {
    return {
      ...block,
      resource: { ...block.resource, uri: names.uri(block.resource.uri) },
    };
  }
  return block;
}

function namespacedToolResult(
  result: CallToolResult,
  names: ConnectionNames,
): CallToolResult {
  return {
    ...result,
    content: result.content.map((block) => namespacedBlock(block, names)),
  };
}

function namespacedRead(
  result: ReadResourceResult,
  names: ConnectionNames,
): ReadResourceResult {
  return {
    ...result,
    contents: result.contents.map((entry) => ({
      ...entry,
      uri: names.uri(entry.uri),
    })),
  };
}

function namespacedPrompt(
  result: GetPromptResult,
  names: ConnectionNames,
): GetPromptResult {
  return {
    ...result,
    messages: result.messages.map((message) => ({
      ...message,
      content: namespacedBlock(message.content, names),
    })),
  };
}

const modernEnvelopeSchema = z.looseObject({
  [CLIENT_CAPABILITIES_KEY]: declaredInputSchema,
});

interface LegacySession {
  transport: WebStandardStreamableHTTPServerTransport;
  server: Server;
  tokenId: string;
  viewKey: string;
  lastUsed: number;
  savedAt: number;
  announce: boolean;
}

const SESSION_TOUCH_MS = 60_000;
const LOCAL_SESSION_URL = "http://gateway.local/mcp";
const REVIVE_REQUEST_ID = "bb-session-recreated";

const legacyInitializeSchema = z.object({
  method: z.literal("initialize"),
  params: z.looseObject({ protocolVersion: z.string().max(64) }),
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withinRequestCap(request: Request): Promise<boolean> {
  if (request.body === null) return true;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_REQUEST_BYTES) {
    await request.body.cancel().catch(() => undefined);
    return false;
  }
  const copy = request.clone().body;
  if (copy === null) return true;
  const reader = copy.getReader();
  let size = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) return true;
    size += next.value.byteLength;
    if (size > MAX_REQUEST_BYTES) break;
  }
  await Promise.all([
    reader.cancel().catch(() => undefined),
    request.body.cancel().catch(() => undefined),
  ]);
  return false;
}

function jsonRpcError(status: number, code: number, message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code, message }, id: null },
    { status },
  );
}

export type AppToolAnswer =
  | { status: "done"; result: CallToolResult }
  | { status: "ask"; tool: Tool };

export class AppRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppRefusedError";
  }
}

const NOTHING_HELD: ReadonlyMap<string, HeldKind> = new Map();

export function heldToolText(
  connection: string,
  tool: string,
  kind: HeldKind,
): string {
  return kind === "new"
    ? `${connection} added the tool ${tool} after a person last reviewed its tools. bb hides it until a person approves it in Settings → MCP connections → ${connection} → Tools. Do not retry until they have.`
    : `${connection} changed the tool ${tool} (its description or inputs) since a person approved it. bb hides it until a person reviews the change in Settings → MCP connections → ${connection} → Tools. Do not retry until they have.`;
}

export function neverListedText(connection: string, tool: string): string {
  return `${connection} never listed the tool ${tool}; bb only calls tools a person approved. Use a tool from its list.`;
}

function toolError(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

const SIGN_IN_TOOL = "sign_in";

function signInPlaceholder(connection: CatalogConnection): Tool {
  return {
    name: exposedName(connection.slug, SIGN_IN_TOOL),
    title: `${connection.name}: sign in`,
    description: `${connection.name} needs a sign-in before bb can list its tools. Calling this asks the person to sign in; its tools appear once they have.`,
    inputSchema: { type: "object", properties: {} },
  };
}

function signedInResult(connection: CatalogConnection): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: `Signed in to ${connection.name}. Its tools are listed now.`,
      },
    ],
  };
}

function stillNeedsSignIn(error: NeedsSignInError): string {
  return `${error.message}. The person was asked in this thread and did not finish signing in; do not call it again until they have.`;
}

async function untilAborted<T>(
  pending: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw signal.reason;
  let stop: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    if (stop !== undefined) signal.removeEventListener("abort", stop);
  }
}

function withoutHeaderAnnotations(tool: Tool): Tool {
  const properties = tool.inputSchema.properties;
  if (properties === undefined) return tool;
  let changed = false;
  const cleaned: NonNullable<Tool["inputSchema"]["properties"]> = {};
  for (const [name, schema] of Object.entries(properties)) {
    if (
      typeof schema === "object" &&
      schema !== null &&
      !Array.isArray(schema) &&
      "x-mcp-header" in schema
    ) {
      const { "x-mcp-header": _header, ...rest } = schema;
      cleaned[name] = rest;
      changed = true;
    } else {
      cleaned[name] = schema;
    }
  }
  return changed
    ? { ...tool, inputSchema: { ...tool.inputSchema, properties: cleaned } }
    : tool;
}

type Resolved =
  | { kind: "aggregate" }
  | { kind: "connection"; upstream: Upstream; info: UpstreamInfo };

const CATALOG_KINDS: readonly CatalogKind[] = ["tools", "resources", "prompts"];

function connectionOf(target: UpstreamTarget): CatalogConnection {
  return { id: target.id, slug: target.slug, name: target.name };
}

function hasKeys(value: object): boolean {
  return Object.keys(value).length > 0;
}

function isMethodNotFound(error: unknown): boolean {
  return (
    error instanceof ProtocolError &&
    error.code === ProtocolErrorCode.MethodNotFound
  );
}

function cancelledBy(signal: AbortSignal): Error {
  const { reason } = signal;
  return reason instanceof Error
    ? reason
    : new Error("The call was cancelled.");
}

async function relayRequest(
  client: Client,
  connectionName: string,
  request: { method: string; params: JsonObject },
  options: { timeout: number; signal: AbortSignal },
): Promise<JsonObject> {
  try {
    return relayedResult(
      await client.request(request, jsonObjectSchema, options),
    );
  } catch (error) {
    if (isNotImplemented(error)) {
      throw new ProtocolError(
        ProtocolErrorCode.MethodNotFound,
        `${connectionName} does not offer ${request.method}`,
      );
    }
    throw error;
  }
}

function mayComplete(capabilities: ServerCapabilities): boolean {
  return (
    capabilities.completions !== undefined ||
    capabilities.prompts !== undefined ||
    capabilities.resources !== undefined
  );
}

function isNotImplemented(error: unknown): boolean {
  return (
    isMethodNotFound(error) ||
    (error instanceof SdkHttpError && error.status === 404)
  );
}

function protocolFailure(message: string): never {
  throw new ProtocolError(ProtocolErrorCode.InternalError, message);
}

function launchRefusal(message: string): never {
  throw new ProtocolError(ProtocolErrorCode.InvalidRequest, message);
}

function directFailure(message: string): never {
  throw new Error(message);
}

const EXTENSION_LIST_MAX_PAGES = 100;

const pageSchema = z.looseObject({
  nextCursor: z.string().optional().catch(undefined),
  ttlMs: z.number().min(0).optional().catch(undefined),
});

const listenFilterSchema = z.looseObject({
  params: z.looseObject({
    notifications: z.looseObject({
      resourceSubscriptions: z.array(z.string()).optional().catch(undefined),
    }),
  }),
});

interface ListenScope {
  watch(listener: (event: ServerEvent) => void): void;
  release(): void;
  readonly bound: boolean;
}

function directCaller(principal: Principal, signal: AbortSignal): Caller {
  return {
    principal,
    era: "direct",
    elicitation: false,
    sampling: false,
    roots: false,
    extensions: NO_EXTENSIONS,
    signal,
  };
}

export function createGateway(options: GatewayOptions): Gateway {
  const { log } = options;
  const now = options.now ?? Date.now;
  const parkTtlMs = options.parkTtlMs ?? 10 * 60_000;
  const callTimeoutMs = options.callTimeoutMs ?? 15 * 60_000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 30_000;
  const sessionIdleMs = options.sessionIdleMs ?? 30 * 60_000;
  const earlyHeadAfterMs = options.earlyHeadAfterMs ?? 1_000;
  const taskHoldMs = options.taskHoldMs ?? 6 * 60 * 60_000;
  const taskIds = createTaskIds(
    options.box.deriveKey("bb-mcp-gateway/task-ids"),
  );
  const taskQuestions = new TaskQuestions({
    maxAgeMs: TASK_QUESTIONS_MAX_AGE_MS,
    now,
  });
  const threadTasks = new ThreadTasks({ maxPerThread: TASKS_PER_THREAD });
  const toolsPageSize = options.toolsPageSize ?? 1000;
  const listPageSize = options.listPageSize ?? 100;
  const pager = createPager(
    options.box.deriveKey("bb-mcp-gateway/cursors"),
    (list) => (list === "tools/list" ? toolsPageSize : listPageSize),
  );
  const resourceSubscriptions = new ResourceSubscriptions(log);
  const keepLogs = (
    target: UpstreamTarget,
  ): { onLog?: (message: LogMessage) => void } => {
    const { onServerLog } = options;
    if (onServerLog === undefined) return {};
    const secrets = secretsOf(target.headers);
    return {
      onLog: (message) => {
        try {
          onServerLog({
            connectionId: target.id,
            level: message.level,
            logger: message.logger ?? null,
            text: logText(message.data, secrets),
            at: now(),
          });
        } catch (error) {
          log("server-log-not-kept", { error: errorText(error) });
        }
      },
    };
  };
  const listenScopes = new AsyncLocalStorage<ListenScope>();
  const listeners = new Set<(event: ServerEvent) => void>();
  const bus: ServerEventBus = {
    publish(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          log("downstream-listen-failed", { error: errorText(error) });
        }
      }
    },
    subscribe(listener) {
      const scope = listenScopes.getStore();
      listeners.add(listener);
      scope?.watch(listener);
      return () => {
        listeners.delete(listener);
        scope?.release();
      };
    },
  };
  const handlers = options.extensions ?? BUILT_IN_EXTENSIONS;
  const baseExtensions = options.clientExtensions ?? NO_EXTENSIONS;
  const clientInfo: Implementation = {
    name: CLIENT_NAME,
    version: options.version,
  };
  const codec = createRequestStateCodec(options.box, now);
  const interactorOptions = {
    codec,
    bootId: randomUUID(),
    askUser: options.askUser,
    parkTtlMs,
    requestTimeoutMs: callTimeoutMs,
    log,
  };
  const toolCalls = new Interactor<CallToolResult>({
    ...interactorOptions,
    method: "tools/call",
  });
  const resourceReads = new Interactor<ReadResourceResult>({
    ...interactorOptions,
    method: "resources/read",
  });
  const promptGets = new Interactor<GetPromptResult>({
    ...interactorOptions,
    method: "prompts/get",
  });

  const upstreams = new Map<
    string,
    { fingerprint: string; upstream: Upstream }
  >();

  const callerSessions = new Map<string, Map<string, Upstream>>();
  const stale: Record<CatalogKind, Set<string>> = {
    tools: new Set(),
    resources: new Set(),
    prompts: new Set(),
  };
  const sessions = new Map<string, LegacySession>();

  const announcing = new Map<CatalogKind, ReturnType<typeof setTimeout>>();
  const announceSoon = (kind: CatalogKind): void => {
    if (announcing.has(kind)) return;
    const timer = setTimeout(() => {
      announcing.delete(kind);
      announce(kind);
    }, CATALOG_CHANGE_SETTLE_MS);
    timer.unref?.();
    announcing.set(kind, timer);
  };
  const catalogChanged = (connectionId: string, kind: CatalogKind): void => {
    stale[kind].add(connectionId);
    announceSoon(kind);
  };

  const markStale = (connectionId: string): void => {
    for (const kind of CATALOG_KINDS) stale[kind].add(connectionId);
  };
  const refreshOption = (
    kind: CatalogKind,
    connectionId: string,
  ): { cacheMode?: "refresh" } =>
    stale[kind].delete(connectionId) ? { cacheMode: "refresh" } : {};

  const fingerprint = (target: UpstreamTarget): string =>
    JSON.stringify([
      target.slug,
      target.url,
      target.era,
      Object.entries(target.headers).sort(),
      target.process?.key ?? null,
    ]);

  const transportOptions = {
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    ...(options.lateAnswerMs === undefined
      ? {}
      : { lateAnswerMs: options.lateAnswerMs }),
  };

  function upstreamFor(target: UpstreamTarget): Upstream {
    const held = upstreams.get(target.id);
    const print = fingerprint(target);
    if (held !== undefined && held.fingerprint === print) return held.upstream;
    if (held !== undefined) {
      void held.upstream.close();
      closeCallerSessions(target.id);
      resourceSubscriptions.forget(target.id);
    }
    const upstream = new Upstream(target, {
      clientInfo,
      declares: NO_INPUT,
      extensions: baseExtensions,
      watchCatalog: true,
      requestTimeoutMs: connectTimeoutMs,
      onCatalogChanged: (kind) => catalogChanged(target.id, kind),
      onResourceUpdated: (uri) => resourceSubscriptions.updated(target.id, uri),
      ...keepLogs(target),
      onClosed: () => {
        markStale(target.id);
        resourceSubscriptions.forget(target.id);
      },
      log,
      ...transportOptions,
    });
    upstreams.set(target.id, { fingerprint: print, upstream });
    return upstream;
  }

  function closeCallerSessions(connectionId: string): void {
    for (const session of callerSessions.get(connectionId)?.values() ?? []) {
      void session.close();
    }
    callerSessions.delete(connectionId);
  }

  function visibleTarget(
    scope: Scope | null,
    slug: string | null,
  ): UpstreamTarget | undefined {
    return slug === null
      ? undefined
      : options.connections(scope).find((candidate) => candidate.slug === slug);
  }

  async function sessionFor(
    shared: Upstream,
    principal: Principal,
    declaresFor: (serverEra: ProtocolEra) => InputCapabilities,
    extensionsFor: (info: UpstreamInfo) => Extensions = () => NO_EXTENSIONS,
  ): Promise<Upstream> {
    if (principal.threadId !== null)
      options.onUse?.(principal.threadId, shared.target.id);
    await shared.client();
    const { info } = shared;
    if (info === null) throw new Error("the connection is not open");
    const { era } = info;
    const declares = declaresFor(era);
    const extensions = extensionsFor(info);
    const flags = [
      declares.elicitation,
      declares.urlElicitation,
      declares.sampling,
      declares.roots,
    ]
      .map(Number)
      .join("");
    const declared = hasKeys(extensions) ? canonicalExtensions(extensions) : "";
    if (flags === "0000" && declared === "") {
      if (era === "modern" || shared.target.process !== undefined)
        return shared;
    }
    const { target } = shared;
    let sessionsOfConnection = callerSessions.get(target.id);
    if (sessionsOfConnection === undefined) {
      sessionsOfConnection = new Map();
      callerSessions.set(target.id, sessionsOfConnection);
    }
    const cutoff = now() - sessionIdleMs;
    for (const [key, session] of sessionsOfConnection) {
      if (session.idleSince < cutoff) {
        sessionsOfConnection.delete(key);
        void session.close();
      }
    }
    const key =
      era === "legacy"
        ? `${principal.tokenId}|${flags}|${declared}`
        : `${flags}|${declared}`;
    let session = sessionsOfConnection.get(key);
    if (session === undefined) {
      if (sessionsOfConnection.size >= MAX_UPSTREAM_SESSIONS) {
        let oldest: [string, Upstream] | undefined;
        for (const entry of sessionsOfConnection) {
          if (oldest === undefined || entry[1].idleSince < oldest[1].idleSince)
            oldest = entry;
        }
        if (oldest !== undefined && oldest[1].idleSince < Date.now()) {
          sessionsOfConnection.delete(oldest[0]);
          void oldest[1].close();
        }
      }
      session = new Upstream(
        { ...target, era },
        {
          clientInfo,
          declares,
          extensions: { ...baseExtensions, ...extensions },
          watchCatalog: false,
          requestTimeoutMs: connectTimeoutMs,
          onCatalogChanged: (kind) => catalogChanged(target.id, kind),
          ...keepLogs(target),
          onClosed: () => undefined,
          log,
          ...transportOptions,
        },
      );
      sessionsOfConnection.set(key, session);
    }
    return session;
  }

  async function relayClient(
    upstream: Upstream,
    principal: Principal,
    extensions: Extensions,
  ): Promise<Client> {
    if (!hasKeys(extensions)) return upstream.client();
    return (
      await sessionFor(
        upstream,
        principal,
        () => NO_INPUT,
        () => extensions,
      )
    ).client();
  }

  const forwardOf =
    (view: Resolved["kind"], caller: Caller) =>
    (info: UpstreamInfo): Extensions =>
      view === "aggregate"
        ? forwardedExtensions(
            handlers,
            caller.extensions,
            info.capabilities.extensions,
          )
        : caller.extensions;

  function review(
    target: UpstreamTarget,
    tools: readonly Tool[],
    complete: boolean,
  ): ReadonlyMap<string, HeldKind> {
    const result = options.reviewTools?.(target, tools, complete);
    if (result === undefined) return NOTHING_HELD;
    if (result.changed) announceSoon("tools");
    return result.hidden;
  }

  const lastListed = new Map<string, unknown>();
  function listed<T>(
    upstream: Upstream,
    kind: CatalogListKind,
    items: T[],
  ): T[] {
    const key = `${upstream.target.id}:${kind}`;
    if (options.onListed === undefined || lastListed.get(key) === items)
      return items;
    lastListed.set(key, items);
    try {
      options.onListed(upstream.target.id, kind, items.length, sizeOf(items));
    } catch (error) {
      log("list-size-not-kept", { error: errorText(error) });
    }
    return items;
  }

  async function upstreamTools(
    upstream: Upstream,
  ): Promise<{ tools: Tool[]; held: ReadonlyMap<string, HeldKind> }> {
    const client = await upstream.client();
    const { tools } = await client.listTools(undefined, {
      timeout: connectTimeoutMs,
      ...refreshOption("tools", upstream.target.id),
    });
    return {
      tools: listed(upstream, "tools", tools),
      held: review(upstream.target, tools, true),
    };
  }

  function refusesUnlisted(target: UpstreamTarget, tool: string): boolean {
    return options.mayCallUnlisted?.(target, tool) === false;
  }

  function heldCall(
    principal: Principal,
    target: UpstreamTarget,
    tool: string,
    kind: HeldKind,
  ): CallToolResult {
    options.onHeldCall?.({
      threadId: principal.threadId,
      target,
      tool,
      kind,
    });
    return toolError(heldToolText(target.name, tool, kind));
  }

  async function upstreamResources(
    upstream: Upstream,
  ): Promise<{ resources: Resource[]; templates: ResourceTemplate[] }> {
    const client = await upstream.client();
    if (upstream.info?.capabilities.resources === undefined) {
      return { resources: [], templates: [] };
    }
    const listOptions = {
      timeout: connectTimeoutMs,
      ...refreshOption("resources", upstream.target.id),
    };
    const [fetched, templates] = await Promise.all([
      client.listResources(undefined, listOptions),
      client
        .listResourceTemplates(undefined, listOptions)
        .then((result) => result.resourceTemplates)
        .catch((error: unknown) => {
          if (isMethodNotFound(error)) return [];
          throw error;
        }),
    ]);
    return {
      resources: listed(upstream, "resources", fetched.resources),
      templates,
    };
  }

  async function upstreamPrompts(upstream: Upstream): Promise<Prompt[]> {
    const client = await upstream.client();
    if (upstream.info?.capabilities.prompts === undefined) return [];
    const { prompts } = await client.listPrompts(undefined, {
      timeout: connectTimeoutMs,
      ...refreshOption("prompts", upstream.target.id),
    });
    return listed(upstream, "prompts", prompts);
  }

  const disabledTools = (
    connectionIds: readonly string[],
  ): Map<string, Set<string>> =>
    options.disabledTools?.(connectionIds) ?? new Map<string, Set<string>>();

  function isToolOff(connectionId: string, tool: string): boolean {
    return disabledTools([connectionId]).get(connectionId)?.has(tool) ?? false;
  }

  async function collect<T>(
    scope: Scope | null,
    fetchOne: (upstream: Upstream, target: UpstreamTarget) => Promise<T[]>,
    only?: string,
    startNothing = false,
  ): Promise<{
    items: T[];
    failed: CatalogFailure[];
    signIn: CatalogConnection[];
  }> {
    const targets = options
      .connections(scope)
      .filter((target) => only === undefined || target.id === only)
      .filter(
        (target) =>
          !startNothing ||
          target.process === undefined ||
          target.process.running(),
      );
    const settled = await Promise.allSettled(
      targets.map((target) => fetchOne(upstreamFor(target), target)),
    );
    const items: T[] = [];
    const failed: CatalogFailure[] = [];
    const signIn: CatalogConnection[] = [];
    settled.forEach((result, index) => {
      const target = targets[index];
      if (target === undefined) return;
      if (result.status === "fulfilled") items.push(...result.value);
      else {
        if (result.reason instanceof NeedsSignInError)
          signIn.push(connectionOf(target));
        failed.push({ slug: target.slug, error: errorText(result.reason) });
        log("upstream-list-failed", {
          slug: target.slug,
          error: errorText(result.reason),
        });
      }
    });
    return { items, failed, signIn };
  }

  async function catalogTools(
    scope: Scope | null,
    listOptions: {
      includeDisabled?: boolean;
      includeAppOnly?: boolean;
      only?: string;
      startNothing?: boolean;
    } = {},
  ): Promise<{
    tools: CatalogTool[];
    held: CatalogHeld[];
    failed: CatalogFailure[];
    signIn: CatalogConnection[];
  }> {
    const off = disabledTools(
      options.connections(scope).map((target) => target.id),
    );
    const held: CatalogHeld[] = [];
    const { items, failed, signIn } = await collect(
      scope,
      async (upstream, target) => {
        const listed = await upstreamTools(upstream);
        const disabled = off.get(target.id);
        for (const [tool, kind] of listed.held) {
          held.push({
            connection: connectionOf(target),
            tool,
            kind,
            enabled: disabled?.has(tool) !== true,
          });
        }
        return listed.tools
          .filter((tool) => !listed.held.has(tool.name))
          .map((tool): CatalogTool => ({
            name: exposedName(target.slug, tool.name),
            connection: connectionOf(target),
            tool,
            enabled: disabled?.has(tool.name) !== true,
          }))
          .filter(
            (entry) =>
              (listOptions.includeDisabled === true || entry.enabled) &&
              (listOptions.includeAppOnly === true ||
                visibleToModel(entry.tool)),
          );
      },
      listOptions.only,
      listOptions.startNothing,
    );
    return { tools: items, held, failed, signIn };
  }

  async function listTools(
    scope: Scope | null,
    listOptions: Parameters<Gateway["listTools"]>[1] = {},
  ): ReturnType<Gateway["listTools"]> {
    const { tools, held, failed } = await catalogTools(scope, listOptions);
    return { tools, held, failed };
  }

  function exposedTo(
    principal: Principal,
    tools: CatalogTool[],
  ): CatalogTool[] {
    if (options.exposure === undefined) return tools;
    const counts = new Map<string, number>();
    for (const entry of tools) {
      counts.set(
        entry.connection.id,
        (counts.get(entry.connection.id) ?? 0) + 1,
      );
    }
    const fixed = options.exposure(
      principal,
      [...counts].map(([id, count]) => ({ id, tools: count })),
    );
    return tools.filter(
      (entry) => fixed.get(entry.connection.id) !== "on_demand",
    );
  }

  async function listResources(
    scope: Scope | null,
  ): ReturnType<Gateway["listResources"]> {
    const { items, failed } = await collect(scope, async (upstream, target) => {
      const names = namesOf(target.slug);
      const connection = connectionOf(target);
      const { resources, templates } = await upstreamResources(upstream);
      return [
        {
          resources: resources.map((item) => ({
            connection,
            item: { ...item, uri: names.uri(item.uri) },
          })),
          templates: templates.map((item) => ({
            connection,
            item: { ...item, uriTemplate: names.uri(item.uriTemplate) },
          })),
        },
      ];
    });
    return {
      resources: items.flatMap((entry) => entry.resources),
      templates: items.flatMap((entry) => entry.templates),
      failed,
    };
  }

  const SKILLS_DECLARED: Extensions = { [SKILLS_EXTENSION]: {} };

  async function skillsOf(
    upstream: Upstream,
    principal: Principal,
  ): Promise<SkillsClient | null> {
    await upstream.client();
    if (
      upstream.info?.capabilities.extensions?.[SKILLS_EXTENSION] === undefined
    ) {
      return null;
    }
    return new SkillsClient(
      await relayClient(upstream, principal, SKILLS_DECLARED),
      { skipInvalid: true },
    );
  }

  function skillTarget(
    principal: Principal,
    slug: string | null,
    shown: string,
  ): Upstream {
    const target = visibleTarget(scopeOf(principal), slug);
    if (target === undefined) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `No connection serves ${shown}`,
      );
    }
    return upstreamFor(target);
  }

  const SKILL_LISTER: Principal = {
    tokenId: "bb-skills",
    threadId: null,
    projectId: null,
    hostId: null,
  };

  async function listSkills(
    principal: Principal | null,
    signal?: AbortSignal,
  ): ReturnType<Gateway["listSkills"]> {
    const { items, failed } = await collect(
      principal === null ? null : scopeOf(principal),
      async (upstream, target) => {
        const skills = await skillsOf(upstream, principal ?? SKILL_LISTER);
        if (skills === null) return [];
        const listing = await skills.list(undefined, {
          timeout: connectTimeoutMs,
          ...(signal === undefined ? {} : { signal }),
        });
        for (const refused of listing.invalid) {
          log("upstream-skill-refused", {
            slug: target.slug,
            uri: refused.uri,
            reason: refused.reason,
          });
        }
        const connection = connectionOf(target);
        return listing.skills.map((item) => ({ connection, item }));
      },
    );
    return { skills: items, failed };
  }

  async function listPrompts(
    scope: Scope | null,
  ): ReturnType<Gateway["listPrompts"]> {
    const { items, failed } = await collect(scope, async (upstream, target) => {
      const connection = connectionOf(target);
      return (await upstreamPrompts(upstream)).map((prompt) => ({
        connection,
        item: {
          ...prompt,
          name: exposedName(target.slug, prompt.name),
          title: prompt.title ?? `${target.name}: ${prompt.name}`,
        },
      }));
    });
    return { prompts: items, failed };
  }

  function signInPlaceholderOf(
    name: string,
    scope: Scope,
  ): CatalogConnection | null {
    const target = visibleTarget(scope, slugOfExposedName(name));
    return target === undefined ||
      target.process !== undefined ||
      exposedName(target.slug, SIGN_IN_TOOL) !== name
      ? null
      : connectionOf(target);
  }

  async function resolveExposed(
    name: string,
    scope: Scope,
  ): Promise<{
    upstream: Upstream;
    tool: Tool | null;
    held: HeldKind | null;
  } | null> {
    const target = visibleTarget(scope, slugOfExposedName(name));
    if (target === undefined) return null;
    const upstream = upstreamFor(target);
    const find = async (): Promise<{
      tool: Tool | undefined;
      held: ReadonlyMap<string, HeldKind>;
    }> => {
      const listed = await upstreamTools(upstream);
      return {
        tool: listed.tools.find(
          (tool) => exposedName(target.slug, tool.name) === name,
        ),
        held: listed.held,
      };
    };
    let found = await find();
    if (found.tool === undefined) {
      stale.tools.add(target.id);
      found = await find();
    }
    const { tool } = found;
    if (tool === undefined) {
      const own = name.slice(target.slug.length + 2);
      return isToolOff(target.id, own) || !refusesUnlisted(target, own)
        ? null
        : { upstream, tool: null, held: null };
    }
    if (isToolOff(target.id, tool.name) || !visibleToModel(tool)) return null;
    return { upstream, tool, held: found.held.get(tool.name) ?? null };
  }

  async function appTarget(
    connectionId: string,
    principal: Principal,
  ): Promise<{ upstream: Upstream; target: UpstreamTarget }> {
    const target = options
      .connections(scopeOf(principal))
      .find((candidate) => candidate.id === connectionId);
    if (target === undefined) {
      throw new AppRefusedError(
        "this app's connection is not available to its thread any more",
      );
    }
    return { upstream: upstreamFor(target), target };
  }

  async function resolveUri(
    exposed: string,
    scope: Scope,
  ): Promise<{
    upstream: Upstream;
    uri: string;
    names: ConnectionNames;
  } | null> {
    const parsed = parseExposedUri(exposed);
    const target = visibleTarget(scope, parsed?.slug ?? null);
    if (parsed === null || target === undefined) return null;
    const upstream = upstreamFor(target);
    await upstream.client();
    if (upstream.info?.capabilities.resources === undefined) return null;
    return { upstream, uri: parsed.uri, names: namesOf(target.slug) };
  }

  async function resolvePrompt(
    exposed: string,
    scope: Scope,
  ): Promise<{
    upstream: Upstream;
    prompt: Prompt;
    names: ConnectionNames;
  } | null> {
    const target = visibleTarget(scope, slugOfExposedName(exposed));
    if (target === undefined) return null;
    const upstream = upstreamFor(target);
    const find = async (): Promise<Prompt | undefined> =>
      (await upstreamPrompts(upstream)).find(
        (prompt) => exposedName(target.slug, prompt.name) === exposed,
      );
    let prompt = await find();
    if (prompt === undefined) {
      stale.prompts.add(target.id);
      prompt = await find();
    }
    return prompt === undefined
      ? null
      : { upstream, prompt, names: namesOf(target.slug) };
  }

  function taskSender(
    upstream: Upstream,
    caller: Caller,
    forward: (info: UpstreamInfo) => Extensions,
  ): SendTask {
    return async (method, params, signal) => {
      const session = await sessionFor(
        upstream,
        caller.principal,
        () => toolCalls.declaresFor(caller),
        (info) => withTasks(info, forward(info)),
      );
      return session.call(NO_QUESTIONS, (client) =>
        relayRequest(
          client,
          upstream.target.name,
          { method, params },
          { timeout: connectTimeoutMs, signal },
        ),
      );
    };
  }

  function askerFor(caller: Caller, target: UpstreamTarget): TaskAsk | null {
    const { threadId } = caller.principal;
    const { askUser } = options;
    if (threadId !== null && askUser !== undefined) {
      return (params, signal) =>
        askUser({
          threadId,
          connection: connectionOf(target),
          params,
          signal,
        });
    }
    const { push } = caller;
    if (caller.era === "legacy" && caller.elicitation && push !== undefined) {
      return (params, signal) => push(params, signal);
    }
    return null;
  }

  async function settleTask(
    upstream: Upstream,
    captured: JsonObject,
    caller: Caller,
    forward: (info: UpstreamInfo) => Extensions,
    names: ConnectionNames | null,
  ): Promise<CallToolResult | CreatedTask> {
    const { target } = upstream;
    const parsed = taskSchema.safeParse(captured);
    if (!parsed.success) {
      return toolError(`${target.name} answered with a task bb cannot read`);
    }
    const task = parsed.data;
    const send = taskSender(upstream, caller, forward);
    const { principal } = caller;
    if (
      caller.era === "modern" &&
      caller.extensions[TASKS_EXTENSION] !== undefined
    ) {
      const exposed = taskIds.expose({
        owner: ownerOf(principal),
        connectionId: target.id,
        taskId: task.taskId,
      });
      if (principal.threadId !== null) {
        threadTasks.add(
          principal.threadId,
          `${target.id}|${task.taskId}`,
          async () => {
            await send(
              "tasks/cancel",
              { taskId: task.taskId },
              AbortSignal.timeout(connectTimeoutMs),
            );
          },
        );
      }
      log("task-relayed", { slug: target.slug });
      return {
        resultType: "task",
        content: [],
        ...taskFields(task),
        taskId: names === null ? exposed : names.id(exposed),
      };
    }
    log("task-held", { slug: target.slug });
    try {
      return await holdTask({
        task,
        connectionName: target.name,
        send,
        ask: askerFor(caller, target),
        signal: caller.signal,
        holdMs: taskHoldMs,
        now,
      });
    } catch (error) {
      if (error instanceof UnanswerableTaskError) {
        if (caller.era === "modern")
          throw missingTasksCapability(error.message);
        return toolError(error.message);
      }
      if (error instanceof NeedsSignInError) throw new Error(error.message);
      throw error;
    }
  }

  async function runTool(
    upstream: Upstream,
    tool: { name: string; definition: Tool | undefined },
    args: Record<string, unknown>,
    caller: Caller,
    forward: (info: UpstreamInfo) => Extensions,
    names: ConnectionNames | null,
    approval: { granted: boolean },
  ): Promise<CallToolResult | InputRequiredResult | CreatedTask> {
    const { approveCall } = options;
    const { threadId } = caller.principal;
    if (
      approveCall !== undefined &&
      threadId !== null &&
      caller.retry === undefined &&
      !approval.granted
    ) {
      const refusal = await approveCall({
        threadId,
        connection: connectionOf(upstream.target),
        tool: tool.name,
        definition: tool.definition,
        arguments: args,
        signal: caller.signal,
      });
      if (refusal !== null) {
        return caller.era === "direct"
          ? { content: [{ type: "text", text: refusal }] }
          : toolError(refusal);
      }
      approval.granted = true;
    }
    const started = now();
    const finish = (outcome: CallOutcome | null, result?: unknown): void => {
      if (outcome === null || options.onToolCall === undefined) return;
      try {
        options.onToolCall({
          connectionId: upstream.target.id,
          tool: tool.name,
          threadId: caller.principal.threadId,
          outcome,
          durationMs: Math.max(0, now() - started),
          at: started,
          requestBytes: sizeOf(args),
          resultBytes: result === undefined ? 0 : sizeOf(result),
        });
      } catch (error) {
        log("tool-call-not-kept", { error: errorText(error) });
      }
    };
    let session: Upstream;
    let answer: CallToolResult | InputRequiredResult;
    try {
      session = await sessionFor(
        upstream,
        caller.principal,
        () => toolCalls.declaresFor(caller),
        (info) => withTasks(info, forward(info)),
      );
      answer = await toolCalls.run(
        session,
        {
          params: { name: tool.name, arguments: args },
          run: (client, retry, requestOptions) =>
            client.callTool(
              {
                name: tool.name,
                arguments: args,
                ...retry,
                ...logLevelMeta(client.getProtocolEra(), caller.meta),
              },
              {
                ...requestOptions,
                allowInputRequired: true,
                ...(tool.definition === undefined
                  ? {}
                  : { toolDefinition: tool.definition }),
              },
            ),
        },
        caller,
      );
    } catch (error) {
      finish(failureOutcome(error, caller.signal));
      if (
        (error instanceof UnanswerableError ||
          error instanceof MissingCapabilityError) &&
        caller.era !== "modern"
      ) {
        return toolError(error.message);
      }
      if (error instanceof TokenRevokedError && caller.era !== "direct") {
        throw tokenRevoked(error);
      }
      if (
        error instanceof InterruptedByRestartError ||
        error instanceof CallEndedError
      ) {
        return toolError(error.message);
      }
      throw error;
    }
    if (isInputRequiredResult(answer)) return answer;
    const captured = session.takeTask(answer);
    if (
      captured === null &&
      caller.signal.aborted &&
      placeholderNonce(answer) !== null
    ) {
      const error = cancelledBy(caller.signal);
      finish(failureOutcome(error, caller.signal));
      throw error;
    }
    if (captured === null) {
      finish(answer.isError === true ? "error" : "ok", answer);
      return ownMeta(answer);
    }
    try {
      const settled = await settleTask(
        upstream,
        captured,
        caller,
        forward,
        names,
      );
      finish(
        isCreatedTask(settled)
          ? "task"
          : settled.isError === true
            ? "error"
            : "ok",
        settled,
      );
      return settled;
    } catch (error) {
      finish(failureOutcome(error, caller.signal));
      throw error;
    }
  }

  async function taskRequest(
    resolved: Resolved,
    method: TaskMethod,
    params: JsonObject,
    caller: Caller,
    inputResponses: unknown,
  ): Promise<JsonObject> {
    if (caller.extensions[TASKS_EXTENSION] === undefined) {
      throw missingTasksCapability("Missing required client capability");
    }
    const sent = withoutReservedMeta(params);
    const exposed = sent.taskId;
    if (typeof exposed !== "string") {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "taskId must be a string",
      );
    }
    const { principal } = caller;
    let target: UpstreamTarget | undefined;
    let held: string | null;
    if (resolved.kind === "aggregate") {
      const parsed = parseExposedId(exposed);
      target = visibleTarget(scopeOf(principal), parsed?.slug ?? null);
      held = parsed?.id ?? null;
    } else {
      target = resolved.upstream.target;
      held = exposed;
    }
    const taskId =
      target === undefined || held === null
        ? null
        : taskIds.open({
            owner: ownerOf(principal),
            connectionId: target.id,
            exposed: held,
          });
    if (target === undefined || taskId === null) throw taskNotFound();
    const upstream =
      resolved.kind === "connection" ? resolved.upstream : upstreamFor(target);
    const send = taskSender(upstream, caller, forwardOf(resolved.kind, caller));
    const key = `${target.id}|${taskId}`;
    const { threadId } = principal;
    if (method === "tasks/cancel") {
      taskQuestions.forget(key);
      if (threadId !== null) threadTasks.remove(threadId, key);
      return send(method, { ...sent, taskId }, caller.signal);
    }
    if (method === "tasks/update") {
      return send(
        method,
        {
          ...sent,
          taskId,
          inputResponses: jsonObjectSchema.parse(inputResponses ?? {}),
        },
        caller.signal,
      );
    }
    const task = parseDetailedTask(
      await send(method, { ...sent, taskId }, caller.signal),
      target.name,
    );
    if (isTerminal(task) && threadId !== null)
      threadTasks.remove(threadId, key);
    const ask = threadId === null ? null : askerFor(caller, target);
    const slug = target.slug;
    const shown =
      ask === null
        ? task
        : taskQuestions.intercept({
            key,
            task,
            ask,
            answer: async (inputKey, answer) => {
              await send(
                "tasks/update",
                {
                  taskId,
                  inputResponses: {
                    [inputKey]: jsonObjectSchema.parse(answer),
                  },
                },
                AbortSignal.timeout(connectTimeoutMs),
              );
            },
            failed: (error) =>
              log("task-answer-failed", { slug, error: errorText(error) }),
          });
    const { requestState: _state, result, ...fields } = shown;
    const toolResult =
      result === undefined || resolved.kind === "connection"
        ? null
        : toolResultOf(result);
    const namespaced =
      result === undefined
        ? {}
        : {
            result:
              toolResult === null
                ? result
                : jsonObjectSchema.parse(
                    namespacedToolResult(toolResult, namesOf(slug)),
                  ),
          };
    return jsonObjectSchema.parse({
      ...fields,
      ...namespaced,
      taskId: exposed,
    });
  }

  async function readThrough(
    upstream: Upstream,
    uri: string,
    caller: Caller,
    forward: (info: UpstreamInfo) => Extensions,
  ): Promise<ReadResourceResult | InputRequiredResult> {
    return ownMeta(
      await resourceReads.run(
        await sessionFor(
          upstream,
          caller.principal,
          () => resourceReads.declaresFor(caller),
          forward,
        ),
        {
          params: { uri },
          run: (client, retry, requestOptions) =>
            client.readResource(
              {
                uri,
                ...retry,
                ...logLevelMeta(client.getProtocolEra(), caller.meta),
              },
              {
                ...requestOptions,
                allowInputRequired: true,
                cacheMode: "bypass",
              },
            ),
        },
        caller,
      ),
    );
  }

  async function promptThrough(
    upstream: Upstream,
    name: string,
    args: Record<string, string> | undefined,
    caller: Caller,
    forward: (info: UpstreamInfo) => Extensions,
  ): Promise<GetPromptResult | InputRequiredResult> {
    return ownMeta(
      await promptGets.run(
        await sessionFor(
          upstream,
          caller.principal,
          () => promptGets.declaresFor(caller),
          forward,
        ),
        {
          params: { name, arguments: args },
          run: (client, retry, requestOptions) =>
            client.getPrompt(
              {
                name,
                ...(args === undefined ? {} : { arguments: args }),
                ...retry,
                ...logLevelMeta(client.getProtocolEra(), caller.meta),
              },
              { ...requestOptions, allowInputRequired: true },
            ),
        },
        caller,
      ),
    );
  }

  async function withSignIn<R>(
    principal: Principal,
    signal: AbortSignal,
    subject: string,
    attempt: () => Promise<R>,
    failed: (message: string) => R,
    refused: (message: string) => R = failed,
  ): Promise<R> {
    try {
      return await attempt();
    } catch (error) {
      if (error instanceof NeedsLaunchApprovalError) {
        return withLaunchApproval(
          principal,
          signal,
          subject,
          error,
          attempt,
          refused,
        );
      }
      if (error instanceof CredentialsRefusedError)
        return failed(error.message);
      if (!(error instanceof NeedsSignInError)) throw error;
      const { threadId } = principal;
      if (options.askSignIn === undefined || threadId === null) {
        return failed(error.message);
      }
      log("sign-in-asked", { slug: error.connection.slug, need: error.need });
      const done = await untilAborted(
        options.askSignIn({
          threadId,
          connection: {
            id: error.connection.id,
            slug: error.connection.slug,
            name: error.connection.name,
          },
          need: error.need,
          tool: subject,
        }),
        signal,
      );
      if (!done) return failed(stillNeedsSignIn(error));
      try {
        return await attempt();
      } catch (again) {
        if (again instanceof NeedsSignInError)
          return failed(stillNeedsSignIn(again));
        throw again;
      }
    }
  }

  async function withLaunchApproval<R>(
    principal: Principal,
    signal: AbortSignal,
    subject: string,
    error: NeedsLaunchApprovalError,
    attempt: () => Promise<R>,
    failed: (message: string) => R,
  ): Promise<R> {
    const { threadId } = principal;
    if (options.askLaunch === undefined || threadId === null) {
      return failed(error.message);
    }
    log("launch-approval-asked", { slug: error.connection.slug });
    const approved = await untilAborted(
      options.askLaunch({
        threadId,
        connection: error.connection,
        tool: subject,
        signal,
      }),
      signal,
    );
    if (approved === "asking") {
      return failed(
        `${error.connection.name} did not start: the person is being asked in this thread whether to run its command. Make this request again once they have answered.`,
      );
    }
    if (!approved) {
      return failed(
        `${error.connection.name} did not start: its command was not approved.`,
      );
    }
    try {
      return await attempt();
    } catch (again) {
      if (again instanceof NeedsLaunchApprovalError) {
        return failed(again.message);
      }
      throw again;
    }
  }

  async function routeExtension(
    handler: ExtensionHandler,
    method: string,
    spec: ExtensionMethod,
    params: JsonObject,
    caller: Caller,
  ): Promise<JsonObject> {
    const scope = scopeOf(caller.principal);
    const sent = withoutReservedMeta(params);
    const offering = async (
      target: UpstreamTarget,
    ): Promise<Upstream | null> => {
      const upstream = upstreamFor(target);
      await upstream.client();
      const settings = upstream.info?.capabilities.extensions?.[handler.id];
      return settings !== undefined && (spec.offered?.(settings) ?? true)
        ? upstream
        : null;
    };
    const send = async (
      upstream: Upstream,
      requestParams: JsonObject,
    ): Promise<JsonObject> => {
      const client = await relayClient(
        upstream,
        caller.principal,
        forwardedExtensions(
          handlers,
          caller.extensions,
          upstream.info?.capabilities.extensions,
        ),
      );
      return relayRequest(
        client,
        upstream.target.name,
        { method, params: requestParams },
        { timeout: callTimeoutMs, signal: caller.signal },
      );
    };
    const { route } = spec;
    if (route.kind === "every") {
      const { cursor: requested, ...unpaged } = sent;
      const targets = options.connections(scope);
      const ttls: number[] = [];
      const settled = await Promise.allSettled(
        targets.map(async (target) => {
          const upstream = await offering(target);
          if (upstream === null) return [];
          const names = namesOf(target.slug);
          const items: JsonObject[] = [];
          let cursor: string | undefined;
          for (let page = 0; page < EXTENSION_LIST_MAX_PAGES; page += 1) {
            const result = pageSchema.parse(
              await send(
                upstream,
                cursor === undefined ? unpaged : { ...unpaged, cursor },
              ),
            );
            const listed = z
              .array(jsonObjectSchema)
              .safeParse(result[route.list]);
            if (listed.success) {
              items.push(
                ...listed.data.map((entry) => route.item(entry, names)),
              );
            }
            if (result.ttlMs !== undefined) ttls.push(result.ttlMs);
            cursor = result.nextCursor;
            if (cursor === undefined) break;
          }
          return items;
        }),
      );
      settled.forEach((result, index) => {
        if (result.status === "rejected") {
          log("upstream-extension-failed", {
            slug: targets[index]?.slug,
            method,
            error: errorText(result.reason),
          });
        }
      });
      const page = pager.page(
        method,
        settled.flatMap((result) =>
          result.status === "fulfilled" ? result.value : [],
        ),
        typeof requested === "string" ? requested : undefined,
      );
      return {
        [route.list]: page.items,
        ...(page.nextCursor === undefined
          ? {}
          : { nextCursor: page.nextCursor }),
        ttlMs: ttls.length === 0 ? 0 : Math.min(...ttls),
        cacheScope: "private",
      };
    }
    const exposed = sent[route.param];
    const parsed =
      typeof exposed !== "string"
        ? null
        : route.kind === "uri"
          ? parseExposedUri(exposed)
          : parseExposedId(exposed);
    const target = visibleTarget(scope, parsed?.slug ?? null);
    if (parsed === null || target === undefined) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `${route.param} names nothing bb can reach: ${String(exposed)}`,
      );
    }
    const upstream = await offering(target);
    if (upstream === null) {
      throw new ProtocolError(
        ProtocolErrorCode.MethodNotFound,
        `${target.name} does not offer ${method}`,
      );
    }
    const value = "uri" in parsed ? parsed.uri : parsed.id;
    const result = await send(upstream, { ...sent, [route.param]: value });
    const renamed = route.result?.(result, namesOf(target.slug)) ?? result;
    return spec.cacheable === true
      ? cacheableResult(renamed, "private")
      : renamed;
  }

  async function watchTarget(
    resolved: Resolved,
    uri: string,
    scope: Scope,
  ): Promise<{
    upstream: Upstream;
    uri: string;
    names: ConnectionNames | null;
  }> {
    if (resolved.kind === "connection")
      return { upstream: resolved.upstream, uri, names: null };
    const found = await resolveUri(uri, scope);
    if (found === null) {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Resource not found: ${uri}`,
        { uri },
      );
    }
    return found;
  }

  async function listenScope(
    request: Request,
    view: View,
    principal: Principal,
  ): Promise<ListenScope | null> {
    const body = listenFilterSchema.safeParse(
      await request
        .clone()
        .json()
        .catch(() => null),
    );
    const uris = body.success
      ? (body.data.params.notifications.resourceSubscriptions ?? [])
      : [];
    if (uris.length === 0) return null;
    const resolved = await resolveView(view, principal);
    if (resolved === null) return null;
    let listener: ((event: ServerEvent) => void) | null = null;
    const releases: (() => void)[] = [];
    const settled = await Promise.allSettled(
      [...new Set(uris)].map(async (uri) => {
        const found = await watchTarget(resolved, uri, scopeOf(principal));
        releases.push(
          await resourceSubscriptions.watch(found.upstream, found.uri, {
            deliver: (updated) => {
              if (updated === found.uri)
                listener?.({ kind: "resource_updated", uri });
            },
          }),
        );
      }),
    );
    for (const result of settled) {
      if (result.status === "rejected") {
        log("listen-subscribe-failed", { error: errorText(result.reason) });
      }
    }
    let released = false;
    return {
      get bound() {
        return listener !== null;
      },
      watch(next) {
        listener = next;
      },
      release() {
        if (released) return;
        released = true;
        listener = null;
        for (const release of releases) release();
      },
    };
  }

  async function capabilitiesFor(
    resolved: Resolved,
    principal: Principal,
    exact: boolean,
  ): Promise<ServerCapabilities> {
    if (resolved.kind === "connection") {
      const offered = resolved.info.capabilities;
      return {
        ...(offered.tools === undefined
          ? {}
          : { tools: { listChanged: true } }),
        ...(offered.resources === undefined
          ? {}
          : {
              resources: {
                listChanged: true,
                ...(offered.resources.subscribe === true
                  ? { subscribe: true }
                  : {}),
              },
            }),
        ...(offered.prompts === undefined
          ? {}
          : { prompts: { listChanged: true } }),
        ...(mayComplete(offered) ? { completions: {} } : {}),
        ...(offered.logging === undefined ? {} : { logging: {} }),
        ...(offered.extensions === undefined || !hasKeys(offered.extensions)
          ? {}
          : { extensions: offered.extensions }),
      };
    }
    const always: ServerCapabilities = {
      tools: { listChanged: true },
      resources: { listChanged: true, subscribe: true },
      prompts: { listChanged: true },
      completions: {},
      logging: {},
    };
    if (!exact) return always;
    const settled = await Promise.allSettled(
      options.connections(scopeOf(principal)).map(async (target) => {
        const upstream = upstreamFor(target);
        await upstream.client();
        return upstream.info;
      }),
    );
    const infos = settled.flatMap((result) =>
      result.status === "fulfilled" && result.value !== null
        ? [result.value]
        : [],
    );
    const extensions = advertisedExtensions(
      handlers,
      infos.map((info) => info.capabilities.extensions),
    );
    return hasKeys(extensions) ? { ...always, extensions } : always;
  }

  function buildServer(
    resolved: Resolved,
    era: ProtocolEra,
    principal: Principal,
    capabilities: ServerCapabilities,
  ): Server {
    const scope = scopeOf(principal);
    const server = new Server(
      resolved.kind === "aggregate"
        ? { name: "bb", title: "bb MCP connections", version: options.version }
        : {
            name: "bb",
            title: `${resolved.upstream.target.name} (through bb)`,
            version: options.version,
          },
      {
        capabilities,
        instructions:
          resolved.kind === "aggregate"
            ? "Tools, resources and prompts from the MCP servers connected to bb. Each tool and prompt name starts with its connection's short name, and each resource address names its connection."
            : resolved.info.instructions,
      },
    );

    const callerOf = (context: ServerContext): Caller => {
      const request = context.mcpReq;
      const envelope = modernEnvelopeSchema.safeParse(request.envelope);
      const declared =
        era === "modern"
          ? envelope.success
            ? envelope.data[CLIENT_CAPABILITIES_KEY]
            : undefined
          : declaredInputSchema.safeParse(server.getClientCapabilities()).data;
      const token = request._meta?.progressToken;
      const requestState =
        era === "modern" ? request.requestState() : undefined;
      const meta = forwardedMeta(request._meta);
      return {
        ...(meta === undefined ? {} : { meta }),
        principal,
        era,
        elicitation: declared?.elicitation !== undefined,
        urlElicitation: declared?.elicitation?.url !== undefined,
        sampling: declared?.sampling !== undefined,
        roots: declared?.roots !== undefined,
        extensions: declared?.extensions ?? NO_EXTENSIONS,
        signal: request.signal,
        ...(era === "legacy"
          ? {
              push: (params, signal) =>
                request.send(
                  { method: "elicitation/create", params },
                  { signal },
                ),
              send: (input, signal) => request.send(input, { signal }),
              completeElicitation: (elicitationId) =>
                void request
                  .notify({
                    method: "notifications/elicitation/complete",
                    params: { elicitationId },
                  })
                  .catch(() => undefined),
            }
          : {}),
        ...(token === undefined
          ? {}
          : {
              onProgress: (progress) =>
                void request
                  .notify({
                    method: "notifications/progress",
                    params: { progressToken: token, ...progress },
                  })
                  .catch(() => undefined),
            }),
        ...(typeof requestState === "string"
          ? {
              retry: {
                inputResponses: request.inputResponses ?? {},
                requestState,
              },
            }
          : request.inputResponses !== undefined &&
              hasKeys(request.inputResponses)
            ? { unsolicited: request.inputResponses }
            : {}),
      };
    };
    let sessionLevel: LoggingLevel | undefined;
    const logRouteOf = (context: ServerContext): LogRoute | null => {
      if (capabilities.logging === undefined) return null;
      let threshold: LoggingLevel | undefined = sessionLevel;
      if (era === "modern") {
        const asked = z
          .looseObject({ [LOG_LEVEL_KEY]: logLevelSchema })
          .safeParse(context.mcpReq.envelope);
        if (!asked.success) return null;
        threshold = asked.data[LOG_LEVEL_KEY];
      }
      const { notify } = context.mcpReq;
      return {
        threshold,
        upstreamLevel: threshold,
        send: (message, slug) =>
          void notify({
            method: "notifications/message",
            params: prefixedLogger(
              message,
              resolved.kind === "aggregate" ? slug : null,
            ),
          }).catch(() => undefined),
      };
    };
    if (era === "legacy" && capabilities.logging !== undefined) {
      server.setRequestHandler("logging/setLevel", (request) => {
        sessionLevel = request.params.level;
        return {};
      });
    }
    const missingElicitation = (error: UnanswerableError): ProtocolError =>
      new ProtocolError(
        ProtocolErrorCode.MissingRequiredClientCapability,
        error.message,
        {
          requiredCapabilities: { elicitation: {} },
        },
      );
    const guard = async <T>(
      context: ServerContext,
      run: () => Promise<T>,
    ): Promise<T> => {
      try {
        return await withLogRoute(logRouteOf(context), run);
      } catch (error) {
        if (error instanceof UnanswerableError) throw missingElicitation(error);
        if (error instanceof MissingCapabilityError) {
          throw new ProtocolError(
            ProtocolErrorCode.MissingRequiredClientCapability,
            error.message,
            { requiredCapabilities: { [error.capability]: {} } },
          );
        }
        if (error instanceof TokenRevokedError) throw tokenRevoked(error);
        if (
          error instanceof InterruptedByRestartError ||
          error instanceof CallEndedError
        ) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            error.message,
          );
        }
        if (
          era === "modern" &&
          error instanceof ProtocolError &&
          error.code === LEGACY_RESOURCE_NOT_FOUND
        ) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            error.message,
            error.data,
          );
        }
        throw error;
      }
    };
    const relayOptions = { timeout: connectTimeoutMs };

    if (capabilities.tools !== undefined) {
      server.setRequestHandler("tools/list", async (request, context) => {
        if (resolved.kind === "aggregate") {
          const catalog = await catalogTools(scope);
          const tools = exposedTo(principal, catalog.tools);
          const { signIn } = catalog;
          const page = pager.page(
            "tools/list",
            [
              ...tools.map(({ name, connection, tool }) => ({
                ...withExposedAppUri(
                  withoutHeaderAnnotations(tool),
                  namesOf(connection.slug).uri,
                ),
                name,
                title: tool.title ?? `${connection.name}: ${tool.name}`,
              })),
              ...signIn.map(signInPlaceholder),
            ],
            request.params?.cursor,
          );
          return {
            tools: page.items,
            ...(page.nextCursor === undefined
              ? {}
              : { nextCursor: page.nextCursor }),
          };
        }
        const client = await relayClient(
          resolved.upstream,
          principal,
          callerOf(context).extensions,
        );
        const complete = request.params?.cursor === undefined;
        if (!complete) await upstreamTools(resolved.upstream);
        const listed = await client.listTools(request.params, relayOptions);
        const held = review(resolved.upstream.target, listed.tools, complete);
        const off = disabledTools([resolved.upstream.target.id]).get(
          resolved.upstream.target.id,
        );
        return off === undefined && held.size === 0
          ? listed
          : {
              ...listed,
              tools: listed.tools.filter(
                (tool) => off?.has(tool.name) !== true && !held.has(tool.name),
              ),
            };
      });
      server.setRequestHandler("tools/call", (request, context) => {
        const args = request.params.arguments ?? {};
        const caller = callerOf(context);
        const approval = { granted: false };
        const placeholder =
          resolved.kind === "aggregate"
            ? signInPlaceholderOf(request.params.name, scope)
            : null;
        let attempts = 0;
        return guard(context, () =>
          withSignIn(
            principal,
            caller.signal,
            request.params.name,
            async () => {
              attempts += 1;
              const found =
                resolved.kind === "aggregate"
                  ? await resolveExposed(request.params.name, scope)
                  : isToolOff(resolved.upstream.target.id, request.params.name)
                    ? null
                    : await (async () => {
                        const listed = await upstreamTools(resolved.upstream);
                        return {
                          upstream: resolved.upstream,
                          tool: listed.tools.find(
                            (candidate) =>
                              candidate.name === request.params.name,
                          ),
                          held: listed.held.get(request.params.name) ?? null,
                        };
                      })();
              if (placeholder !== null && (found === null || attempts > 1))
                return signedInResult(placeholder);
              if (found === null) {
                throw new ProtocolError(
                  ProtocolErrorCode.InvalidParams,
                  `Unknown tool: ${request.params.name}`,
                );
              }
              if (found.held !== null) {
                return heldCall(
                  principal,
                  found.upstream.target,
                  found.tool?.name ?? request.params.name,
                  found.held,
                );
              }
              if (found.tool === null) {
                throw new ProtocolError(
                  ProtocolErrorCode.InvalidParams,
                  neverListedText(
                    found.upstream.target.name,
                    request.params.name.slice(
                      found.upstream.target.slug.length + 2,
                    ),
                  ),
                );
              }
              if (
                found.tool === undefined &&
                refusesUnlisted(found.upstream.target, request.params.name)
              ) {
                throw new ProtocolError(
                  ProtocolErrorCode.InvalidParams,
                  neverListedText(
                    found.upstream.target.name,
                    request.params.name,
                  ),
                );
              }
              const answer = await runTool(
                found.upstream,
                {
                  name: found.tool?.name ?? request.params.name,
                  definition: found.tool,
                },
                args,
                caller,
                forwardOf(resolved.kind, caller),
                resolved.kind === "aggregate"
                  ? namesOf(found.upstream.target.slug)
                  : null,
                approval,
              );
              return resolved.kind === "connection" ||
                isInputRequiredResult(answer) ||
                isCreatedTask(answer)
                ? answer
                : namespacedToolResult(
                    answer,
                    namesOf(found.upstream.target.slug),
                  );
            },
            toolError,
          ),
        );
      });
    }

    if (capabilities.resources !== undefined) {
      if (resolved.kind === "aggregate") {
        server.setRequestHandler("resources/list", async (request) => {
          const { resources } = await listResources(scope);
          const page = pager.page(
            "resources/list",
            resources.map((entry) => entry.item),
            request.params?.cursor,
          );
          return {
            resources: page.items,
            ...(page.nextCursor === undefined
              ? {}
              : { nextCursor: page.nextCursor }),
          };
        });
        server.setRequestHandler(
          "resources/templates/list",
          async (request) => {
            const { templates } = await listResources(scope);
            const page = pager.page(
              "resources/templates/list",
              templates.map((entry) => entry.item),
              request.params?.cursor,
            );
            return {
              resourceTemplates: page.items,
              ...(page.nextCursor === undefined
                ? {}
                : { nextCursor: page.nextCursor }),
            };
          },
        );
        server.setRequestHandler("resources/read", (request, context) => {
          const caller = callerOf(context);
          const { uri } = request.params;
          return guard(context, () =>
            withSignIn(
              principal,
              caller.signal,
              uri,
              async () => {
                const found = await resolveUri(uri, scope);
                if (found === null) {
                  throw new ProtocolError(
                    ProtocolErrorCode.InvalidParams,
                    `Resource not found: ${uri}`,
                    { uri },
                  );
                }
                const answer = await readThrough(
                  found.upstream,
                  found.uri,
                  caller,
                  forwardOf("aggregate", caller),
                );
                return isInputRequiredResult(answer)
                  ? answer
                  : namespacedRead(answer, found.names);
              },
              protocolFailure,
              launchRefusal,
            ),
          );
        });
      } else {
        const { upstream } = resolved;
        server.setRequestHandler("resources/list", async (request, context) =>
          (
            await relayClient(upstream, principal, callerOf(context).extensions)
          ).listResources(request.params, relayOptions),
        );
        server.setRequestHandler(
          "resources/templates/list",
          async (request, context) =>
            (
              await relayClient(
                upstream,
                principal,
                callerOf(context).extensions,
              )
            ).listResourceTemplates(request.params, relayOptions),
        );
        server.setRequestHandler("resources/read", (request, context) => {
          const caller = callerOf(context);
          return guard(context, () =>
            readThrough(
              upstream,
              request.params.uri,
              caller,
              forwardOf("connection", caller),
            ),
          );
        });
      }
    }

    if (era === "legacy" && capabilities.resources?.subscribe === true) {
      const watching = new Map<string, () => void>();
      server.setRequestHandler("resources/subscribe", async (request) => {
        const { uri } = request.params;
        if (watching.has(uri)) return {};
        const found = await watchTarget(resolved, uri, scope);
        const release = await resourceSubscriptions.watch(
          found.upstream,
          found.uri,
          {
            deliver: (updated) =>
              void server
                .sendResourceUpdated({
                  uri:
                    found.names === null ? updated : found.names.uri(updated),
                })
                .catch(() => undefined),
          },
        );
        if (watching.has(uri)) release();
        else watching.set(uri, release);
        return {};
      });
      server.setRequestHandler("resources/unsubscribe", (request) => {
        watching.get(request.params.uri)?.();
        watching.delete(request.params.uri);
        return {};
      });
      server.onclose = () => {
        for (const release of watching.values()) release();
        watching.clear();
      };
    }

    if (capabilities.prompts !== undefined) {
      if (resolved.kind === "aggregate") {
        server.setRequestHandler("prompts/list", async (request) => {
          const { prompts } = await listPrompts(scope);
          const page = pager.page(
            "prompts/list",
            prompts.map((entry) => entry.item),
            request.params?.cursor,
          );
          return {
            prompts: page.items,
            ...(page.nextCursor === undefined
              ? {}
              : { nextCursor: page.nextCursor }),
          };
        });
        server.setRequestHandler("prompts/get", (request, context) => {
          const caller = callerOf(context);
          const { name } = request.params;
          return guard(context, () =>
            withSignIn(
              principal,
              caller.signal,
              name,
              async () => {
                const found = await resolvePrompt(name, scope);
                if (found === null) {
                  throw new ProtocolError(
                    ProtocolErrorCode.InvalidParams,
                    `Unknown prompt: ${name}`,
                  );
                }
                const answer = await promptThrough(
                  found.upstream,
                  found.prompt.name,
                  request.params.arguments,
                  caller,
                  forwardOf("aggregate", caller),
                );
                return isInputRequiredResult(answer)
                  ? answer
                  : namespacedPrompt(answer, found.names);
              },
              protocolFailure,
              launchRefusal,
            ),
          );
        });
      } else {
        const { upstream } = resolved;
        server.setRequestHandler("prompts/list", async (request, context) =>
          (
            await relayClient(upstream, principal, callerOf(context).extensions)
          ).listPrompts(request.params, relayOptions),
        );
        server.setRequestHandler("prompts/get", (request, context) => {
          const caller = callerOf(context);
          return guard(context, () =>
            promptThrough(
              upstream,
              request.params.name,
              request.params.arguments,
              caller,
              forwardOf("connection", caller),
            ),
          );
        });
      }
    }

    if (capabilities.completions !== undefined) {
      server.setRequestHandler(
        "completion/complete",
        async (request, context) => {
          const caller = callerOf(context);
          const { ref } = request.params;
          let upstream: Upstream;
          let upstreamRef = ref;
          if (resolved.kind === "connection") {
            upstream = resolved.upstream;
          } else if (ref.type === "ref/prompt") {
            const found = await resolvePrompt(ref.name, scope);
            if (found === null) {
              throw new ProtocolError(
                ProtocolErrorCode.InvalidParams,
                `Unknown prompt: ${ref.name}`,
              );
            }
            upstream = found.upstream;
            upstreamRef = { ...ref, name: found.prompt.name };
          } else {
            const found = await resolveUri(ref.uri, scope);
            if (found === null) {
              throw new ProtocolError(
                ProtocolErrorCode.InvalidParams,
                `Resource not found: ${ref.uri}`,
                { uri: ref.uri },
              );
            }
            upstream = found.upstream;
            upstreamRef = { ...ref, uri: found.uri };
          }
          const client = await relayClient(
            upstream,
            principal,
            resolved.kind === "connection" || upstream.info === null
              ? caller.extensions
              : forwardOf("aggregate", caller)(upstream.info),
          );
          try {
            return await client.complete(
              {
                ref: upstreamRef,
                argument: request.params.argument,
                ...(request.params.context === undefined
                  ? {}
                  : { context: request.params.context }),
                ...(caller.meta === undefined ? {} : { _meta: caller.meta }),
              },
              { ...relayOptions, signal: caller.signal },
            );
          } catch (error) {
            if (isNotImplemented(error)) {
              throw new ProtocolError(
                ProtocolErrorCode.MethodNotFound,
                `${upstream.target.name} does not offer completion`,
              );
            }
            throw error;
          }
        },
      );
    }

    if (era === "modern" && capabilities.tools !== undefined) {
      for (const method of TASK_METHODS) {
        server.setRequestHandler(
          method,
          { params: jsonObjectSchema },
          (params, context) =>
            taskRequest(
              resolved,
              method,
              params,
              callerOf(context),
              context.mcpReq.inputResponses,
            ),
        );
      }
    }

    if (resolved.kind === "aggregate") {
      for (const handler of handlers) {
        for (const [method, spec] of Object.entries(handler.methods)) {
          server.setRequestHandler(
            method,
            { params: jsonObjectSchema },
            (params, context) =>
              routeExtension(handler, method, spec, params, callerOf(context)),
          );
        }
      }
    } else {
      const { upstream } = resolved;
      server.fallbackRequestHandler = async (request, context) => {
        if (CORE_METHODS.has(request.method)) {
          throw new ProtocolError(
            ProtocolErrorCode.MethodNotFound,
            `Method not found: ${request.method}`,
          );
        }
        const params = jsonObjectSchema.safeParse(request.params ?? {});
        if (!params.success) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            "params must be a JSON object",
          );
        }
        const caller = callerOf(context);
        const client = await relayClient(
          upstream,
          principal,
          caller.extensions,
        );
        const relayed = await relayRequest(
          client,
          upstream.target.name,
          {
            method: request.method,
            params: withoutReservedMeta(params.data),
          },
          { timeout: callTimeoutMs, signal: caller.signal },
        );
        return extensionMethod(handlers, request.method)?.cacheable === true
          ? cacheableResult(relayed, "upstream")
          : relayed;
      };
    }
    return server;
  }

  async function resolveView(
    view: View,
    principal: Principal,
  ): Promise<Resolved | null> {
    if (view.kind === "aggregate") return view;
    const target = visibleTarget(scopeOf(principal), view.slug);
    if (target === undefined) return null;
    const upstream = upstreamFor(target);
    await upstream.client();
    const { info } = upstream;
    return info === null ? null : { kind: "connection", upstream, info };
  }

  async function checkParamHeaders(
    request: Request,
    upstream: Upstream,
  ): Promise<Response | null> {
    const call = toolCallOf(
      await request
        .clone()
        .json()
        .catch(() => null),
    );
    if (call === null || isToolOff(upstream.target.id, call.params.name)) {
      return null;
    }
    const listed = await upstreamTools(upstream);
    if (listed.held.has(call.params.name)) return null;
    const tool = listed.tools.find(
      (candidate) => candidate.name === call.params.name,
    );
    if (tool === undefined) return null;
    const mismatch = paramHeaderMismatch(
      tool.inputSchema,
      call.params.arguments,
      request.headers,
    );
    if (mismatch === null) return null;
    log("param-header-rejected", {
      connection: upstream.target.slug,
      tool: call.params.name,
      cell: mismatch.cell,
    });
    return paramHeaderRejection(call.id, mismatch);
  }

  const modern = createMcpHandler(
    async (context) => {
      const { view, principal } = requestContextSchema.parse(
        context.authInfo?.extra,
      );
      const resolved = await resolveView(view, principal);
      if (resolved === null) throw new Error("the connection is not available");
      const exact =
        context.requestInfo?.headers.get("mcp-method") === "server/discover";
      return buildServer(
        resolved,
        "modern",
        principal,
        await capabilitiesFor(resolved, principal, exact),
      );
    },
    {
      legacy: "reject",
      bus,
      keepAliveMs: KEEP_ALIVE_MS,
      onerror: (error) => log("downstream-error", { error: error.message }),
    },
  );

  function announce(kind: CatalogKind): void {
    options.onCatalogChanged?.(kind);
    if (kind === "tools") modern.notify.toolsChanged();
    else if (kind === "resources") modern.notify.resourcesChanged();
    else modern.notify.promptsChanged();
    for (const session of sessions.values()) {
      const send = async (): Promise<void> => {
        if (kind === "tools") await session.server.sendToolListChanged();
        else if (kind === "resources")
          await session.server.sendResourceListChanged();
        else await session.server.sendPromptListChanged();
      };
      void send().catch(() => undefined);
    }
  }

  interface TokenStream {
    end(): void;
    done: Promise<void>;
    lasting: boolean;
    legacy: boolean;
  }
  const tokenStreams = new Map<string, Set<TokenStream>>();

  function endable(
    tokenId: string,
    response: Response,
    kind: { lasting: boolean; legacy: boolean },
  ): Response {
    const source = response.body;
    if (source === null || !isEventStream(response)) return response;
    const reader = source.getReader();
    const owned = tokenStreams.get(tokenId) ?? new Set<TokenStream>();
    tokenStreams.set(tokenId, owned);
    let finished = false;
    let settle = (): void => undefined;
    const stream: TokenStream = {
      end: () => undefined,
      done: new Promise<void>((resolve) => {
        settle = resolve;
      }),
      ...kind,
    };
    const finish = (): void => {
      finished = true;
      owned.delete(stream);
      if (owned.size === 0 && tokenStreams.get(tokenId) === owned) {
        tokenStreams.delete(tokenId);
      }
      settle();
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream.end = () => {
          if (finished) return;
          finish();
          void reader.cancel(new TokenRevokedError()).catch(() => undefined);
          controller.close();
        };
        owned.add(stream);
      },
      async pull(controller) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (error) {
          if (finished) return;
          finish();
          controller.error(error);
          return;
        }
        if (finished) return;
        if (chunk.done) {
          finish();
          controller.close();
          return;
        }
        controller.enqueue(chunk.value);
      },
      cancel(reason) {
        finish();
        return reader.cancel(reason);
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  function sweepSessions(): void {
    const cutoff = now() - sessionIdleMs;
    for (const [id, session] of sessions) {
      if (session.lastUsed < cutoff) {
        sessions.delete(id);
        options.legacySessions?.drop(id);
        void session.transport.close().catch(() => undefined);
      }
    }
    options.legacySessions?.sweep(cutoff);
  }

  function touchSession(id: string, session: LegacySession): void {
    const at = now();
    session.lastUsed = at;
    if (at - session.savedAt < SESSION_TOUCH_MS) return;
    session.savedAt = at;
    options.legacySessions?.touch(id, at);
  }

  function announceTo(session: LegacySession): void {
    void (async () => {
      await session.server.sendToolListChanged();
      await session.server.sendResourceListChanged();
      await session.server.sendPromptListChanged();
    })().catch(() => undefined);
  }

  async function openSession(
    view: View,
    principal: Principal,
    fixedId: string | null,
  ): Promise<{
    server: Server;
    transport: WebStandardStreamableHTTPServerTransport;
  } | null> {
    const resolved = await resolveView(view, principal);
    if (resolved === null) return null;
    const server = buildServer(
      resolved,
      "legacy",
      principal,
      await capabilitiesFor(resolved, principal, true),
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => fixedId ?? randomUUID(),
      onsessioninitialized: (id) => {
        const at = now();
        sessions.set(id, {
          transport,
          server,
          tokenId: principal.tokenId,
          viewKey: JSON.stringify(view),
          lastUsed: at,
          savedAt: at,
          announce: fixedId !== null,
        });
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
        options.legacySessions?.drop(id);
      },
    });
    await server.connect(transport);
    return { server, transport };
  }

  const reviving = new Map<string, Promise<LegacySession | null>>();

  function reviveOnce(
    sessionId: string,
    view: View,
    principal: Principal,
  ): Promise<LegacySession | null> {
    const key = JSON.stringify([sessionId, principal.tokenId, view]);
    const pending = reviving.get(key);
    if (pending !== undefined) return pending;
    const revival = reviveSession(sessionId, view, principal).finally(() => {
      reviving.delete(key);
    });
    reviving.set(key, revival);
    return revival;
  }

  async function reviveSession(
    sessionId: string,
    view: View,
    principal: Principal,
  ): Promise<LegacySession | null> {
    const store = options.legacySessions;
    if (store === undefined) return null;
    const record = store.find(sessionId);
    if (
      record === null ||
      record.tokenId !== principal.tokenId ||
      record.viewKey !== JSON.stringify(view) ||
      record.lastUsed < now() - sessionIdleMs
    )
      return null;
    sweepSessions();
    if (sessions.size >= MAX_LEGACY_SESSIONS) return null;
    const opened = await openSession(view, principal, sessionId);
    if (opened === null) return null;
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": record.protocolVersion,
    };
    const initialized = await opened.transport.handleRequest(
      new Request(LOCAL_SESSION_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: REVIVE_REQUEST_ID,
          method: "initialize",
          params: {
            protocolVersion: record.protocolVersion,
            capabilities: record.capabilities,
            clientInfo: record.clientInfo,
          },
        }),
      }),
    );
    await initialized.text();
    const session = sessions.get(sessionId);
    if (session === undefined) return null;
    await opened.transport.handleRequest(
      new Request(LOCAL_SESSION_URL, {
        method: "POST",
        headers: { ...headers, "mcp-session-id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      }),
    );
    store.touch(sessionId, now());
    log("legacy-session-recreated", {
      protocolVersion: record.protocolVersion,
      view: view.kind,
    });
    return session;
  }

  async function handleLegacy(
    request: Request,
    view: View,
    principal: Principal,
  ): Promise<Response> {
    const viewKey = JSON.stringify(view);
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId !== null) {
      const session =
        sessions.get(sessionId) ??
        (await reviveOnce(sessionId, view, principal));

      if (
        session === undefined ||
        session === null ||
        session.tokenId !== principal.tokenId ||
        session.viewKey !== viewKey
      ) {
        return jsonRpcError(404, -32001, "Session not found");
      }
      touchSession(sessionId, session);
      const answered = endable(
        principal.tokenId,
        await session.transport.handleRequest(request),
        { lasting: request.method === "GET", legacy: true },
      );
      if (session.announce && request.method === "GET") {
        session.announce = false;
        announceTo(session);
      }
      return answered;
    }
    if (request.method !== "POST") {
      return jsonRpcError(
        400,
        ProtocolErrorCode.InvalidRequest,
        "Mcp-Session-Id header is required",
      );
    }
    sweepSessions();
    if (sessions.size >= MAX_LEGACY_SESSIONS) {
      return jsonRpcError(
        503,
        ProtocolErrorCode.InternalError,
        "Too many open sessions",
      );
    }
    const initialize = legacyInitializeSchema.safeParse(
      await request
        .clone()
        .json()
        .catch(() => null),
    );
    const opened = await openSession(view, principal, null);
    if (opened === null)
      return jsonRpcError(404, -32001, "Connection not found");
    const answered = endable(
      principal.tokenId,
      await opened.transport.handleRequest(request),
      { lasting: false, legacy: true },
    );
    const id = opened.transport.sessionId;
    const client = initialize.success
      ? initializeClient(initialize.data.params)
      : null;
    if (
      id !== undefined &&
      sessions.has(id) &&
      initialize.success &&
      client !== null
    ) {
      options.legacySessions?.save(id, {
        tokenId: principal.tokenId,
        viewKey,
        protocolVersion: initialize.data.params.protocolVersion,
        ...client,
        lastUsed: now(),
      });
    }
    return answered;
  }

  return {
    async handle(request, view, principal) {
      try {
        if (!(await withinRequestCap(request))) {
          log("downstream-request-too-large", {});
          return jsonRpcError(
            413,
            ProtocolErrorCode.InvalidRequest,
            "The request is larger than 8 MB",
          );
        }
        if (request.method !== "POST" || (await isLegacyRequest(request))) {
          return await handleLegacy(request, view, principal);
        }
        const resolved =
          view.kind === "connection"
            ? await resolveView(view, principal)
            : null;
        if (view.kind === "connection" && resolved === null) {
          return jsonRpcError(404, -32001, "Connection not found");
        }
        const method = request.headers.get("mcp-method");
        if (resolved?.kind === "connection" && method === "tools/call") {
          const rejected = await checkParamHeaders(request, resolved.upstream);
          if (rejected !== null) return rejected;
        }
        const listening =
          method === "subscriptions/listen"
            ? await listenScope(request, view, principal)
            : null;
        const serve = (): Promise<Response> =>
          modern.fetch(request, {
            authInfo: {
              token: principal.tokenId,
              clientId: "bb",
              scopes: [],
              extra: { view, principal } satisfies z.infer<
                typeof requestContextSchema
              >,
            },
          });
        const fetched =
          listening === null
            ? serve()
            : listenScopes.run(listening, serve).then(
                (response) => {
                  if (!listening.bound) listening.release();
                  return response;
                },
                (error: unknown) => {
                  listening.release();
                  throw error;
                },
              );
        const answer =
          method === null || CORE_METHODS.has(method)
            ? fetched
            : fetched.then(withMethodNotFoundStatus);
        return endable(
          principal.tokenId,
          acceptsEventStream(request)
            ? await withEarlyHead(answer, earlyHeadAfterMs)
            : await answer,
          { lasting: listening !== null, legacy: false },
        );
      } catch (error) {
        log("downstream-request-failed", { error: errorText(error) });
        return jsonRpcError(
          502,
          ProtocolErrorCode.InternalError,
          errorText(error),
        );
      }
    },
    listTools,
    listResources,
    listPrompts,
    catalogChanged: () => {
      for (const kind of CATALOG_KINDS) announce(kind);
    },
    stopThread: (threadId) => {
      const stopped =
        toolCalls.stopThread(threadId) +
        resourceReads.stopThread(threadId) +
        promptGets.stopThread(threadId);
      if (stopped > 0) log("thread-calls-stopped", { threadId, stopped });
      return stopped;
    },
    async endToken(tokenId) {
      let ended =
        toolCalls.stopToken(tokenId) +
        resourceReads.stopToken(tokenId) +
        promptGets.stopToken(tokenId);
      const answering = [...(tokenStreams.get(tokenId) ?? [])]
        .filter((stream) => !stream.lasting)
        .map((stream) => stream.done);
      if (answering.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.all(answering),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, REVOKED_ANSWER_WAIT_MS);
          }),
        ]);
        clearTimeout(timer);
      }
      for (const stream of [...(tokenStreams.get(tokenId) ?? [])]) {
        stream.end();
        if (!stream.legacy) ended += 1;
      }
      const closing: Promise<void>[] = [];
      for (const [id, session] of sessions) {
        if (session.tokenId !== tokenId) continue;
        sessions.delete(id);
        options.legacySessions?.drop(id);
        closing.push(session.transport.close().catch(() => undefined));
        ended += 1;
      }
      for (const sessionsOfConnection of callerSessions.values()) {
        for (const [key, session] of sessionsOfConnection) {
          if (!key.startsWith(`${tokenId}|`)) continue;
          sessionsOfConnection.delete(key);
          closing.push(session.close().catch(() => undefined));
        }
      }
      await Promise.all(closing);
      if (ended > 0) log("token-ended", { tokenId, ended });
      return ended;
    },
    async callTool({ name, arguments: args, principal, signal }) {
      const approval = { granted: false };
      try {
        return await withSignIn(
          principal,
          signal,
          name,
          async (): Promise<CallToolResult> => {
            const found = await resolveExposed(name, scopeOf(principal));
            if (found === null) return toolError(`Unknown tool: ${name}`);
            if (found.tool === null) {
              return toolError(
                neverListedText(
                  found.upstream.target.name,
                  name.slice(found.upstream.target.slug.length + 2),
                ),
              );
            }
            if (found.held !== null) {
              return heldCall(
                principal,
                found.upstream.target,
                found.tool.name,
                found.held,
              );
            }
            const answer = await runTool(
              found.upstream,
              { name: found.tool.name, definition: found.tool },
              args,
              directCaller(principal, signal),
              () => NO_EXTENSIONS,
              null,
              approval,
            );
            if (isCreatedTask(answer)) {
              return toolError(
                `${found.upstream.target.name} answered with a task bb did not wait for`,
              );
            }
            return isInputRequiredResult(answer)
              ? toolError(
                  new UnanswerableError(found.upstream.target.name).message,
                )
              : namespacedToolResult(
                  answer,
                  namesOf(found.upstream.target.slug),
                );
          },
          toolError,
        );
      } catch (error) {
        return toolError(errorText(error));
      }
    },
    async describeTool(name, scope) {
      const found = await resolveExposed(name, scope);
      return found === null || found.tool === null
        ? null
        : { connection: connectionOf(found.upstream.target), tool: found.tool };
    },
    async callAppTool({
      connectionId,
      name,
      arguments: args,
      principal,
      confirmed,
      signal,
    }) {
      const { upstream, target } = await appTarget(connectionId, principal);
      const find = async (): Promise<{
        tool: Tool | undefined;
        held: HeldKind | null;
      }> => {
        const listed = await upstreamTools(upstream);
        return {
          tool: listed.tools.find((tool) => tool.name === name),
          held: listed.held.get(name) ?? null,
        };
      };
      let found = await find();
      if (found.tool === undefined) {
        stale.tools.add(target.id);
        found = await find();
      }
      const { tool, held } = found;
      if (tool === undefined || isToolOff(target.id, tool.name)) {
        throw new AppRefusedError(
          `${target.name} has no tool ${name} for this thread`,
        );
      }
      if (held !== null) {
        return {
          status: "done",
          result: heldCall(principal, target, name, held),
        };
      }
      if (!callableByApp(tool)) {
        throw new AppRefusedError(
          `${target.name} does not let its apps call ${name}`,
        );
      }
      if (!confirmed && tool.annotations?.readOnlyHint !== true) {
        return { status: "ask", tool };
      }
      const definition = tool;
      const result = await withSignIn(
        principal,
        signal,
        name,
        async (): Promise<CallToolResult> => {
          const answer = await runTool(
            upstream,
            { name: definition.name, definition },
            args,
            directCaller(principal, signal),
            () => NO_EXTENSIONS,
            null,
            { granted: confirmed },
          );
          if (isCreatedTask(answer)) {
            return toolError(
              `${target.name} answered with a task bb did not wait for`,
            );
          }
          return isInputRequiredResult(answer)
            ? toolError(new UnanswerableError(target.name).message)
            : answer;
        },
        toolError,
      );
      return { status: "done", result };
    },
    async readAppResource({ connectionId, uri, principal, signal }) {
      const { upstream, target } = await appTarget(connectionId, principal);
      const exposed = parseExposedUri(uri);
      const raw =
        exposed !== null && exposed.slug === target.slug ? exposed.uri : uri;
      await upstream.client();
      if (upstream.info?.capabilities.resources === undefined) {
        throw new AppRefusedError(`${target.name} serves no resources`);
      }
      return withSignIn(
        principal,
        signal,
        raw,
        async () => {
          const answer = await readThrough(
            upstream,
            raw,
            directCaller(principal, signal),
            () => NO_EXTENSIONS,
          );
          if (isInputRequiredResult(answer)) {
            throw new UnanswerableError(target.name);
          }
          return answer;
        },
        directFailure,
      );
    },
    readResource({ uri, principal, signal }) {
      return withSignIn(
        principal,
        signal,
        uri,
        async () => {
          const found = await resolveUri(uri, scopeOf(principal));
          if (found === null) throw new Error(`Resource not found: ${uri}`);
          const answer = await readThrough(
            found.upstream,
            found.uri,
            directCaller(principal, signal),
            () => NO_EXTENSIONS,
          );
          if (isInputRequiredResult(answer)) {
            throw new UnanswerableError(found.upstream.target.name);
          }
          return namespacedRead(answer, found.names);
        },
        directFailure,
      );
    },
    listSkills,
    getSkill({ uri, principal, signal }) {
      return withSignIn(
        principal,
        signal,
        uri,
        async () => {
          const parsed = parseExposedUri(uri);
          const upstream = skillTarget(principal, parsed?.slug ?? null, uri);
          const skills = await skillsOf(upstream, principal);
          if (skills === null || parsed === null) {
            throw new ProtocolError(
              ProtocolErrorCode.InvalidParams,
              `${upstream.target.name} serves no skills`,
            );
          }
          const { skill } = await skills.get(parsed.uri, {
            timeout: callTimeoutMs,
            signal,
          });
          return { connection: connectionOf(upstream.target), item: skill };
        },
        directFailure,
      );
    },
    readSkill({ connection, skill, ref, principal, signal }) {
      return withSignIn(
        principal,
        signal,
        skill.uri,
        async () => {
          const upstream = skillTarget(principal, connection, skill.uri);
          const skills = await skillsOf(upstream, principal);
          if (skills === null) {
            throw new ProtocolError(
              ProtocolErrorCode.InvalidParams,
              `${upstream.target.name} serves no skills`,
            );
          }
          return skills.read(skill, ref, {
            timeout: callTimeoutMs,
            signal,
            cacheMode: "bypass",
          });
        },
        directFailure,
      );
    },
    getPrompt({ name, arguments: args, principal, signal }) {
      return withSignIn(
        principal,
        signal,
        name,
        async () => {
          const found = await resolvePrompt(name, scopeOf(principal));
          if (found === null) throw new Error(`Unknown prompt: ${name}`);
          const answer = await promptThrough(
            found.upstream,
            found.prompt.name,
            args,
            directCaller(principal, signal),
            () => NO_EXTENSIONS,
          );
          if (isInputRequiredResult(answer)) {
            throw new UnanswerableError(found.upstream.target.name);
          }
          return namespacedPrompt(answer, found.names);
        },
        directFailure,
      );
    },
    async probe(target) {
      const upstream = new Upstream(target, {
        clientInfo,
        declares: NO_INPUT,
        extensions: NO_EXTENSIONS,
        watchCatalog: false,
        requestTimeoutMs: connectTimeoutMs,
        onCatalogChanged: () => undefined,
        onClosed: () => undefined,
        log,
        ...transportOptions,
      });
      try {
        const client = await upstream.client();
        const { info } = upstream;
        if (info === null)
          return {
            ok: false,
            error: "the server did not introduce itself",
            needsSignIn: false,
            needsApproval: false,
          };
        const listed =
          info.capabilities.tools === undefined
            ? []
            : (await client.listTools(undefined, { timeout: connectTimeoutMs }))
                .tools;
        if (info.capabilities.tools !== undefined) review(target, listed, true);
        const toolCount = listed.length;
        return {
          ok: true,
          era: info.era,
          protocolVersion: info.protocolVersion,
          server: info.server,
          toolCount,
        };
      } catch (error) {
        return {
          ok: false,
          error: errorText(error),
          needsSignIn: error instanceof NeedsSignInError,
          needsApproval: error instanceof NeedsLaunchApprovalError,
        };
      } finally {
        await upstream.close();
      }
    },
    async forget(connectionId) {
      const held = upstreams.get(connectionId);
      upstreams.delete(connectionId);
      for (const kind of CATALOG_KINDS) stale[kind].delete(connectionId);
      closeCallerSessions(connectionId);
      resourceSubscriptions.forget(connectionId);
      if (held !== undefined) await held.upstream.close();
      for (const kind of CATALOG_KINDS) announce(kind);
    },
    async threadEnded(threadId) {
      const cancels = threadTasks.end(threadId);
      if (cancels.length > 0)
        log("thread-tasks-cancelled", { count: cancels.length });
      await Promise.allSettled(cancels);
    },
    async close() {
      for (const timer of announcing.values()) clearTimeout(timer);
      announcing.clear();
      await Promise.race([
        Promise.all([
          toolCalls.interrupt(),
          resourceReads.interrupt(),
          promptGets.interrupt(),
        ]),
        new Promise((resolve) => setTimeout(resolve, INTERRUPT_WAIT_MS)),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      taskQuestions.close();
      toolCalls.close();
      resourceReads.close();
      promptGets.close();
      for (const session of sessions.values()) {
        await session.transport.close().catch(() => undefined);
      }
      sessions.clear();
      await modern.close();
      for (const connectionId of [...callerSessions.keys()])
        closeCallerSessions(connectionId);
      await Promise.all(
        [...upstreams.values()].map((held) => held.upstream.close()),
      );
      upstreams.clear();
    },
  };
}
