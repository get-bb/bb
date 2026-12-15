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
  McpSubscription,
  ServerCapabilities,
  SubscriptionFilter,
  Transport,
} from "@modelcontextprotocol/client";
import { z } from "zod";
import { createAddressGuard, systemResolve } from "../oauth/guard.js";
import type { Resolve } from "../oauth/guard.js";
import { relayToScope } from "./deprecated-relay.js";
import { TASKS_EXTENSION } from "./extensions.js";
import type { Extensions, JsonObject } from "./extensions.js";
import { currentLogRoute, relayLogs } from "./logging.js";
import {
  EventTooLargeError,
  createEventSplitter,
  eventData,
  normalizedEvents,
} from "./sse.js";
import { LateAnswer } from "./late-answer.js";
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
  onClosed(): void;
  log(event: string, detail?: Record<string, unknown>): void;
  fetch?: typeof fetch;
  resolve?: Resolve;
  lateAnswerMs?: number;
  now?: () => number;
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
const LATE_ANSWER_MS = 5_000;
const RELISTEN_WAITS_MS = [0, 250, 1_000, 4_000];
const RELISTEN_STABLE_MS = 5_000;
const RELISTEN_QUICK_LOSSES = 3;
const SESSION_REPLY_MAX_BYTES = 1024 * 1024;
const MAX_RESUMABLE_REPLIES = 256;
const SERVER_INFO_META_KEY = "io.modelcontextprotocol/serverInfo";

const discoverServerInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  title: z.string().optional(),
});

const discoverTtlSchema = z.object({
  ttlMs: z.number().finite().positive(),
});

function discoverTtlMs(discover: unknown): number {
  const parsed = discoverTtlSchema.safeParse(discover);
  return parsed.success ? parsed.data.ttlMs : 0;
}

