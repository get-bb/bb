import {
  createEnvironment,
  createProject,
  createProjectSourceFolder,
  createThread,
  environments,
  threads,
  noopNotifier,
  updateEnvironmentMetadata,
  updateThread,
  upsertHost,
  getOwnerUserId,
} from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { eq } from "drizzle-orm";
import {
  hostDaemonServerWsMessageSchema,
  type HostDaemonServerWsMessage,
} from "@bb/host-daemon-contract";
import { describe, expect, it } from "vitest";
import { NotificationHub } from "../../src/ws/hub.js";
import { WatchInterestCoordinator } from "../../src/ws/watch-interests.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";

function setup(queries?: string[]) {
  const db = createMigratedConnection(
    queries
      ? {
          slowQueryThresholdMs: 0,
          slowQueryLogger: {
            info(fields) {
              queries.push(fields.sql);
            },
          },
        }
      : undefined,
  );
  const hub = new NotificationHub();
  const watchInterests = new WatchInterestCoordinator({ db, hub });
  const host = upsertHost(db, noopNotifier, {
    name: "test-host",
  });
  const { project, source } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  const environment = createEnvironment(db, noopNotifier, {
    providerOwnsPath: false,
    projectId: project.id,
    hostId: host.id,
    path: "/tmp/test-workspace",
    status: "ready",
  });
  return { db, environment, host, hub, project, source, watchInterests };
}

function lastDaemonMessage(socket: {
  messages: string[];
}): HostDaemonServerWsMessage {
  const message = socket.messages[socket.messages.length - 1];
  if (!message) {
    throw new Error("Expected daemon message");
  }
  return hostDaemonServerWsMessageSchema.parse(JSON.parse(message));
}

