import { requiredPluginReason } from "@bb/domain";
import { serviceOwner } from "@get-bb/plugin-sdk/internal/graph-contract";
import { HOST_TAILWIND_VERSION } from "@bb/plugin-build/host-tailwind-version";
import type { PluginUpdateJobs } from "../services/plugins/plugin-update-jobs.js";
import { timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import type { Context, Hono } from "hono";
import type { createNodeWebSocket } from "@hono/node-ws";
import type { WSContext, WSMessageReceive, WSEvents } from "hono/ws";
import type {
  ExperimentalPluginWebSocket,
  ExperimentalPluginWebSocketHandlers,
  PluginCliExecutionResult,
} from "@get-bb/plugin-sdk";
import type { ServerRuntimeConfig } from "../types.js";
import { ApiError } from "../errors.js";
import {
  browserRequestProblem,
  type BrowserRequestProblem,
} from "../browser-request-guard.js";
import type {
  PluginService,
  PluginWireLookup,
} from "../services/plugins/plugin-service.js";
import type { LoadedPlugin } from "../services/plugins/plugin-service-internal.js";
import type { PluginCssScope } from "../services/plugins/app-bundle.js";
import type {
  PluginMentionTrigger,
  PluginWebSocketRouteRecord,
} from "../services/plugins/plugin-api.js";
import { PluginSettingsValidationError } from "../services/plugins/plugin-settings.js";
import { PLUGIN_RPC_CALLER_HEADER } from "../services/plugins/plugin-rpc-caller.js";
import type { PluginInstallJobs } from "../services/plugins/plugin-install-jobs.js";
import {
  prefersRespondAsync,
  respondWithInstallJob,
} from "./plugin-install-jobs.js";
import {
  createAppAssetCompressionCache,
  type AppAssetCompressionCache,
} from "../services/plugins/app-asset-compression-cache.js";
import { rankAcceptedAssetEncodings } from "../asset-content-encoding.js";
import { declineWebSocketCompression } from "../ws/compression.js";
import {
  getRequestAccess,
  isAuthenticatedAccess,
  UNAUTHENTICATED_MESSAGE,
} from "../request-access.js";
import { getGateOAuthScopes, getRequestUser } from "../request-context.js";
import {
  getCallerIfAny,
  type Caller,
} from "../services/access/access-check.js";
import {
  hashedAssetCacheControl,
  pluginImageResponse,
} from "./plugin-image-response.js";
import {
  pluginApplyUpdateRequestSchema,
  pluginCachePruneRequestSchema,
  pluginRpcDiscoveryQuerySchema,
  pluginInstallRequestSchema,
  pluginSafeModeRequestSchema,
  pluginServiceCallRequestSchema,
  pluginServiceUseRequestSchema,
  pluginSettingsUpdateRequestSchema,
  pluginTokenRequestSchema,
  pluginUpdateCheckRequestSchema,
} from "@bb/server-contract";

interface PluginRoutesDeps {
  config: Pick<ServerRuntimeConfig, "serverPort" | "appUrl" | "devAppPort">;
  db: import("@bb/db").DbConnection;
}

type LocalAuthProblem =
  | BrowserRequestProblem
  | { status: 401; code: "unauthenticated"; error: string }
  | { status: 403; code: "insufficient_scope"; error: string };
type WireAuthProblem = LocalAuthProblem | { status: 401; error: string };
type UpgradeWebSocket = ReturnType<
  typeof createNodeWebSocket
>["upgradeWebSocket"];

const PLUGIN_CLI_KEEPALIVE_MS = 10_000;
const PLUGIN_CLI_KEEPALIVE_BYTES = new TextEncoder().encode("\n");

export async function pluginCliResponse(
  result: Promise<PluginCliExecutionResult>,
  keepaliveMs: number,
): Promise<Response> {
  const settled = result.then(
    (value) => value,
    (error: unknown): PluginCliExecutionResult => ({
      exitCode: 1,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const early = await Promise.race([
    settled,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), keepaliveMs);
    }),
  ]);
  clearTimeout(timer);
  if (early !== null) {
    return Response.json(early);
  }
  let interval: ReturnType<typeof setInterval> | undefined;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(PLUGIN_CLI_KEEPALIVE_BYTES);
      interval = setInterval(() => {
        controller.enqueue(PLUGIN_CLI_KEEPALIVE_BYTES);
      }, keepaliveMs);
      void settled.then((value) => {
        clearInterval(interval);
        if (cancelled) return;
        controller.enqueue(
          new TextEncoder().encode(`${JSON.stringify(value)}\n`),
        );
        controller.close();
      });
    },
    cancel() {
      cancelled = true;
      clearInterval(interval);
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

function pluginCssScope(requested: string | undefined): PluginCssScope {
  if (requested === "plugin-attribute-v1") return "plugin-attribute";
  if (requested === "owned-root-v1") return "owned-root";
  return "legacy";
}

const compressBrotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);
const MIN_COMPRESSED_APP_ASSET_BYTES = 1_024;
const MAX_CACHED_APP_ASSETS = 64;
const APP_ASSET_ENCODINGS = [
  {
    encoding: "br",
    compress: (bytes: Buffer) =>
      compressBrotli(bytes, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
        },
      }),
  },
  {
    encoding: "gzip",
    compress: (bytes: Buffer) => compressGzip(bytes),
  },
] as const;

