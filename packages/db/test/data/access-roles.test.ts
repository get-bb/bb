import { PERSONAL_PROJECT_ID, type AccessRole } from "@bb/domain";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  agentReach,
  createConnection,
  createEnvironment,
  createPerson,
  createProject,
  createThread,
  createViewerConnections,
  countThreads,
  ensurePersonalProject,
  getOwnerUserId,
  listSidebarThreadPage,
  listThreadsWithPendingInteractionState,
  migrate,
  noopNotifier,
  personReach,
  removePerson,
  roleOnHost,
  roleOnTarget,
  roleOnThread,
  setGrant,
  setHostSharing,
  setMemberThreadState,
  setPrivate,
  updateThread,
  upsertHost,
  type AccessTarget,
  type DbConnection,
  type ViewerConnections,
} from "../../src/index.js";

let db: DbConnection;
let dir: string;
let viewers: ViewerConnections;
let owner: string;
let sam: string;
let project: string;
let otherProject: string;

function thread(
  args: {
    by?: string;
    parent?: string;
    projectId?: string;
    isPrivate?: boolean;
  } = {},
): string {
  const { id } = createThread(db, noopNotifier, {
    projectId: args.projectId ?? project,
    providerId: "codex",
    createdByUserId: args.by ?? owner,
    parentThreadId: args.parent,
  });
  if (args.isPrivate) setPrivate(db, { level: "thread", id, isPrivate: true });
  return id;
}

const give = (userId: string, target: AccessTarget, role: AccessRole) =>
  setGrant(db, { userId, target, role, inviteId: null, grantedByUserId: owner });
const on = {
  server: { level: "server", id: "" } as const,
  project: (id: string) => ({ level: "project", id }) as const,
  thread: (id: string) => ({ level: "thread", id }) as const,
};
const samOn = (id: string) => roleOnThread(db, personReach(db, sam), id);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bb-roles-"));
  db = createConnection(join(dir, "bb.db"));
  migrate(db);
  ensurePersonalProject(db);
  viewers = createViewerConnections(db);
  owner = getOwnerUserId(db);
  sam = createPerson(db, { displayName: "Sam" }).id;
  const host = upsertHost(db, noopNotifier, { name: "box" });
  const add = (name: string) =>
    createProject(db, noopNotifier, {
      name,
      source: { type: "local_path", hostId: host.id, path: "/tmp/" + name },
    }).project.id;
  project = add("bb");
  otherProject = add("other");
});
afterEach(() => {
  viewers.close();
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a folder", () => {
  it("shows to whoever sees a thread in it, and the fast check agrees", () => {
    const host = upsertHost(db, noopNotifier, { name: "folders" }).id;
    const folder = (threadIds: string[], projectId = project) => {
      const { id } = createEnvironment(db, noopNotifier, {
        projectId,
        hostId: host,
        path: `/folders/${Math.random()}`,
        providerOwnsPath: false,
        status: "ready",
      });
      for (const threadId of threadIds)
        updateThread(db, noopNotifier, threadId, { environmentId: id });
      return { id, projectId };
    };
    const shared = thread({ isPrivate: true });
    const folders = {
      empty: folder([]),
      open: folder([thread()]),
      private: folder([thread({ isPrivate: true })]),
      mixed: folder([thread({ isPrivate: true }), thread()]),
      mine: folder([thread({ isPrivate: true, by: sam })]),
      shared: folder([shared]),
      childOfShared: folder([thread({ parent: shared })]),
      elsewhere: folder([thread({ projectId: otherProject })], otherProject),
    };
    const seen = () => {
      const reach = personReach(db, sam);
      return Object.entries(folders)
        .filter(([, environment]) => {
          const sees = reach.seesEnvironment(environment);
          expect(sees).toBe(reach.environment(environment) !== null);
          return sees;
        })
        .map(([name]) => name);
    };
    expect(seen()).toEqual([]);
    give(sam, on.thread(shared), "viewer");
    expect(seen()).toEqual(["shared", "childOfShared"]);
    give(sam, on.project(project), "viewer");
    const inProject = [
      "empty",
      "open",
      "mixed",
      "mine",
      "shared",
      "childOfShared",
    ];
    expect(seen()).toEqual(inProject);
    give(sam, on.project(project), "admin");
    expect(seen()).toEqual([
      "empty",
      "open",
      "private",
      "mixed",
      "mine",
      "shared",
      "childOfShared",
    ]);
  });
});

