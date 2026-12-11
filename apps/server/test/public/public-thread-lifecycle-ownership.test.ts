import { eq } from "drizzle-orm";
import { archiveEnvironmentThreads } from "../../src/services/threads/thread-archive.js";
import {
  beginProjectDeletion,
  advanceProjectDeletion,
} from "../../src/services/projects/project-deletion.js";
import {
  archiveThread,
  markThreadDeleted,
  getThread,
  getProject,
  threads,
  nextThreadPurge,
} from "@bb/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPluginThreadEventEmitter } from "../../src/services/plugins/plugin-thread-events.js";
import { reconcileDaemonReportedThreads } from "../../src/services/threads/thread-lifecycle.js";
import { runThreadLifecycleSweep } from "../../src/services/system/periodic-sweeps.js";
import {
  listQueuedThreadCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  expireArchiveUndoGrace,
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { type TestAppHarness, withTestHarness } from "../helpers/test-app.js";
import { runThreadPurges } from "../helpers/thread-purges.js";

async function remove(harness: TestAppHarness, id: string) {
  return harness.app.request(`/api/v1/threads/${id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ childThreadsConfirmed: true }),
  });
}

describe("lifecycle ownership deletion", () => {
  it.each(["parentThreadId", "lifecycleOwnerThreadId"] as const)(
    "durably marks nested %s descendants before effects and recovers after interruption",
    async (relationship) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const owner = seedThread(harness.deps, { projectId: project.id });
        const child = seedThread(harness.deps, {
          projectId: project.id,
          [relationship]: owner.id,
        });
        const nested = seedThread(harness.deps, {
          projectId: project.id,
          lifecycleOwnerThreadId: child.id,
        });
        const hidden = seedThread(harness.deps, {
          projectId: project.id,
          parentThreadId: nested.id,
          visibility: "hidden",
        });
        archiveThread(harness.db, harness.deps.hub, nested.id);
        archiveThread(harness.db, harness.deps.hub, hidden.id);
        const descendants = [owner, child, nested, hidden];
        const close = vi
          .spyOn(harness.deps.terminalSessions, "closeDeletedThreadTerminals")
          .mockImplementationOnce(() => {
            throw new Error("Interrupted");
          });
        expect((await remove(harness, owner.id)).status).toBe(500);
        close.mockRestore();
        for (const thread of descendants)
          expect(getThread(harness.db, thread.id)?.deletedAt).toEqual(
            expect.any(Number),
          );
        expect(getThread(harness.db, nested.id)?.lifecycleOwnerThreadId).toBe(
          child.id,
        );
        for (let i = 0; i < 3; i++) await runThreadLifecycleSweep(harness.deps);
        await runThreadPurges(harness.deps);
        for (const thread of descendants)
          expect(getThread(harness.db, thread.id)).toBeNull();
      });
    },
  );

  it.each([false, true])(
    "retains owner until active cross-host dependent storage is deleted (archived: %s)",
    async (archived) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const other = seedHostSession(harness.deps).host;
        const otherProject = seedProjectWithSource(harness.deps, {
          hostId: other.id,
        }).project;
        const environment = seedEnvironment(harness.deps, {
          hostId: other.id,
          projectId: otherProject.id,
        });
        const owner = seedThread(harness.deps, { projectId: project.id });
        const child = seedThread(harness.deps, {
          projectId: otherProject.id,
          lifecycleOwnerThreadId: owner.id,
          environmentId: environment.id,
          status: "active",
        });
        seedThreadRuntimeState(harness.deps, {
          environmentId: environment.id,
          threadId: child.id,
          providerThreadId: "dependent",
        });
        const nested = seedThread(harness.deps, {
          projectId: project.id,
          lifecycleOwnerThreadId: child.id,
        });
        const independent = seedThread(harness.deps, {
          projectId: project.id,
          sourceThreadId: owner.id,
          visibility: "hidden",
        });
        const sidebar = seedThread(harness.deps, {
          projectId: project.id,
          parentThreadId: owner.id,
        });
        if (archived) archiveThread(harness.db, harness.deps.hub, child.id);
        expect((await remove(harness, owner.id)).status).toBe(200);
        await runThreadPurges(harness.deps);
        expect(getThread(harness.db, nested.id)).toBeNull();
        expect(getThread(harness.db, owner.id)?.deletedAt).toEqual(
          expect.any(Number),
        );
        expect(getThread(harness.db, child.id)?.lifecycleOwnerThreadId).toBe(
          owner.id,
        );
        const command = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.storage.delete" &&
            command.threadId === child.id,
        );
        await reportQueuedCommandError(harness, command, {
          errorCode: "temporary_failure",
          errorMessage: "Disconnected",
        });
        expect(getThread(harness.db, child.id)?.lifecycleOwnerThreadId).toBe(
          owner.id,
        );
        await reconcileDaemonReportedThreads(harness.deps, {
          hostId: other.id,
          activeThreadIds: [child.id],
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          sameDaemonInstance: false,
        });
        const retry = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.storage.delete" &&
            command.threadId === child.id,
        );
        await reportQueuedCommandSuccess(harness, retry, {
          providerCheckpointId: null,
        });
        await runThreadLifecycleSweep(harness.deps);
        await runThreadPurges(harness.deps);
        expect(getThread(harness.db, owner.id)).toBeNull();
        expect(getThread(harness.db, child.id)).toBeNull();
        expect(getThread(harness.db, sidebar.id)).toBeNull();
        expect(getThread(harness.db, independent.id)).toMatchObject({
          archivedAt: null,
          deletedAt: null,
          lifecycleOwnerThreadId: null,
        });
      });
    },
  );
});

afterEach(() => {
  setPluginThreadEventEmitter(undefined);
});

describe("cross-project lifecycle ownership", () => {
  it.each(["owner", "dependent"] as const)(
    "deleting the %s project purges only threads filed there",
    async (target) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps);
        const ownerProject = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/owner-project",
        }).project;
        const dependentProject = seedProjectWithSource(harness.deps, {
          hostId: host.id,
          path: "/tmp/dependent-project",
        }).project;
        const owner = seedThread(harness.deps, { projectId: ownerProject.id });
        const child = seedThread(harness.deps, {
          projectId: dependentProject.id,
          lifecycleOwnerThreadId: owner.id,
        });
        const nested = seedThread(harness.deps, {
          projectId: ownerProject.id,
          lifecycleOwnerThreadId: child.id,
        });
        const grandchild = seedThread(harness.deps, {
          projectId: dependentProject.id,
          parentThreadId: child.id,
        });
        const sidebarChild = seedThread(harness.deps, {
          projectId: dependentProject.id,
          parentThreadId: owner.id,
        });
        const projectId =
          target === "owner" ? ownerProject.id : dependentProject.id;
        const parentChanges: Array<{
          threadId: string;
          parentThreadId: string | null;
          previousParentThreadId: string | null;
        }> = [];
        const ignore = () => {};
        setPluginThreadEventEmitter({
          emitThreadEvents: ignore,
          emitTerminalInput: ignore,
          emitHostDeleted: ignore,
          emitEnvironmentRemoved: ignore,
          emitThreadCreated: ignore,
          emitThreadActive: ignore,
          emitThreadIdle: ignore,
          emitThreadFailed: ignore,
          emitThreadArchived: ignore,
          emitThreadUnarchived: ignore,
          emitThreadParentChanged: (thread, previousParentThreadId) => {
            parentChanges.push({
              threadId: thread.id,
              parentThreadId: thread.parentThreadId,
              previousParentThreadId,
            });
          },
          emitThreadDeleted: ignore,
          emitThreadRead: ignore,
          emitInteractionPending: ignore,
          emitMessageQueued: ignore,
          emitMessageDispatched: ignore,
          emitMessageCancelled: ignore,
          emitTurnFailed: ignore,
        });
        beginProjectDeletion(harness.deps, { projectId });
        for (const thread of [owner, child, nested, grandchild, sidebarChild]) {
          expect(getThread(harness.db, thread.id)?.deletedAt).toEqual(
            thread.projectId === projectId ? expect.any(Number) : null,
          );
        }
        await runThreadPurges(harness.deps);
        expect(await advanceProjectDeletion(harness.deps, { projectId })).toBe(
          true,
        );
        expect(getProject(harness.db, projectId)).toBeNull();
        if (target === "owner") {
          expect(parentChanges).toEqual([
            {
              threadId: sidebarChild.id,
              parentThreadId: null,
              previousParentThreadId: owner.id,
            },
          ]);
          expect(getThread(harness.db, owner.id)).toBeNull();
          expect(getThread(harness.db, nested.id)).toBeNull();
          expect(
            getThread(harness.db, child.id)?.lifecycleOwnerThreadId,
          ).toBeNull();
          expect(
            getThread(harness.db, sidebarChild.id)?.parentThreadId,
          ).toBeNull();
          expect(getThread(harness.db, grandchild.id)?.parentThreadId).toBe(
            child.id,
          );
          expect(
            getProject(harness.db, dependentProject.id)?.deletedAt,
          ).toBeNull();
        } else {
          expect(parentChanges).toEqual([]);
          for (const thread of [child, grandchild, sidebarChild])
            expect(getThread(harness.db, thread.id)).toBeNull();
          expect(
            getThread(harness.db, nested.id)?.lifecycleOwnerThreadId,
          ).toBeNull();
          expect(getThread(harness.db, owner.id)?.deletedAt).toBeNull();
          expect(getProject(harness.db, ownerProject.id)?.deletedAt).toBeNull();
        }
      });
    },
  );

  it("archives cross-project dependents and requires explicit owner-first unarchive", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const ownerProject = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/archive-owner",
      }).project;
      const dependentProject = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/archive-dependent",
      }).project;
      const owner = seedThread(harness.deps, { projectId: ownerProject.id });
      const child = seedThread(harness.deps, {
        projectId: dependentProject.id,
        lifecycleOwnerThreadId: owner.id,
      });
      const post = (id: string, action: string) =>
        harness.app.request(`/api/v1/threads/${id}/${action}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
      expect((await post(owner.id, "archive-all")).status).toBe(200);
      expect(getThread(harness.db, child.id)?.archivedAt).toEqual(
        expect.any(Number),
      );
      expect((await post(child.id, "unarchive")).status).toBe(409);
      expect((await post(owner.id, "unarchive")).status).toBe(200);
      expect(getThread(harness.db, child.id)?.archivedAt).toEqual(
        expect.any(Number),
      );
      expect((await post(child.id, "unarchive")).status).toBe(200);
    });
  });
});