async function appAssetResponse(
  context: Context,
  bytes: Buffer,
  args: {
    assetKey: string;
    cache: AppAssetCompressionCache;
    cacheControl: string;
    contentHash: string;
    contentType: string;
  },
): Promise<Response> {
  const responseHeaders: Record<string, string> = {
    "cache-control": args.cacheControl,
    "content-length": String(bytes.length),
    "content-type": args.contentType,
  };
  if (bytes.length < MIN_COMPRESSED_APP_ASSET_BYTES) {
    return context.body(new Uint8Array(bytes), 200, responseHeaders);
  }

  responseHeaders.vary = "Accept-Encoding";
  const candidate = rankAcceptedAssetEncodings(
    context.req.header("accept-encoding"),
    APP_ASSET_ENCODINGS,
  )[0];
  if (candidate === undefined) {
    return context.body(new Uint8Array(bytes), 200, responseHeaders);
  }

  const compressed = await args.cache.getOrCreate({
    assetKey: args.assetKey,
    compress: () => candidate.compress(bytes),
    encoding: candidate.encoding,
    hash: args.contentHash,
  });
  responseHeaders["content-encoding"] = candidate.encoding;
  responseHeaders["content-length"] = String(compressed.length);
  return context.body(new Uint8Array(compressed), 200, responseHeaders);
}

function parsePluginMentionTrigger(
  value: string | undefined,
): PluginMentionTrigger | null {
  if (value === undefined) {
    return "@";
  }
  switch (value) {
    case "@":
    case "#":
    case "$":
    case "!":
    case "~":
      return value;
    default:
      return null;
  }
}

function localAuthProblem(
  context: Context,
  deps: PluginRoutesDeps,
): LocalAuthProblem | null {
  if (!isAuthenticatedAccess(getRequestAccess(context))) {
    return {
      status: 401,
      code: "unauthenticated",
      error: UNAUTHENTICATED_MESSAGE,
    };
  }
  return browserRequestProblem(context, deps, {
    requireJsonForMutation: true,
  });
}

function localRouteAuthProblem(
  context: Context,
  deps: PluginRoutesDeps,
  oauthScope: string | null,
): LocalAuthProblem | null {
  if (oauthScope === null || getRequestAccess(context).kind !== "oauth") {
    return localAuthProblem(context, deps);
  }
  return getGateOAuthScopes(context).includes(oauthScope)
    ? null
    : {
        status: 403,
        code: "insufficient_scope",
        error: `This OAuth grant does not include the "${oauthScope}" scope`,
      };
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufferA = Buffer.from(a, "utf8");
  const bufferB = Buffer.from(b, "utf8");
  return bufferA.length === bufferB.length && timingSafeEqual(bufferA, bufferB);
}

async function tokenAuthProblem(
  context: Context,
  plugins: PluginService,
  id: string,
): Promise<WireAuthProblem | null> {
  const presented =
    context.req.header("x-bb-plugin-token") ?? context.req.query("token");
  const expected = await plugins.httpToken(id);
  if (
    expected === undefined ||
    presented === undefined ||
    !timingSafeEqualStrings(presented, expected)
  ) {
    return {
      status: 401,
      error:
        'missing or invalid plugin token — send it as the "x-bb-plugin-token" header ' +
        "or ?token=; print it with `bb plugin token " +
        `${id}\``,
    };
  }
  return null;
}

function pluginHttpSubPath(context: Context, id: string): string {
  const prefix = `/api/v1/plugins/${id}/http`;
  const requestPath = context.req.path;
  return requestPath.startsWith(prefix)
    ? requestPath.slice(prefix.length) || "/"
    : "/";
}

function notRunningError(
  id: string,
  lookup: Extract<PluginWireLookup<unknown>, { outcome: "not-running" }>,
): string {
  const detail = lookup.detail ? ` — ${lookup.detail}` : "";
  return `plugin "${id}" is not running (status: ${lookup.status}${detail})`;
}

function pluginWebSocket(socket: WSContext): ExperimentalPluginWebSocket {
  return {
    send(data) {
      if (typeof data === "string") {
        socket.send(data);
        return;
      }
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      socket.send(copy.buffer);
    },
    close(code, reason) {
      socket.close(code, reason);
    },
    get readyState() {
      return socket.readyState;
    },
  };
}

