import { createHash, randomBytes } from "node:crypto";
import {
  countThreadsAt,
  createInvite,
  createPerson,
  deleteGrant,
  findUsableInvite,
  getEnvironment,
  getHost,
  getInvite,
  getOwnerUserId,
  getPerson,
  getProject,
  getThread,
  getThreadPlace,
  hasOtherPeople,
  isPersonalProject,
  linkIdentity,
  listAccessLog,
  listGrants,
  listThreadHostsOf,
  listHosts,
  listIdentities,
  listInvites,
  listPeople,
  listPublicHosts,
  personReach,
  recordAccessChange,
  removePerson,
  renamePerson,
  revokeInvite,
  roleOnTarget,
  setGrant,
  setHostSharing,
  setPrivate,
  useInvite,
  type AccessGrantRow,
  type AccessInviteRow,
  type AccessTarget,
  type ThreadPlace,
  type DbConnection,
  type DbQueryConnection,
  type PersonRow,
} from "@bb/db";
import {
  roleAllows,
  strongerRole,
  type AccessRole,
  type PluginAudience,
} from "@bb/domain";
import {
  INVITE_ALREADY_OWNER_ERROR_CODE,
  INVITE_INVALID_ERROR_CODE,
  PERSON_NAME_MAX_LENGTH,
  type AccessLogResponse,
  type CreateInviteRequest,
  type CreateInviteResponse,
  type CurrentPersonResponse,
  type Invite,
  type InvitePreview,
  type Person,
  type PlaceAccessResponse,
  type PlaceSummary,
  type PresenceResponse,
  type ShareMachineRequest,
  type SharedThingsResponse,
  type SetPersonRoleRequest,
  type SharedPlace,
} from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { NotificationHub } from "../../ws/hub.js";
import {
  forbiddenError,
  personFor,
  requireRole,
  roleOn,
  type Caller,
} from "./access-check.js";
import type { BbAccount } from "../../request-access.js";
import type { AccessService } from "./access-service.js";
import { requireSharing, sharingState } from "./require-sign-in.js";

const DAY_MS = 24 * 60 * 60_000;
const DEFAULT_INVITE_DAYS = 7;
const LOG_PAGE = 50;
const PRESENCE_DELAY_MS = 400;

interface PeopleServiceDeps {
  db: DbConnection;
  hub: NotificationHub;
  access: AccessService;
}

export type PeopleService = ReturnType<typeof createPeopleService>;

const hashOf = (token: string) =>
  createHash("sha256").update(token, "utf8").digest("hex");

const personOf = (row: PersonRow): Person => ({
  id: row.id,
  name: row.displayName,
  isOwner: row.isOwner,
  removedAt: row.removedAt,
});

const targetOf = ({ projectId, threadId }: SharedPlace): AccessTarget =>
  threadId !== undefined
    ? { level: "thread", id: threadId }
    : projectId !== undefined
      ? { level: "project", id: projectId }
      : { level: "server", id: "" };

const invalidInvite = () =>
  new ApiError(
    404,
    INVITE_INVALID_ERROR_CODE,
    "This invite is wrong, used up or expired. Ask for a new one.",
  );

/** Null when the place is gone. */
function describe(
  db: DbQueryConnection,
  { id, level }: AccessTarget,
): PlaceSummary | null {
  if (level === "server") return { level, id: "", title: "This bb" };
  if (level === "project") {
    const project = getProject(db as DbConnection, id);
    return project === null ? null : { level, id, title: project.name };
  }
  const thread = getThread(db, id);
  if (thread === null || thread.deletedAt !== null) return null;
  return {
    level,
    id,
    title: thread.title ?? thread.titleFallback ?? "Untitled thread",
  };
}