it("environment archival stops cross-environment lifecycle dependents on their own host", async () => {
  await withTestHarness(async (harness) => {
    const first = seedHostSession(harness.deps).host;
    const second = seedHostSession(harness.deps).host;
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: first.id,
    });
    const ownerEnvironment = seedEnvironment(harness.deps, {
      hostId: first.id,
      projectId: project.id,
    });
    const childEnvironment = seedEnvironment(harness.deps, {
      hostId: second.id,
      projectId: project.id,
    });
    const owner = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: ownerEnvironment.id,
    });
    const child = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: childEnvironment.id,
      lifecycleOwnerThreadId: owner.id,
      status: "active",
    });
    seedThreadRuntimeState(harness.deps, {
      threadId: child.id,
      environmentId: childEnvironment.id,
      providerThreadId: "dependent-archive",
    });
    const sidebarChild = seedThread(harness.deps, {
      projectId: project.id,
      parentThreadId: child.id,
      environmentId: childEnvironment.id,
    });
    const hiddenFork = seedThread(harness.deps, {
      projectId: project.id,
      sourceThreadId: child.id,
      originKind: "fork",
      visibility: "hidden",
      environmentId: childEnvironment.id,
    });
    const deleted = seedThread(harness.deps, {
      projectId: project.id,
      lifecycleOwnerThreadId: child.id,
      environmentId: childEnvironment.id,
    });
    markThreadDeleted(harness.db, harness.deps.hub, {
      threadId: deleted.id,
      deletedAt: 100,
    });
    const archivedIds = archiveEnvironmentThreads(harness.deps, {
      environment: ownerEnvironment,
    });
    expect(archivedIds).toEqual(
      expect.arrayContaining([sidebarChild.id, hiddenFork.id]),
    );
    expect(archivedIds).not.toContain(deleted.id);
    expect(getThread(harness.db, deleted.id)).toMatchObject({
      deletedAt: 100,
      archivedAt: null,
    });
    for (const descendant of [sidebarChild, hiddenFork])
      expect(getThread(harness.db, descendant.id)?.archivedAt).toEqual(
        expect.any(Number),
      );
    expect(getThread(harness.db, child.id)?.archivedAt).toEqual(
      expect.any(Number),
    );
    expireArchiveUndoGrace(harness.deps, child.id);
    await runThreadLifecycleSweep(harness.deps);
    const command = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "thread.stop" && command.threadId === child.id,
    );
    expect(command.command).toMatchObject({
      environmentId: childEnvironment.id,
    });
    await reportQueuedCommandSuccess(harness, command, {
      providerCheckpointId: null,
    });
    expect(getThread(harness.db, child.id)?.status).toBe("idle");
  });
});