async function pluginWebSocketMessage(
  data: WSMessageReceive,
): Promise<string | Uint8Array> {
  if (typeof data === "string") return data;
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  return new Uint8Array(data);
}

function pluginWebSocketError(event: Event): Error {
  if ("error" in event && event.error instanceof Error) return event.error;
  return new Error("WebSocket transport error");
}

function pluginWebSocketEvents(args: {
  handlers: ExperimentalPluginWebSocketHandlers;
  owner: LoadedPlugin;
  plugins: PluginService;
  route: PluginWebSocketRouteRecord;
  asker: Caller | null;
}): WSEvents {
  const exposedSockets = new WeakMap<WSContext, ExperimentalPluginWebSocket>();
  const eventQueues = new WeakMap<WSContext, Promise<void>>();
  const expose = (socket: WSContext): ExperimentalPluginWebSocket => {
    const existing = exposedSockets.get(socket);
    if (existing !== undefined) return existing;
    const created = pluginWebSocket(socket);
    exposedSockets.set(socket, created);
    return created;
  };
  const invoke = (
    socket: WSContext,
    event: "open" | "message" | "close" | "error",
    run: () => void | Promise<void>,
  ): void => {
    const previous = eventQueues.get(socket) ?? Promise.resolve();
    const current = args.plugins.invokeWebSocketEvent(
      args.owner,
      args.route,
      event,
      async () => {
        await previous;
        await run();
      },
      args.asker,
    );
    eventQueues.set(socket, current);
    void current.finally(() => {
      if (eventQueues.get(socket) === current) eventQueues.delete(socket);
    });
  };
  return {
    onOpen(_event, socket) {
      const exposed = expose(socket);
      if (!args.route.active) {
        exposed.close(1012, "Plugin reloaded or disabled");
        return;
      }
      args.route.sockets.add(exposed);
      if (args.handlers.onOpen !== undefined) {
        invoke(socket, "open", () => args.handlers.onOpen?.(exposed));
      }
    },
    onMessage(event, socket) {
      const exposed = expose(socket);
      if (
        !args.route.active ||
        !args.route.sockets.has(exposed) ||
        args.handlers.onMessage === undefined
      ) {
        return;
      }
      invoke(socket, "message", async () =>
        args.handlers.onMessage?.(
          exposed,
          await pluginWebSocketMessage(event.data),
        ),
      );
    },
    onClose(event, socket) {
      const exposed = expose(socket);
      if (!args.route.sockets.delete(exposed)) return;
      if (args.handlers.onClose !== undefined) {
        invoke(socket, "close", () =>
          args.handlers.onClose?.(exposed, {
            code: event.code,
            reason: event.reason,
          }),
        );
      }
    },
    onError(event, socket) {
      if (args.handlers.onError === undefined) return;
      const exposed = expose(socket);
      invoke(socket, "error", () =>
        args.handlers.onError?.(exposed, pluginWebSocketError(event)),
      );
    },
  };
}

