import { getConnInfo } from "@hono/node-server/conninfo";
import {
  APP_SURFACE_API,
  APP_SURFACE_HEADER_NAME,
  CALLER_THREAD_HEADER_NAME,
  CALLER_THREAD_TOKEN_HEADER_NAME,
  CLI_REQUEST_HEADER_NAME,
  parseRequestAppSurface,
  type RequestAppSurface,
} from "@bb/config/app-surface";
import { getOwnerUserId, getThread, type DbConnection } from "@bb/db";
import type { RequestAuth } from "@bb/domain";
import type { Context } from "hono";
import { ApiError } from "./errors.js";
import {
  getRequestAccess,
  isAuthenticatedAccess,
  isLoopbackPeer,
  type RequestAccessReader,
} from "./request-access.js";
import {
  PLUGIN_RPC_CALLER_HEADER,
  type PluginRpcCallerResolution,
} from "./services/plugins/plugin-rpc-caller.js";
import type { ThreadTokens } from "./services/threads/thread-tokens.js";

export const TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY = "bbTrustedRemoteAddress";
const GATE_OAUTH_SCOPE_HEADER_NAME = "x-bb-gate-oauth-scope";

export interface RequestHeaderReader {
  req: { header(name: string): string | undefined };
}

export interface TrustedRemoteAddressReader {
  get(key: typeof TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY): string | undefined;
}

const REQUEST_SOURCE_CONTEXT_KEY = "bbRequestSource";
const REQUEST_USER_CONTEXT_KEY = "bbRequestUser";

declare module "hono" {
  interface ContextVariableMap {
    [TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY]: string | undefined;
    [REQUEST_SOURCE_CONTEXT_KEY]: RequestSource;
    [REQUEST_USER_CONTEXT_KEY]: string | null;
  }
}

export function captureTrustedRemoteAddress(context: Context): void {
  try {
    context.set(
      TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY,
      getConnInfo(context).remote.address ?? "",
    );
  } catch {
    context.set(TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY, undefined);
  }
}

export function getTrustedRemoteAddress(
  context: TrustedRemoteAddressReader,
): string | undefined {
  return context.get(TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY);
}

export function getGateOAuthScopes(context: RequestHeaderReader): string[] {
  return (context.req.header(GATE_OAUTH_SCOPE_HEADER_NAME) ?? "")
    .split(/\s+/u)
    .filter((scope) => scope.length > 0);
}

export function resolveRequestAccessRoute(
  context: Context,
): "connect" | "direct" | "loopback" | null {
  if (context.req.path.startsWith("/internal/")) return null;
  const access = getRequestAccess(context);
  switch (access.kind) {
    case "machine":
      return null;
    case "oauth":
      return "connect";
    case "owner":
      switch (access.via) {
        case "connect":
          return "connect";
        case "credential":
          return "direct";
        case "open":
          return isLoopbackPeer(getTrustedRemoteAddress(context))
            ? "loopback"
            : "direct";
        default:
          return "loopback";
      }
    case "anonymous":
      return access.via;
  }
}

export function resolveRequestAppSurface(
  context: RequestHeaderReader,
): RequestAppSurface {
  return (
    parseRequestAppSurface(context.req.header(APP_SURFACE_HEADER_NAME)) ??
    APP_SURFACE_API
  );
}

export type RequestSource =
  | { kind: "plugin"; pluginId: string }
  | { kind: "agent"; threadId: string }
  | { kind: "cli"; unverifiedThreadId: string | null }
  | { kind: "app"; surface: Exclude<RequestAppSurface, "api"> }
  | { kind: "api" };

type ResolvePluginRpcCaller = (
  token: string | undefined,
) => PluginRpcCallerResolution;

interface RequestSourceVerifiers {
  resolvePluginCaller: ResolvePluginRpcCaller;
  threadTokens: Pick<ThreadTokens, "verify">;
}

export function resolveRequestSource(
  context: RequestHeaderReader,
  verifiers: RequestSourceVerifiers,
): RequestSource {
  const pluginCaller = verifiers.resolvePluginCaller(
    context.req.header(PLUGIN_RPC_CALLER_HEADER),
  );
  if (pluginCaller.ok && pluginCaller.caller.kind === "plugin") {
    return { kind: "plugin", pluginId: pluginCaller.caller.pluginId };
  }
  if (context.req.header(CLI_REQUEST_HEADER_NAME) !== undefined) {
    const threadId = context.req.header(CALLER_THREAD_HEADER_NAME) ?? null;
    const token = context.req.header(CALLER_THREAD_TOKEN_HEADER_NAME);
    return threadId !== null &&
      token !== undefined &&
      verifiers.threadTokens.verify({ threadId, token })
      ? { kind: "agent", threadId }
      : { kind: "cli", unverifiedThreadId: threadId };
  }
  const surface = resolveRequestAppSurface(context);
  return surface === "api" ? { kind: "api" } : { kind: "app", surface };
}

