import {
  roleAllows,
  strongerRole,
  weakerRole,
  type AccessLevel,
  type AccessRole,
} from "@bb/domain";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import {
  prepareCachedQuery,
  rootConnectionOf,
  type DbConnection,
  type DbQueryConnection,
} from "../connection.js";
import {
  accessGrants,
  environments,
  hosts,
  projectSources,
  threadEnvironmentLinks,
  threadMachineLists,
  threads,
  users,
} from "../schema.js";
import { hostPathEquals } from "./host-path-sql.js";
import { getOwnerUserId } from "./users.js";

/** What the rules need to know about a thread. */
export interface ThreadPlace {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  isPrivate: boolean;
  createdByUserId: string;
}

/**
 * Who is asking, as the rules see them. Every check, list and live update goes
 * through one of these, so there is one answer to "may they see this".
 */
export interface Reach {
  /** The person whose read state, pins and tabs apply. */
  readonly userId: string;
  /** True when nothing on this bb is out of reach. */
  readonly everything: boolean;
  /**
   * True for an Editor of the server or of some project. Shared machines and
   * threads outside projects are for them, not for someone with one link.
   */
  works(): boolean;
  server(): AccessRole | null;
  project(projectId: string): AccessRole | null;
  thread(thread: ThreadPlace): AccessRole | null;
  environment(environment: {
    id: string;
    projectId: string;
  }): AccessRole | null;
  /** The same as having a role on it, without looking at every thread there. */
  seesEnvironment(environment: { id: string; projectId: string }): boolean;
  /** Editor means: may start work on it. */
  host(host: HostPlace): AccessRole | null;
}

export interface HostPlace {
  id: string;
  ownerUserId: string | null;
  isShared: boolean;
}

interface UserGrants {
  server: AccessRole | null;
  projects: ReadonlyMap<string, AccessRole>;
  threads: ReadonlyMap<string, AccessRole>;
}

interface ProjectPlace {
  isPrivate: boolean;
  personal: boolean;
}

interface GrantCache {
  projects: Map<string, ProjectPlace>;
  byUser: Map<string, UserGrants>;
  present: Map<string, boolean>;
  others: boolean | undefined;
  threadHosts: ReadonlyMap<string, readonly string[]> | undefined;
}

const caches = new WeakMap<object, GrantCache>();

function cacheOf(db: DbQueryConnection): GrantCache {
  const root = rootConnectionOf(db) ?? db;
  let cache = caches.get(root);
  if (cache === undefined) {
    cache = {
      projects: new Map(),
      byUser: new Map(),
      present: new Map(),
      others: undefined,
      threadHosts: undefined,
    };
    caches.set(root, cache);
  }
  return cache;
}

/** Call after every change of a grant, a person, a private project or the machines of a thread. */
export function forgetCachedAccess(db: DbQueryConnection): void {
  caches.delete(rootConnectionOf(db) ?? db);
}

function grantsOf(db: DbQueryConnection, userId: string): UserGrants {
  const cache = cacheOf(db);
  const known = cache.byUser.get(userId);
  if (known !== undefined) return known;
  let server: AccessRole | null = null;
  const byLevel = {
    project: new Map<string, AccessRole>(),
    thread: new Map<string, AccessRole>(),
  };
  for (const grant of db
    .select()
    .from(accessGrants)
    .where(eq(accessGrants.userId, userId))
    .all()) {
    if (grant.level === "server") server = grant.role;
    else byLevel[grant.level].set(grant.targetId, grant.role);
  }
  const grants = { server, projects: byLevel.project, threads: byLevel.thread };
  cache.byUser.set(userId, grants);
  return grants;
}

/** False on a bb with one person, where every rule can be skipped. */
export function hasOtherPeople(db: DbQueryConnection): boolean {
  const cache = cacheOf(db);
  return (cache.others ??=
    db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.isOwner, false), isNull(users.removedAt)))
      .limit(1)
      .get() !== undefined);
}

const prepareThreadPlace = (db: DbQueryConnection) =>
  (db as DbConnection).$client.prepare<[string]>(
    `SELECT id, project_id AS projectId, parent_thread_id AS parentThreadId,
      is_private AS isPrivate, created_by_user_id AS createdByUserId
    FROM main.threads WHERE id = ?`,
  );

export function getThreadPlace(
  db: DbQueryConnection,
  threadId: string,
): ThreadPlace | null {
  const row = prepareCachedQuery(rootOf(db), prepareThreadPlace).get(threadId);
  if (row === undefined) return null;
  const place = row as Omit<ThreadPlace, "isPrivate"> & { isPrivate: number };
  return { ...place, isPrivate: place.isPrivate !== 0 };
}