describe("WatchInterestCoordinator", () => {
  it("ref-counts duplicate workspace interests across sockets", () => {
    const { environment, host, hub } = setup();
    const daemonSocket = createMockHubSocket();
    const socketA = createMockHubSocket();
    const socketB = createMockHubSocket();
    hub.registerDaemon("session-1", host.id, daemonSocket);

    hub.subscribe(socketA, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    hub.subscribe(socketB, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    expect(daemonSocket.messages).toHaveLength(1);

    expect(lastDaemonMessage(daemonSocket)).toMatchObject({
      type: "watch-set.replace",
      workspaceTargets: [
        {
          environmentId: environment.id,
          workspaceContext: {
            workspacePath: "/tmp/test-workspace",
          },
        },
      ],
      threadStorageTargets: [],
    });

    hub.unsubscribe(socketA, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    expect(daemonSocket.messages).toHaveLength(1);
    expect(lastDaemonMessage(daemonSocket)).toMatchObject({
      type: "watch-set.replace",
      workspaceTargets: [
        {
          environmentId: environment.id,
        },
      ],
    });

    hub.unsubscribe(socketB, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    expect(daemonSocket.messages).toHaveLength(2);
    expect(lastDaemonMessage(daemonSocket)).toMatchObject({
      type: "watch-set.replace",
      workspaceTargets: [],
      threadStorageTargets: [],
    });
  });

  it("does not create watch targets for list subscriptions", () => {
    const { host, hub, watchInterests } = setup();
    const daemonSocket = createMockHubSocket();
    const socket = createMockHubSocket();
    hub.registerDaemon("session-1", host.id, daemonSocket);

    hub.subscribe(socket, { kind: "environment-list" });
    hub.subscribe(socket, { kind: "thread-list" });

    expect(daemonSocket.messages).toHaveLength(0);
    expect(watchInterests.reconcileWatchSetForHost(host.id)).toEqual({
      generation: 0,
      workspaceTargets: [],
      threadStorageTargets: [],
    });
  });

  it("releases all socket interests on socket close", () => {
    const { environment, host, hub } = setup();
    const daemonSocket = createMockHubSocket();
    const socket = createMockHubSocket();
    hub.registerDaemon("session-1", host.id, daemonSocket);

    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    hub.unregisterClient(socket);

    expect(lastDaemonMessage(daemonSocket)).toMatchObject({
      type: "watch-set.replace",
      workspaceTargets: [],
      threadStorageTargets: [],
    });
  });

  it("includes current targets in session-open watch sets", () => {
    const { environment, host, hub, watchInterests } = setup();
    const socket = createMockHubSocket();

    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });

    expect(watchInterests.reconcileWatchSetForHost(host.id)).toEqual({
      generation: 1,
      workspaceTargets: [
        {
          environmentId: environment.id,
          workspaceContext: {
            workspacePath: "/tmp/test-workspace",
          },
          mergeBaseBranch: null,
          extraFolderPaths: [],
        },
      ],
      threadStorageTargets: [],
    });
  });

  it("omits unresolved workspace targets from snapshots", () => {
    const { db, host, hub, project, watchInterests } = setup();
    const unready = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/unready",
      status: "provisioning",
    });
    const destroyed = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/destroyed",
      status: "destroyed",
    });
    const socket = createMockHubSocket();

    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: unready.id,
    });
    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: destroyed.id,
    });

    expect(
      watchInterests.reconcileWatchSetForHost(host.id).workspaceTargets,
    ).toEqual([]);
  });

  it("starts watching when a subscribed environment becomes ready", () => {
    const { db, host, hub, project } = setup();
    const daemonSocket = createMockHubSocket();
    const socket = createMockHubSocket();
    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/later-ready",
      status: "provisioning",
    });
    hub.registerDaemon("session-1", host.id, daemonSocket);

    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    expect(daemonSocket.messages).toHaveLength(0);

    db.update(environments)
      .set({ status: "ready" })
      .where(eq(environments.id, environment.id))
      .run();
    hub.notifyEnvironment(environment.id, ["status-changed"]);

    expect(lastDaemonMessage(daemonSocket)).toMatchObject({
      type: "watch-set.replace",
      workspaceTargets: [
        {
          environmentId: environment.id,
          workspaceContext: {
            workspacePath: "/tmp/later-ready",
          },
        },
      ],
      threadStorageTargets: [],
    });
  });

  it("sends each workspace's merge base and re-sends it when the merge base changes", () => {
    const { db, environment, host, hub } = setup();
    const daemonSocket = createMockHubSocket();
    const socket = createMockHubSocket();
    hub.registerDaemon("session-1", host.id, daemonSocket);
    const mergeBaseBranches = () => {
      const message = lastDaemonMessage(daemonSocket);
      if (message.type !== "watch-set.replace") {
        throw new Error("Expected watch-set.replace");
      }
      return message.workspaceTargets.map((target) => target.mergeBaseBranch);
    };

    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    expect(mergeBaseBranches()).toEqual([null]);

    db.update(environments)
      .set({ defaultBranch: "main", baseBranch: "origin/feature/base" })
      .where(eq(environments.id, environment.id))
      .run();
    hub.notifyEnvironment(environment.id, ["metadata-changed"]);
    expect(mergeBaseBranches()).toEqual(["origin/feature/base"]);

    updateEnvironmentMetadata(db, hub, environment.id, {
      mergeBaseBranch: "origin/release",
    });
    expect(mergeBaseBranches()).toEqual(["origin/release"]);

    updateEnvironmentMetadata(db, hub, environment.id, {
      mergeBaseBranch: null,
    });
    expect(mergeBaseBranches()).toEqual(["origin/feature/base"]);
  });

  it("sends each workspace's extra folders and re-sends them when the folders change", () => {
    const { db, environment, host, hub, project, source } = setup();
    const daemonSocket = createMockHubSocket();
    const socket = createMockHubSocket();
    hub.registerDaemon("session-1", host.id, daemonSocket);
    const extraFolderPaths = () => {
      const message = lastDaemonMessage(daemonSocket);
      if (message.type !== "watch-set.replace") {
        throw new Error("Expected watch-set.replace");
      }
      return message.workspaceTargets.map((target) => target.extraFolderPaths);
    };

    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    expect(extraFolderPaths()).toEqual([[]]);

    createProjectSourceFolder(db, hub, {
      projectId: project.id,
      projectSourceId: source.id,
      path: "/tmp/shared-lib",
    });
    expect(extraFolderPaths()).toEqual([["/tmp/shared-lib"]]);

    db.update(environments)
      .set({
        additionalPaths: [
          { path: "/tmp/shared-lib-copy", replaces: "/tmp/shared-lib" },
          { path: "/tmp/setup-output", replaces: null },
        ],
      })
      .where(eq(environments.id, environment.id))
      .run();
    hub.notifyEnvironment(environment.id, ["metadata-changed"]);
    expect(extraFolderPaths()).toEqual([
      ["/tmp/shared-lib-copy", "/tmp/setup-output"],
    ]);
  });

  it("does not replace a watch set when a relevant invalidation resolves identically", () => {
    const { environment, host, hub } = setup();
    const daemonSocket = createMockHubSocket();
    const socket = createMockHubSocket();
    hub.registerDaemon("session-1", host.id, daemonSocket);

    hub.subscribe(socket, {
      kind: "environment-detail",
      environmentId: environment.id,
    });
    const snapshotCount = daemonSocket.messages.length;

    hub.notifyEnvironment(environment.id, ["metadata-changed"]);

    expect(daemonSocket.messages).toHaveLength(snapshotCount);
  });

  it("resolves thread-detail subscriptions to the owning thread storage target", () => {
    const { db, environment, host, hub, project, watchInterests } = setup();
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      environmentId: environment.id,
      providerId: "codex",
    });
    const socket = createMockHubSocket();

    hub.subscribe(socket, {
      kind: "thread-detail",
      threadId: thread.id,
    });

    expect(watchInterests.reconcileWatchSetForHost(host.id)).toMatchObject({
      threadStorageTargets: [{ threadId: thread.id }],
      workspaceTargets: [],
    });
  });

  it("starts watching thread storage after a subscribed thread is attached to an environment", () => {
    const { db, environment, host, hub, project } = setup();
    const daemonSocket = createMockHubSocket();
    const socket = createMockHubSocket();
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
    });
    hub.registerDaemon("session-1", host.id, daemonSocket);

    hub.subscribe(socket, {
      kind: "thread-detail",
      threadId: thread.id,
    });
    expect(daemonSocket.messages).toHaveLength(0);

    updateThread(db, hub, thread.id, {
      environmentId: environment.id,
    });

    expect(lastDaemonMessage(daemonSocket)).toMatchObject({
      type: "watch-set.replace",
      threadStorageTargets: [{ threadId: thread.id }],
      workspaceTargets: [],
    });
  });
  it("batches a refresh while removing moved, archived and destroyed targets from their previous hosts", () => {
    const queries: string[] = [];
    const { db, environment, host, hub, project, watchInterests } =
      setup(queries);
    const otherHost = upsertHost(db, noopNotifier, { name: "other-host" });
    const otherEnvironment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: otherHost.id,
      path: "/tmp/other-workspace",
      status: "ready",
    });
    const firstDaemon = createMockHubSocket();
    const secondDaemon = createMockHubSocket();
    hub.registerDaemon("first", host.id, firstDaemon);
    hub.registerDaemon("second", otherHost.id, secondDaemon);
    const socket = createMockHubSocket();
    for (const target of [environment, otherEnvironment])
      hub.subscribe(socket, {
        kind: "environment-detail",
        environmentId: target.id,
      });
    const watched = Array.from({ length: 12 }, (_, index) =>
      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        environmentId: index % 2 === 0 ? environment.id : otherEnvironment.id,
        providerId: "test-provider",
      }),
    );
    for (const thread of watched)
      hub.subscribe(socket, {
        kind: "thread-detail",
        threadId: thread.id,
      });
    db.update(environments)
      .set({ hostId: otherHost.id, path: "/tmp/moved" })
      .where(eq(environments.id, environment.id))
      .run();
    queries.length = 0;
    hub.notifyEnvironment(environment.id, ["metadata-changed"]);
    const reads = queries.filter((sql) => sql.startsWith("select ")).length;
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(4);
    expect(lastDaemonMessage(firstDaemon)).toMatchObject({
      workspaceTargets: [],
      threadStorageTargets: [],
    });
    expect(lastDaemonMessage(secondDaemon)).toMatchObject({
      workspaceTargets: [
        {
          environmentId: environment.id,
          workspaceContext: { workspacePath: "/tmp/moved" },
        },
        { environmentId: otherEnvironment.id },
      ],
      threadStorageTargets: watched.map((thread) => ({
        threadId: thread.id,
      })),
    });
    const generation = watchInterests.reconcileWatchSetForHost(
      otherHost.id,
    ).generation;
    hub.notifyEnvironment(environment.id, ["metadata-changed"]);
    expect(
      watchInterests.reconcileWatchSetForHost(otherHost.id).generation,
    ).toBe(generation);
    db.update(threads)
      .set({ archivedAt: Date.now() })
      .where(eq(threads.id, watched[0]!.id))
      .run();
    hub.notifyThread(watched[0]!.id, ["archived-changed"]);
    expect(
      watchInterests.reconcileWatchSetForHost(otherHost.id)
        .threadStorageTargets,
    ).toHaveLength(11);
    db.update(threads)
      .set({ deletedAt: Date.now() })
      .where(eq(threads.id, watched[2]!.id))
      .run();
    hub.notifyThread(watched[2]!.id, ["thread-deleted"]);
    expect(
      watchInterests.reconcileWatchSetForHost(otherHost.id)
        .threadStorageTargets,
    ).toHaveLength(10);
    db.update(environments)
      .set({ status: "destroyed" })
      .where(eq(environments.id, otherEnvironment.id))
      .run();
    hub.notifyEnvironment(otherEnvironment.id, ["status-changed"]);
    expect(watchInterests.reconcileWatchSetForHost(otherHost.id)).toMatchObject(
      {
        workspaceTargets: [{ environmentId: environment.id }],
        threadStorageTargets: watched
          .filter((_, index) => index > 2 && index % 2 === 0)
          .map((thread) => ({ threadId: thread.id })),
      },
    );
    hub.unregisterClient(socket);
    expect(lastDaemonMessage(secondDaemon)).toMatchObject({
      workspaceTargets: [],
      threadStorageTargets: [],
    });
    db.$client.close();
  });
});
