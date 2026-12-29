import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createConnection,
  createMemberThreadSection,
  createPendingInteraction,
  createPerson,
  createProject,
  createThread,
  createViewerConnections,
  deleteMemberThreadSection,
  getPerson,
  getUserByIdentity,
  linkIdentity,
  listActiveVisiblePinnedThreadRoots,
  listIdentities,
  listStoredUiPreferences,
  migrate,
  noopNotifier,
  personReach,
  pinMemberThread,
  removePerson,
  renameMemberThreadSection,
  reorderMemberPinnedThread,
  replaceMemberUiPreference,
  replaceStoredUiPreference,
  setGrant,
  setMemberThreadState,
  setPendingInteractionResolvedBy,
  upsertHost,
  type DbConnection,
  type ViewerConnections,
} from "../../src/index.js";
import { pendingInteractions } from "../../src/schema.js";

let db: DbConnection;
let dir: string;
let viewers: ViewerConnections;
let owner: string;
let sam: string;
let project: string;

const samSees = () => viewers.open(sam, personReach(db, sam));
const pins = (view: DbConnection) =>
  listActiveVisiblePinnedThreadRoots(view).map(({ id }) => id);
const thread = () =>
  createThread(db, noopNotifier, {
    projectId: project,
    providerId: "codex",
    createdByUserId: owner,
  }).id;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bb-member-state-"));
  db = createConnection(join(dir, "bb.db"));
  migrate(db);
  viewers = createViewerConnections(db);
  sam = createPerson(db, { displayName: "Sam" }).id;
  owner = db.query.users
    .findMany()
    .sync()
    .find((person) => person.isOwner)!.id;
  const host = upsertHost(db, noopNotifier, { name: "box" });
  project = createProject(db, noopNotifier, {
    name: "bb",
    source: { type: "local_path", hostId: host.id, path: "/tmp/bb" },
  }).project.id;
  setGrant(db, {
    userId: sam,
    target: { level: "project", id: project },
    role: "editor",
    inviteId: null,
    grantedByUserId: owner,
  });
});
afterEach(() => {
  viewers.close();
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("what one person keeps for themselves", () => {
  it("is their own order of pins", () => {
    const [a, b, c] = [thread(), thread(), thread()];
    for (const threadId of [c, b, a])
      pinMemberThread(db, samSees(), { userId: sam, threadId });
    expect(pins(samSees())).toEqual([a, b, c]);

    const move = {
      userId: sam,
      threadId: a,
      previousThreadId: b,
      nextThreadId: c,
    };
    expect(reorderMemberPinnedThread(db, samSees(), move).kind).toBe(
      "reordered",
    );
    expect(pins(samSees())).toEqual([b, a, c]);
    expect(reorderMemberPinnedThread(db, samSees(), move).kind).toBe(
      "unchanged",
    );
    expect(
      reorderMemberPinnedThread(db, samSees(), { ...move, threadId: thread() })
        .kind,
    ).toBe("not_pinned");
    expect(pins(db)).toEqual([]);
  });

  it("is their own sections, which nobody else can change", () => {
    const made = createMemberThreadSection(db, { userId: sam, name: "Later" });
    expect(made.status).toBe("created");
    const { id } = made.section;
    createMemberThreadSection(db, { userId: sam, name: "Now" });
    setMemberThreadState(db, {
      userId: sam,
      threadId: thread(),
      set: { sectionId: id },
    });
    const other = createPerson(db, { displayName: "Pam" }).id;
    expect(
      renameMemberThreadSection(db, { userId: other, id, name: "Mine" }).status,
    ).toBe("not_found");
    expect(deleteMemberThreadSection(db, { userId: other, id })).toBeNull();
    expect(
      renameMemberThreadSection(db, { userId: sam, id, name: "Now" }).status,
    ).toBe("duplicate");
    expect(
      renameMemberThreadSection(db, { userId: sam, id, name: "Soon" }).status,
    ).toBe("renamed");
    expect(deleteMemberThreadSection(db, { userId: sam, id })).toEqual({
      id,
      name: "Soon",
      updatedThreadCount: 1,
    });
  });

  it("is their own preferences, with a revision", () => {
    const key = "sidebar.organizationMode";
    const save = (valueJson: string, expectedRevision: number | null) =>
      replaceMemberUiPreference(db, {
        userId: sam,
        key,
        valueJson,
        expectedRevision,
      });
    replaceStoredUiPreference(db, {
      key,
      valueJson: '"project"',
      expectedRevision: 0,
    });
    expect(save('"machine"', 0)).toEqual({ outcome: "updated", revision: 1 });
    expect(save('"none"', 0)).toEqual({ outcome: "conflict", revision: 1 });
    expect(save('"none"', null)).toEqual({ outcome: "updated", revision: 2 });
    expect(listStoredUiPreferences(samSees())).toEqual([
      { key, revision: 2, valueJson: '"none"' },
    ]);
    expect(listStoredUiPreferences(db)).toEqual([
      { key, revision: 1, valueJson: '"project"' },
    ]);
  });
});

it("keeps who answered an agent", () => {
  const { id } = createPendingInteraction(db, {
    threadId: thread(),
    turnId: "turn-1",
    providerId: "codex",
    providerThreadId: "provider-thread-1",
    providerRequestId: "request-1",
    payload: JSON.stringify({ kind: "user_question", questions: [] }),
  });
  setPendingInteractionResolvedBy(db, { id, userId: sam });
  expect(
    db
      .select({ by: pendingInteractions.resolvedByUserId })
      .from(pendingInteractions)
      .all(),
  ).toEqual([{ by: sam }]);
});

it("forgets how someone signed in when they leave, and keeps their name", () => {
  const account = { provider: "bb" as const, subject: "acc_1" };
  linkIdentity(db, { ...account, userId: sam, label: "sam@example.com" });
  expect(listIdentities(db)).toMatchObject([{ userId: sam }]);
  expect(getUserByIdentity(db, account)?.id).toBe(sam);
  removePerson(db, sam);
  expect(listIdentities(db)).toEqual([]);
  expect(getUserByIdentity(db, account)).toBeNull();
  expect(getPerson(db, sam)?.displayName).toBe("Sam");
});