function discoverServerInfo(
  discover: { _meta?: Record<string, unknown> } | undefined,
): Implementation | undefined {
  const parsed = discoverServerInfoSchema.safeParse(
    discover?._meta?.[SERVER_INFO_META_KEY],
  );
  return parsed.success ? parsed.data : undefined;
}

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
  readonly #now: () => number;
  readonly #scopes = new AsyncLocalStorage<CallScope>();

  readonly #requestScopes = new Map<string, CallScope>();

  readonly #running = new Set<CallScope>();

  readonly #tasks = new Map<string, JsonObject>();

  readonly #openReplies = new Map<string, () => void>();
  #lastUsed = Date.now();
  #connecting: Promise<Client> | null = null;
  #info: UpstreamInfo | null = null;
  #infoExpiresAt: number | null = null;
  #refreshing: Promise<UpstreamInfo | null> | null = null;
  #closed = false;
  #standaloneStreamOpened: () => void = () => undefined;
  #standaloneStream: Promise<void> = Promise.resolve();
  #introduction: string | null = null;
  #session: string | null = null;
  readonly #retired = new Set<string>();
  #renewal: Promise<string | null> | null = null;
  readonly #subscribed = new Map<string, string>();
  readonly #resumes = new Map<string, string | number>();

  constructor(
    readonly target: UpstreamTarget,
    options: UpstreamOptions,
  ) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  get info(): UpstreamInfo | null {
    return this.#info;
  }

  async freshInfo(): Promise<UpstreamInfo | null> {
    if (this.#closed) throw new Error("the connection is closed");
    const initial = this.#connecting === null || this.#info === null;
    const client = await this.client();
    const info = this.#info;
    if (initial || info === null || info.era !== "modern") return info;
    if (this.#infoExpiresAt !== null && this.#now() < this.#infoExpiresAt) {
      return info;
    }
    return this.#refreshInfo(client);
  }

  #refreshInfo(client: Client): Promise<UpstreamInfo | null> {
    if (this.#refreshing !== null) return this.#refreshing;
    const refresh = this.#discoverInfo(client)
      .catch((error: unknown) => {
        this.#options.log("upstream-discover-refresh-failed", {
          slug: this.target.slug,
          error: error instanceof Error ? error.message : String(error),
        });
        return this.#info;
      })
      .finally(() => {
        if (this.#refreshing === refresh) this.#refreshing = null;
      });
    this.#refreshing = refresh;
    return refresh;
  }

  async #discoverInfo(client: Client): Promise<UpstreamInfo | null> {
    const discover = await client.discover({
      timeout: this.#options.requestTimeoutMs,
    });
    if (this.#info === null) return null;
    const next: UpstreamInfo = {
      era: this.#info.era,
      protocolVersion: this.#info.protocolVersion,
      server: discoverServerInfo(discover) ?? this.#info.server,
      capabilities: discover.capabilities,
      instructions: discover.instructions,
    };
    this.#info = next;
    this.#infoExpiresAt = this.#now() + discoverTtlMs(discover);
    return next;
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

  async listenKept(
    filter: SubscriptionFilter,
    renewed: () => void,
    first?: Client,
  ): Promise<() => Promise<void>> {
    const client = first ?? (await this.client());
    const options = { timeout: this.#options.requestTimeoutMs };
    let current = await client.listen(filter, options);
    let stopped = false;
    let quickLosses = 0;
    const relisten = async (): Promise<boolean> => {
      for (const wait of RELISTEN_WAITS_MS) {
        if (wait > 0) await sleep(wait);
        if (stopped || this.#closed) return true;
        let same: Client;
        try {
          same = await this.client();
        } catch {
          continue;
        }
        if (same !== client) return true;
        try {
          const next = await client.listen(filter, options);
          if (stopped) {
            await next.close().catch(() => undefined);
            return true;
          }
          current = next;
          watch(next, Date.now());
          this.#options.log("upstream-listen-renewed", {
            slug: this.target.slug,
          });
          renewed();
          return true;
        } catch (error) {
          this.#options.log("upstream-relisten-failed", {
            slug: this.target.slug,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return false;
    };
    const watch = (subscription: McpSubscription, openedAt: number): void => {
      void subscription.closed.then(async (how) => {
        if (stopped || this.#closed || how === "local") return;
        quickLosses =
          Date.now() - openedAt < RELISTEN_STABLE_MS ? quickLosses + 1 : 0;
        if (quickLosses > RELISTEN_QUICK_LOSSES || !(await relisten())) {
          this.#options.log("upstream-listen-lost", {
            slug: this.target.slug,
          });
        }
      });
    };
    watch(current, Date.now());
    return async () => {
      stopped = true;
      await current.close();
    };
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
    this.#subscribed.clear();
    this.#infoExpiresAt = null;
    this.#refreshing = null;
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
    this.#introduction = null;
    this.#session = null;
    this.#retired.clear();
    this.#subscribed.clear();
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
        this.#infoExpiresAt = null;
        this.#refreshing = null;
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
    this.#infoExpiresAt =
      era === "modern"
        ? this.#now() + discoverTtlMs(client.getDiscoverResult())
        : null;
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
      const kinds: CatalogKind[] = [
        ...(filter.toolsListChanged === true ? ["tools" as const] : []),
        ...(filter.resourcesListChanged === true ? ["resources" as const] : []),
        ...(filter.promptsListChanged === true ? ["prompts" as const] : []),
      ];
      if (kinds.length > 0) {
        this.listenKept(
          filter,
          () => {
            for (const kind of kinds) this.#options.onCatalogChanged(kind);
          },
          client,
        ).catch((error: unknown) =>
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
          return guardedEvents(
            await this.#deliver(send, input, init),
            this.target.name,
          );
        } finally {
          this.#standaloneStreamOpened();
        }
      }
      const isCall = rpcMethodOf(init?.body) === "tools/call";
      const late = isCall ? this.#lateAnswerFor(init?.signal) : null;
      const sent = await cappedJson(
        guardedEvents(
          await this.#deliver(
            send,
            input,
            late === null ? init : { ...init, signal: late.signal },
          ),
          this.target.name,
        ),
        requestOf(init?.body),
        this.target.name,
      );
      const withdrawn = cancelledRequestOf(init?.body);
      if (withdrawn !== null) this.#openReplies.get(withdrawn)?.();
      const captured = isCall
        ? await captureTasks(
            sent,
            (task) => this.#stashTask(task, late),
            this.target.name,
          )
        : sent;
      const response = late === null ? captured : late.watch(captured);
      const type = response.headers.get("content-type") ?? "";
      if (response.body === null || !type.includes("text/event-stream")) {
        return response;
      }
      const asked = requestOf(init?.body);
      if (scope === undefined && logs === undefined && asked === null) {
        return response;
      }
      let body: ReadableStream<Uint8Array> = response.body;
      if (asked !== null)
        body = answeredOrFailed(
          body,
          asked,
          this.target.name,
          (stop) => this.#trackReply(String(asked.id), stop),
          (eventId) => this.#resumable(eventId, asked.id),
        );
      if (scope !== undefined) body = body.pipeThrough(this.#tagStream(scope));
      if (logs !== undefined)
        body = body.pipeThrough(relayLogs(logs, this.target.slug));
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }

  async #deliver(
    send: typeof fetch,
    input: Parameters<typeof fetch>[0],
    init: RequestInit | undefined,
  ): Promise<Response> {
    const body = typeof init?.body === "string" ? init.body : null;
    const method = rpcMethodOf(body);
    const verb = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const asked = headers.get("mcp-session-id");
    const resumed = verb === "GET" ? headers.get("last-event-id") : null;
    if (asked !== null && this.#retired.has(asked)) {
      if (resumed !== null) return this.#unresumable(resumed);
      if (this.#session !== null) headers.set("mcp-session-id", this.#session);
    }
    const used = headers.get("mcp-session-id");
    const response = await send(input, { ...init, headers });
    if (method === "initialize" && body !== null && response.ok) {
      this.#introduction = body;
      this.#session = response.headers.get("mcp-session-id");
      return response;
    }
    if (response.ok) this.#remember(method, body);
    if (
      response.status !== 404 ||
      used === null ||
      this.#closed ||
      (verb !== "POST" && verb !== "GET") ||
      (verb === "POST" && body === null)
    ) {
      return response;
    }
    await response.body?.cancel().catch(() => undefined);
    if (resumed !== null) {
      void this.#renew(used, headers, send);
      return this.#unresumable(resumed);
    }
    const fresh = await this.#renew(used, headers, send);
    if (fresh === null) return this.#forgotten(verb, body);
    headers.set("mcp-session-id", fresh);
    const retried = await send(input, { ...init, headers });
    if (retried.status === 404) {
      await retried.body?.cancel().catch(() => undefined);
      return this.#forgotten(verb, body);
    }
    if (retried.ok) this.#remember(method, body);
    return retried;
  }

  #unresumable(eventId: string): Response {
    const waiting = this.#resumes.get(eventId);
    this.#resumes.delete(eventId);
    if (waiting === undefined)
      return new Response(null, { status: 404, statusText: "Not Found" });
    return new Response(
      `event: message\ndata: ${JSON.stringify({
        jsonrpc: "2.0",
        id: waiting,
        error: {
          code: ProtocolErrorCode.InternalError,
          message: `${this.target.name} forgot bb's session before it answered, probably because it restarted. bb did not send the request again.`,
        },
      })}\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  }

  #resumable(eventId: string, id: string | number): void {
    this.#resumes.set(eventId, id);
    for (const oldest of this.#resumes.keys()) {
      if (this.#resumes.size <= MAX_RESUMABLE_REPLIES) break;
      this.#resumes.delete(oldest);
    }
  }

  #remember(method: string | null, body: string | null): void {
    if (body === null) return;
    if (method !== "resources/subscribe" && method !== "resources/unsubscribe")
      return;
    const uri = uriOf(body);
    if (uri === null) return;
    if (method === "resources/subscribe") this.#subscribed.set(uri, body);
    else this.#subscribed.delete(uri);
  }

  #forgotten(verb: string, body: string | null): Response {
    if (verb === "GET")
      return new Response(null, { status: 404, statusText: "Not Found" });
    const asked = requestOf(body);
    if (asked === null) return new Response(null, { status: 202 });
    return Response.json({
      jsonrpc: "2.0",
      id: asked.id,
      error: {
        code: ProtocolErrorCode.InternalError,
        message: `${this.target.name} forgot bb's session, probably because it restarted, and would not take a new one. bb did not send the request again; try again in a moment.`,
      },
    });
  }

  #renew(
    stale: string,
    headers: Headers,
    send: typeof fetch,
  ): Promise<string | null> {
    if (this.#session !== null && stale !== this.#session)
      return Promise.resolve(this.#session);
    if (this.#renewal !== null) return this.#renewal;
    const renewal = this.#openSession(headers, send)
      .catch((error: unknown) => {
        this.#options.log("upstream-session-renew-failed", {
          slug: this.target.slug,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      })
      .finally(() => {
        if (this.#renewal === renewal) this.#renewal = null;
      });
    this.#renewal = renewal;
    return renewal;
  }

  async #openSession(headers: Headers, send: typeof fetch): Promise<string> {
    const introduction = this.#introduction;
    const version = this.#info?.protocolVersion;
    if (introduction === null || version === undefined)
      throw new Error("bb has no introduction to repeat");
    const timeout = (): AbortSignal =>
      AbortSignal.timeout(this.#options.requestTimeoutMs);
    const base = new Headers(headers);
    base.delete("mcp-session-id");
    base.delete("last-event-id");
    base.delete("mcp-protocol-version");
    base.set("content-type", "application/json");
    base.set("accept", "application/json, text/event-stream");
    const id = `bb-session-${randomUUID()}`;
    const hello: unknown = JSON.parse(introduction);
    const opened = await send(this.target.url, {
      method: "POST",
      headers: base,
      body: JSON.stringify({ ...(hello as object), id }),
      signal: timeout(),
    });
    const fresh = opened.headers.get("mcp-session-id");
    const reply = opened.ok ? await replyTo(opened, id) : null;
    if (!opened.ok) await opened.body?.cancel().catch(() => undefined);
    if (reply === null || fresh === null)
      throw new Error(
        `the server answered the new session with HTTP ${opened.status}`,
      );
    const agreed = versionOf(reply);
    if (agreed !== version)
      throw new Error(
        `the server now speaks ${agreed ?? "no version"}, not ${version}`,
      );
    const session = new Headers(base);
    session.set("mcp-session-id", fresh);
    session.set("mcp-protocol-version", version);
    const ready = await send(this.target.url, {
      method: "POST",
      headers: session,
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
      signal: timeout(),
    });
    await ready.body?.cancel().catch(() => undefined);
    if (!ready.ok)
      throw new Error(
        `the server refused the new session with HTTP ${ready.status}`,
      );
    if (this.#session !== null) this.#retired.add(this.#session);
    this.#session = fresh;
    this.#options.log("upstream-session-renewed", { slug: this.target.slug });
    for (const [uri, request] of this.#subscribed) {
      const message: unknown = JSON.parse(request);
      const again = await send(this.target.url, {
        method: "POST",
        headers: session,
        body: JSON.stringify({
          ...(message as object),
          id: `bb-resubscribe-${randomUUID()}`,
        }),
        signal: timeout(),
      }).catch(() => null);
      await again?.body?.cancel().catch(() => undefined);
      if (again?.ok === true) this.#options.onResourceUpdated?.(uri);
      else
        this.#options.log("upstream-resubscribe-failed", {
          slug: this.target.slug,
          status: again?.status ?? null,
        });
    }
    const advertised = this.#info?.capabilities ?? {};
    if (advertised.tools !== undefined) this.#options.onCatalogChanged("tools");
    if (advertised.resources !== undefined)
      this.#options.onCatalogChanged("resources");
    if (advertised.prompts !== undefined)
      this.#options.onCatalogChanged("prompts");
    return fresh;
  }

  #trackReply(id: string, stop: () => void): () => void {
    this.#openReplies.set(id, stop);
    return () => {
      if (this.#openReplies.get(id) === stop) this.#openReplies.delete(id);
    };
  }

  #stashTask(task: JsonObject, late: LateAnswer | null): string {
    const nonce = randomUUID();
    if (late?.stopped === true) {
      this.#cancelTask(task);
      return nonce;
    }
    this.#tasks.set(nonce, task);
    setTimeout(() => this.#tasks.delete(nonce), CAPTURED_TASK_TTL_MS).unref();
    late?.stashed(nonce);
    return nonce;
  }

  #lateAnswerFor(signal: AbortSignal | null | undefined): LateAnswer | null {
    if (
      signal === null ||
      signal === undefined ||
      signal.aborted ||
      this.#options.extensions[TASKS_EXTENSION] === undefined
    )
      return null;
    return new LateAnswer(
      signal,
      this.#options.lateAnswerMs ?? LATE_ANSWER_MS,
      (nonce) => {
        const task = this.#tasks.get(nonce);
        if (task === undefined) return;
        this.#tasks.delete(nonce);
        this.#cancelTask(task);
      },
      () =>
        this.#options.log("tool-call-stopped-before-answer", {
          slug: this.target.slug,
        }),
    );
  }

  #cancelTask(task: JsonObject): void {
    const { taskId } = task;
    if (typeof taskId !== "string") return;
    this.#options.log("task-cancelled-after-stop", { slug: this.target.slug });
    const timeout = this.#options.requestTimeoutMs;
    void this.client()
      .then((client) =>
        client.request(
          { method: "tasks/cancel", params: { taskId } },
          z.looseObject({}),
          { timeout, signal: AbortSignal.timeout(timeout) },
        ),
      )
      .catch(() => undefined);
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
  resumable: (eventId: string) => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const splitter = createEventSplitter(serverName);
  let answered = false;
  let finished = false;
  let lastEventId: string | null = null;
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
              : reason === null
                ? `${serverName} ended its reply without answering the request`
                : `${serverName} broke off its reply before answering, perhaps because it restarted. bb did not send the request again.`,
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
        if (
          !modern &&
          lastEventId !== null &&
          !(error instanceof EventTooLargeError)
        ) {
          finished = true;
          untrack();
          resumable(lastEventId);
          controller.error(error);
          return;
        }
        finish(controller, answered ? null : failure(error));
        return;
      }
      if (finished) return;
      if (next.done) {
        const resumes = !modern && lastEventId !== null;
        if (resumes && !answered && lastEventId !== null)
          resumable(lastEventId);
        finish(
          controller,
          !resumes && !answered && !eventAnswers(splitter.rest(), id)
            ? failure(null)
            : null,
        );
        return;
      }
      if (!answered) {
        try {
          for (const event of splitter.push(
            decoder.decode(next.value, { stream: true }),
          )) {
            lastEventId = eventIdOf(event.text) ?? lastEventId;
            if (eventAnswers(event.text, id)) answered = true;
          }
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

function eventIdOf(event: string): string | null {
  let found: string | null = null;
  for (const line of event.split(/\r\n|\r|\n/u)) {
    if (line === "id" || line.startsWith("id:"))
      found = line.slice(3).replace(/^ /u, "");
  }
  return found === "" ? null : found;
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

const uriParamsSchema = z.looseObject({
  params: z.looseObject({ uri: z.string() }),
});

function uriOf(body: string): string | null {
  try {
    const parsed = uriParamsSchema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data.params.uri : null;
  } catch {
    return null;
  }
}

const initializeReplySchema = z.looseObject({
  result: z.looseObject({ protocolVersion: z.string() }),
});

function versionOf(reply: unknown): string | null {
  const parsed = initializeReplySchema.safeParse(reply);
  return parsed.success ? parsed.data.result.protocolVersion : null;
}

async function replyTo(response: Response, id: string): Promise<unknown> {
  if (response.body === null) return null;
  const type = response.headers.get("content-type") ?? "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      text += decoder.decode(next.value, { stream: true });
      if (text.length > SESSION_REPLY_MAX_BYTES) return null;
      if (type.includes("text/event-stream")) {
        const found = repliedIn(text, id);
        if (found !== null) return found;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (type.includes("text/event-stream")) return repliedIn(text, id);
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function repliedIn(text: string, id: string): unknown {
  for (const block of text.split(/\r?\n\r?\n/u)) {
    const data = eventData(block);
    if (data === "") continue;
    try {
      const message = answerSchema.safeParse(JSON.parse(data));
      if (message.success && message.data.id === id) return message.data;
    } catch {
      continue;
    }
  }
  return null;
}
