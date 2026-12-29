import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { DbConnection } from "../../src/connection.js";
import {
  agentReach,
  forgetCachedAccess,
  getThreadPlace,
  hasOtherPeople,
  isPersonalProject,
  isPresent,
  listThreadHostIds,
  listThreadSenders,
  personReach,
  projectsOfSharedThreads,
  roleOnEnvironment,
  roleOnHost,
  roleOnTarget,
  roleOnThread,
  type AccessTarget,
} from "../../src/data/access-roles.js";
import {
  createMemberThreadSection,
  deleteMemberThreadSection,
  pinMemberThread,
  renameMemberThreadSection,
  reorderMemberPinnedThread,
  replaceMemberThreadTabs,
  replaceMemberUiPreference,
  setMemberThreadState,
} from "../../src/data/member-state.js";
import { setPendingInteractionResolvedBy } from "../../src/data/pending-interactions.js";
import * as people from "../../src/data/people.js";
import { listSidebarThreadPage } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { createViewerConnections } from "../../src/data/viewer-connection.js";
import type { HistoryFixture } from "../../src/history-fixture.js";
import { registerCostGroup, scaled, type QueryCostCase } from "./case.js";

const PEOPLE = "packages/db/src/data/people.ts";
const ROLES = "packages/db/src/data/access-roles.ts";
const MEMBER = "packages/db/src/data/member-state.ts";

const PEOPLE_AT_FULL_SCALE = 200;
const INVITES_AT_FULL_SCALE = 400;
const LOG_AT_FULL_SCALE = 5_000;
const EXPIRES = 4_102_444_800_000;

interface PeopleSeed {
  owner: string;
  editor: string;
  guest: string;
  inviteId: string;
  sectionId: string;
}

function seedPeople(
  db: DbConnection,
  fixture: HistoryFixture,
  scale: number,
): PeopleSeed {
  const owner = getOwnerUserId(db);
  const count = scaled(PEOPLE_AT_FULL_SCALE, scale);
  const ids = Array.from({ length: count + 2 }, (_, index) => {
    const { id } = people.createPerson(db, { displayName: `Person ${index}` });
    people.linkIdentity(db, {
      provider: "bb",
      subject: `account-${index}`,
      userId: id,
      label: `person${index}@example.com`,
    });
    return id;
  });
  const give = (userId: string, target: AccessTarget) =>
    people.setGrant(db, {
      userId,
      target,
      role: "editor",
      inviteId: null,
      grantedByUserId: owner,
    });
  for (const userId of ids.slice(1))
    give(userId, { level: "project", id: fixture.projectId });
  give(ids[0]!, { level: "thread", id: fixture.threadId });
  let inviteId = "";
  for (let index = 0; index < scaled(INVITES_AT_FULL_SCALE, scale); index += 1)
    inviteId = people.createInvite(db, {
      tokenHash: `invite-${index}`,
      target: { level: "project", id: fixture.projectId },
      role: "viewer",
      note: "",
      maxUses: 1,
      expiresAt: EXPIRES,
      createdByUserId: owner,
    }).id;
  for (let index = 0; index < scaled(LOG_AT_FULL_SCALE, scale); index += 1)
    people.recordAccessChange(db, {
      actorUserId: owner,
      action: "role-given",
      subjectUserId: ids[index % ids.length]!,
      target: { level: "project", id: fixture.projectId },
      role: "editor",
    });
  const section = createMemberThreadSection(db, {
    userId: ids[1]!,
    name: "Work",
  });
  for (const threadId of [fixture.threadId, ...fixture.neighborThreadIds])
    setMemberThreadState(db, {
      userId: ids[1]!,
      threadId,
      set: { lastReadAt: 1 },
    });
  return {
    owner,
    editor: ids[1]!,
    guest: ids[0]!,
    inviteId,
    sectionId: section.section.id,
  };
}

// Opening a view copies a database that is in memory, which a real one isn't.
// Free the last copy first, or the copies fill the machine's memory.
setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;
let view: DbConnection | undefined;
const openView = (db: DbConnection, _fixture: unknown, seed: PeopleSeed) => {
  view?.$client.close();
  view = undefined;
  collectGarbage();
  view = createViewerConnections(db).open(
    seed.editor,
    personReach(db, seed.editor),
  );
};

