import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  Client,
  ProtocolError,
  ProtocolErrorCode,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type {
  ElicitRequest,
  ElicitResult,
  Implementation,
  ServerCapabilities,
  Transport,
} from "@modelcontextprotocol/client";
import { z } from "zod";
import { createAddressGuard, systemResolve } from "../oauth/guard.js";
import type { Resolve } from "../oauth/guard.js";
import { relayToScope } from "./deprecated-relay.js";
import type { Extensions, JsonObject } from "./extensions.js";
import { allows, currentLogRoute, watchLogs } from "./logging.js";
import type { LogMessage } from "./logging.js";
import {
  EventTooLargeError,
  createEventSplitter,
  eventData,
  normalizedEvents,
} from "./sse.js";
import { captureTasks, placeholderNonce } from "./tasks.js";

export type ProtocolEra = "modern" | "legacy";

export interface UpstreamTarget {
  id: string;
  slug: string;
  name: string;
  url: string;
  headers: Record<string, string>;
  era: "auto" | ProtocolEra;
  authorize?: (inner: typeof fetch) => typeof fetch;
  process?: UpstreamProcess;
}

export interface UpstreamProcess {
  key: string;
  open(): Promise<Transport>;
  running(): boolean;
}

export interface CallScope {
  elicit(
    params: ElicitRequest["params"],
    withdrawn?: AbortSignal,
  ): Promise<ElicitResult>;
  relay?(
    method: string,
    params: unknown,
    withdrawn?: AbortSignal,
  ): Promise<unknown>;
}

export interface InputCapabilities {
  elicitation: boolean;
  urlElicitation: boolean;
  sampling: boolean;
  roots: boolean;
}

export const NO_INPUT: InputCapabilities = {
  elicitation: false,
  urlElicitation: false,
  sampling: false,
  roots: false,
};

export type CatalogKind = "tools" | "resources" | "prompts";

export interface UpstreamOptions {
  clientInfo: Implementation;
  declares: InputCapabilities;
  extensions: Extensions;
  watchCatalog: boolean;

  requestTimeoutMs: number;
  onCatalogChanged(kind: CatalogKind): void;
  onResourceUpdated?(uri: string): void;
  onLog?(message: LogMessage): void;
  onClosed(): void;
  log(event: string, detail?: Record<string, unknown>): void;
  fetch?: typeof fetch;
  resolve?: Resolve;
}

export interface UpstreamInfo {
  era: ProtocolEra;
  protocolVersion: string;
  server: Implementation;
  capabilities: ServerCapabilities;
  instructions: string | undefined;
}

const MODERN_VERSION = "2026-07-28";
const STANDALONE_STREAM_WAIT_MS = 2_000;
const SESSION_END_WAIT_MS = 2_000;
const CAPTURED_TASK_TTL_MS = 10 * 60_000;

function rpcMethodOf(body: unknown): string | null {
  if (typeof body !== "string") return null;
  try {
    const message: unknown = JSON.parse(body);
    return typeof message === "object" &&
      message !== null &&
      "method" in message &&
      typeof message.method === "string"
      ? message.method
      : null;
  } catch {
    return null;
  }
}

export class Upstream {
  readonly #options: UpstreamOptions;
  readonly #scopes = new AsyncLocalStorage<CallScope>();

  readonly #requestScopes = new Map<string, CallScope>();

  readonly #running = new Set<CallScope>();

  readonly #tasks = new Map<string, JsonObject>();

  readonly #openReplies = new Map<string, () => void>();
  #lastUsed = Date.now();
  #connecting: Promise<Client> | null = null;
  #info: UpstreamInfo | null = null;
  #closed = false;
  #standaloneStreamOpened: () => void = () => undefined;
  #standaloneStream: Promise<void> = Promise.resolve();

  constructor(
    readonly target: UpstreamTarget,
    options: UpstreamOptions,
  ) {
    this.#options = options;
  }

  get info(): UpstreamInfo | null {
    return this.#info;
  }