export function registerPluginRoutes(
  app: Hono,
  deps: PluginRoutesDeps,
  plugins: PluginService,
  installJobs: PluginInstallJobs,
  updateJobs: PluginUpdateJobs,
  upgradeWebSocket?: UpgradeWebSocket,
): void {
  const appAssetCompressionCache = createAppAssetCompressionCache(
    MAX_CACHED_APP_ASSETS,
  );
  const upgradePluginWebSocket = upgradeWebSocket?.(async (context) => {
    declineWebSocketCompression(context);
    const id = context.req.param("id");
    if (id === undefined) {
      throw new ApiError(404, "unknown_plugin", "missing plugin id");
    }
    const subPath = pluginHttpSubPath(context, id);
    const lookup = plugins.getWebSocketRoute(id, subPath);
    if (lookup.outcome === "unknown-plugin") {
      throw new ApiError(404, "unknown_plugin", `unknown plugin "${id}"`);
    }
    if (lookup.outcome === "not-running") {
      throw new ApiError(
        503,
        "plugin_not_running",
        notRunningError(id, lookup),
      );
    }
    if (lookup.outcome === "not-found") {
      throw new ApiError(
        404,
        "unknown_plugin_websocket",
        `plugin "${id}" has no websocket route for "${subPath}"`,
      );
    }
    const auth = lookup.value.auth;
    const problem =
      auth === "local"
        ? localAuthProblem(context, deps)
        : auth === "token"
          ? await tokenAuthProblem(context, plugins, id)
          : null;
    if (problem) {
      throw new ApiError(
        problem.status,
        "plugin_websocket_unauthorized",
        problem.error,
      );
    }
    const fresh = plugins.getWebSocketRoute(id, subPath);
    if (fresh.outcome !== "found" || fresh.value.auth !== auth) {
      throw new ApiError(
        503,
        "plugin_reloaded",
        `plugin "${id}" reloaded during the request — retry`,
      );
    }
    const asker = auth === "local" ? getCallerIfAny(context) : null;
    const closed = plugins.partProblem(fresh.owner, fresh.value, asker);
    if (closed !== null) throw new ApiError(403, "access_denied", closed);
    const result = await plugins.invokeWebSocketRoute(
      fresh.owner,
      fresh.value,
      {
        request: context.req.raw,
        url: new URL(context.req.url),
        headers: context.req.raw.headers,
      },
      asker,
    );
    if (!result.ok) {
      throw new ApiError(
        500,
        "plugin_websocket_failed",
        `plugin websocket failed: ${result.error}`,
      );
    }
    return pluginWebSocketEvents({
      handlers: result.handlers,
      owner: fresh.owner,
      plugins,
      route: fresh.value,
      asker,
    });
  });

  app.get("/plugins/rpc", (context) => {
    const query = pluginRpcDiscoveryQuerySchema.safeParse(context.req.query());
    if (!query.success)
      return context.json({ error: "Invalid RPC discovery query" }, 400);
    const opens = opensFor(context);
    return context.json(
      plugins.discoverRpc(query.data).filter(({ pluginId }) => opens(pluginId)),
    );
  });

  /** Which plugins this caller can use. Others look as if they weren't there. */
  const opensFor = (context: Context): ((id: string) => boolean) =>
    getCallerIfAny(context)?.limited
      ? (id) => plugins.isOpenToEveryone(id)
      : () => true;

  app.get("/plugins/services", (context) => {
    const opens = opensFor(context);
    return context.json({
      services: plugins
        .listServices()
        .filter(({ core, active }) => core || active === null || opens(active)),
    });
  });

  app.put("/plugins/services", async (context) => {
    const json: unknown = await context.req.json().catch(() => null);
    const body = pluginServiceUseRequestSchema.safeParse(json);
    if (!body.success)
      return context.json(
        { ok: false, error: "expected { service, pluginId }" },
        400,
      );
    const problem = await plugins.useProvider(
      body.data.service,
      body.data.pluginId,
    );
    return problem === null
      ? context.json({ services: plugins.listServices() })
      : context.json({ ok: false, error: problem }, 422);
  });

  app.get("/plugins", (context) => {
    const opens = opensFor(context);
    return context.json({
      plugins: plugins.list().filter(({ id }) => opens(id)),
    });
  });

  app.get("/plugins/shell-summary", (context) => {
    const opens = opensFor(context);
    const summary = plugins.shellSummary();
    return context.json({
      ...summary,
      plugins: summary.plugins.filter(({ id }) => opens(id)),
    });
  });

  app.get("/plugins/contributions", (context) => {
    const caller = getCallerIfAny(context);
    return context.json({
      cliCommands: plugins.listCliContributions(caller),
      mentionProviders: plugins.listMentionProviderContributions(caller),
    });
  });

  app.get("/plugins/mentions/search", async (context) => {
    const problem = localAuthProblem(context, deps);
    if (problem) {
      return context.json({ ok: false, error: problem.error }, problem.status);
    }
    const headers = {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
    };
    const query = (context.req.query("q") ?? "").trim();
    if (query.length === 0) return new Response("", { headers });
    const projectId = context.req.query("projectId") ?? null;
    const threadId = context.req.query("threadId") ?? null;
    const trigger = parsePluginMentionTrigger(context.req.query("trigger"));
    if (trigger === null) {
      return context.json(
        {
          ok: false,
          error: `invalid plugin mention trigger ${JSON.stringify(context.req.query("trigger"))}`,
        },
        400,
      );
    }
    const cancel = new AbortController();
    const groups = plugins
      .searchMentions({
        trigger,
        query,
        projectId:
          projectId !== null && projectId.length > 0 ? projectId : null,
        threadId: threadId !== null && threadId.length > 0 ? threadId : null,
        signal: AbortSignal.any([context.req.raw.signal, cancel.signal]),
        asker: getCallerIfAny(context),
      })
      [Symbol.asyncIterator]();
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await groups.next();
        if (next.done) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
      },
      async cancel() {
        cancel.abort();
        await groups.return?.();
      },
    });
    return new Response(body, { headers });
  });

  app.post("/plugins/:id/cli", async (context) => {
    const authProblem = localAuthProblem(context, deps);
    if (authProblem) {
      return context.json(
        { ok: false, error: authProblem.error },
        authProblem.status,
      );
    }
    const body = (await context.req.json().catch(() => null)) as {
      argv?: unknown;
      cwd?: unknown;
      threadId?: unknown;
      projectId?: unknown;
    } | null;
    const argv = body?.argv;
    if (!isStringArray(argv)) {
      return context.json(
        { ok: false, error: "expected { argv: string[] }" },
        400,
      );
    }
    const ctx: {
      cwd?: string;
      threadId?: string;
      projectId?: string;
      signal?: AbortSignal;
    } = {};
    if (typeof body?.cwd === "string") ctx.cwd = body.cwd;
    if (typeof body?.threadId === "string") ctx.threadId = body.threadId;
    if (typeof body?.projectId === "string") ctx.projectId = body.projectId;
    const asker = getCallerIfAny(context);
    // The body's thread is only a claim. An agent has proven which one is its own.
    if (asker?.principal.kind === "agent" && asker.limited)
      ctx.threadId = asker.principal.threadId;
    ctx.signal = context.req.raw.signal;
    return pluginCliResponse(
      plugins.runCliCommand(context.req.param("id"), argv, ctx, asker),
      PLUGIN_CLI_KEEPALIVE_MS,
    );
  });

  const APP_ASSET_CONTENT_TYPES = {
    "app.js": { kind: "js", contentType: "text/javascript; charset=utf-8" },
    "app.css": { kind: "css", contentType: "text/css; charset=utf-8" },
  } as const;

  app.get("/plugin-app-assets/:hash/:file", async (context) => {
    const file = context.req.param("file");
    const spec =
      file === "app.js" || file === "app.css"
        ? APP_ASSET_CONTENT_TYPES[file]
        : undefined;
    if (!spec) {
      return context.json({ ok: false, error: "unknown plugin asset" }, 404);
    }
    const hash = context.req.param("hash");
    if (!/^[a-f0-9]{16}$/u.test(hash)) {
      return context.json({ ok: false, error: "unknown plugin asset" }, 404);
    }
    const asset = plugins.getAppAssetByHash(hash, spec.kind);
    if (!asset) {
      return context.json(
        { ok: false, error: "plugin has no loadable frontend bundle" },
        404,
      );
    }
    const hostTailwind =
      spec.kind === "css" &&
      context.req.query("host-tailwind") === HOST_TAILWIND_VERSION;
    const scope =
      spec.kind === "css"
        ? pluginCssScope(context.req.query("css-scope"))
        : "legacy";
    let bytes: Buffer;
    try {
      bytes = await asset.read({ hostTailwind, scope });
    } catch {
      return context.json({ ok: false, error: "bundle file missing" }, 404);
    }
    return appAssetResponse(context, bytes, {
      assetKey: `${hash}:${spec.kind}:${hostTailwind}:${scope}`,
      cache: appAssetCompressionCache,
      contentType: spec.contentType,
      cacheControl: "public, max-age=31536000, immutable",
      contentHash: asset.hash,
    });
  });

  app.get("/plugin-app-assets/:hash/chunks/:file", async (context) => {
    const hash = context.req.param("hash");
    const file = context.req.param("file");
    const asset = /^[a-f0-9]{16}$/u.test(hash)
      ? plugins.getAppChunkByHash(hash, file)
      : undefined;
    if (!asset) {
      return context.json({ ok: false, error: "unknown plugin asset" }, 404);
    }
    let bytes: Buffer;
    try {
      bytes = await asset.read({ hostTailwind: false, scope: "legacy" });
    } catch {
      return context.json({ ok: false, error: "bundle file missing" }, 404);
    }
    return appAssetResponse(context, bytes, {
      assetKey: `${hash}:chunk:${file}`,
      cache: appAssetCompressionCache,
      contentType: APP_ASSET_CONTENT_TYPES["app.js"].contentType,
      cacheControl: "public, max-age=31536000, immutable",
      contentHash: asset.hash,
    });
  });

  app.get("/plugins/:id/assets/icons/:file", (context) => {
    const file = context.req.param("file");
    const name = file.endsWith(".svg") ? file.slice(0, -".svg".length) : null;
    const asset =
      name === null || name.length === 0
        ? undefined
        : plugins.getIconAsset(context.req.param("id"), name);
    if (!asset) {
      return context.json({ ok: false, error: "plugin has no such icon" }, 404);
    }
    return pluginImageResponse(
      context,
      asset,
      hashedAssetCacheControl(context.req.query("h"), asset.hash),
    );
  });

  app.get("/plugins/:id/assets/:file", async (context) => {
    const file = context.req.param("file");
    if (file === "icon" || file === "logo" || file === "logo-dark") {
      const asset = plugins.getBrandingAsset(context.req.param("id"), file);
      if (!asset) {
        return context.json(
          { ok: false, error: "plugin has no requested branding asset" },
          404,
        );
      }
      return pluginImageResponse(
        context,
        asset,
        hashedAssetCacheControl(context.req.query("h"), asset.hash),
      );
    }
    const spec =
      file === "app.js" || file === "app.css"
        ? APP_ASSET_CONTENT_TYPES[file]
        : undefined;
    if (!spec) {
      return context.json({ ok: false, error: "unknown plugin asset" }, 404);
    }
    const asset = plugins.getAppAsset(context.req.param("id"), spec.kind);
    if (!asset) {
      return context.json(
        { ok: false, error: "plugin has no loadable frontend bundle" },
        404,
      );
    }
    const hostTailwind =
      spec.kind === "css" &&
      context.req.query("host-tailwind") === HOST_TAILWIND_VERSION;
    const scope =
      spec.kind === "css"
        ? pluginCssScope(context.req.query("css-scope"))
        : "legacy";
    let bytes: Buffer;
    try {
      bytes = await asset.read({ hostTailwind, scope });
    } catch {
      return context.json({ ok: false, error: "bundle file missing" }, 404);
    }
    const cacheControl = hashedAssetCacheControl(
      context.req.query("h"),
      asset.hash,
    );
    return appAssetResponse(context, bytes, {
      assetKey: `${context.req.param("id")}:${spec.kind}:${hostTailwind}:${scope}`,
      cache: appAssetCompressionCache,
      contentType: spec.contentType,
      cacheControl,
      contentHash: asset.hash,
    });
  });

  app.get("/plugins/:id/logs", async (context) => {
    const rawTail = Number(context.req.query("tail") ?? "100");
    const tail = Number.isFinite(rawTail)
      ? Math.min(Math.max(Math.trunc(rawTail), 1), 10_000)
      : 100;
    const lines = await plugins.readLogTail(context.req.param("id"), tail);
    if (lines === undefined) {
      return context.json({ ok: false, error: "unknown plugin" }, 404);
    }
    return context.json({ ok: true, lines });
  });

  app.post("/plugins/updates/check", async (context) => {
    const json: unknown = await context.req.json().catch(() => null);
    const body = pluginUpdateCheckRequestSchema.safeParse(json);
    if (!body.success) {
      return context.json({ error: 'expected { "id"?: string }' }, 400);
    }
    try {
      const results = await plugins.checkForUpdates(body.data.id);
      return context.json({ results });
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : String(error) },
        422,
      );
    }
  });

  app.get("/plugins/updates", (context) => {
    try {
      return context.json({ results: plugins.listUpdateResults() });
    } catch (error) {
      return context.json(
        { error: error instanceof Error ? error.message : String(error) },
        422,
      );
    }
  });

  app.post("/plugins/cache/prune", async (context) => {
    const json: unknown = await context.req.json().catch(() => null);
    const body = pluginCachePruneRequestSchema.safeParse(json);
    if (!body.success) {
      return context.json({ error: 'expected { "dryRun"?: boolean }' }, 400);
    }
    return context.json(await plugins.pruneCache({ dryRun: body.data.dryRun }));
  });

  app.post("/plugins/:id/update", async (context) => {
    const json: unknown = await context.req.json().catch(() => null);
    const body = pluginApplyUpdateRequestSchema.safeParse(json);
    if (!body.success) {
      return context.json(
        { error: 'expected { "range"?: string, "expectedVersion"?: string }' },
        400,
      );
    }
    const pluginId = context.req.param("id");
    const job = updateJobs.start({
      pluginId,
      displayName: plugins.getDisplayName(pluginId),
      run: async () => {
        const outcome = await plugins.applyUpdate(pluginId, body.data);
        if (!outcome.ok) throw new Error(outcome.error);
        return outcome.result;
      },
    });
    if (prefersRespondAsync(context)) return context.json({ job }, 202);
    const settled = (await updateJobs.settled(job.id)) ?? job;
    return settled.state === "completed"
      ? context.json(settled.result)
      : context.json(
          {
            error:
              settled.state === "failed"
                ? settled.error
                : "update did not complete",
          },
          422,
        );
  });

  app.post("/plugins/install", async (context) => {
    const problem = localAuthProblem(context, deps);
    if (problem) {
      return context.json({ ok: false, error: problem.error }, problem.status);
    }
    const json: unknown = await context.req.json().catch(() => null);
    const parsed = pluginInstallRequestSchema.safeParse(json);
    if (!parsed.success) {
      return context.json(
        {
          ok: false,
          error:
            'expected { "source": string, "selection"?: { "kind": "root" } | { "kind": "subdirectory", "path": string } | { "kind": "entry", "name": string } }',
        },
        422,
      );
    }
    const { source, selection } = parsed.data;
    const job = installJobs.start({
      target: { kind: "source", source, selection },
      displayName: source,
      run: () => plugins.install(source, selection),
    });
    return respondWithInstallJob(context, installJobs, job, (error) => ({
      ok: false,
      error,
    }));
  });

  app.get("/plugins/:id/source", async (context) => {
    const source = await plugins.getSource(context.req.param("id"));
    if (source === undefined) {
      return context.json({ error: "unknown plugin" }, 404);
    }
    return context.json(source);
  });

  app.post("/plugins/reload", async (context) => {
    const id = context.req.query("id") ?? undefined;
    const outcome = await plugins.reload(id);
    if (!outcome.ok) return context.json(outcome, 422);
    return context.json(outcome);
  });

  app.get("/plugins/safe-mode", (context) =>
    context.json({ enabled: plugins.getSafeMode() }),
  );

  app.put("/plugins/safe-mode", async (context) => {
    const json: unknown = await context.req.json().catch(() => null);
    const body = pluginSafeModeRequestSchema.safeParse(json);
    if (!body.success) {
      return context.json(
        { ok: false, error: "expected { enabled: boolean }" },
        400,
      );
    }
    return context.json(await plugins.setSafeMode(body.data.enabled));
  });

  app.post("/plugins/:id/enable", async (context) => {
    const outcome = await plugins.setEnabled(context.req.param("id"), true);
    if (!outcome)
      return context.json({ ok: false, error: "unknown plugin" }, 404);
    if (!outcome.ok) return context.json(outcome, 422);
    return context.json(outcome);
  });

  app.post("/plugins/:id/disable", async (context) => {
    const outcome = await plugins.setEnabled(context.req.param("id"), false);
    if (!outcome)
      return context.json({ ok: false, error: "unknown plugin" }, 404);
    if (!outcome.ok) return context.json(outcome, 422);
    return context.json(outcome);
  });

  const NOT_RUNNING = {
    ok: false as const,
    error:
      "unknown plugin, or plugin is not running — settings exist once its factory has run",
  };

  app.get("/plugins/:id/settings", async (context) => {
    // A plugin's app reads them too. Secrets are never in the answer.
    if (!opensFor(context)(context.req.param("id")))
      return context.json(NOT_RUNNING, 404);
    const view = await plugins.getSettings(context.req.param("id"));
    if (!view) return context.json(NOT_RUNNING, 404);
    return context.json({ ok: true, ...view });
  });

  app.put("/plugins/:id/settings", async (context) => {
    const json: unknown = await context.req.json().catch(() => null);
    const body = pluginSettingsUpdateRequestSchema.safeParse(json);
    if (!body.success) {
      return context.json(
        { ok: false, error: "expected { values: Record<string, unknown> }" },
        400,
      );
    }
    try {
      const outcome = await plugins.updateSettings(
        context.req.param("id"),
        body.data.values,
      );
      if (!outcome) return context.json(NOT_RUNNING, 404);
      if (!outcome.ok) {
        return context.json(
          { ok: false, error: outcome.error, ...outcome.view },
          422,
        );
      }
      return context.json({ ok: true, ...outcome.view });
    } catch (error) {
      if (error instanceof PluginSettingsValidationError) {
        return context.json({ ok: false, error: error.message }, 400);
      }
      throw error;
    }
  });

  app.delete("/plugins/:id", async (context) => {
    const id = context.req.param("id");
    if (plugins.isBuiltin(id)) {
      return context.json(
        {
          ok: false,
          error:
            requiredPluginReason({ id, provenance: "builtin" }) ??
            "Built-in plugins can be disabled, but not deleted.",
        },
        409,
      );
    }
    const removed = await plugins.remove(id);
    if (!removed)
      return context.json({ ok: false, error: "unknown plugin" }, 404);
    return context.json({ ok: true });
  });

  app.post("/plugins/:id/token", async (context) => {
    const rawBody = await context.req.text();
    let json: unknown = {};
    if (rawBody.trim() !== "") {
      try {
        json = JSON.parse(rawBody);
      } catch {
        json = null;
      }
    }
    const body = pluginTokenRequestSchema.safeParse(json);
    if (!body.success) {
      return context.json(
        { ok: false, error: "expected { rotate?: boolean }" },
        400,
      );
    }
    const token = await plugins.httpToken(context.req.param("id"), {
      rotate: body.data.rotate,
    });
    if (token === undefined) {
      return context.json({ ok: false, error: "unknown plugin" }, 404);
    }
    return context.json({ ok: true, token });
  });

  if (upgradePluginWebSocket !== undefined) {
    app.get("/plugins/:id/http/*", (context, next) =>
      context.req.header("upgrade")?.toLowerCase() === "websocket"
        ? upgradePluginWebSocket(context, next)
        : next(),
    );
  }

  app.all("/plugins/:id/http/*", async (context) => {
    const id = context.req.param("id");
    const subPath = pluginHttpSubPath(context, id);
    const lookup = plugins.getHttpRoute(id, context.req.method, subPath);
    if (lookup.outcome === "unknown-plugin") {
      return context.json({ ok: false, error: `unknown plugin "${id}"` }, 404);
    }
    if (lookup.outcome === "not-running") {
      return context.json(
        { ok: false, error: notRunningError(id, lookup) },
        503,
      );
    }
    if (lookup.outcome === "not-found") {
      return context.json(
        {
          ok: false,
          error: `plugin "${id}" has no ${context.req.method} route for "${subPath}"`,
        },
        404,
      );
    }
    const { auth, oauthScope } = lookup.value;
    const problem =
      auth === "local"
        ? localRouteAuthProblem(context, deps, oauthScope)
        : auth === "token"
          ? await tokenAuthProblem(context, plugins, id)
          : null;
    if (problem) {
      return context.json({ ok: false, error: problem.error }, problem.status);
    }
    const fresh = plugins.getHttpRoute(id, context.req.method, subPath);
    if (
      fresh.outcome !== "found" ||
      fresh.value.auth !== auth ||
      fresh.value.oauthScope !== oauthScope
    ) {
      return context.json(
        {
          ok: false,
          error: `plugin "${id}" reloaded during the request — retry`,
        },
        503,
      );
    }
    const closed =
      auth === "local"
        ? plugins.partProblem(fresh.owner, fresh.value, getCallerIfAny(context))
        : null;
    if (closed !== null) return context.json({ ok: false, error: closed }, 403);
    return plugins.invokeHttpRoute(fresh.owner, fresh.value, context);
  });

  async function respondRpc(
    context: Context,
    read: (
      body: unknown,
    ) => { id: string; method: string; input: unknown } | { problem: string },
  ) {
    context.header("Cache-Control", "no-store");
    const problem = localAuthProblem(context, deps);
    if (problem) {
      return context.json(
        { ok: false, error: { code: problem.code, message: problem.error } },
        problem.status,
      );
    }
    const callerResolution = plugins.resolveRpcCaller(
      context.req.header(PLUGIN_RPC_CALLER_HEADER),
    );
    if (!callerResolution.ok) {
      return context.json(
        {
          ok: false,
          error: {
            code: "invalid_caller",
            message: `the ${PLUGIN_RPC_CALLER_HEADER} token isn't a running plugin's caller token`,
          },
        },
        403,
      );
    }
    const rawBody = await context.req.text();
    let body: unknown;
    if (rawBody.length > 0) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        return context.json(
          {
            ok: false,
            error: {
              code: "invalid_json",
              message: "request body must be JSON (the rpc input)",
            },
          },
          400,
        );
      }
    }
    const target = read(body);
    if ("problem" in target)
      return context.json(
        {
          ok: false,
          error: { code: "unknown_method", message: target.problem },
        },
        404,
      );
    const { id, method, input } = target;
    const lookup = plugins.getRpcHandler(id, method);
    if (lookup.outcome === "unknown-plugin") {
      return context.json(
        {
          ok: false,
          error: {
            code: "plugin_not_found",
            message: `unknown plugin "${id}"`,
          },
        },
        404,
      );
    }
    if (lookup.outcome === "not-running") {
      return context.json(
        {
          ok: false,
          error: {
            code: "plugin_not_running",
            message: notRunningError(id, lookup),
          },
        },
        503,
      );
    }
    if (lookup.outcome === "not-found") {
      return context.json(
        {
          ok: false,
          error: {
            code: "unknown_method",
            message: `plugin "${id}" has no rpc method "${method}"`,
          },
        },
        404,
      );
    }
    const outcome = await plugins.invokeRpcHandler(
      lookup.owner,
      method,
      lookup.value,
      input,
      callerResolution.caller,
      { id: getRequestUser(context) },
      context.req.raw.signal,
      getCallerIfAny(context),
    );
    if (!outcome.ok) {
      return context.json(
        { ok: false, error: outcome.error },
        (
          {
            invalid_json: 400,
            invalid_input: 400,
            forbidden: 403,
            not_found: 404,
            conflict: 409,
            invalid: 422,
            handler_error: 500,
            invalid_output: 500,
            non_json_result: 500,
            unknown_method: 404,
            plugin_not_found: 404,
            plugin_not_running: 503,
            invalid_caller: 403,
            forbidden_origin: 403,
            unsupported_media_type: 415,
            transport_error: 500,
            invalid_response: 500,
            unknown_error: 500,
          } as const
        )[outcome.error.code],
      );
    }
    return context.json({ ok: true, result: outcome.result });
  }

  app.post("/plugins/:id/rpc/:method", (context) =>
    respondRpc(context, (input) => ({
      id: context.req.param("id"),
      method: context.req.param("method"),
      input,
    })),
  );

  app.post("/plugins/services/call", (context) =>
    respondRpc(context, (body) => {
      const call = pluginServiceCallRequestSchema.safeParse(body);
      if (!call.success)
        return {
          problem: "expected { service, member, id?, input?, hostId? }",
        };
      const request = plugins.serviceRequest(call.data);
      return "problem" in request
        ? request
        : { id: serviceOwner(call.data.service), ...request };
    }),
  );
}
