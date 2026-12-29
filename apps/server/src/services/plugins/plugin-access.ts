import type { PluginAudience } from "@bb/domain";
import { getOwnerUserId, type DbConnection } from "@bb/db";
import type { PluginAccess, PluginRpcAccess } from "@get-bb/plugin-sdk";
import { BbHttpError } from "@bb/sdk";
import { namedPlaces } from "@get-bb/plugin-sdk/internal/graph-contract";
import { readPluginRpcRefusal } from "@get-bb/plugin-sdk/internal/host-policy";
import { ApiError } from "../../errors.js";
import {
  callerOf,
  forbiddenError,
  personFor,
  requireRole,
  type Caller,
} from "../access/access-check.js";
import { principalOf, type ActingFor } from "../access/principal.js";
import type { ClientViewer } from "../../ws/hub.js";
import type { PluginApiHandle } from "./plugin-api.js";

/** What a plugin says about other people, and what the owner chose for it. */
export interface PluginOpenness {
  handle: PluginApiHandle | undefined;
  chosen: PluginAudience | undefined;
}

const places = {
  thread: "thread",
  project: "project",
  environment: "environment",
  machine: "host",
} as const;

function placeOf(rule: Exclude<PluginAccess, string>) {
  const [name, role] = Object.entries(rule)[0]!;
  return { on: places[name as keyof typeof places], role };
}

function saysWho(handle: PluginApiHandle): boolean {
  return (
    [...handle.rpcHandlers.values()].some(({ access }) => access !== null) ||
    [...handle.httpRoutes, ...handle.websocketRoutes].some(
      ({ open }) => open,
    ) ||
    handle.agentTools.some(({ open }) => open) ||
    handle.mentionProviders.some(({ open }) => open) ||
    handle.cli.registration?.open === true
  );
}

/**
 * Whether others than the owner can use a plugin at all. It starts open when
 * its author said who may do what, or when its app has nothing to call. A
 * provider's plugin starts open too: everyone uses its agents, and has to see
 * the forms they show. What it lets people call is still only for the owner.
 */
export function isPluginOpen({ handle, chosen }: PluginOpenness): boolean {
  if (handle === undefined) return false;
  if (chosen !== undefined) return chosen === "everyone";
  return (
    saysWho(handle) ||
    handle.listProviderDeclarations().length > 0 ||
    (handle.rpcHandlers.size === 0 &&
      ![...handle.httpRoutes, ...handle.websocketRoutes].some(
        ({ auth }) => auth === "local",
      ))
  );
}

/** An owner can open a plugin whose author never thought of other people. */
function opensTheRest({ handle, chosen }: PluginOpenness): boolean {
  return chosen === "everyone" && handle !== undefined && !saysWho(handle);
}

/** Whether a command, a tool or a route is open to a caller. */
export function mayUsePart(
  caller: Caller | null,
  plugin: PluginOpenness,
  part: { open: boolean },
): boolean {
  if (caller === null || !caller.limited) return true;
  return isPluginOpen(plugin) && (part.open || opensTheRest(plugin));
}

export function closedMessage(caller: Caller | null, what: string): string {
  return caller?.principal.kind === "agent"
    ? `${what} is only for the owner of this bb, and others can write in this thread too.`
    : `${what} is only for the owner of this bb.`;
}

/** Refuses a call to a member that this caller may not make. */
export function requireMemberAccess(
  db: DbConnection,
  caller: Caller | null,
  plugin: PluginOpenness,
  member: { access: PluginRpcAccess | null; what: string },
  input: unknown,
): void {
  if (caller === null || !caller.limited) return;
  const { access, what } = member;
  if (!mayUsePart(caller, plugin, { open: access !== null }))
    throw new ApiError(403, "access_denied", closedMessage(caller, what));
  if (access === null || access.rule === "everyone") return;
  if (access.rule === "own") {
    if (personFor(db, caller) !== null) return;
    throw new ApiError(
      403,
      "access_denied",
      `${what} is something of one person, and several people can write in this thread`,
    );
  }
  const { on, role } = placeOf(access.rule);
  const ids = access.places(input);
  if (ids.length === 0)
    throw forbiddenError(caller, `the ID of a ${on} in the call`);
  for (const id of ids) requireRole(db, caller, role, on, id);
}

/**
 * What bb answered when a plugin tried something that its caller may not do.
 * That is an answer for the caller, and not a fault of the plugin.
 */
export function deniedToCaller(
  db: DbConnection,
  actor: ActingFor | null,
  error: unknown,
): { code: "not_found" | "forbidden"; message: string } | null {
  if (actor === null) return null;
  const refusal = readPluginRpcRefusal(error);
  const isDenied =
    refusal === null
      ? error instanceof BbHttpError &&
        (error.status === 403 || error.status === 404)
      : refusal.code === "not_found" || refusal.code === "forbidden";
  if (!isDenied || !callerOf(db, principalOf(db, actor)).limited) return null;
  if (refusal !== null) {
    const { code, message } = refusal;
    return { code: code === "not_found" ? code : "forbidden", message };
  }
  if (!(error instanceof BbHttpError)) return null;
  return {
    code: error.status === 404 ? "not_found" : "forbidden",
    message: error.message.replace(/^HTTP \d+: /u, ""),
  };
}

/** Whose windows get an event. */
export function eventAudience(
  db: DbConnection,
  actor: ActingFor | null,
  plugin: PluginOpenness,
  access: PluginAccess | undefined,
  payload: unknown,
): (viewer: ClientViewer) => boolean {
  const open = isPluginOpen(plugin);
  if (!open || (access === undefined && !opensTheRest(plugin)))
    return (viewer) => !viewer.limited;
  if (access === undefined || access === "everyone") return () => true;
  if (access === "own") {
    const personId =
      actor === null
        ? getOwnerUserId(db)
        : personFor(db, callerOf(db, principalOf(db, actor)));
    return ({ userId }) => userId === personId;
  }
  const { on, role } = placeOf(access);
  const ids = namedPlaces(access, payload);
  return (viewer) =>
    !viewer.limited ||
    (ids.length > 0 && ids.every((id) => viewer.has(role, on, id)));
}