  client(): Promise<Client> {
    if (this.#closed)
      return Promise.reject(new Error("the connection is closed"));
    if (this.#connecting !== null) return this.#connecting;
    const attempt = this.#connect();
    this.#connecting = attempt;
    attempt.catch(() => {
      if (this.#connecting === attempt) this.#connecting = null;
    });
    return attempt;
  }

  async notificationsReady(): Promise<void> {
    if (this.#info?.era === "legacy") await this.#standaloneStream;
  }

  #scopeFor(key: string): CallScope {
    const [oldest] = this.#running;
    const scope = this.#requestScopes.get(key) ?? oldest;
    this.#requestScopes.delete(key);
    if (scope === undefined) {
      this.#options.log("upstream-request-without-call", {
        slug: this.target.slug,
      });
      throw new ProtocolError(
        ProtocolErrorCode.InvalidRequest,
        "bb answers a server's request only while one of its calls is running",
      );
    }
    return scope;
  }

  async call<T>(
    scope: CallScope,
    run: (client: Client) => Promise<T>,
  ): Promise<T> {
    const client = await this.client();
    await this.notificationsReady();
    this.#running.add(scope);
    this.#lastUsed = Date.now();
    try {
      return await this.#scopes.run(scope, () => run(client));
    } finally {
      this.#running.delete(scope);
      this.#lastUsed = Date.now();
    }
  }

  takeTask(result: unknown): JsonObject | null {
    const nonce = placeholderNonce(result);
    if (nonce === null) return null;
    const task = this.#tasks.get(nonce);
    this.#tasks.delete(nonce);
    return task ?? null;
  }

  get idleSince(): number {
    return this.#running.size > 0 ? Date.now() : this.#lastUsed;
  }

  async close(): Promise<void> {
    this.#closed = true;
    const connecting = this.#connecting;
    this.#connecting = null;
    if (connecting === null) return;
    try {
      const client = await connecting;
      const { transport } = client;
      if (
        transport instanceof StreamableHTTPClientTransport &&
        client.getProtocolEra() === "legacy"
      ) {
        await Promise.race([
          transport.terminateSession().catch(() => undefined),
          new Promise((resolve) =>
            setTimeout(resolve, SESSION_END_WAIT_MS).unref(),
          ),
        ]);
      }
      await client.close();
    } catch {}
  }

  async #connect(): Promise<Client> {
    const { target } = this;
    const { declares, extensions } = this.#options;
    const client = new Client(this.#options.clientInfo, {
      capabilities: {
        ...(declares.elicitation
          ? {
              elicitation: {
                form: {},
                ...(declares.urlElicitation ? { url: {} } : {}),
              },
            }
          : {}),
        ...(declares.sampling ? { sampling: {} } : {}),
        ...(declares.roots ? { roots: {} } : {}),
        ...(Object.keys(extensions).length === 0 ? {} : { extensions }),
      },
      versionNegotiation: {
        mode:
          target.era === "modern"
            ? { pin: MODERN_VERSION }
            : target.era === "legacy"
              ? "legacy"
              : "auto",
      },
      inputRequired: { autoFulfill: false },
    });
    client.setNotificationHandler("notifications/tools/list_changed", () =>
      this.#options.onCatalogChanged("tools"),
    );
    client.setNotificationHandler("notifications/resources/list_changed", () =>
      this.#options.onCatalogChanged("resources"),
    );
    client.setNotificationHandler("notifications/prompts/list_changed", () =>
      this.#options.onCatalogChanged("prompts"),
    );
    const { onResourceUpdated } = this.#options;
    if (onResourceUpdated !== undefined) {
      client.setNotificationHandler(
        "notifications/resources/updated",
        (notification) => onResourceUpdated(notification.params.uri),
      );
    }
    if (declares.elicitation) {
      client.setRequestHandler("elicitation/create", async (request, context) =>
        this.#scopeFor(String(context.mcpReq.id)).elicit(
          request.params,
          context.mcpReq.signal,
        ),
      );
    }
    client.fallbackRequestHandler = (request, context) =>
      relayToScope(request, context.mcpReq.signal, () =>
        this.#scopeFor(String(context.mcpReq.id)),
      );
    client.onclose = () => {
      if (this.#connecting !== null && !this.#closed) {
        this.#connecting = null;
        this.#info = null;
        this.#options.onClosed();
      }
    };
    client.onerror = (error) =>
      this.#options.log("upstream-error", {
        slug: target.slug,
        error: error.message,
      });

    this.#standaloneStream = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, STANDALONE_STREAM_WAIT_MS);
      timer.unref();
      this.#standaloneStreamOpened = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    if (target.process === undefined) {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(target.url), {
          requestInit: { headers: target.headers },
          fetch:
            target.authorize?.(this.#taggingFetch()) ?? this.#taggingFetch(),
        }),
        { timeout: this.#options.requestTimeoutMs },
      );
    } else {
      this.#standaloneStreamOpened();
      const transport = await target.process.open();
      try {
        await client.connect(transport, {
          timeout: this.#options.requestTimeoutMs,
        });
      } catch (error) {
        await transport.close().catch(() => undefined);
        throw error;
      }
    }
    const server = client.getServerVersion() ?? {
      name:
        target.process === undefined ? new URL(target.url).host : target.name,
      version: "unknown",
    };
    const protocolVersion = client.getNegotiatedProtocolVersion();
    const era = client.getProtocolEra();
    if (protocolVersion === undefined || era === undefined) {
      await client.close();
      throw new Error("the server did not finish introducing itself");
    }
    this.#info = {
      era,
      protocolVersion,
      server,
      capabilities: client.getServerCapabilities() ?? {},
      instructions: client.getInstructions(),
    };
    if (era === "modern" && this.#options.watchCatalog) {
      const advertised = this.#info.capabilities;
      const filter = {
        ...(advertised.tools?.listChanged ? { toolsListChanged: true } : {}),
        ...(advertised.resources?.listChanged
          ? { resourcesListChanged: true }
          : {}),
        ...(advertised.prompts?.listChanged
          ? { promptsListChanged: true }
          : {}),
      };
      if (Object.keys(filter).length > 0) {
        client
          .listen(filter, { timeout: this.#options.requestTimeoutMs })
          .catch((error: unknown) =>
            this.#options.log("upstream-listen-failed", {
              slug: target.slug,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      }
    }
    this.#options.log("upstream-connected", {
      slug: target.slug,
      era,
      protocolVersion,
    });
    return client;
  }

  #taggingFetch(): typeof fetch {
    const { send } = createAddressGuard({
      serverUrl: this.target.url,
      resolve: this.#options.resolve ?? systemResolve,
      ...(this.#options.fetch === undefined
        ? {}
        : { fetch: this.#options.fetch }),
    });
    return async (input, init) => {
      const scope = this.#scopes.getStore();
      const logs = currentLogRoute();
      if ((init?.method ?? "GET").toUpperCase() === "GET") {
        try {
          return guardedEvents(await send(input, init), this.target.name);
        } finally {
          this.#standaloneStreamOpened();
        }
      }
      const sent = await cappedJson(
        guardedEvents(await send(input, init), this.target.name),
        requestOf(init?.body),
        this.target.name,
      );
      const withdrawn = cancelledRequestOf(init?.body);
      if (withdrawn !== null) this.#openReplies.get(withdrawn)?.();
      const response =
        rpcMethodOf(init?.body) === "tools/call"
          ? await captureTasks(
              sent,
              (task) => this.#stashTask(task),
              this.target.name,
            )
          : sent;
      const type = response.headers.get("content-type") ?? "";
      if (response.body === null || !type.includes("text/event-stream")) {
        return response;
      }
      const kept = this.#options.onLog;
      const asked = requestOf(init?.body);
      if (
        scope === undefined &&
        logs === undefined &&
        kept === undefined &&
        asked === null
      ) {
        return response;
      }
      let body: ReadableStream<Uint8Array> = response.body;
      if (asked !== null)
        body = answeredOrFailed(body, asked, this.target.name, (stop) =>
          this.#trackReply(String(asked.id), stop),
        );
      if (scope !== undefined) body = body.pipeThrough(this.#tagStream(scope));
      if (logs !== undefined || kept !== undefined) {
        const { slug } = this.target;
        body = body.pipeThrough(
          watchLogs((message) => {
            kept?.(message);
            if (logs !== undefined && allows(message.level, logs.threshold))
              logs.send(message, slug);
          }, slug),
        );
      }
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }

  #trackReply(id: string, stop: () => void): () => void {
    this.#openReplies.set(id, stop);
    return () => {
      if (this.#openReplies.get(id) === stop) this.#openReplies.delete(id);
    };
  }

  #stashTask(task: JsonObject): string {
    const nonce = randomUUID();
    this.#tasks.set(nonce, task);
    setTimeout(() => this.#tasks.delete(nonce), CAPTURED_TASK_TTL_MS).unref();
    return nonce;
  }

  #tagStream(scope: CallScope): TransformStream<Uint8Array, Uint8Array> {
    const decoder = new TextDecoder();
    const splitter = createEventSplitter(this.target.name);
    return new TransformStream({
      transform: (chunk, controller) => {
        const events = splitter.push(decoder.decode(chunk, { stream: true }));
        for (const { text: event } of events) {
          const id = serverRequestId(event);
          if (id !== null) this.#requestScopes.set(id, scope);
        }

        controller.enqueue(chunk);
      },
    });
  }
}

const requestSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z
    .looseObject({
      _meta: z
        .looseObject({
          "io.modelcontextprotocol/protocolVersion": z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

const cancelledSchema = z.looseObject({
  method: z.literal("notifications/cancelled"),
  params: z.looseObject({ requestId: z.union([z.string(), z.number()]) }),
});

function cancelledRequestOf(body: unknown): string | null {
  if (typeof body !== "string") return null;
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return null;
  }
  const cancelled = cancelledSchema.safeParse(message);
  return cancelled.success ? String(cancelled.data.params.requestId) : null;
}

const MAX_REPLY_BYTES = 8 * 1024 * 1024;

interface AskedRequest {
  id: string | number;
  modern: boolean;
}

const answerSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
});

function requestOf(body: unknown): AskedRequest | null {
  if (typeof body !== "string") return null;
  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return null;
  }
  const request = requestSchema.safeParse(message);
  if (!request.success || request.data.method === "subscriptions/listen") {
    return null;
  }
  return {
    id: request.data.id,
    modern:
      request.data.params?._meta?.[
        "io.modelcontextprotocol/protocolVersion"
      ] !== undefined,
  };
}

async function cappedJson(
  response: Response,
  asked: AskedRequest | null,
  serverName: string,
): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (response.body === null || !type.includes("application/json")) {
    return response;
  }
  const declared = Number(response.headers.get("content-length") ?? "0");
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (declared <= MAX_REPLY_BYTES) {
    const reader = response.body.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) {
        const body = new Uint8Array(size);
        let at = 0;
        for (const chunk of chunks) {
          body.set(chunk, at);
          at += chunk.byteLength;
        }
        return new Response(body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
      size += next.value.byteLength;
      if (size > MAX_REPLY_BYTES) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(next.value);
    }
  } else {
    await response.body.cancel().catch(() => undefined);
  }
  return Response.json({
    jsonrpc: "2.0",
    id: asked?.id ?? null,
    error: {
      code: ProtocolErrorCode.InternalError,
      message: `${serverName} sent a reply larger than 8 MB, so bb stopped reading it`,
    },
  });
}