/** Roles are read again, as after somebody changed one. */
const fresh = (db: DbConnection) => forgetCachedAccess(db);

const CASES: readonly QueryCostCase<PeopleSeed>[] = [
  {
    name: `${PEOPLE}#getPerson`,
    run: (db, _fixture, seed) => people.getPerson(db, seed.editor),
  },
  { name: `${PEOPLE}#listPeople`, run: (db) => people.listPeople(db) },
  {
    name: `${PEOPLE}#createPerson`,
    run: (db) => people.createPerson(db, { displayName: "New" }),
  },
  {
    name: `${PEOPLE}#renamePerson`,
    run: (db, _fixture, seed) =>
      people.renamePerson(db, { userId: seed.editor, displayName: "Sam" }),
  },
  {
    name: `${PEOPLE}#removePerson`,
    run: (db, _fixture, seed) => people.removePerson(db, seed.editor),
  },
  {
    name: `${PEOPLE}#getUserByIdentity`,
    run: (db) =>
      people.getUserByIdentity(db, {
        provider: "bb",
        subject: "account-1",
      }),
  },
  {
    name: `${PEOPLE}#linkIdentity`,
    run: (db, _fixture, seed) =>
      people.linkIdentity(db, {
        provider: "bb",
        subject: "account-new",
        userId: seed.editor,
        label: "new@example.com",
      }),
  },
  { name: `${PEOPLE}#listIdentities`, run: (db) => people.listIdentities(db) },
  {
    name: `${PEOPLE}#listGrants`,
    run: (db, fixture) =>
      people.listGrants(db, {
        target: { level: "project", id: fixture.projectId },
      }),
  },
  {
    name: `${PEOPLE}#setGrant`,
    run: (db, fixture, seed) =>
      people.setGrant(db, {
        userId: seed.guest,
        target: { level: "project", id: fixture.projectId },
        role: "viewer",
        inviteId: null,
        grantedByUserId: seed.owner,
      }),
  },
  {
    name: `${PEOPLE}#deleteGrant`,
    run: (db, fixture, seed) =>
      people.deleteGrant(db, {
        userId: seed.editor,
        target: { level: "project", id: fixture.projectId },
      }),
  },
  {
    name: `${PEOPLE}#createInvite`,
    run: (db, fixture, seed) =>
      people.createInvite(db, {
        tokenHash: "invite-new",
        target: { level: "project", id: fixture.projectId },
        role: "viewer",
        note: "",
        maxUses: 1,
        expiresAt: EXPIRES,
        createdByUserId: seed.owner,
      }),
  },
  { name: `${PEOPLE}#listInvites`, run: (db) => people.listInvites(db) },
  {
    name: `${PEOPLE}#getInvite`,
    run: (db, _fixture, seed) => people.getInvite(db, seed.inviteId),
  },
  {
    name: `${PEOPLE}#findUsableInvite`,
    run: (db) => people.findUsableInvite(db, "invite-0"),
  },
  {
    name: `${PEOPLE}#useInvite`,
    run: (db) => people.useInvite(db, "invite-0"),
  },
  {
    name: `${PEOPLE}#revokeInvite`,
    run: (db, _fixture, seed) => people.revokeInvite(db, seed.inviteId),
  },
  {
    name: `${PEOPLE}#recordAccessChange`,
    run: (db, _fixture, seed) =>
      people.recordAccessChange(db, {
        actorUserId: seed.owner,
        action: "role-given",
      }),
  },
  {
    name: `${PEOPLE}#listAccessLog`,
    run: (db) => people.listAccessLog(db, { limit: 50 }),
  },
  {
    name: `${PEOPLE}#setPrivate`,
    run: (db, fixture) =>
      people.setPrivate(db, {
        level: "thread",
        id: fixture.threadId,
        isPrivate: true,
      }),
  },
  {
    name: `${PEOPLE}#setThreadHostIds`,
    run: (db, fixture) =>
      people.setThreadHostIds(db, {
        threadId: fixture.threadId,
        hostIds: [fixture.hostId],
      }),
  },
  {
    name: `${PEOPLE}#listHostIdsUsedByThread`,
    run: (db, fixture) => people.listHostIdsUsedByThread(db, fixture.threadId),
  },
  {
    name: `${PEOPLE}#setHostSharing`,
    run: (db, fixture) =>
      people.setHostSharing(db, { hostId: fixture.hostId, isShared: true }),
  },
  {
    name: `${PEOPLE}#listPluginAudiences`,
    run: (db) => people.listPluginAudiences(db),
  },
  {
    name: `${PEOPLE}#setPluginAudience`,
    run: (db) =>
      people.setPluginAudience(db, { pluginId: "notes", audience: "everyone" }),
  },
  {
    name: `${PEOPLE}#countThreadsAt`,
    run: (db, fixture) =>
      people.countThreadsAt(db, { level: "project", id: fixture.projectId }),
  },
  {
    name: `${PEOPLE}#listNotesForAgent`,
    run: (db, fixture) => people.listNotesForAgent(db, fixture.threadId),
  },
  {
    name: `${PEOPLE}#listOpenQuestions`,
    run: (db) => people.listOpenQuestions(db),
  },
  {
    name: `${PEOPLE}#markWrittenBy`,
    run: (db, fixture, seed) =>
      people.markWrittenBy(db, {
        threadId: fixture.threadId,
        userId: seed.editor,
      }),
  },
  {
    name: `${PEOPLE}#isMachineOfOthers`,
    run: (db, fixture) => people.isMachineOfOthers(db, fixture.hostId),
  },
  {
    name: `${PEOPLE}#hasOtherAuthor`,
    growsWith: {
      history:
        "One pass over the messages of a thread for each message that is sent, only when several people use a bb, and it stops at the first other author",
    },
    run: (db, fixture, seed) =>
      people.hasOtherAuthor(db, {
        threadId: fixture.threadId,
        userId: seed.owner,
      }),
  },
  {
    name: `${PEOPLE}#listNames`,
    run: (db, _fixture, seed) =>
      people.listNames(db, [seed.owner, seed.editor, seed.guest]),
  },
  {
    name: `${ROLES}#getThreadPlace`,
    run: (db, fixture) => getThreadPlace(db, fixture.threadId),
  },
  {
    name: `${ROLES}#personReach`,
    variant: "whether they are here",
    prepare: fresh,
    run: (db, _fixture, seed) => isPresent(db, seed.editor),
  },
  {
    name: `${ROLES}#roleOnThread`,
    prepare: fresh,
    run: (db, fixture, seed) =>
      roleOnThread(db, personReach(db, seed.editor), fixture.threadId),
  },
  {
    name: `${ROLES}#personReach`,
    variant: "their role on a folder",
    growsWith: {
      history:
        "One request about one folder reads every thread that uses the folder",
    },
    prepare: fresh,
    run: (db, fixture, seed) =>
      roleOnEnvironment(
        db,
        personReach(db, seed.editor),
        fixture.environmentId,
      ),
  },
  {
    name: `${ROLES}#personReach`,
    variant: "their role on a machine",
    prepare: fresh,
    run: (db, fixture, seed) =>
      roleOnHost(db, personReach(db, seed.editor), fixture.hostId),
  },
  {
    name: `${ROLES}#listThreadHostIds`,
    prepare: fresh,
    run: (db, fixture) =>
      listThreadHostIds(db, getThreadPlace(db, fixture.threadId)!),
  },
  {
    name: `${ROLES}#listThreadSenders`,
    growsWith: {
      history:
        "It asks once for each person here after somebody's rights changed, and is cached until the next change",
    },
    prepare: fresh,
    run: (db, fixture) =>
      listThreadSenders(db, getThreadPlace(db, fixture.threadId)!),
  },
  {
    name: `${ROLES}#agentReach`,
    growsWith: {
      history:
        "It asks once for each person here after somebody's rights changed, and is cached until the next change",
    },
    prepare: fresh,
    run: (db, fixture) => agentReach(db, fixture.threadId),
  },
  {
    name: `${ROLES}#hasOtherPeople`,
    prepare: fresh,
    run: (db) => hasOtherPeople(db),
  },
  {
    name: `${ROLES}#roleOnTarget`,
    prepare: fresh,
    run: (db, fixture, seed) =>
      roleOnTarget(db, personReach(db, seed.editor), {
        level: "project",
        id: fixture.projectId,
      }),
  },
  {
    name: `packages/db/src/data/pending-interactions.ts#setPendingInteractionResolvedBy`,
    run: (db, _fixture, seed) =>
      setPendingInteractionResolvedBy(db, {
        id: "pint_none",
        userId: seed.editor,
      }),
  },
  {
    name: `${ROLES}#projectsOfSharedThreads`,
    run: (db, _fixture, seed) => projectsOfSharedThreads(db, seed.guest),
  },
  {
    name: `${ROLES}#isPersonalProject`,
    run: (db, fixture) => isPersonalProject(db, fixture.projectId),
  },
  {
    name: "packages/db/src/data/threads.ts#listSidebarThreadPage",
    variant: "for someone who sees one project",
    growsWith: {
      history:
        "Every thread is checked against what this person can see, about 4 ms for each 1,000 threads; the owner's own lists skip it",
    },
    prepare: openView,
    run: (db) =>
      listSidebarThreadPage(view!, {
        cursor: null,
        limit: 50,
      }),
  },
  {
    name: `${MEMBER}#setMemberThreadState`,
    run: (db, fixture, seed) =>
      setMemberThreadState(db, {
        userId: seed.editor,
        threadId: fixture.threadId,
        set: { lastReadAt: 2 },
      }),
  },
  {
    name: `${MEMBER}#pinMemberThread`,
    growsWith: {
      history:
        "Every thread is checked against what this person can see, about 4 ms for each 1,000 threads; the owner's own lists skip it",
    },
    prepare: openView,
    run: (db, fixture, seed) =>
      pinMemberThread(db, view!, {
        userId: seed.editor,
        threadId: fixture.threadId,
      }),
  },
  {
    name: `${MEMBER}#reorderMemberPinnedThread`,
    growsWith: {
      history:
        "Every thread is checked against what this person can see, about 4 ms for each 1,000 threads; the owner's own lists skip it",
    },
    prepare: openView,
    run: (db, fixture, seed) =>
      reorderMemberPinnedThread(db, view!, {
        userId: seed.editor,
        threadId: fixture.threadId,
        previousThreadId: null,
        nextThreadId: null,
      }),
  },
  {
    name: `${MEMBER}#createMemberThreadSection`,
    run: (db, _fixture, seed) =>
      createMemberThreadSection(db, { userId: seed.editor, name: "Later" }),
  },
  {
    name: `${MEMBER}#renameMemberThreadSection`,
    run: (db, _fixture, seed) =>
      renameMemberThreadSection(db, {
        userId: seed.editor,
        id: seed.sectionId,
        name: "Other",
      }),
  },
  {
    name: `${MEMBER}#deleteMemberThreadSection`,
    run: (db, _fixture, seed) =>
      deleteMemberThreadSection(db, {
        userId: seed.editor,
        id: seed.sectionId,
      }),
  },
  {
    name: `${MEMBER}#replaceMemberThreadTabs`,
    run: (db, fixture, seed) =>
      replaceMemberThreadTabs(db, {
        userId: seed.editor,
        threadId: fixture.threadId,
        expectedRevision: 0,
        tabsJson: "[]",
      }),
  },
  {
    name: `${MEMBER}#replaceMemberUiPreference`,
    run: (db, _fixture, seed) =>
      replaceMemberUiPreference(db, {
        userId: seed.editor,
        key: "sidebar",
        valueJson: "{}",
        expectedRevision: null,
      }),
  },
];

export const PEOPLE_COST_GROUP = registerCostGroup({
  name: "people",
  seed: seedPeople,
  cases: CASES,
});
