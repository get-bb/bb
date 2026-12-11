import {
  getProject,
  getThread,
  markThreadDeleted,
  markThreadStorageDeleted,
  requestThreadPurge,
  threadPurges,
} from "@bb/db";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { setPathPluginPreserver } from "../../src/services/plugins/path-plugin-preservation.js";
import {
  HostOnlineRpcConnectionLostError,
  HostOnlineRpcTimeoutError,
  HostOnlineRpcUnavailableError,
} from "../../src/ws/hub.js";
import { runThreadPurges } from "../helpers/thread-purges.js";
import {
  advanceProjectDeletion,
  beginProjectDeletion,
} from "../../src/services/projects/project-deletion.js";
import { reconcileDaemonReportedThreads } from "../../src/services/threads/thread-lifecycle.js";
import {
  listQueuedCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it.each(["idle", "error", "active", "starting", "stopping"] as const)(
  "does not repeat completed storage deletion on reconnect for %s threads",
  async (status) => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const completed = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status,
      });
      const pending = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });
      for (const thread of [completed, pending]) {
        markThreadDeleted(harness.db, harness.deps.hub, {
          threadId: thread.id,
        });
      }
      markThreadStorageDeleted(harness.db, { threadId: completed.id });
      if (status === "idle" || status === "error") {
        requestThreadPurge(harness.db, {
          now: Date.now(),
          threadId: completed.id,
        });
      }

      await reconcileDaemonReportedThreads(harness.deps, {
        hostId: host.id,
        activeThreadIds: [],
        turnCommandThreadIds: [],
        undeliveredEventThreadIds: [],
        sameDaemonInstance: false,
      });
      const retry = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.storage.delete" &&
          command.threadId === pending.id,
      );
      const commands = listQueuedCommands(harness, "thread.storage.delete");
      await reportQueuedCommandSuccess(harness, retry, {
        providerCheckpointId: null,
      });
      expect(commands).toEqual([
        expect.objectContaining({ threadId: pending.id }),
      ]);
    });
  },
);

it("waits for a host storage path before preserving plugins and sending deletion", async () => {
  await withTestHarness(async (harness) => {
    const { deps, db } = harness;
    const host = seedHost(deps);
    const { project } = seedProjectWithSource(deps, { hostId: host.id });
    const projectId = project.id;
    const environment = seedEnvironment(deps, { hostId: host.id, projectId });
    const thread = seedThread(deps, {
      projectId,
      environmentId: environment.id,
      status: "idle",
    });
    const rpc = vi.spyOn(deps.hub, "requestHostOnlineRpc");
    const preserve = vi.fn(async () => {});
    setPathPluginPreserver(db, preserve);
    beginProjectDeletion(deps, { projectId });
    await setImmediate();
    expect(rpc).not.toHaveBeenCalled();
    expect(getThread(db, thread.id)?.storageDeletedAt).toBeNull();

    const session = seedSession(deps, host.id);
    await advanceProjectDeletion(deps, { projectId });
    const queued = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "thread.storage.delete" &&
        command.threadId === thread.id,
    );
    expect(preserve).toHaveBeenCalledWith(
      `${session.dataDir}/thread-storage/${thread.id}`,
    );
    await reportQueuedCommandSuccess(harness, queued, {
      providerCheckpointId: null,
    });
  });
});

