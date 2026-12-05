import { environments, getHost, updateHost } from "@bb/db";
import { threadEnvironmentHolder, type EnvironmentStatus } from "@bb/domain";
import {
  hostDaemonServerWsMessageSchema,
  type HostDaemonServerWsMessage,
} from "@bb/host-daemon-contract";
import {
  threadListResponseSchema,
  threadResponseSchema,
} from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { makeWorkspaceStatus } from "bb-plugin-bb--git/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPluginMachineProviderBridge } from "../../src/services/plugins/plugin-machine-provider-registry.js";
import { onDaemonSocketMessage } from "../../src/ws/daemon-protocol.js";
import { installGitPluginWithHost } from "../helpers/git-plugin.js";
import { readJson } from "../helpers/json.js";
import { installMachineProvider } from "../helpers/machine-provider.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

function seedServerThread(harness: TestAppHarness, hostId: string) {
  const { host, session } = seedHostSession(harness.deps, { id: hostId });
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: null,
  });
  return { host, session, project, thread };
}

function makeHeldEnvironment(
  harness: TestAppHarness,
  args: {
    hostId: string;
    projectId: string;
    threadId: string;
    path: string;
    createdAt: number;
    status?: EnvironmentStatus;
  },
) {
  const environment = seedEnvironment(harness.deps, {
    hostId: args.hostId,
    projectId: args.projectId,
    path: args.path,
    status: args.status ?? "ready",
  });
  harness.db
    .update(environments)
    .set({
      heldBy: threadEnvironmentHolder(args.threadId),
      createdAt: args.createdAt,
    })
    .where(eq(environments.id, environment.id))
    .run();
  return environment;
}

async function readThread(harness: TestAppHarness, threadId: string) {
  const response = await harness.app.request(`/api/v1/threads/${threadId}`);
  expect(response.status).toBe(200);
  return threadResponseSchema.parse(await readJson(response));
}

function daemonMessages(socket: {
  messages: string[];
}): HostDaemonServerWsMessage[] {
  return socket.messages.map((message) =>
    hostDaemonServerWsMessageSchema.parse(JSON.parse(message)),
  );
}

function changedMessages(socket: { messages: string[] }): unknown[] {
  return socket.messages
    .map((message) => JSON.parse(message) as { type?: string })
    .filter((message) => message.type === "changed");
}

afterEach(() => {
  setPluginMachineProviderBridge(undefined);
});