describe("a person's role", () => {
  it("is nothing until someone gives one", () => {
    expect(samOn(thread())).toBeNull();
    expect(personReach(db, sam).project(project)).toBeNull();
    expect(personReach(db, owner).thread).toBeDefined();
    expect(roleOnThread(db, personReach(db, owner), thread())).toBe("admin");
  });

  it("comes from the nearest place that has one", () => {
    const viewed = thread();
    give(sam, on.project(project), "editor");
    give(sam, on.thread(viewed), "viewer");
    expect(samOn(viewed)).toBe("viewer");
    expect(samOn(thread())).toBe("editor");
    expect(samOn(thread({ projectId: otherProject }))).toBeNull();
  });

  it("stops at something private, unless it is Admin", () => {
    const hidden = thread({ isPrivate: true });
    give(sam, on.project(project), "editor");
    expect(samOn(hidden)).toBeNull();
    expect(samOn(thread({ parent: hidden }))).toBeNull();
    give(sam, on.project(project), "admin");
    expect(samOn(hidden)).toBe("admin");
    give(sam, on.project(project), "viewer");
    give(sam, on.thread(hidden), "editor");
    expect(samOn(hidden)).toBe("editor");
  });

  it("covers a shared thread and the threads below it, nothing else", () => {
    const shared = thread();
    const child = thread({ parent: shared });
    give(sam, on.thread(shared), "editor");
    expect(samOn(shared)).toBe("editor");
    expect(samOn(child)).toBe("editor");
    expect(samOn(thread())).toBeNull();
    expect(personReach(db, sam).project(project)).toBeNull();
  });

  it("keeps threads outside projects with whoever made them", () => {
    give(sam, on.server, "editor");
    const mine = thread({ projectId: PERSONAL_PROJECT_ID });
    const theirs = thread({ projectId: PERSONAL_PROJECT_ID, by: sam });
    expect(samOn(mine)).toBeNull();
    expect(samOn(theirs)).toBe("admin");
    expect(samOn(thread())).toBe("editor");
    give(sam, on.server, "admin");
    expect(samOn(mine)).toBe("admin");
  });

  it("makes people Admin of the threads they start, while they are in the project", () => {
    give(sam, on.project(project), "editor");
    const theirs = thread({ by: sam });
    expect(samOn(theirs)).toBe("admin");
    db.$client
      .prepare("DELETE FROM access_grants WHERE user_id = ?")
      .run(sam);
    give(sam, on.project(otherProject), "editor");
    expect(samOn(theirs)).toBeNull();
  });

  it("ends when the person is removed", () => {
    give(sam, on.server, "admin");
    const reach = personReach(db, sam);
    const id = thread();
    expect(roleOnThread(db, reach, id)).toBe("admin");
    removePerson(db, sam);
    expect(roleOnThread(db, reach, id)).toBeNull();
    expect(reach.everything).toBe(false);
  });

  it("answers the same for something missing and something hidden", () => {
    const reach = personReach(db, sam);
    expect(roleOnTarget(db, reach, on.thread("thr_none"))).toBeNull();
    expect(roleOnTarget(db, reach, on.thread(thread()))).toBeNull();
    expect(roleOnTarget(db, reach, on.project("proj_none"))).toBeNull();
  });
});

describe("an agent's reach", () => {
  it("is everything while only the owner can write to its thread", () => {
    give(sam, on.project(project), "viewer");
    expect(agentReach(db, thread()).everything).toBe(true);
  });

  it("is what everyone who can write to its thread has in common", () => {
    const shared = thread();
    const elsewhere = thread({ projectId: otherProject });
    const neighbour = thread();
    give(sam, on.thread(shared), "editor");
    let reach = agentReach(db, shared);
    expect(reach.everything).toBe(false);
    expect(roleOnThread(db, reach, shared)).toBe("editor");
    expect(roleOnThread(db, reach, neighbour)).toBeNull();
    expect(roleOnThread(db, reach, elsewhere)).toBeNull();
    give(sam, on.project(project), "viewer");
    reach = agentReach(db, shared);
    expect(roleOnThread(db, reach, neighbour)).toBe("viewer");
    give(sam, on.server, "admin");
    expect(agentReach(db, shared).everything).toBe(true);
  });
});