it("finishes project deletion on the fifth host failure, excluding transport and plugin preservation failures", async () => {
  await withTestHarness(async (harness) => {
    const { deps, db } = harness;
    const { host, session } = seedHostSession(deps);
    const { project } = seedProjectWithSource(deps, { hostId: host.id });
    const projectId = project.id;
    const environment = seedEnvironment(deps, { hostId: host.id, projectId });
    const thread = seedThread(deps, {
      projectId,
      environmentId: environment.id,
      status: "idle",
    });
    const storagePath = `${session.dataDir}/thread-storage/${thread.id}`;
    const warn = vi.spyOn(deps.logger, "warn");
    const failOnHost = async (
      errorCode = "EBUSY",
      errorMessage = "mount is busy",
    ) => {
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.storage.delete" &&
          command.threadId === thread.id,
      );
      await reportQueuedCommandError(harness, queued, {
        errorCode,
        errorMessage,
      });
    };

    beginProjectDeletion(deps, { projectId });
    await failOnHost();
    for (let i = 1; i < 4; i++) {
      await advanceProjectDeletion(deps, { projectId });
      await failOnHost();
    }
    await advanceProjectDeletion(deps, { projectId });
    await failOnHost("invalid_command", "Invalid host RPC command");
    expect(getThread(db, thread.id)?.storageDeletedAt).toBeNull();
    const rpc = vi.spyOn(deps.hub, "requestHostOnlineRpc");
    rpc.mockResolvedValueOnce({
      type: "host-rpc.response",
      commandType: "thread.stop",
      requestId: "wrong-command",
      ok: false,
      errorCode: "EBUSY",
      errorMessage: "not a deletion failure",
    });
    await advanceProjectDeletion(deps, { projectId });
    await setImmediate();
    expect(getThread(db, thread.id)?.storageDeletedAt).toBeNull();
    for (const error of [
      new HostOnlineRpcUnavailableError(),
      new HostOnlineRpcConnectionLostError(),
      new HostOnlineRpcTimeoutError(),
      new Error("socket write failed"),
    ]) {
      rpc.mockRejectedValueOnce(error);
      await advanceProjectDeletion(deps, { projectId });
      await setImmediate();
      expect(getThread(db, thread.id)?.storageDeletedAt).toBeNull();
    }
    expect(rpc).toHaveBeenCalledTimes(5);
    const preserve = vi
      .fn()
      .mockRejectedValueOnce(new Error("plugin copy failed"));
    setPathPluginPreserver(db, preserve);
    await advanceProjectDeletion(deps, { projectId });
    await setImmediate();
    expect(preserve).toHaveBeenCalledWith(storagePath);
    expect(rpc).toHaveBeenCalledTimes(5);
    expect(getThread(db, thread.id)?.storageDeletedAt).toBeNull();

    await advanceProjectDeletion(deps, { projectId });
    await failOnHost();
    expect(getThread(db, thread.id)?.storageDeletedAt).toEqual(
      expect.any(Number),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: thread.id,
        storagePath,
        errorMessage: "mount is busy",
      }),
      expect.stringContaining("storage"),
    );
    await runThreadPurges(deps);
    expect(getThread(db, thread.id)).toBeNull();
    expect(await advanceProjectDeletion(deps, { projectId })).toBe(true);
    expect(getProject(db, projectId)).toBeNull();
  });
});

it("sends at most four storage deletions to a host at once", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
    });
    const deleted = Array.from({ length: 6 }, () =>
      seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      }),
    );
    for (const thread of deleted) {
      markThreadDeleted(harness.db, harness.deps.hub, { threadId: thread.id });
    }

    await reconcileDaemonReportedThreads(harness.deps, {
      hostId: host.id,
      activeThreadIds: [],
      turnCommandThreadIds: [],
      undeliveredEventThreadIds: [],
      sameDaemonInstance: false,
    });

    for (let remaining = deleted.length; remaining > 0; remaining -= 1) {
      await expect
        .poll(() => listQueuedCommands(harness, "thread.storage.delete").length)
        .toBe(Math.min(4, remaining));
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "thread.storage.delete",
      );
      await reportQueuedCommandSuccess(harness, queued, {
        providerCheckpointId: null,
      });
    }
    await expect
      .poll(() =>
        deleted.map(
          (thread) =>
            getThread(harness.db, thread.id)?.storageDeletedAt ?? null,
        ),
      )
      .not.toContain(null);
  });
});

it("retries only unfinished storage deletion while a project deletion is pending", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
    });
    const [storageGone, succeeds, fails] = Array.from({ length: 3 }, () =>
      seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      }),
    );
    markThreadDeleted(harness.db, harness.deps.hub, {
      threadId: storageGone.id,
    });
    markThreadStorageDeleted(harness.db, { threadId: storageGone.id });
    const storageDeleteThreadIds = () =>
      listQueuedCommands(harness, "thread.storage.delete")
        .map((command) =>
          command.type === "thread.storage.delete" ? command.threadId : null,
        )
        .sort();
    const queuedFor = (threadId: string) =>
      waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.storage.delete" &&
          command.threadId === threadId,
      );

    beginProjectDeletion(harness.deps, { projectId: project.id });
    const succeedsCommand = await queuedFor(succeeds.id);
    const failsCommand = await queuedFor(fails.id);
    expect(storageDeleteThreadIds()).toEqual([succeeds.id, fails.id].sort());
    expect(
      harness.db
        .select({ threadId: threadPurges.threadId })
        .from(threadPurges)
        .all(),
    ).toEqual([{ threadId: storageGone.id }]);
    await reportQueuedCommandSuccess(harness, succeedsCommand, {
      providerCheckpointId: null,
    });
    await reportQueuedCommandError(harness, failsCommand, {
      errorCode: "temporary_failure",
      errorMessage: "Host disconnected",
    });

    await advanceProjectDeletion(harness.deps, { projectId: project.id });
    const retry = await queuedFor(fails.id);
    expect(storageDeleteThreadIds()).toEqual([fails.id]);
    await reportQueuedCommandSuccess(harness, retry, {
      providerCheckpointId: null,
    });
  });
});
