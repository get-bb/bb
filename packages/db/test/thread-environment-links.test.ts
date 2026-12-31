import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  archiveThread,
  createConnection,
  createProject,
  createThread,
  environmentHasLiveThreadLink,
  environmentHoldIsLive,
  insertHeldEnvironment,
  linkThreadEnvironment,
  listEnvironmentsLinkedToThread,
  listProviderLifecycleEnvironments,
  listThreadEnvironmentLinks,
  listThreadIdsLinkedToEnvironment,
  listWorkEnvironmentIdsByThreadIds,
  machineHasLiveThreads,
  migrate,
  noopNotifier,
  setEnvironmentColumns,
  unarchiveThread,
  unlinkThreadEnvironment,
  upsertHost,
  type DbConnection,
  getOwnerUserId,
} from "../src/index.js";

let db: DbConnection;
let hostId: string;
let projectId: string;

beforeEach(() => {
  db = createConnection(":memory:");
  migrate(db);
  hostId = upsertHost(db, noopNotifier, { name: "test-host" }).id;
  projectId = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId, path: "/work/app" },
  }).project.id;
});

afterEach(() => {
  db.$client.close();
});

function thread(environmentId: string | null = null) {
  return createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId,
    providerId: "bb-harness",
    environmentId,
  });
}

function worktree(heldBy: "user" | `thread:${string}` | null = null) {
  const row = insertHeldEnvironment(db, {
    projectId,
    hostId,
    heldBy: heldBy ?? "user",
    attempt: 1,
    status: "ready",
    environmentProviderId: "git-worktree",
    environmentProviderPluginId: "environment-git-worktree",
    environmentProviderInstanceKey: (id) => id,
    providerOwnsPath: true,
    statusMessage: null,
  });
  if (heldBy !== null) return row;
  setEnvironmentColumns(db, row.id, { heldBy: null });
  return { ...row, heldBy: null };
}

function collectable(): string[] {
  return listProviderLifecycleEnvironments(db, {
    providerId: "git-worktree",
    pluginId: "environment-git-worktree",
    blockedTeardownMessage: "blocked",
    retireGraceMs: 300_000,
    now: Date.now(),
  }).map((row) => row.id);
}

it.each([10, 500])(
  "lists none of %i idle environments that nothing will retire yet",
  (idle) => {
    const due = (retireGraceMs: number | null) =>
      listProviderLifecycleEnvironments(db, {
        providerId: "git-worktree",
        pluginId: "environment-git-worktree",
        blockedTeardownMessage: "blocked",
        retireGraceMs,
        now: 1_000,
      }).length;
    const rows = Array.from({ length: idle }, () => worktree());

    expect(due(null)).toBe(0);
    expect(due(300_000)).toBe(idle);

    for (const row of rows)
      setEnvironmentColumns(db, row.id, { retireAt: 1_001 });
    expect(due(300_000)).toBe(0);

    setEnvironmentColumns(db, rows[0]!.id, { retireAt: 1_000 });
    expect(due(300_000)).toBe(1);
  },
);