function guardedEvents(response: Response, serverName: string): Response {
  const type = response.headers.get("content-type") ?? "";
  if (response.body === null || !type.includes("text/event-stream")) {
    return response;
  }
  return new Response(response.body.pipeThrough(normalizedEvents(serverName)), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function eventAnswers(event: string, id: string | number): boolean {
  const data = eventData(event);
  if (data === "") return false;
  try {
    const message = answerSchema.safeParse(JSON.parse(data));
    return message.success && message.data.id === id;
  } catch {
    return false;
  }
}

function answeredOrFailed(
  body: ReadableStream<Uint8Array>,
  { id, modern }: AskedRequest,
  serverName: string,
  track: (stop: () => void) => () => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const splitter = createEventSplitter(serverName);
  let answered = false;
  let finished = false;
  let untrack = (): void => undefined;
  const failure = (reason: unknown): Uint8Array =>
    new TextEncoder().encode(
      `\n\nevent: message\ndata: ${JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: {
          code: ProtocolErrorCode.InternalError,
          message:
            reason instanceof EventTooLargeError
              ? reason.message
              : `${serverName} ended its reply without answering the request`,
        },
      })}\n\n`,
    );
  const finish = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    last: Uint8Array | null,
  ): void => {
    if (finished) return;
    finished = true;
    untrack();
    if (last !== null) controller.enqueue(last);
    controller.close();
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      untrack = track(() => {
        finish(controller, null);
        void reader.cancel().catch(() => undefined);
      });
    },
    async pull(controller) {
      if (finished) return;
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch (error) {
        if (finished) return;
        if (!modern && !(error instanceof EventTooLargeError)) {
          finished = true;
          untrack();
          controller.error(error);
          return;
        }
        finish(controller, answered ? null : failure(error));
        return;
      }
      if (finished) return;
      if (next.done) {
        finish(
          controller,
          modern && !answered && !eventAnswers(splitter.rest(), id)
            ? failure(null)
            : null,
        );
        return;
      }
      if (!answered) {
        try {
          answered = splitter
            .push(decoder.decode(next.value, { stream: true }))
            .some((event) => eventAnswers(event.text, id));
        } catch (error) {
          finish(controller, failure(error));
          await reader.cancel(error).catch(() => undefined);
          return;
        }
      }
      controller.enqueue(next.value);
    },
    cancel(reason) {
      finished = true;
      untrack();
      return reader.cancel(reason);
    },
  });
}

function serverRequestId(event: string): string | null {
  const data = eventData(event);
  if (data === "") return null;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null) return null;
  if (!("method" in message) || !("id" in message)) return null;
  const { id } = message;
  return typeof id === "string" || typeof id === "number" ? String(id) : null;
}
