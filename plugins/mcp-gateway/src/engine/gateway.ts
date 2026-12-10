import {
  ProtocolError,
  ProtocolErrorCode,
  isInputRequiredResult,
} from "@modelcontextprotocol/client";
import type {
  CallToolResult,
  GetPromptResult,
  InputRequiredResult,
  Implementation,
  ReadResourceResult,
  Tool,
} from "@modelcontextprotocol/client";
import {
  Server,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler,
  isLegacyRequest,
} from "@modelcontextprotocol/server";
import type {
  ServerCapabilities,
  ServerContext,
} from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Scope } from "../access.js";
import { NeedsSignInError } from "../oauth/errors.js";
import type { SignInNeed, SignInSubject } from "../oauth/errors.js";
import type { Resolve } from "../oauth/guard.js";
import type { SecretBox } from "../secrets.js";
import type { Principal } from "../tokens.js";
import { Interactor, UnanswerableError } from "./interact.js";
import type { AskUser, Caller } from "./interact.js";
import { exposedToolName, slugOfExposedName } from "./names.js";
import { createRequestStateCodec } from "./request-state.js";
import { NO_INPUT, Upstream } from "./upstream.js";
import type {
  InputCapabilities,
  ProtocolEra,
  UpstreamInfo,
  UpstreamTarget,
} from "./upstream.js";

export type View = { kind: "aggregate" } | { kind: "connection"; slug: string };

export type AskSignIn = (input: {
  threadId: string;
  connection: SignInSubject;
  need: SignInNeed;
  tool: string;
}) => Promise<boolean>;

export interface GatewayOptions {
  connections(scope: Scope | null): UpstreamTarget[];

  disabledTools?(connectionIds: readonly string[]): Map<string, Set<string>>;
  box: SecretBox;
  version: string;
  askUser?: AskUser;

  askSignIn?: AskSignIn;
  log(event: string, detail?: Record<string, unknown>): void;

  parkTtlMs?: number;

  callTimeoutMs?: number;

  connectTimeoutMs?: number;

  sessionIdleMs?: number;

  earlyHeadAfterMs?: number;
  fetch?: typeof fetch;
  resolve?: Resolve;
  now?: () => number;
}

export interface CatalogTool {
  name: string;
  connection: { id: string; slug: string; name: string };
  tool: Tool;
  enabled: boolean;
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
  | { ok: false; error: string; needsSignIn: boolean };

export interface Gateway {
  handle(request: Request, view: View, principal: Principal): Promise<Response>;

  listTools(
    scope: Scope | null,
    options?: { includeDisabled?: boolean },
  ): Promise<{
    tools: CatalogTool[];
    failed: { slug: string; error: string }[];
  }>;

  toolsChanged(): void;

  callTool(input: {
    name: string;
    arguments: Record<string, unknown>;
    principal: Principal;
    signal: AbortSignal;
  }): Promise<CallToolResult>;

  probe(target: UpstreamTarget): Promise<ProbeResult>;

  forget(connectionId: string): Promise<void>;
  close(): Promise<void>;
}

const CLIENT_NAME = "bb-mcp-gateway";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const MAX_LEGACY_SESSIONS = 256;
const KEEP_ALIVE_MS = 20_000;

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

function acceptsEventStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/event-stream");
}

function isEventStream(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").startsWith(
    "text/event-stream",
  );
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
  elicitation: z.looseObject({}).optional(),
  sampling: z.looseObject({}).optional(),
  roots: z.looseObject({}).optional(),
});

const modernEnvelopeSchema = z.looseObject({
  [CLIENT_CAPABILITIES_KEY]: declaredInputSchema,
});

interface LegacySession {
  transport: WebStandardStreamableHTTPServerTransport;
  server: Server;
  tokenId: string;
  viewKey: string;
  lastUsed: number;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function jsonRpcError(status: number, code: number, message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code, message }, id: null },
    { status },
  );
}

