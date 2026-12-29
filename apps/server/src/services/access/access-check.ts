import {
  areHostPathsEqual,
  getHostPathBasename,
  normalizeHostPath,
  roleAllows,
  type AccessRole,
} from "@bb/domain";
import {
  getEnvironment,
  getHost,
  getLatestSessionForHost,
  getOwnerUserId,
  getProject,
  getThreadPlace,
  isMachineOfOthers,
  isPersonalProject,
  isPresent,
  listThreadSenders,
  personReach,
  placesAtFolder,
  projectsOfSharedThreads,
  roleOnEnvironment,
  roleOnHost,
  roleOnTarget,
  roleOnThread,
  type DbConnection,
  type Reach,
} from "@bb/db";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";
import {
  MACHINE_KEY_LIMITED_ERROR_CODE,
  PERSON_REMOVED_ERROR_CODE,
  SHARING_OFF_ERROR_CODE,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import { requireQueue } from "../threads/message-queue.js";
import { requiresAuthenticatedAccess } from "../../request-access.js";
import { joinHostPathSegments } from "../lib/host-path.js";
import type { ClientViewer } from "../../ws/hub.js";
import { readPrimaryHostIdFromDataDir } from "../hosts/primary-host.js";
import { reachOf, viewOf, type Principal } from "./principal.js";
import { sharingState } from "./require-sign-in.js";
import { namedFields, needOfRoute, type Need } from "./route-needs.js";

const CALLER_CONTEXT_KEY = "bbCaller";
const REFUSAL_CONTEXT_KEY = "bbRefusal";

export interface Caller {
  principal: Principal;
  reach: Reach;
  /** False on a bb with one person, where nothing has to be checked. */
  limited: boolean;
}

declare module "hono" {
  interface ContextVariableMap {
    [CALLER_CONTEXT_KEY]: Caller | null;
    [REFUSAL_CONTEXT_KEY]: string | null;
  }
}

export type CallerReader = {
  get(key: typeof CALLER_CONTEXT_KEY): Caller | null | undefined;
};

export function callerOf(db: DbConnection, principal: Principal): Caller {
  const reach = reachOf(db, principal);
  const isOwner = principal.userId === getOwnerUserId(db);
  return {
    principal,
    reach,
    limited: !isOwner || (principal.kind === "agent" && !reach.everything),
  };
}

function refusalOf(db: DbConnection, principal: Principal): ApiError | null {
  if (principal.kind === "agent") return null;
  if (!isPresent(db, principal.userId))
    return new ApiError(
      401,
      PERSON_REMOVED_ERROR_CODE,
      "You no longer have access to this bb",
    );
  if (
    principal.kind === "machine" &&
    principal.hostId !== null &&
    sharingState(db) === "on" &&
    isMachineOfOthers(db, principal.hostId)
  )
    return new ApiError(
      403,
      MACHINE_KEY_LIMITED_ERROR_CODE,
      'Other people can start work on this machine, so bb doesn\'t take its key for its owner. Use bb in a browser, sign this CLI in with "bb access login", or stop sharing the machine in Settings → People.',
    );
  if (
    principal.kind === "person" &&
    principal.userId !== getOwnerUserId(db) &&
    sharingState(db) !== "on"
  )
    return new ApiError(
      401,
      SHARING_OFF_ERROR_CODE,
      "The owner of this bb has turned sharing off",
    );
  return null;
}

export function captureCaller(
  context: Context,
  db: DbConnection,
  principal: Principal | null,
): Caller | null {
  const refusal = principal === null ? null : refusalOf(db, principal);
  // Pages and the sign-in calls still answer, so the app can say what is wrong.
  if (
    refusal !== null &&
    requiresAuthenticatedAccess(context.req.method, context.req.path)
  )
    throw refusal;
  const caller =
    principal === null || refusal !== null ? null : callerOf(db, principal);
  context.set(CALLER_CONTEXT_KEY, caller);
  context.set(REFUSAL_CONTEXT_KEY, refusal?.body.code ?? null);
  return caller;
}

export function getCaller(context: CallerReader): Caller {
  const caller = context.get(CALLER_CONTEXT_KEY);
  if (caller === undefined)
    throw new Error("the caller was read before it was resolved");
  if (caller === null)
    throw new ApiError(401, "unauthenticated", "Sign in to this bb first");
  return caller;
}

/** The error code for someone who is known here but can't come in. */
export function getRefusal(context: Pick<Context, "get">): string | null {
  return context.get(REFUSAL_CONTEXT_KEY) ?? null;
}

export function getCallerIfAny(context: CallerReader): Caller | null {
  return context.get(CALLER_CONTEXT_KEY) ?? null;
}

/**
 * Whose own things this caller is about, such as their pins and saved prompts.
 * An agent stands for the person who made its thread, unless it also works for
 * others who can't see everything of that person anyway.
 */
export function personFor(db: DbConnection, caller: Caller): string | null {
  const { principal, limited } = caller;
  if (principal.kind !== "agent" || !limited) return caller.reach.userId;
  const thread = getThreadPlace(db, principal.threadId);
  if (thread === null) return null;
  const others = listThreadSenders(db, thread).filter(
    (id) => id !== principal.userId && !personReach(db, id).everything,
  );
  return others.length === 0 ? principal.userId : null;
}

/** The dependencies with only what the caller of this request can see. */
export function viewDeps<Deps extends { db: DbConnection }>(
  context: CallerReader,
  deps: Deps,
): Deps {
  return viewOf(deps, getCaller(context));
}

/** The person whose pins, tabs and preferences this request is about. */
export function memberOf(
  context: CallerReader,
  db: DbConnection,
): string | null {
  const { userId } = getCaller(context).reach;
  return userId === getOwnerUserId(db) ? null : userId;
}

const NOUNS: Record<Need["on"], string> = {
  thread: "Thread",
  project: "Project",
  "project-of-thread": "Project",
  environment: "Environment",
  host: "Host",
  terminal: "Terminal",
  server: "This",
};

const AGENT_HINT =
  "An agent reaches only what everyone who can write to its thread can reach.";

export function hiddenError(caller: Caller, on: Need["on"]): ApiError {
  const noun = NOUNS[on];
  return new ApiError(
    404,
    `${noun.toLowerCase()}_not_found`,
    caller.principal.kind === "agent"
      ? `${noun} not found. ${AGENT_HINT}`
      : `${noun} not found`,
  );
}

export function forbiddenError(caller: Caller, needs: string): ApiError {
  return new ApiError(
    403,
    "access_denied",
    caller.principal.kind === "agent"
      ? `This needs ${needs}. ${AGENT_HINT}`
      : `This needs ${needs}`,
  );
}

const ROLE_NEEDED: Record<AccessRole, string> = {
  viewer: "the Viewer role",
  editor: "the Editor role",
  admin: "the Admin role",
};

export function roleOn(
  db: DbConnection,
  reach: Reach,
  on: Exclude<Need["on"], "terminal">,
  id: string,
): AccessRole | null {
  switch (on) {
    case "server":
      return reach.server();
    case "project":
      return roleOnTarget(db, reach, { level: "project", id });
    case "project-of-thread":
      // Whoever works here starts threads outside projects, and a shared
      // thread shows which project it is in.
      if (isPersonalProject(db, id)) return reach.works() ? "editor" : "viewer";
      return (
        roleOnTarget(db, reach, { level: "project", id }) ??
        (projectsOfSharedThreads(db, reach.userId).has(id) ? "viewer" : null)
      );
    case "thread":
      return roleOnThread(db, reach, id);
    case "environment":
      return roleOnEnvironment(db, reach, id);
    case "host":
      return roleOnHost(db, reach, id);
  }
}

export function requireRole(
  db: DbConnection,
  caller: Caller,
  role: AccessRole,
  on: Exclude<Need["on"], "terminal">,
  id: string,
): void {
  if (!caller.limited) return;
  const has = roleOn(db, caller.reach, on, id);
  if (has === null && on !== "server") throw hiddenError(caller, on);
  if (!roleAllows(has, role))
    throw forbiddenError(
      caller,
      on === "server" ? `${ROLE_NEEDED[role]} on this bb` : ROLE_NEEDED[role],
    );
}

/** Whoever works in a project says where it is on their own machine. */
export function requireSourceRole(
  db: DbConnection,
  caller: Caller,
  source: { projectId: string; hostId: string | null },
): void {
  const { hostId, projectId } = source;
  const isOwnMachine =
    hostId !== null && roleOn(db, caller.reach, "host", hostId) === "admin";
  requireRole(
    db,
    caller,
    isOwnMachine ? "editor" : "admin",
    "project",
    projectId,
  );
}

/** Someone's words wait in the queue: only they or an Admin change them. */
export function requireQueuedMessageAuthor(
  db: DbConnection,
  caller: Caller,
  args: { threadId: string; queuedMessageId: string },
): void {
  if (!caller.limited) return;
  const queue = requireQueue(db);
  const message = queue.get(args.queuedMessageId);
  if (message === null || message.threadId !== args.threadId) return;
  const senderUserId = queue.writerOf(message.id);
  if (
    senderUserId === null ||
    (caller.principal.kind !== "agent" &&
      senderUserId === caller.principal.userId) ||
    roleOn(db, caller.reach, "thread", args.threadId) === "admin"
  )
    return;
  throw forbiddenError(caller, "whoever wrote the message, or an Admin");
}

/** What the live updates of this caller's window may be about. */
export function viewerFor(
  db: DbConnection,
  caller: Caller,
  opensPlugin: (pluginId: string) => boolean,
): ClientViewer {
  // Something that is gone has no place to check, and its ID says nothing. The
  // window has to hear that it is gone.
  const isGone = {
    thread: (id: string) => getThreadPlace(db, id) === null,
    project: (id: string) => getProject(db, id) === null,
    environment: (id: string) => getEnvironment(db, id) === null,
    host: (id: string) => getHost(db, id) === null,
  };
  return {
    userId: caller.principal.userId,
    limited: caller.limited,
    has: (role, on, id) =>
      !caller.limited || roleAllows(roleOn(db, caller.reach, on, id), role),
    sees(entity, id) {
      if (!caller.limited) return true;
      if (entity === "plugin") return opensPlugin(id);
      const on = entity === "project" ? "project-of-thread" : entity;
      return roleOn(db, caller.reach, on, id) !== null || isGone[entity](id);
    },
  };
}

/** People, plugins, secrets and updates are for the owner alone. */
export function requireOwner(caller: Caller): void {
  if (caller.limited) throw forbiddenError(caller, "the owner of this bb");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fieldAt(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

/** Routes that take a file. Every other route reads its body as JSON. */
const TAKES_A_FILE = new Set([
  "POST /projects/:id/attachments",
  "POST /system/voice-transcription",
]);

async function readBody(context: Context): Promise<unknown> {
  try {
    return await context.req.json();
  } catch {
    // The route answers a body it can't read.
    return undefined;
  }
}

export interface AccessCheckDeps {
  db: DbConnection;
  config: { dataDir: string };
  terminalSessions: {
    getTerminal(args: { terminalId: string }): Promise<TerminalPlace>;
  };
}

export interface TerminalPlace {
  threadId: string | null;
  environmentId: string | null;
  hostId: string;
}

/** The terminal's own place decides: its thread, else environment, else machine. */
export function requireTerminalRole(
  db: DbConnection,
  caller: Caller,
  terminal: TerminalPlace,
): void {
  if (!caller.limited) return;
  const has =
    terminal.threadId !== null
      ? roleOn(db, caller.reach, "thread", terminal.threadId)
      : terminal.environmentId !== null
        ? roleOn(db, caller.reach, "environment", terminal.environmentId)
        : roleOn(db, caller.reach, "host", terminal.hostId) === "admin"
          ? "admin"
          : null;
  if (has === null) throw hiddenError(caller, "terminal");
  if (!roleAllows(has, "editor"))
    throw forbiddenError(caller, ROLE_NEEDED.editor);
}

const READS_FILES = new Set([
  "/files/read",
  "/files/list",
  "/files/paths",
  "/files/previews",
]);

/**
 * Whether a request for files stays inside a folder that the caller works in:
 * an environment, a project's checkout or a thread's storage. The machine checks
 * that no path or link leads out of that folder.
 */
function staysInOwnFolder(
  deps: AccessCheckDeps,
  caller: Caller,
  pattern: string,
  body: unknown,
): boolean {
  if (!isRecord(body)) return false;
  const isList = pattern === "/files/list" || pattern === "/files/paths";
  const folder = isList ? body.path : body.rootPath;
  const hostId =
    body.hostId ??
    readPrimaryHostIdFromDataDir({ dataDir: deps.config.dataDir });
  if (typeof folder !== "string" || typeof hostId !== "string") return false;
  const path = normalizeHostPath(folder);
  if (path === null) return false;
  const works = (on: "environment" | "project" | "thread", id: string) =>
    roleAllows(
      roleOn(deps.db, caller.reach, on, id),
      on === "thread" && READS_FILES.has(pattern) ? "viewer" : "editor",
    );
  const places = placesAtFolder(deps.db, hostId, path);
  if (
    places.environments.some((id) => works("environment", id)) ||
    places.projects.some((id) => works("project", id))
  )
    return true;
  const threadId = getHostPathBasename(path);
  const session = getLatestSessionForHost(deps.db, { hostId });
  if (threadId === null || session === null) return false;
  return (
    areHostPathsEqual(
      path,
      joinHostPathSegments(session.dataDir, "thread-storage", threadId),
    ) && works("thread", threadId)
  );
}

/** Every request to the public API passes here before its route runs. */
export async function checkRouteAccess(
  context: Context,
  deps: AccessCheckDeps,
): Promise<void> {
  const caller = context.get(CALLER_CONTEXT_KEY);
  // Without a caller the sign-in check has already decided.
  if (caller == null || !caller.limited) return;
  const path = context.req.path.replace(/^\/api\/v1/u, "");
  const method = context.req.method === "HEAD" ? "GET" : context.req.method;
  if (/^\/plugins\/[^/]+\/http(?:\/|$)/u.test(path)) return;
  const route = matchedRoutes(context).find(
    (candidate) => candidate.method === method,
  );
  const pattern = route?.path.replace(/^\/api\/v1/u, "");
  // No such route: the answer is a plain 404.
  if (pattern === undefined) return;
  const need = needOfRoute(method, pattern);
  if (need === "owner") return requireOwner(caller);

  const query = context.req.query();
  const body =
    method === "GET" || TAKES_A_FILE.has(`${method} ${pattern}`)
      ? undefined
      : await readBody(context);
  if (
    pattern.startsWith("/files/") &&
    staysInOwnFolder(deps, caller, pattern, body)
  )
    return;
  for (const [field, on] of Object.entries(namedFields)) {
    for (const id of [query[field], isRecord(body) ? body[field] : null])
      if (typeof id === "string" && id !== "")
        requireRole(deps.db, caller, "viewer", on, id);
  }
  if (typeof need === "string") return;
  const params = paramsOf(pattern, path);
  for (const one of need) {
    if (
      one.unlessOnly !== undefined &&
      (!isRecord(body) ||
        Object.keys(body).every((key) => key === one.unlessOnly))
    )
      continue;
    if (one.from === undefined) {
      requireRole(deps.db, caller, one.role, "server", "");
      continue;
    }
    const id =
      "param" in one.from
        ? params[one.from.param]
        : "query" in one.from
          ? query[one.from.query]
          : fieldAt(body, one.from.body);
    if (typeof id !== "string" || id === "") {
      if (one.whenMissing === undefined) continue;
      requireRole(
        deps.db,
        caller,
        one.role,
        one.on as "host",
        readPrimaryHostIdFromDataDir({ dataDir: deps.config.dataDir }) ?? "",
      );
      continue;
    }
    if (one.on === "terminal")
      requireTerminalRole(
        deps.db,
        caller,
        await deps.terminalSessions
          .getTerminal({ terminalId: id })
          .catch(() => {
            throw hiddenError(caller, "terminal");
          }),
      );
    else requireRole(deps.db, caller, one.role, one.on, id);
  }
}

/**
 * A middleware doesn't get the parameters of the route that comes after it, so
 * they are read from its pattern.
 */
function paramsOf(pattern: string, path: string): Record<string, string> {
  const values = path.split("/");
  const params: Record<string, string> = {};
  pattern.split("/").forEach((part, index) => {
    if (!part.startsWith(":")) return;
    const name = /^:([^{?]+)/u.exec(part)![1]!;
    const value = values[index];
    if (value === undefined) return;
    try {
      params[name] = decodeURIComponent(value);
    } catch {
      params[name] = value;
    }
  });
  return params;
}