describe("a thread's links to the environments it works in", () => {
  it("links the thread that makes an environment to it, lets a second thread link it too, and keeps the first origin when linked again", () => {
    const maker = thread();
    const other = thread();
    const made = worktree(`thread:${maker.id}`);

    expect(listThreadEnvironmentLinks(db, maker.id)).toEqual([
      { environmentId: made.id, origin: "made", createdAt: expect.any(Number) },
    ]);
    expect(
      linkThreadEnvironment(db, {
        threadId: other.id,
        environmentId: made.id,
        origin: "attached",
      }),
    ).toBe(true);
    expect(
      linkThreadEnvironment(db, {
        threadId: maker.id,
        environmentId: made.id,
        origin: "attached",
      }),
    ).toBe(false);
    expect(listThreadEnvironmentLinks(db, maker.id)[0]?.origin).toBe("made");
    expect(listThreadIdsLinkedToEnvironment(db, made.id).sort()).toEqual(
      [maker.id, other.id].sort(),
    );
    expect(
      listWorkEnvironmentIdsByThreadIds(db, {
        threadIds: [maker.id, other.id, "thr_unknown"],
      }),
    ).toEqual(
      new Map([
        [maker.id, [made.id]],
        [other.id, [made.id]],
      ]),
    );
  });

  it("lists ready environments first and the newest first within each, and leaves out a destroyed one and the one the thread runs in", () => {
    const ownEnvironment = worktree();
    const runner = thread(ownEnvironment.id);
    const older = worktree();
    const newer = worktree();
    const settingUp = worktree();
    const destroyed = worktree();
    setEnvironmentColumns(db, older.id, { createdAt: 10 });
    setEnvironmentColumns(db, newer.id, { createdAt: 20 });
    setEnvironmentColumns(db, settingUp.id, {
      createdAt: 30,
      status: "provisioning",
    });
    setEnvironmentColumns(db, destroyed.id, { status: "destroyed" });
    for (const environment of [
      ownEnvironment,
      older,
      newer,
      settingUp,
      destroyed,
    ])
      linkThreadEnvironment(db, {
        threadId: runner.id,
        environmentId: environment.id,
        origin: "attached",
      });

    const expected = [newer.id, older.id, settingUp.id];
    expect(
      listWorkEnvironmentIdsByThreadIds(db, { threadIds: [runner.id] }).get(
        runner.id,
      ),
    ).toEqual(expected);
    expect(
      listThreadEnvironmentLinks(db, runner.id).map(
        (link) => link.environmentId,
      ),
    ).toEqual(expected);
    expect(
      listEnvironmentsLinkedToThread(db, runner.id)
        .map((environment) => environment.id)
        .sort(),
    ).toEqual([ownEnvironment.id, ...expected].sort());

    expect(
      unlinkThreadEnvironment(db, {
        threadId: runner.id,
        environmentId: newer.id,
      }),
    ).toBe(true);
    expect(
      unlinkThreadEnvironment(db, {
        threadId: runner.id,
        environmentId: newer.id,
      }),
    ).toBe(false);
    expect(
      listWorkEnvironmentIdsByThreadIds(db, { threadIds: [runner.id] }).get(
        runner.id,
      ),
    ).toEqual([older.id, settingUp.id]);
  });

  it("keeps an environment while any thread that is not archived links it, and lets it go when the last one is archived", () => {
    const maker = thread();
    const other = thread();
    const made = worktree(`thread:${maker.id}`);
    linkThreadEnvironment(db, {
      threadId: other.id,
      environmentId: made.id,
      origin: "attached",
    });
    expect(environmentHoldIsLive(db, made)).toBe(true);
    expect(collectable()).toEqual([]);
    expect(machineHasLiveThreads(db, hostId)).toBe(true);

    archiveThread(db, noopNotifier, maker.id);
    expect(environmentHoldIsLive(db, made)).toBe(true);
    expect(
      environmentHasLiveThreadLink(db, {
        environmentId: made.id,
        exceptThreadId: other.id,
      }),
    ).toBe(false);
    expect(collectable()).toEqual([]);
    expect(machineHasLiveThreads(db, hostId)).toBe(true);

    archiveThread(db, noopNotifier, other.id);
    expect(environmentHoldIsLive(db, made)).toBe(false);
    expect(collectable()).toEqual([made.id]);
    expect(machineHasLiveThreads(db, hostId)).toBe(false);

    unarchiveThread(db, noopNotifier, other.id);
    expect(environmentHoldIsLive(db, made)).toBe(true);
    expect(collectable()).toEqual([]);
  });

  it("keeps an environment no thread runs in while a thread links it, lets it go once unlinked, and never lets a user-held one go", () => {
    const linker = thread();
    const unheld = worktree();
    const userHeld = worktree("user");
    for (const environment of [unheld, userHeld])
      linkThreadEnvironment(db, {
        threadId: linker.id,
        environmentId: environment.id,
        origin: "attached",
      });
    expect(collectable()).toEqual([]);

    for (const environment of [unheld, userHeld])
      unlinkThreadEnvironment(db, {
        threadId: linker.id,
        environmentId: environment.id,
      });
    expect(environmentHoldIsLive(db, unheld)).toBe(false);
    expect(environmentHoldIsLive(db, userHeld)).toBe(true);
    expect(collectable()).toEqual([unheld.id]);
  });

  it("lets go of an environment whose maker unlinked it, though the maker still holds it by name", () => {
    const maker = thread();
    const made = worktree(`thread:${maker.id}`);
    unlinkThreadEnvironment(db, { threadId: maker.id, environmentId: made.id });

    expect(made.heldBy).toBe(`thread:${maker.id}`);
    expect(environmentHoldIsLive(db, made)).toBe(false);
    expect(collectable()).toEqual([made.id]);
  });
});