function rootOf(db: DbQueryConnection): DbConnection {
  const root = rootConnectionOf(db);
  if (root !== undefined) return root;
  if ("$client" in db) return db as DbConnection;
  throw new Error("Expected a bb database connection");
}

const prepareProjectPlace = (db: DbQueryConnection) =>
  (db as DbConnection).$client.prepare<[string]>(
    "SELECT kind, is_private AS isPrivate FROM main.projects WHERE id = ?",
  );

function getProjectPlace(
  db: DbQueryConnection,
  projectId: string,
): ProjectPlace | null {
  const { projects: known } = cacheOf(db);
  const place = known.get(projectId);
  if (place !== undefined) return place;
  const row = prepareCachedQuery(rootOf(db), prepareProjectPlace).get(projectId);
  if (row === undefined) return null;
  const { isPrivate, kind } = row as { isPrivate: number; kind: string };
  const found = { isPrivate: isPrivate !== 0, personal: kind === "personal" };
  known.set(projectId, found);
  return found;
}

const MAX_PARENTS = 64;

function projectRole(
  db: DbQueryConnection,
  grants: UserGrants,
  projectId: string,
): AccessRole | null {
  if (grants.server === "admin") return "admin";
  const place = getProjectPlace(db, projectId);
  // Threads outside projects belong to whoever made them.
  if (place === null || place.personal) return null;
  const own = grants.projects.get(projectId);
  if (own !== undefined) return own;
  return place.isPrivate ? null : grants.server;
}

function threadRole(
  db: DbQueryConnection,
  userId: string,
  grants: UserGrants,
  start: ThreadPlace,
): AccessRole | null {
  if (grants.server === "admin") return "admin";
  // Above something private only Admin counts.
  let belowPrivate = false;
  const answer = (role: AccessRole | null) =>
    belowPrivate && role !== "admin" ? null : role;
  let thread: ThreadPlace | null = start;
  for (let depth = 0; thread !== null && depth < MAX_PARENTS; depth += 1) {
    const own = grants.threads.get(thread.id);
    if (own !== undefined) return answer(own);
    if (thread.createdByUserId === userId) {
      const place = getProjectPlace(db, thread.projectId);
      if (
        place?.personal === true ||
        projectRole(db, grants, thread.projectId) !== null
      )
        return "admin";
    }
    belowPrivate ||= thread.isPrivate;
    if (thread.parentThreadId === null) break;
    const parent = getThreadPlace(db, thread.parentThreadId);
    if (parent === null) break;
    thread = parent;
  }
  return answer(projectRole(db, grants, (thread ?? start).projectId));
}

/**
 * Folders and branches follow the threads that use them, so the worktree of a
 * private thread stays private. One that no thread uses belongs to its project.
 */
function environmentRole(
  db: DbQueryConnection,
  reach: Pick<Reach, "project" | "thread">,
  environment: { id: string; projectId: string },
): AccessRole | null {
  const users = threadsIn(db, environment.id);
  if (users.length === 0) return reach.project(environment.projectId);
  return users.reduce<AccessRole | null>(
    (role, thread) =>
      role === "admin" ? role : strongerRole(role, reach.thread(thread)),
    null,
  );
}

function threadsIn(db: DbQueryConnection, environmentId: string) {
  const root = rootOf(db);
  const linked = root
    .select({ id: threadEnvironmentLinks.threadId })
    .from(threadEnvironmentLinks)
    .where(eq(threadEnvironmentLinks.environmentId, environmentId));
  return root
    .select({
      id: threads.id,
      projectId: threads.projectId,
      parentThreadId: threads.parentThreadId,
      isPrivate: threads.isPrivate,
      createdByUserId: threads.createdByUserId,
    })
    .from(threads)
    .where(
      and(
        isNull(threads.deletedAt),
        or(
          eq(threads.environmentId, environmentId),
          inArray(threads.id, linked),
        ),
      ),
    )
    .all();
}

const prepareOpenThread = (db: DbQueryConnection) =>
  (db as DbConnection).$client.prepare<[string, string]>(
    `SELECT 1 FROM main.threads WHERE environment_id = ? AND project_id = ?
      AND is_private = 0 AND parent_thread_id IS NULL AND deleted_at IS NULL
    LIMIT 1`,
  );