export function createPeopleService(deps: PeopleServiceDeps) {
  const { access, db, hub } = deps;

  const requireAdmin = (caller: Caller, target: AccessTarget) =>
    requireRole(db, caller, "admin", target.level, target.id);

  /** The person who made a change, for the log. */
  const actorOf = (caller: Caller) => caller.principal.userId;

  const mayInvite = (caller: Caller) =>
    !caller.limited || caller.reach.server() === "admin";

  function placeOf(target: AccessTarget): PlaceSummary {
    const place = describe(db, target);
    if (place !== null) return place;
    const noun = target.level === "thread" ? "Thread" : "Project";
    throw new ApiError(
      404,
      `${noun.toLowerCase()}_not_found`,
      `${noun} not found`,
    );
  }

  function presentPerson(personId: string): PersonRow {
    const person = getPerson(db, personId);
    if (person === null || person.removedAt !== null)
      throw new ApiError(404, "person_not_found", "Nobody here has that ID");
    return person;
  }

  const changed = () => hub.notifySystem(["people-changed"]);

  /** Whoever's rights changed connects again, and then sees what they may see now. */
  const rightsChanged = (userId: string) => {
    hub.closeWindows({ userId });
    changed();
  };

  function inviteOf(row: AccessInviteRow, place: PlaceSummary): Invite {
    return {
      id: row.id,
      place,
      role: row.role,
      hostIds: row.hostIds,
      note: row.note,
      maxUses: row.maxUses,
      uses: row.uses,
      createdBy: row.createdByUserId,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    };
  }

  function openInvites(target?: AccessTarget): Invite[] {
    const now = Date.now();
    return listInvites(db).flatMap((row) => {
      if (
        row.revokedAt !== null ||
        row.expiresAt <= now ||
        row.uses >= row.maxUses ||
        (target !== undefined &&
          (row.level !== target.level || row.targetId !== target.id))
      )
        return [];
      const place = describe(db, { level: row.level, id: row.targetId });
      return place === null ? [] : [inviteOf(row, place)];
    });
  }

  function reasonFor(
    person: PersonRow,
    grants: readonly AccessGrantRow[],
    target: AccessTarget,
  ): PlaceAccessResponse["people"][number]["from"] {
    if (person.isOwner) return "owner";
    const has = (level: AccessTarget["level"], id: string) =>
      grants.find(
        (grant) =>
          grant.userId === person.id &&
          grant.level === level &&
          grant.targetId === id,
      )?.role;
    if (target.level === "server") return "here";
    if (has("server", "") === "admin") return "bb";
    if (has(target.level, target.id) !== undefined) return "here";
    if (target.level === "project") return "bb";
    let thread = getThreadPlace(db, target.id);
    if (thread?.createdByUserId === person.id) return "maker";
    const projectId = thread?.projectId ?? "";
    for (let depth = 0; thread?.parentThreadId && depth < 64; depth += 1) {
      thread = getThreadPlace(db, thread.parentThreadId);
      if (thread === null) break;
      if (
        thread.createdByUserId === person.id ||
        has("thread", thread.id) !== undefined
      )
        return "parent";
    }
    return has("project", projectId) === undefined ? "bb" : "project";
  }

  /** The machines whose owner lets other people use them. */
  const sharedHosts = () =>
    listPublicHosts(db).filter(({ isShared }) => isShared);

  function machinesToGive(caller: Caller, target: AccessTarget) {
    if (target.level !== "thread") return [];
    return sharedHosts()
      .filter(
        ({ id }) =>
          !caller.limited || roleOn(db, caller.reach, "host", id) === "admin",
      )
      .map(({ id, name }) => ({ id, name }));
  }

  /** The machines that a person leaves to the agents of a thread. */
  function machinesOf(
    personId: string,
    thread: ThreadPlace,
  ): PlaceAccessResponse["people"][number]["machines"] {
    const reach = personReach(db, personId);
    const given = listThreadHostsOf(db, personId, thread);
    return sharedHosts().flatMap((host) => {
      const own = roleAllows(reach.host(host), "editor");
      return own || given.includes(host.id)
        ? [{ id: host.id, name: host.name, given: !own }]
        : [];
    });
  }

  /** Nobody gives away a machine that they can't share themselves. */
  function requireMachinesToGive(
    caller: Caller,
    target: AccessTarget,
    role: AccessRole | null,
    hostIds: readonly string[],
    had: readonly string[] = [],
  ): void {
    if (hostIds.length === 0) return;
    if (!roleAllows(role, "editor"))
      throw new ApiError(
        400,
        "machines_need_editor",
        "Machines come only with the Editor or Admin role: a Viewer can't write to agents",
      );
    const allowed = new Set(machinesToGive(caller, target).map(({ id }) => id));
    if (!hostIds.every((id) => allowed.has(id) || had.includes(id)))
      throw new ApiError(
        409,
        "machine_not_shareable",
        "You can only give machines that are yours to share, and that are shared under Settings → People",
      );
  }

  const namesOf = (hostIds: readonly string[]) =>
    listHosts(db)
      .filter(({ id }) => hostIds.includes(id))
      .map(({ name }) => name)
      .join(", ");

  function accessOf(caller: Caller, target: AccessTarget): PlaceAccessResponse {
    const place = placeOf(target);
    const role = caller.limited
      ? roleOn(db, caller.reach, target.level, target.id)
      : "admin";
    if (role === null) throw forbiddenError(caller, "a role on this bb");
    const grants = listGrants(db);
    const thread = target.level === "thread" ? getThread(db, target.id) : null;
    const threadPlace = role === "admin" ? thread : null;
    const personal =
      target.level === "project"
        ? isPersonalProject(db, target.id)
        : thread !== null && isPersonalProject(db, thread.projectId);
    const environment =
      thread?.environmentId == null
        ? null
        : getHostOfEnvironment(thread.environmentId);
    return {
      place,
      role,
      private:
        target.level === "server"
          ? false
          : target.level === "project"
            ? (getProject(db, target.id)?.isPrivate ?? false)
            : (thread?.isPrivate ?? false),
      mayBePrivate: target.level !== "server" && !personal,
      people: listPeople(db).flatMap((person) => {
        if (person.removedAt !== null) return [];
        const theirs = roleOnTarget(db, personReach(db, person.id), target);
        return theirs === null
          ? []
          : [
              {
                personId: person.id,
                role: theirs,
                from: reasonFor(person, grants, target),
                machines:
                  threadPlace !== null && roleAllows(theirs, "editor")
                    ? machinesOf(person.id, threadPlace)
                    : [],
              },
            ];
      }),
      invites: mayInvite(caller) ? openInvites(target) : [],
      threadCount: countThreadsAt(db, target),
      machines:
        target.level === "thread"
          ? environment === null
            ? []
            : [environment]
          : sharedHosts().map(({ id, name }) => ({ id, name })),
      machinesToGive: role === "admin" ? machinesToGive(caller, target) : [],
    };
  }

  function getHostOfEnvironment(environmentId: string) {
    const hostId = getEnvironment(db, environmentId)?.hostId;
    const host = hostId == null ? null : getHost(db, hostId);
    return host === null ? null : { id: host.id, name: host.name };
  }

  /** The invite and the place it is for, or a refusal. */
  function readInvite(token: string) {
    const invite = findUsableInvite(db, hashOf(token));
    if (invite === null || sharingState(db) !== "on") throw invalidInvite();
    const place = describe(db, { level: invite.level, id: invite.targetId });
    if (place === null) throw invalidInvite();
    return { invite, place };
  }

  /** Uses the invite up, for a new person or for one who is here already. */
  function accept(
    token: string,
    who: { name: string; account?: BbAccount } | { personId: string },
  ): PersonRow {
    readInvite(token);
    const person = db.transaction((tx) => {
      const invite = useInvite(tx, hashOf(token));
      if (invite === null) throw invalidInvite();
      const joining =
        "name" in who
          ? createPerson(tx, { displayName: who.name })
          : getPerson(tx, who.personId)!;
      if ("name" in who && who.account !== undefined)
        linkIdentity(tx, {
          provider: "bb",
          subject: who.account.id,
          userId: joining.id,
          label: who.account.name ?? who.name,
        });
      const target = { level: invite.level, id: invite.targetId };
      const before = listGrants(tx, { target, userId: joining.id })[0];
      const role = strongerRole(before?.role ?? null, invite.role)!;
      const hostIds = [
        ...new Set([...(before?.hostIds ?? []), ...invite.hostIds]),
      ];
      const title = describe(tx, target)?.title ?? null;
      setGrant(tx, {
        userId: joining.id,
        target,
        role,
        hostIds,
        inviteId: invite.id,
        grantedByUserId: invite.createdByUserId,
      });
      recordAccessChange(tx, {
        actorUserId: invite.createdByUserId,
        action: "person-joined",
        subjectUserId: joining.id,
        target,
        role,
        detail: title,
      });
      if (invite.hostIds.length > 0)
        recordAccessChange(tx, {
          actorUserId: invite.createdByUserId,
          action: "thread-machines",
          subjectUserId: joining.id,
          detail: `${title}: ${namesOf(hostIds)}`,
        });
      return joining;
    });
    rightsChanged(person.id);
    return person;
  }

  let presenceTimer: ReturnType<typeof setTimeout> | null = null;
  hub.onPresence(() => {
    if (presenceTimer !== null || !hasOtherPeople(db)) return;
    presenceTimer = setTimeout(() => {
      presenceTimer = null;
      hub.notifySystem(["presence-changed"]);
    }, PRESENCE_DELAY_MS);
    presenceTimer.unref();
  });

  return {
    stop(): void {
      hub.onPresence(null);
      if (presenceTimer !== null) clearTimeout(presenceTimer);
    },

    list: (): Person[] => listPeople(db).map(personOf),

    me(caller: Caller): CurrentPersonResponse {
      const personId = personFor(db, caller);
      const row = personId === null ? null : getPerson(db, personId);
      const sharing = sharingState(db);
      return {
        person: row === null ? null : personOf(row),
        role: caller.limited ? caller.reach.server() : "admin",
        several: hasOtherPeople(db),
        sharing,
        mayInvite: sharing !== "off" && mayInvite(caller),
      };
    },

    rename(caller: Caller, personId: string, name: string): Person {
      if (caller.limited && caller.reach.userId !== personId)
        throw forbiddenError(caller, "the owner of this bb");
      presentPerson(personId);
      const renamed = personOf(
        renamePerson(db, { userId: personId, displayName: name })!,
      );
      changed();
      return renamed;
    },

    /** Someone can also leave by themselves. */
    remove(caller: Caller, personId: string): void {
      if (caller.limited && caller.reach.userId !== personId)
        throw forbiddenError(caller, "the owner of this bb");
      const person = presentPerson(personId);
      if (person.isOwner)
        throw new ApiError(
          409,
          "owner_not_removable",
          "The owner of this bb can't be removed",
        );
      for (const credential of access.listCredentials())
        if (credential.userId === personId)
          access.revokeCredential(credential.id);
      removePerson(db, personId);
      // Their machine stays connected, but nobody starts new work on it.
      for (const host of listHosts(db))
        if (host.ownerUserId === personId)
          setHostSharing(db, { hostId: host.id, isShared: false });
      recordAccessChange(db, {
        actorUserId: actorOf(caller),
        action: "person-removed",
        subjectUserId: personId,
      });
      rightsChanged(personId);
    },

    access(caller: Caller, place: SharedPlace): PlaceAccessResponse {
      return accessOf(caller, targetOf(place));
    },

    setRole(caller: Caller, change: SetPersonRoleRequest): PlaceAccessResponse {
      const target = targetOf(change);
      const place = placeOf(target);
      requireAdmin(caller, target);
      const person = presentPerson(change.personId);
      if (person.isOwner)
        throw new ApiError(
          409,
          "owner_role_fixed",
          "The owner of this bb can always do everything",
        );
      if (change.role !== null) {
        requireSharing(db);
        if (target.level === "project" && isPersonalProject(db, target.id))
          throw new ApiError(
            409,
            "personal_project_not_shareable",
            "Threads outside a project belong to whoever made them. Share a single thread instead.",
          );
      }
      const grant = listGrants(db, { target, userId: person.id })[0];
      const before = grant?.role;
      const thread =
        target.level === "thread" ? getThreadPlace(db, target.id) : null;
      // A new role here takes over from the thread above, with its machines.
      const had =
        thread === null ? [] : listThreadHostsOf(db, person.id, thread);
      const hostIds = [
        ...new Set(
          change.hostIds ?? (roleAllows(change.role, "editor") ? had : []),
        ),
      ];
      requireMachinesToGive(
        caller,
        target,
        change.role,
        change.hostIds ?? [],
        had,
      );
      const sameMachines =
        hostIds.length === had.length &&
        hostIds.every((id) => had.includes(id));
      if (
        before === (change.role ?? undefined) &&
        (change.role === null || sameMachines)
      )
        return accessOf(caller, target);
      db.transaction((tx) => {
        if (change.role === null)
          deleteGrant(tx, { target, userId: person.id });
        else
          setGrant(tx, {
            userId: person.id,
            target,
            role: change.role,
            hostIds,
            inviteId: null,
            grantedByUserId: actorOf(caller),
          });
        if (before !== (change.role ?? undefined))
          recordAccessChange(tx, {
            actorUserId: actorOf(caller),
            action: change.role === null ? "role-removed" : "role-given",
            subjectUserId: person.id,
            target,
            role: change.role ?? before ?? null,
            detail: place.title,
          });
        if (change.role !== null && !sameMachines)
          recordAccessChange(tx, {
            actorUserId: actorOf(caller),
            action: "thread-machines",
            subjectUserId: person.id,
            detail: `${place.title}: ${namesOf(hostIds) || "none"}`,
          });
      });
      rightsChanged(person.id);
      // Whoever takes away their own role can't read the rest any more.
      return person.id === caller.reach.userId
        ? {
            ...accessOf({ ...caller, limited: false }, target),
            invites: [],
            role: roleOn(db, caller.reach, target.level, target.id) ?? "viewer",
          }
        : accessOf(caller, target);
    },

    setPrivate(
      caller: Caller,
      change: SharedPlace & { private: boolean },
    ): PlaceAccessResponse {
      const target = targetOf(change);
      const place = placeOf(target);
      requireAdmin(caller, target);
      if (target.level === "server" || !accessOf(caller, target).mayBePrivate)
        throw new ApiError(
          409,
          "not_shareable",
          "Only a project, or a thread in a project, can be private",
        );
      setPrivate(db, {
        level: target.level,
        id: target.id,
        isPrivate: change.private,
      });
      recordAccessChange(db, {
        actorUserId: actorOf(caller),
        action: change.private ? "made-private" : "made-shared",
        target,
        detail: place.title,
      });
      hub.closeWindows({ except: getOwnerUserId(db) });
      changed();
      return accessOf({ ...caller, limited: false }, target);
    },

    invites(caller: Caller): Invite[] {
      requireAdmin(caller, { level: "server", id: "" });
      return openInvites();
    },

    invite(caller: Caller, request: CreateInviteRequest): CreateInviteResponse {
      const target = targetOf(request);
      const place = placeOf(target);
      // Someone new gets a sign-in for this bb, so an Admin of one project can
      // only share it with people who are here.
      if (!mayInvite(caller))
        throw forbiddenError(caller, "the Admin role on this bb");
      requireSharing(db);
      if (target.level === "project" && isPersonalProject(db, target.id))
        throw new ApiError(
          409,
          "personal_project_not_shareable",
          "Threads outside a project belong to whoever made them. Share a single thread instead.",
        );
      const hostIds = [...new Set(request.hostIds)];
      requireMachinesToGive(caller, target, request.role, hostIds);
      const token = randomBytes(24).toString("base64url");
      const row = db.transaction((tx) => {
        const created = createInvite(tx, {
          tokenHash: hashOf(token),
          target,
          role: request.role,
          hostIds,
          note: request.note ?? "",
          maxUses: request.maxUses ?? 1,
          expiresAt:
            Date.now() + (request.days ?? DEFAULT_INVITE_DAYS) * DAY_MS,
          createdByUserId: actorOf(caller),
        });
        recordAccessChange(tx, {
          actorUserId: actorOf(caller),
          action: "invite-created",
          target,
          role: request.role,
          detail: place.title,
        });
        return created;
      });
      changed();
      return { invite: inviteOf(row, place), token, path: `/join#${token}` };
    },

    revokeInvite(caller: Caller, id: string): void {
      requireAdmin(caller, { level: "server", id: "" });
      const invite = getInvite(db, id);
      if (invite === null || !revokeInvite(db, id))
        throw new ApiError(
          404,
          "invite_not_found",
          "No open invite has that ID",
        );
      const target = { level: invite.level, id: invite.targetId };
      recordAccessChange(db, {
        actorUserId: actorOf(caller),
        action: "invite-revoked",
        target,
        role: invite.role,
        detail: describe(db, target)?.title ?? null,
      });
      changed();
    },

    preview(
      token: string,
      signedIn: Caller | null,
      account: BbAccount | null,
    ): InvitePreview {
      const { invite, place } = readInvite(token);
      const me =
        signedIn === null ? null : getPerson(db, signedIn.principal.userId);
      return {
        place,
        role: invite.role,
        invitedBy: getPerson(db, invite.createdByUserId)?.displayName ?? "",
        expiresAt: invite.expiresAt,
        signedInAs: me === null ? null : personOf(me),
        accountName: account?.name ?? null,
      };
    },

    /** For someone who is signed in: the invite adds to what they have. */
    joinAs(token: string, caller: Caller) {
      const { place } = readInvite(token);
      if (caller.principal.kind !== "person")
        throw forbiddenError(caller, "a person, not an agent or a machine");
      if (caller.principal.userId === getOwnerUserId(db))
        throw new ApiError(
          409,
          INVITE_ALREADY_OWNER_ERROR_CODE,
          "You are signed in as the owner of this bb, so you can do everything already. Open the link in another browser to try it.",
        );
      const person = accept(token, { personId: caller.principal.userId });
      return { person: personOf(person), place };
    },

    /** For someone new. `signIn` gets who they are, once the invite is used. */
    joinNew<SignIn>(
      token: string,
      name: string | undefined,
      signIn: (join: () => { userId: string }) => SignIn,
    ) {
      const { place } = readInvite(token);
      if (name === undefined)
        throw new ApiError(400, "name_required", "Say your name to join");
      let person: PersonRow | null = null;
      const signedIn = signIn(() => {
        person = accept(token, { name });
        return { userId: person.id };
      });
      return { person: personOf(person!), place, signIn: signedIn };
    },

    /** For someone new whom bb connect signed in. */
    joinWithAccount(
      token: string,
      name: string | undefined,
      account: BbAccount,
    ) {
      const { place } = readInvite(token);
      const chosen = name ?? account.name?.slice(0, PERSON_NAME_MAX_LENGTH);
      if (chosen === undefined)
        throw new ApiError(400, "name_required", "Say your name to join");
      const person = accept(token, { name: chosen, account });
      return { person: personOf(person), place };
    },

    /** Whom bb connect may let in. */
    tunnelAccounts(): { accountIds: string[]; acceptsJoins: boolean } {
      return sharingState(db) === "on"
        ? {
            accountIds: listIdentities(db)
              .map(({ subject }) => subject)
              .sort(),
            acceptsJoins: openInvites().length > 0,
          }
        : { accountIds: [], acceptsJoins: false };
    },

    log(
      caller: Caller,
      { before, limit = LOG_PAGE }: { before?: number; limit?: number },
    ): AccessLogResponse {
      requireAdmin(caller, { level: "server", id: "" });
      const people = new Map(
        listPeople(db).map((row) => [row.id, personOf(row)]),
      );
      const rows = listAccessLog(db, { before, limit });
      return {
        entries: rows.map((row) => ({
          id: row.id,
          at: row.at,
          action: row.action,
          actor: people.get(row.actorUserId ?? "") ?? null,
          subject: people.get(row.subjectUserId ?? "") ?? null,
          place:
            row.level === null
              ? null
              : {
                  level: row.level,
                  id: row.targetId ?? "",
                  title: row.detail ?? "",
                },
          role: row.role,
          detail: row.level === null ? row.detail : null,
        })),
        nextBefore: rows.length < limit ? null : (rows.at(-1)?.id ?? null),
      };
    },

    presence(caller: Caller): PresenceResponse {
      const threadsByPerson = new Map<string, Set<string>>();
      for (const { viewer, threadIds } of hub.listViewers()) {
        const known = threadsByPerson.get(viewer.userId) ?? new Set();
        for (const threadId of threadIds) known.add(threadId);
        threadsByPerson.set(viewer.userId, known);
      }
      return {
        people: [...threadsByPerson].map(([personId, threadIds]) => ({
          personId,
          threadIds: [...threadIds].filter(
            (id) =>
              !caller.limited ||
              roleOn(db, caller.reach, "thread", id) !== null,
          ),
        })),
      };
    },

    machines(caller: Caller): SharedThingsResponse["machines"] {
      return listPublicHosts(db).flatMap((host) => {
        const role = caller.limited
          ? roleOn(db, caller.reach, "host", host.id)
          : "admin";
        return role === null || role === "viewer"
          ? []
          : [
              {
                id: host.id,
                name: host.name,
                ownerId: host.ownerUserId,
                shared: host.isShared,
                maxPermissionMode: host.othersMaxPermissionMode,
                mayChange: role === "admin",
              },
            ];
      });
    },

    shareMachine(
      caller: Caller,
      hostId: string,
      change: ShareMachineRequest,
    ): void {
      requireRole(db, caller, "admin", "host", hostId);
      const host = getHost(db, hostId);
      if (host === null || host.destroyedAt !== null)
        throw new ApiError(404, "host_not_found", "Host not found");
      const { maxPermissionMode, shared } = change;
      setHostSharing(db, {
        hostId,
        ...(shared === undefined ? {} : { isShared: shared }),
        ...(maxPermissionMode === undefined
          ? {}
          : { othersMaxPermissionMode: maxPermissionMode }),
      });
      if (shared !== undefined && shared !== host.isShared) {
        recordAccessChange(db, {
          actorUserId: actorOf(caller),
          action: shared ? "machine-shared" : "machine-unshared",
          detail: host.name,
        });
        hub.closeWindows({ except: getOwnerUserId(db) });
      }
      // Windows show the limit in their permission menu.
      hub.notifyHost(hostId, ["host-connected"]);
      changed();
    },

    recordAudience(
      caller: Caller,
      plugin: string,
      audience: PluginAudience,
    ): void {
      recordAccessChange(db, {
        actorUserId: actorOf(caller),
        action: "plugin-audience",
        detail: `${plugin}: ${audience}`,
      });
      changed();
    },

    /** The experiment or the sign-in rule changed, so others may have to leave. */
    sharingChanged(): void {
      if (hasOtherPeople(db)) changed();
      if (hasOtherPeople(db) && sharingState(db) !== "on")
        hub.closeWindows({ except: getOwnerUserId(db) });
    },
  };
}