describe("machines that come with a role on a thread", () => {
  const giveWith = (id: string, hostIds: string[], role: AccessRole = "editor") =>
    setGrant(db, {
      userId: sam,
      target: on.thread(id),
      role,
      hostIds,
      inviteId: null,
      grantedByUserId: owner,
    });
  const agentOn = (threadId: string, hostId: string) =>
    roleOnHost(db, agentReach(db, threadId), hostId);

  it("are for the agents of that thread and those under it, not for the person", () => {
    const bee = upsertHost(db, noopNotifier, { name: "bee" }).id;
    const laptop = upsertHost(db, noopNotifier, { name: "laptop" }).id;
    const shared = thread();
    const child = thread({ parent: shared });
    giveWith(shared, []);
    expect(agentOn(shared, bee)).toBeNull();
    expect(agentReach(db, shared).works()).toBe(false);

    giveWith(shared, [bee]);
    expect([agentOn(shared, bee), agentOn(child, bee)]).toEqual([
      "editor",
      "editor",
    ]);
    expect(agentOn(shared, laptop)).toBeNull();
    expect(agentReach(db, shared).works()).toBe(true);
    expect(roleOnHost(db, personReach(db, sam), bee)).toBeNull();
    expect(personReach(db, sam).works()).toBe(false);

    // The nearest role decides, and with it its machines.
    giveWith(child, []);
    expect([agentOn(shared, bee), agentOn(child, bee)]).toEqual([
      "editor",
      null,
    ]);
  });

  it("need everyone who can write there, and a machine that is still shared", () => {
    const bee = upsertHost(db, noopNotifier, { name: "bee" }).id;
    const shared = thread();
    giveWith(shared, [bee]);
    const lee = createPerson(db, { displayName: "Lee" }).id;
    give(lee, on.thread(shared), "viewer");
    expect(agentOn(shared, bee)).toBe("editor");
    give(lee, on.thread(shared), "editor");
    expect(agentOn(shared, bee)).toBeNull();
    removePerson(db, lee);
    expect(agentOn(shared, bee)).toBe("editor");
    setHostSharing(db, { hostId: bee, isShared: false });
    expect(agentOn(shared, bee)).toBeNull();
  });
});

describe("a person's view of the database", () => {
  const idsSeen = (userId: string) =>
    listThreadsWithPendingInteractionState(
      viewers.open(userId, personReach(db, userId)),
      { archived: false },
    )
      .map(({ id }) => id)
      .sort();

  it("has only the threads that person can see, in lists, pages and counts", () => {
    const shared = thread();
    const child = thread({ parent: shared });
    const hidden = thread();
    give(sam, on.thread(shared), "viewer");
    expect(idsSeen(sam)).toEqual([shared, child].sort());
    expect(idsSeen(owner)).toEqual([shared, child, hidden].sort());
    const view = viewers.open(sam, personReach(db, sam));
    expect(countThreads(view, {}).total).toBe(2);
    expect(
      listSidebarThreadPage(view, { cursor: null, limit: 10 })
        .threads.map(({ id }) => id)
        .sort(),
    ).toEqual([shared, child].sort());
  });

  it("follows a change at once", () => {
    const id = thread();
    give(sam, on.project(project), "viewer");
    expect(idsSeen(sam)).toEqual([id]);
    setPrivate(db, { level: "thread", id, isPrivate: true });
    expect(idsSeen(sam)).toEqual([]);
  });

  it("has that person's own read state and pins", () => {
    const id = thread();
    give(sam, on.project(project), "viewer");
    setMemberThreadState(db, {
      userId: sam,
      threadId: id,
      set: { lastReadAt: 7, pinnedAt: 8, pinSortKey: "V" },
    });
    const row = (userId: string) =>
      listThreadsWithPendingInteractionState(
        viewers.open(userId, personReach(db, userId)),
        { threadIds: [id] },
      )[0];
    expect(row(sam)).toMatchObject({ lastReadAt: 7, pinnedAt: 8 });
    expect(row(owner)?.pinnedAt).toBeNull();
    expect(row(owner)?.lastReadAt).not.toBe(7);
  });

  it("can't write", () => {
    const view = viewers.open(sam, personReach(db, sam));
    expect(() =>
      view.$client.prepare("DELETE FROM main.threads").run(),
    ).toThrow(/readonly/);
  });

  it("shows a machine to people who can use it or see work on it", () => {
    const hostsSeen = () =>
      viewers
        .open(sam, personReach(db, sam))
        .$client.prepare("SELECT id FROM hosts")
        .all();
    expect(hostsSeen()).toEqual([]);
    give(sam, on.project(project), "editor");
    expect(hostsSeen()).toHaveLength(1);
    db.$client.prepare("UPDATE hosts SET is_shared = 0").run();
    expect(hostsSeen()).toEqual([]);
  });
});