/** Lists ask this for many rows, and one folder can have thousands of threads. */
function seesEnvironment(
  db: DbQueryConnection,
  reach: Pick<Reach, "project" | "thread">,
  environment: { id: string; projectId: string },
): boolean {
  const role = reach.project(environment.projectId);
  if (role === "admin") return true;
  // An ordinary thread there is visible to everyone in its project.
  if (
    role !== null &&
    prepareCachedQuery(rootOf(db), prepareOpenThread).get(
      environment.id,
      environment.projectId,
    ) !== undefined
  )
    return true;
  const users = threadsIn(db, environment.id);
  return users.length === 0
    ? role !== null
    : users.some((thread) => reach.thread(thread) !== null);
}

function hostRole(
  db: DbQueryConnection,
  reach: Pick<Reach, "seesEnvironment" | "server" | "works">,
  userId: string,
  host: HostPlace,
): AccessRole | null {
  if (reach.server() === "admin" || host.ownerUserId === userId) return "admin";
  if (host.isShared && reach.works()) return "editor";
  // The machine of a thread they can see: they see its name, no more.
  const visible = rootOf(db)
    .select({ id: environments.id, projectId: environments.projectId })
    .from(environments)
    .where(eq(environments.hostId, host.id))
    .all()
    .some((environment) => reach.seesEnvironment(environment));
  return visible ? "viewer" : null;
}

const NOTHING: UserGrants = {
  server: null,
  projects: new Map(),
  threads: new Map(),
};

/** False for someone who was removed from this bb. */
export function isPresent(db: DbQueryConnection, userId: string): boolean {
  const { present } = cacheOf(db);
  const known = present.get(userId);
  if (known !== undefined) return known;
  const user = rootOf(db)
    .select({ removedAt: users.removedAt })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  const is = user !== undefined && user.removedAt === null;
  present.set(userId, is);
  return is;
}

/** What a person can reach. Read live: a role taken away counts at once. */
export function personReach(db: DbQueryConnection, userId: string): Reach {
  const isOwner = getOwnerUserId(db) === userId;
  const grants = (): UserGrants =>
    isOwner
      ? { ...NOTHING, server: "admin" }
      : isPresent(db, userId)
        ? grantsOf(db, userId)
        : NOTHING;
  const reach: Reach = {
    userId,
    get everything() {
      return isOwner || grants().server === "admin";
    },
    works: () => {
      const { projects, server } = grants();
      return [server, ...projects.values()].some((role) =>
        roleAllows(role, "editor"),
      );
    },
    server: () => grants().server,
    project: (projectId) => projectRole(db, grants(), projectId),
    thread: (thread) => threadRole(db, userId, grants(), thread),
    environment: (environment) => environmentRole(db, reach, environment),
    seesEnvironment: (environment) => seesEnvironment(db, reach, environment),
    host: (host) => hostRole(db, reach, userId, host),
  };
  return reach;
}

/**
 * The machines chosen for a thread, or for the nearest thread above it that has
 * a choice. Null when nobody chose any. They are for the agents there: people
 * can't use them anywhere else.
 */
export function listThreadHostIds(
  db: DbQueryConnection,
  start: ThreadPlace,
): readonly string[] | null {
  const cache = cacheOf(db);
  const lists = (cache.threadHosts ??= new Map(
    db
      .select()
      .from(threadMachineLists)
      .all()
      .map(({ hostIds, threadId }) => [threadId, hostIds]),
  ));
  if (lists.size === 0) return null;
  let thread: ThreadPlace | null = start;
  for (let depth = 0; thread !== null && depth < MAX_PARENTS; depth += 1) {
    const hostIds = lists.get(thread.id);
    if (hostIds !== undefined) return hostIds;
    thread =
      thread.parentThreadId === null
        ? null
        : getThreadPlace(db, thread.parentThreadId);
  }
  return null;
}

/** Everyone who can write to a thread, and so everyone its agent works for. */
export function listThreadSenders(
  db: DbQueryConnection,
  thread: ThreadPlace,
): string[] {
  return rootOf(db)
    .select({ id: users.id })
    .from(users)
    .where(isNull(users.removedAt))
    .all()
    .map(({ id }) => id)
    .filter((id) => roleAllows(personReach(db, id).thread(thread), "editor"));
}

/**
 * What the agent of a thread can reach: only what everyone who can write to that
 * thread can reach. Otherwise anyone could ask it for what they can't see. The
 * machines chosen for the thread count as reached by all of them.
 */