export function captureRequestSource(
  context: Context,
  verifiers: RequestSourceVerifiers,
): void {
  context.set(
    REQUEST_SOURCE_CONTEXT_KEY,
    resolveRequestSource(context, verifiers),
  );
}

export function getRequestSource(context: {
  get(key: typeof REQUEST_SOURCE_CONTEXT_KEY): RequestSource | undefined;
}): RequestSource {
  const source = context.get(REQUEST_SOURCE_CONTEXT_KEY);
  if (source === undefined) {
    throw new Error("request source was read before it was resolved");
  }
  return source;
}

function resolveRequestUser(context: Context, db: DbConnection): string | null {
  const access = getRequestAccess(context);
  if (!isAuthenticatedAccess(access)) return null;
  const source = getRequestSource(context);
  if (source.kind === "agent") {
    const thread = getThread(db, source.threadId);
    if (thread !== null) return thread.createdByUserId;
  }
  if (access.kind === "owner" && access.via === "credential") {
    return access.credential.userId;
  }
  return getOwnerUserId(db);
}

export function captureRequestUser(context: Context, db: DbConnection): void {
  context.set(REQUEST_USER_CONTEXT_KEY, resolveRequestUser(context, db));
}

export function getRequestUser(context: {
  get(key: typeof REQUEST_USER_CONTEXT_KEY): string | null | undefined;
}): string {
  const userId = context.get(REQUEST_USER_CONTEXT_KEY);
  if (userId === undefined) {
    throw new Error("request user was read before it was resolved");
  }
  if (userId === null) {
    throw new ApiError(401, "unauthenticated", "Sign in to this bb first");
  }
  return userId;
}

interface CallerAttribution {
  senderThreadId: string | undefined;
  originPluginId: string | undefined;
}

export function attributeToVerifiedCaller(
  logger: { warn(fields: object, message: string): void },
  source: RequestSource,
  claim: CallerAttribution,
): CallerAttribution {
  if (
    source.kind === "agent" &&
    claim.senderThreadId !== undefined &&
    claim.senderThreadId !== source.threadId
  ) {
    logger.warn(
      { claimedSenderThreadId: claim.senderThreadId, source },
      "Request named a sender thread other than the verified caller",
    );
    return { ...claim, senderThreadId: source.threadId };
  }
  if (
    source.kind === "plugin" &&
    claim.originPluginId !== undefined &&
    claim.originPluginId !== source.pluginId
  ) {
    logger.warn(
      { claimedOriginPluginId: claim.originPluginId, source },
      "Request named an origin plugin other than the verified caller",
    );
    return { ...claim, originPluginId: source.pluginId };
  }
  return claim;
}

/**
 * How the request that supplied a message's text was authenticated, recorded
 * on that message. It comes only from what the server verified: the request
 * source's plugin caller token, then the request's resolved access. Body
 * fields such as `senderThreadId` and `originPluginId`, and self-declared
 * headers such as `x-bb-cli` or `x-bb-app-surface`, never reach it.
 */
export function getRequestAuth(
  context: RequestAccessReader & {
    get(key: typeof REQUEST_SOURCE_CONTEXT_KEY): RequestSource | undefined;
  },
): RequestAuth {
  const source = getRequestSource(context);
  if (source.kind === "plugin") {
    return { kind: "plugin", pluginId: source.pluginId };
  }
  const access = getRequestAccess(context);
  switch (access.kind) {
    case "owner":
      switch (access.via) {
        case "connect":
          return { kind: "connect-session", accountId: access.accountId };
        case "credential":
          return {
            kind: "credential",
            credentialId: access.credential.id,
            credentialKind: access.credential.kind,
            parentCredentialId: access.credential.parentId,
          };
        // In-process requests carry no peer; `/access/session` reports them
        // as local too.
        case "local":
        case "in-process":
          return { kind: "local" };
        // A plugin token the registry no longer knows (revoked between
        // access and here) proves nothing about which plugin sent it.
        case "plugin":
        case "open":
          return { kind: "unauthenticated" };
      }
      break;
    case "machine":
      return { kind: "machine" };
    case "oauth":
      return { kind: "oauth" };
    case "anonymous":
      return { kind: "unauthenticated" };
  }
}