it("recovers archived active threads through the periodic sweep", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "active",
    });
    seedThreadRuntimeState(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "sweep-recovery",
    });
    archiveThread(harness.db, harness.deps.hub, thread.id);
    await runThreadLifecycleSweep(harness.deps);
    expect(getThread(harness.db, thread.id)?.status).toBe("active");
    expireArchiveUndoGrace(harness.deps, thread.id);
    await runThreadLifecycleSweep(harness.deps);
    const command = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "thread.stop" && command.threadId === thread.id,
    );
    await reportQueuedCommandSuccess(harness, command, {
      providerCheckpointId: null,
    });
    expect(getThread(harness.db, thread.id)).toMatchObject({
      status: "idle",
      archivedAt: expect.any(Number),
    });
  });
});

it("detaches late links on advance without requesting storage cleanup on the dependent host", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const remote = seedHostSession(harness.deps).host;
    const ownerProject = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    }).project;
    const dependentProject = seedProjectWithSource(harness.deps, {
      hostId: remote.id,
      path: "/tmp/offline-dependent",
    }).project;
    const environment = seedEnvironment(harness.deps, {
      hostId: remote.id,
      projectId: dependentProject.id,
    });
    const owner = seedThread(harness.deps, { projectId: ownerProject.id });
    const child = seedThread(harness.deps, {
      projectId: dependentProject.id,
      environmentId: environment.id,
      lifecycleOwnerThreadId: owner.id,
      status: "active",
    });
    seedThreadRuntimeState(harness.deps, {
      threadId: child.id,
      environmentId: environment.id,
      providerThreadId: "project-cleanup",
    });
    const args = { projectId: ownerProject.id };
    beginProjectDeletion(harness.deps, args);
    expect(getThread(harness.db, child.id)?.lifecycleOwnerThreadId).toBeNull();
    harness.db
      .update(threads)
      .set({ lifecycleOwnerThreadId: owner.id, parentThreadId: owner.id })
      .where(eq(threads.id, child.id))
      .run();
    const nextPurge = () =>
      nextThreadPurge(harness.db, { excludedThreadIds: new Set() });
    expect(nextPurge()).toBeNull();
    expect(await advanceProjectDeletion(harness.deps, args)).toBe(false);
    expect(nextPurge()?.threadId).toBe(owner.id);
    await runThreadPurges(harness.deps);
    expect(await advanceProjectDeletion(harness.deps, args)).toBe(true);
    expect(getProject(harness.db, ownerProject.id)).toBeNull();
    expect(getThread(harness.db, child.id)).toMatchObject({
      status: "active",
      parentThreadId: null,
      lifecycleOwnerThreadId: null,
      deletedAt: null,
      storageDeletedAt: null,
    });
    expect(
      listQueuedThreadCommands(harness, "thread.storage.delete", child.id),
    ).toEqual([]);
    expect(getProject(harness.db, dependentProject.id)?.deletedAt).toBeNull();
  });
});