describe("a thread's work environments", () => {
  it("runs no git read on a paused machine, and does not resume it, when a client asks for the status of worktrees on it", async () => {
    const server = await startTestServer();
    try {
      const { host, session, project, thread } = seedServerThread(
        server,
        "host-work-envs-paused",
      );
      const held = {
        hostId: host.id,
        projectId: project.id,
        threadId: thread.id,
      };
      const readWhileRunning = makeHeldEnvironment(server, {
        ...held,
        path: "/tmp/work-env-running",
        createdAt: 1_000,
      });
      const ready = makeHeldEnvironment(server, {
        ...held,
        path: "/tmp/work-env-ready",
        createdAt: 2_000,
      });
      const starting = makeHeldEnvironment(server, {
        ...held,
        path: "/tmp/work-env-starting",
        createdAt: 3_000,
        status: "provisioning",
      });
      const responder = await installGitPluginWithHost(server, {
        hostId: host.id,
        sessionId: session.id,
        reads: {
          status: makeWorkspaceStatus(),
          diff: {
            diff: "",
            files: "",
            mergeBaseRef: null,
            shortstat: "",
            truncated: false,
          },
        },
        handleOther: ({ command }) => {
          throw new Error(`unexpected host command ${command.type}`);
        },
      });
      const readStatus = async (keys: string[]) => {
        const response = await server.app.request(
          "/api/v1/plugins/bb--git/rpc/status",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ keys }),
          },
        );
        expect(response.status).toBe(200);
        const body = (await readJson(response)) as {
          result: Record<string, { outcome: string }>;
        };
        return Object.fromEntries(
          Object.entries(body.result).map(([key, row]) => [key, row.outcome]),
        );
      };

      await expect(readStatus([readWhileRunning.id])).resolves.toEqual({
        [readWhileRunning.id]: "available",
      });
      const gitReadsOnMachine = () =>
        responder.requests.filter(
          (request) => request.command.type === "plugin.host.call",
        ).length;
      const readsWhileRunning = gitReadsOnMachine();
      expect(readsWhileRunning).toBeGreaterThan(0);

      const resume = vi.fn(async () => ({ resource: { id: "restored" } }));
      installMachineProvider({
        resume,
        suspend: async () => ({ resource: { id: "saved" } }),
      });
      updateHost(server.db, server.hub, host.id, {
        machineProviderId: "test-machine",
        phase: "suspended",
        resource: { id: "saved" },
        suspendedAt: 1,
      });

      await expect(readStatus([ready.id, starting.id])).resolves.toEqual({
        [ready.id]: "failed",
        [starting.id]: "failed",
      });
      expect(gitReadsOnMachine()).toBe(readsWhileRunning);
      expect(resume).not.toHaveBeenCalled();
      expect(getHost(server.db, host.id)?.phase).toBe("suspended");
      responder.unregister();
    } finally {
      await server.close();
    }
  });

  it("lists the environments a thread made, the newest ready one first, on the thread and on the thread list", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, thread } = seedServerThread(
        harness,
        "host-work-envs-list",
      );
      const held = {
        hostId: host.id,
        projectId: project.id,
        threadId: thread.id,
      };
      const older = makeHeldEnvironment(harness, {
        ...held,
        path: "/tmp/work-env-older",
        createdAt: 1_000,
      });
      const newer = makeHeldEnvironment(harness, {
        ...held,
        path: "/tmp/work-env-newer",
        createdAt: 2_000,
      });
      const stillPreparing = makeHeldEnvironment(harness, {
        ...held,
        path: "/tmp/work-env-preparing",
        createdAt: 3_000,
        status: "provisioning",
      });
      makeHeldEnvironment(harness, {
        ...held,
        path: "/tmp/work-env-destroyed",
        createdAt: 4_000,
        status: "destroyed",
      });
      seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/work-env-someone-elses",
      });

      const expected = [newer.id, older.id, stillPreparing.id];
      const read = await readThread(harness, thread.id);
      expect(read.environmentId).toBeNull();
      expect(read.workEnvironmentIds).toEqual(expected);

      const listResponse = await harness.app.request(
        `/api/v1/threads?projectId=${project.id}`,
      );
      expect(listResponse.status).toBe(200);
      const list = threadListResponseSchema.parse(await readJson(listResponse));
      expect(
        list.find((entry) => entry.id === thread.id)?.workEnvironmentIds,
      ).toEqual(expected);
    });
  });

  it("leaves a thread that runs in an environment as it was, and a thread that made nothing with an empty list", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, thread } = seedServerThread(
        harness,
        "host-work-envs-bound",
      );
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/work-env-bound",
      });
      const bound = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });

      expect(await readThread(harness, bound.id)).toMatchObject({
        environmentId: environment.id,
        workEnvironmentIds: [],
      });
      expect(await readThread(harness, thread.id)).toMatchObject({
        environmentId: null,
        workEnvironmentIds: [],
      });
    });
  });

  it("watches a work environment no thread runs in once a client opens it, and delivers its file changes to that client", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, project, thread } = seedServerThread(
        harness,
        "host-work-envs-watch",
      );
      const held = {
        hostId: host.id,
        projectId: project.id,
        threadId: thread.id,
      };
      const first = makeHeldEnvironment(harness, {
        ...held,
        path: "/tmp/work-env-first",
        createdAt: 1_000,
      });
      const second = makeHeldEnvironment(harness, {
        ...held,
        path: "/tmp/work-env-second",
        createdAt: 2_000,
      });
      const daemonSocket = createMockHubSocket();
      harness.hub.registerDaemon(session.id, host.id, daemonSocket);
      const client = createMockHubSocket();

      harness.hub.subscribe(client, {
        kind: "environment-detail",
        environmentId: first.id,
      });

      const watchSets = daemonMessages(daemonSocket).filter(
        (message) => message.type === "watch-set.replace",
      );
      expect(watchSets.at(-1)).toMatchObject({
        type: "watch-set.replace",
        workspaceTargets: [
          {
            environmentId: first.id,
            workspaceContext: { workspacePath: "/tmp/work-env-first" },
          },
        ],
      });

      const send = (environmentId: string) =>
        onDaemonSocketMessage(harness.deps, {
          hostId: host.id,
          sessionId: session.id,
          socket: { close: vi.fn(), send: vi.fn() },
          message: {
            type: "environment-change",
            environmentId,
            change: "work-status-changed",
          },
        });
      send(second.id);
      expect(changedMessages(client)).toEqual([]);
      send(first.id);
      expect(changedMessages(client)).toEqual([
        {
          type: "changed",
          entity: "environment",
          id: first.id,
          changes: ["work-status-changed"],
        },
      ]);
    });
  });

  it("tells the thread's readers when an environment it made is made, becomes ready or is destroyed, and not when only its metadata changes", async () => {
    await withTestHarness(async (harness) => {
      const { host, project, thread } = seedServerThread(
        harness,
        "host-work-envs-notify",
      );
      const client = createMockHubSocket();
      harness.hub.subscribe(client, {
        kind: "thread-detail",
        threadId: thread.id,
      });
      const threadChanges = () =>
        changedMessages(client).filter(
          (message) =>
            (message as { entity?: string }).entity === "thread" &&
            (message as { changes: string[] }).changes.includes(
              "environment-changed",
            ),
        ).length;

      const environment = makeHeldEnvironment(harness, {
        hostId: host.id,
        projectId: project.id,
        threadId: thread.id,
        path: "/tmp/work-env-notify",
        createdAt: 1_000,
        status: "provisioning",
      });
      const other = makeHeldEnvironment(harness, {
        hostId: host.id,
        projectId: project.id,
        threadId: thread.id,
        path: "/tmp/work-env-notify-other",
        createdAt: 2_000,
        status: "provisioning",
      });
      harness.hub.notifyEnvironment(environment.id, ["environment-created"]);
      expect(threadChanges()).toBe(1);

      harness.hub.notifyEnvironment(environment.id, ["metadata-changed"]);
      harness.hub.notifyEnvironment(environment.id, ["work-status-changed"]);
      expect(threadChanges()).toBe(1);

      const setStatus = (status: EnvironmentStatus) => {
        harness.db
          .update(environments)
          .set({ status })
          .where(eq(environments.id, environment.id))
          .run();
        harness.hub.notifyEnvironment(environment.id, ["status-changed"]);
      };
      setStatus("ready");
      expect(threadChanges()).toBe(2);
      expect((await readThread(harness, thread.id)).workEnvironmentIds).toEqual(
        [environment.id, other.id],
      );

      setStatus("destroyed");
      expect(threadChanges()).toBe(3);
      expect((await readThread(harness, thread.id)).workEnvironmentIds).toEqual(
        [other.id],
      );
    });
  });
});