function toolError(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function stillNeedsSignIn(error: NeedsSignInError): CallToolResult {
  return toolError(
    `${error.message}. The person was asked in this thread and did not finish signing in; do not call it again until they have.`,
  );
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

export function createGateway(options: GatewayOptions): Gateway {
  const { log } = options;
  const now = options.now ?? Date.now;
  const parkTtlMs = options.parkTtlMs ?? 10 * 60_000;
  const callTimeoutMs = options.callTimeoutMs ?? 15 * 60_000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 30_000;
  const sessionIdleMs = options.sessionIdleMs ?? 30 * 60_000;
  const earlyHeadAfterMs = options.earlyHeadAfterMs ?? 1_000;
  const clientInfo: Implementation = {
    name: CLIENT_NAME,
    version: options.version,
  };
  const codec = createRequestStateCodec(options.box, now);
  const interactorOptions = {
    codec,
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
  const staleTools = new Set<string>();
  const sessions = new Map<string, LegacySession>();

  const fingerprint = (target: UpstreamTarget): string =>
    JSON.stringify([
      target.slug,
      target.url,
      target.era,
      Object.entries(target.headers).sort(),
    ]);

  function upstreamFor(target: UpstreamTarget): Upstream {
    const held = upstreams.get(target.id);
    const print = fingerprint(target);
    if (held !== undefined && held.fingerprint === print) return held.upstream;
    if (held !== undefined) {
      void held.upstream.close();
      closeCallerSessions(target.id);
    }
    const upstream = new Upstream(target, {
      clientInfo,
      declares: NO_INPUT,
      watchCatalog: true,
      requestTimeoutMs: connectTimeoutMs,
      onCatalogChanged: (kind) => {
        if (kind === "tools") staleTools.add(target.id);
        announce(kind);
      },
      onClosed: () => staleTools.add(target.id),
      log,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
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

  async function sessionFor(
    shared: Upstream,
    principal: Principal,
    declaresFor: (serverEra: ProtocolEra) => InputCapabilities,
  ): Promise<Upstream> {
    await shared.client();
    const era = shared.info?.era;
    if (era === undefined) throw new Error("the connection is not open");
    const declares = declaresFor(era);
    const flags = [declares.elicitation, declares.sampling, declares.roots]
      .map(Number)
      .join("");
    if (era === "modern" && flags === "000") return shared;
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
    const key = era === "legacy" ? `${principal.tokenId}|${flags}` : flags;
    let session = sessionsOfConnection.get(key);
    if (session === undefined) {
      session = new Upstream(
        { ...target, era },
        {
          clientInfo,
          declares,
          watchCatalog: false,
          requestTimeoutMs: connectTimeoutMs,
          onCatalogChanged: () => undefined,
          onClosed: () => undefined,
          log,
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
          ...(options.resolve === undefined
            ? {}
            : { resolve: options.resolve }),
        },
      );
      sessionsOfConnection.set(key, session);
    }
    return session;
  }

  async function upstreamTools(upstream: Upstream): Promise<Tool[]> {
    const client = await upstream.client();
    const refresh = staleTools.delete(upstream.target.id);
    const { tools } = await client.listTools(undefined, {
      timeout: connectTimeoutMs,
      ...(refresh ? { cacheMode: "refresh" as const } : {}),
    });
    return tools;
  }

  const disabledTools = (
    connectionIds: readonly string[],
  ): Map<string, Set<string>> =>
    options.disabledTools?.(connectionIds) ?? new Map<string, Set<string>>();

  function isToolOff(connectionId: string, tool: string): boolean {
    return disabledTools([connectionId]).get(connectionId)?.has(tool) ?? false;
  }

  async function listTools(
    scope: Scope | null,
    listOptions: { includeDisabled?: boolean } = {},
  ): ReturnType<Gateway["listTools"]> {
    const targets = options.connections(scope);
    const off = disabledTools(targets.map((target) => target.id));
    const settled = await Promise.allSettled(
      targets.map(async (target) => {
        const tools = await upstreamTools(upstreamFor(target));
        const disabled = off.get(target.id);
        return tools
          .map((tool): CatalogTool => ({
            name: exposedToolName(target.slug, tool.name),
            connection: { id: target.id, slug: target.slug, name: target.name },
            tool,
            enabled: disabled?.has(tool.name) !== true,
          }))
          .filter(
            (entry) => listOptions.includeDisabled === true || entry.enabled,
          );
      }),
    );
    const tools: CatalogTool[] = [];
    const failed: { slug: string; error: string }[] = [];
    settled.forEach((result, index) => {
      const target = targets[index];
      if (target === undefined) return;
      if (result.status === "fulfilled") tools.push(...result.value);
      else {
        failed.push({ slug: target.slug, error: errorText(result.reason) });
        log("upstream-list-failed", {
          slug: target.slug,
          error: errorText(result.reason),
        });
      }
    });
    return { tools, failed };
  }

  async function resolveExposed(
    name: string,
    scope: Scope,
  ): Promise<{ upstream: Upstream; tool: Tool } | null> {
    const slug = slugOfExposedName(name);
    const target = options
      .connections(scope)
      .find((candidate) => candidate.slug === slug);
    if (target === undefined) return null;
    const upstream = upstreamFor(target);
    const find = async (): Promise<Tool | undefined> =>
      (await upstreamTools(upstream)).find(
        (tool) => exposedToolName(target.slug, tool.name) === name,
      );
    let tool = await find();
    if (tool === undefined) {
      staleTools.add(target.id);
      tool = await find();
    }
    if (tool === undefined || isToolOff(target.id, tool.name)) return null;
    return { upstream, tool };
  }

  async function runTool(
    upstream: Upstream,
    tool: { name: string; definition: Tool | undefined },
    args: Record<string, unknown>,
    caller: Caller,
  ): Promise<Awaited<ReturnType<Interactor<CallToolResult>["run"]>>> {
    try {
      return await toolCalls.run(
        await sessionFor(upstream, caller.principal, (serverEra) =>
          toolCalls.declaresFor(caller, serverEra),
        ),
        {
          params: { name: tool.name, arguments: args },
          run: (client, retry, requestOptions) =>
            client.callTool(
              { name: tool.name, arguments: args, ...retry },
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
      if (error instanceof UnanswerableError && caller.era !== "modern") {
        return toolError(error.message);
      }
      throw error;
    }
  }

  async function withSignIn<R extends CallToolResult | InputRequiredResult>(
    principal: Principal,
    signal: AbortSignal,
    tool: string,
    attempt: () => Promise<R>,
  ): Promise<R | CallToolResult> {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof NeedsSignInError)) throw error;
      const { threadId } = principal;
      if (options.askSignIn === undefined || threadId === null) {
        return toolError(error.message);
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
          tool,
        }),
        signal,
      );
      if (!done) return stillNeedsSignIn(error);
      try {
        return await attempt();
      } catch (again) {
        if (again instanceof NeedsSignInError) return stillNeedsSignIn(again);
        throw again;
      }
    }
  }

  function buildServer(
    resolved:
      | { kind: "aggregate" }
      | { kind: "connection"; upstream: Upstream; info: UpstreamInfo },
    era: ProtocolEra,
    principal: Principal,
  ): Server {
    const capabilities: ServerCapabilities =
      resolved.kind === "aggregate"
        ? { tools: { listChanged: true } }
        : {
            ...(resolved.info.capabilities.tools === undefined
              ? {}
              : { tools: { listChanged: true } }),
            ...(resolved.info.capabilities.resources === undefined
              ? {}
              : { resources: { listChanged: true } }),
            ...(resolved.info.capabilities.prompts === undefined
              ? {}
              : { prompts: { listChanged: true } }),
            completions: {},
          };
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
            ? "Tools from the MCP servers connected to bb. Each tool name starts with its connection's short name."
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
      return {
        principal,
        era,
        elicitation: declared?.elicitation !== undefined,
        sampling: declared?.sampling !== undefined,
        roots: declared?.roots !== undefined,
        signal: request.signal,
        ...(era === "legacy"
          ? { push: (params) => request.elicitInput(params) }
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
          : {}),
      };
    };
    const missingElicitation = (error: UnanswerableError): ProtocolError =>
      new ProtocolError(
        ProtocolErrorCode.MissingRequiredClientCapability,
        error.message,
        {
          requiredCapabilities: { elicitation: {} },
        },
      );

    if (capabilities.tools !== undefined) {
      server.setRequestHandler("tools/list", async (request) => {
        if (resolved.kind === "aggregate") {
          const { tools } = await listTools(scopeOf(principal));
          return {
            tools: tools.map(({ name, connection, tool }) => ({
              ...withoutHeaderAnnotations(tool),
              name,
              title: tool.title ?? `${connection.name}: ${tool.name}`,
            })),
          };
        }
        const client = await resolved.upstream.client();
        const listed = await client.listTools(request.params, {
          timeout: connectTimeoutMs,
        });
        const off = disabledTools([resolved.upstream.target.id]).get(
          resolved.upstream.target.id,
        );
        return off === undefined
          ? listed
          : {
              ...listed,
              tools: listed.tools.filter((tool) => !off.has(tool.name)),
            };
      });
      server.setRequestHandler("tools/call", async (request, context) => {
        const args = request.params.arguments ?? {};
        const caller = callerOf(context);
        try {
          return await withSignIn(
            principal,
            caller.signal,
            request.params.name,
            async () => {
              const found =
                resolved.kind === "aggregate"
                  ? await resolveExposed(
                      request.params.name,
                      scopeOf(principal),
                    )
                  : isToolOff(resolved.upstream.target.id, request.params.name)
                    ? null
                    : {
                        upstream: resolved.upstream,
                        tool: (await upstreamTools(resolved.upstream)).find(
                          (candidate) => candidate.name === request.params.name,
                        ),
                      };
              if (found === null) {
                throw new ProtocolError(
                  ProtocolErrorCode.InvalidParams,
                  `Unknown tool: ${request.params.name}`,
                );
              }
              return runTool(
                found.upstream,
                {
                  name: found.tool?.name ?? request.params.name,
                  definition: found.tool,
                },
                args,
                caller,
              );
            },
          );
        } catch (error) {
          if (error instanceof UnanswerableError)
            throw missingElicitation(error);
          throw error;
        }
      });
    }

    if (resolved.kind === "connection") {
      const { upstream } = resolved;
      const relayOptions = { timeout: connectTimeoutMs };
      const guard = async <T>(run: () => Promise<T>): Promise<T> => {
        try {
          return await run();
        } catch (error) {
          if (error instanceof UnanswerableError)
            throw missingElicitation(error);
          throw error;
        }
      };
      if (capabilities.resources !== undefined) {
        server.setRequestHandler("resources/list", async (request) =>
          (await upstream.client()).listResources(request.params, relayOptions),
        );
        server.setRequestHandler("resources/templates/list", async (request) =>
          (await upstream.client()).listResourceTemplates(
            request.params,
            relayOptions,
          ),
        );
        server.setRequestHandler("resources/read", (request, context) =>
          guard(async () =>
            resourceReads.run(
              await sessionFor(upstream, principal, (serverEra) =>
                resourceReads.declaresFor(callerOf(context), serverEra),
              ),
              {
                params: { uri: request.params.uri },
                run: (client, retry, requestOptions) =>
                  client.readResource(
                    { uri: request.params.uri, ...retry },
                    {
                      ...requestOptions,
                      allowInputRequired: true,
                      cacheMode: "bypass",
                    },
                  ),
              },
              callerOf(context),
            ),
          ),
        );
      }
      if (capabilities.prompts !== undefined) {
        server.setRequestHandler("prompts/list", async (request) =>
          (await upstream.client()).listPrompts(request.params, relayOptions),
        );
        server.setRequestHandler("prompts/get", (request, context) =>
          guard(async () =>
            promptGets.run(
              await sessionFor(upstream, principal, (serverEra) =>
                promptGets.declaresFor(callerOf(context), serverEra),
              ),
              {
                params: {
                  name: request.params.name,
                  arguments: request.params.arguments,
                },
                run: (client, retry, requestOptions) =>
                  client.getPrompt(
                    {
                      name: request.params.name,
                      ...(request.params.arguments === undefined
                        ? {}
                        : { arguments: request.params.arguments }),
                      ...retry,
                    },
                    { ...requestOptions, allowInputRequired: true },
                  ),
              },
              callerOf(context),
            ),
          ),
        );
      }
      {
        server.setRequestHandler(
          "completion/complete",
          async (request, context) =>
            (await upstream.client()).complete(request.params, {
              ...relayOptions,
              signal: context.mcpReq.signal,
            }),
        );
      }
    }
    return server;
  }

  async function resolveView(
    view: View,
    principal: Principal,
  ): Promise<
    | { kind: "aggregate" }
    | { kind: "connection"; upstream: Upstream; info: UpstreamInfo }
    | null
  > {
    if (view.kind === "aggregate") return view;
    const target = options
      .connections(scopeOf(principal))
      .find((candidate) => candidate.slug === view.slug);
    if (target === undefined) return null;
    const upstream = upstreamFor(target);
    await upstream.client();
    const { info } = upstream;
    return info === null ? null : { kind: "connection", upstream, info };
  }

  const modern = createMcpHandler(
    async (context) => {
      const { view, principal } = requestContextSchema.parse(
        context.authInfo?.extra,
      );
      const resolved = await resolveView(view, principal);
      if (resolved === null) throw new Error("the connection is not available");
      return buildServer(resolved, "modern", principal);
    },
    {
      legacy: "reject",
      keepAliveMs: KEEP_ALIVE_MS,
      onerror: (error) => log("downstream-error", { error: error.message }),
    },
  );

  function announce(kind: "tools" | "resources" | "prompts"): void {
    if (kind === "tools") modern.notify.toolsChanged();
    else if (kind === "resources") modern.notify.resourcesChanged();
    else modern.notify.promptsChanged();
    for (const session of sessions.values()) {
      const sending =
        kind === "tools"
          ? session.server.sendToolListChanged()
          : kind === "resources"
            ? session.server.sendResourceListChanged()
            : session.server.sendPromptListChanged();
      void sending.catch(() => undefined);
    }
  }

  function sweepSessions(): void {
    const cutoff = now() - sessionIdleMs;
    for (const [id, session] of sessions) {
      if (session.lastUsed < cutoff) {
        sessions.delete(id);
        void session.transport.close().catch(() => undefined);
      }
    }
  }

  async function handleLegacy(
    request: Request,
    view: View,
    principal: Principal,
  ): Promise<Response> {
    const viewKey = JSON.stringify(view);
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId !== null) {
      const session = sessions.get(sessionId);

      if (
        session === undefined ||
        session.tokenId !== principal.tokenId ||
        session.viewKey !== viewKey
      ) {
        return jsonRpcError(404, -32001, "Session not found");
      }
      session.lastUsed = now();
      return session.transport.handleRequest(request);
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
    const resolved = await resolveView(view, principal);
    if (resolved === null)
      return jsonRpcError(404, -32001, "Connection not found");
    const server = buildServer(resolved, "legacy", principal);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, {
          transport,
          server,
          tokenId: principal.tokenId,
          viewKey,
          lastUsed: now(),
        });
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
      },
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  }

  return {
    async handle(request, view, principal) {
      try {
        if (request.method !== "POST" || (await isLegacyRequest(request))) {
          return await handleLegacy(request, view, principal);
        }
        if (
          view.kind === "connection" &&
          (await resolveView(view, principal)) === null
        ) {
          return jsonRpcError(404, -32001, "Connection not found");
        }
        const answer = modern.fetch(request, {
          authInfo: {
            token: principal.tokenId,
            clientId: "bb",
            scopes: [],
            extra: { view, principal } satisfies z.infer<
              typeof requestContextSchema
            >,
          },
        });
        return acceptsEventStream(request)
          ? await withEarlyHead(answer, earlyHeadAfterMs)
          : await answer;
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
    toolsChanged: () => announce("tools"),
    async callTool({ name, arguments: args, principal, signal }) {
      try {
        const result = await withSignIn(
          principal,
          signal,
          name,
          async (): Promise<CallToolResult> => {
            const found = await resolveExposed(name, scopeOf(principal));
            if (found === null) return toolError(`Unknown tool: ${name}`);
            const answer = await runTool(
              found.upstream,
              { name: found.tool.name, definition: found.tool },
              args,
              {
                principal,
                era: "direct",
                elicitation: false,
                sampling: false,
                roots: false,
                signal,
              },
            );
            return isInputRequiredResult(answer)
              ? toolError(
                  new UnanswerableError(found.upstream.target.name).message,
                )
              : answer;
          },
        );
        return result;
      } catch (error) {
        return toolError(errorText(error));
      }
    },
    async probe(target) {
      const upstream = new Upstream(target, {
        clientInfo,
        declares: NO_INPUT,
        watchCatalog: false,
        requestTimeoutMs: connectTimeoutMs,
        onCatalogChanged: () => undefined,
        onClosed: () => undefined,
        log,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
      });
      try {
        const client = await upstream.client();
        const { info } = upstream;
        if (info === null)
          return {
            ok: false,
            error: "the server did not introduce itself",
            needsSignIn: false,
          };
        const toolCount =
          info.capabilities.tools === undefined
            ? 0
            : (await client.listTools(undefined, { timeout: connectTimeoutMs }))
                .tools.length;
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
        };
      } finally {
        await upstream.close();
      }
    },
    async forget(connectionId) {
      const held = upstreams.get(connectionId);
      upstreams.delete(connectionId);
      staleTools.delete(connectionId);
      closeCallerSessions(connectionId);
      if (held !== undefined) await held.upstream.close();
      announce("tools");
    },
    async close() {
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