export function agentReach(db: DbQueryConnection, threadId: string): Reach {
  const self = getThreadPlace(db, threadId);
  const ownerId = getOwnerUserId(db);
  const people =
    self === null || !hasOtherPeople(db)
      ? [personReach(db, ownerId)]
      : withThreadHosts(
          listThreadSenders(db, self).map((id) => personReach(db, id)),
          listThreadHostIds(db, self) ?? [],
        );
  const common = (ask: (reach: Reach) => AccessRole | null) =>
    people.reduce<AccessRole | null>(
      (role, reach) => (role === null ? null : weakerRole(role, ask(reach))),
      "admin",
    );
  return {
    userId: self?.createdByUserId ?? ownerId,
    get everything() {
      return people.every((reach) => reach.everything);
    },
    works: () => people.every((reach) => reach.works()),
    server: () => common((reach) => reach.server()),
    project: (projectId) => common((reach) => reach.project(projectId)),
    thread: (thread) => common((reach) => reach.thread(thread)),
    environment: (environment) =>
      common((reach) => reach.environment(environment)),
    seesEnvironment: (environment) =>
      people.every((reach) => reach.seesEnvironment(environment)),
    host: (host) => common((reach) => reach.host(host)),
  };
}

function withThreadHosts(
  people: readonly Reach[],
  hostIds: readonly string[],
): readonly Reach[] {
  if (hostIds.length === 0) return people;
  return people.map((reach) =>
    reach.everything
      ? reach
      : {
          ...reach,
          works: () => true,
          host: (host) => {
            const role = reach.host(host);
            return host.isShared && hostIds.includes(host.id)
              ? strongerRole(role, "editor")
              : role;
          },
        },
  );
}

export function roleOnThread(
  db: DbQueryConnection,
  reach: Reach,
  threadId: string,
): AccessRole | null {
  const thread = getThreadPlace(db, threadId);
  return thread === null ? null : reach.thread(thread);
}

export function roleOnEnvironment(
  db: DbQueryConnection,
  reach: Reach,
  environmentId: string,
): AccessRole | null {
  const environment = rootOf(db)
    .select({ id: environments.id, projectId: environments.projectId })
    .from(environments)
    .where(eq(environments.id, environmentId))
    .get();
  return environment === undefined ? null : reach.environment(environment);
}

/** What bb keeps in a folder of a machine: environments, and project sources. */
export function placesAtFolder(
  db: DbQueryConnection,
  hostId: string,
  path: string,
): { environments: string[]; projects: string[] } {
  const root = rootOf(db);
  return {
    environments: root
      .select({ id: environments.id })
      .from(environments)
      .where(
        and(
          eq(environments.hostId, hostId),
          hostPathEquals(environments.path, path),
        ),
      )
      .all()
      .map(({ id }) => id),
    projects: root
      .select({ id: projectSources.projectId })
      .from(projectSources)
      .where(
        and(
          eq(projectSources.hostId, hostId),
          hostPathEquals(projectSources.path, path),
        ),
      )
      .all()
      .map(({ id }) => id),
  };
}

export function roleOnHost(
  db: DbQueryConnection,
  reach: Reach,
  hostId: string,
): AccessRole | null {
  const host = rootOf(db)
    .select({
      id: hosts.id,
      ownerUserId: hosts.ownerUserId,
      isShared: hosts.isShared,
    })
    .from(hosts)
    .where(eq(hosts.id, hostId))
    .get();
  return host === undefined ? null : reach.host(host);
}

export interface AccessTarget {
  level: AccessLevel;
  /** "" for the whole server. */
  id: string;
}

export function roleOnTarget(
  db: DbQueryConnection,
  reach: Reach,
  target: AccessTarget,
): AccessRole | null {
  switch (target.level) {
    case "server":
      return reach.server();
    case "project":
      return getProjectPlace(db, target.id) === null
        ? null
        : reach.project(target.id);
    case "thread":
      return roleOnThread(db, reach, target.id);
  }
}

/** Projects a person knows of only because one thread in them was shared. */
export function projectsOfSharedThreads(
  db: DbQueryConnection,
  userId: string,
): ReadonlySet<string> {
  const shared = [...grantsOf(db, userId).threads.keys()];
  if (shared.length === 0) return new Set();
  return new Set(
    rootOf(db)
      .select({ id: threads.projectId })
      .from(threads)
      .where(inArray(threads.id, shared))
      .all()
      .map(({ id }) => id),
  );
}

export function isPersonalProject(
  db: DbQueryConnection,
  projectId: string,
): boolean {
  return getProjectPlace(db, projectId)?.personal === true;
}
