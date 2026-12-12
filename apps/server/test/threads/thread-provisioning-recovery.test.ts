import { intendedThreadHostId } from "../../src/services/threads/dispatch-attempt.js";
import { dispatchTurnDuringReprovision } from "../../src/services/threads/thread-turn-dispatch.js";
import { requestThreadStopForCurrentState } from "../../src/services/threads/thread-lifecycle.js";
import { runEnvironmentProvisioningSweep } from "../../src/services/system/periodic-sweeps.js";
import { eq } from "drizzle-orm";
import {
  environments,
  getEnvironment,
  getLatestSessionForHost,
  getThread,
  setThreadStartupContext,
  markThreadDeleted,
  threads,
  reserveEnvironment,
} from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  type ResolvedThreadExecutionOptions,
} from "@bb/domain";
import { describe, expect, it, vi } from "vitest";
import {
  runThreadLifecycleSweep,
  runPeriodicSweeps,
} from "../../src/services/system/periodic-sweeps.js";
import {
  appendThreadProvisioningEvent,
  buildCwdBranchEntries,
} from "../../src/services/threads/thread-events.js";
import {
  saveThreadProvisionContext,
  clearThreadProvisionSchedule,
  readThreadProvisionContext,
  getThreadProvisionContext,
} from "../../src/services/threads/thread-startup-store.js";
import { createThreadStartup } from "../../src/services/threads/thread-startup-store.js";
import {
  advanceThreadProvisioning,
  requestThreadProvision,
} from "../../src/services/threads/thread-provisioning.js";
import {
  internalAuthHeaders,
  listQueuedThreadCommands,
  registerTestHostRpcCapture,
  reportNextEnvironmentAttachSuccess,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  type QueuedCommand,
} from "../helpers/commands.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedHost,
  seedSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { installFakeEnvironmentProvider } from "../helpers/environment-provider.js";
import { withTestHarness } from "../helpers/test-app.js";
import { handleDaemonSocketClosed } from "../../src/internal/session-owner-side-effects.js";
import { onDaemonSocketOpen } from "../../src/ws/daemon-protocol.js";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@bb/host-daemon-contract";
import { advanceEnvironmentProvisioning } from "../../src/services/environments/environment-engine.js";
import { runThreadPurges } from "../helpers/thread-purges.js";
import { listEvents } from "@bb/db/testing";

const THREAD_START_EXECUTION = {
  model: "gpt-5",
  serviceTier: "default",
  reasoningLevel: "medium",
  permissionMode: "accept-edits",
  source: "client/turn/requested",
} satisfies ResolvedThreadExecutionOptions;

describe("thread provisioning recovery", () => {
  it("keeps attached offline provisioning stable and repairs missing attachment state", async () =>
    withTestHarness(async (harness) => {
      const host = seedHost(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        status: "provisioning",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "starting",
      });
      const context = createThreadStartup({
        initiator: "user",
        senderThreadId: null,
        clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        environmentIntent: { type: "reuse", environmentId: environment.id },
        execution: THREAD_START_EXECUTION,
        fork: null,
        input: [],
        titleProvided: true,
        seedWithoutRun: false,
      });
      context.state.environmentId = environment.id;
      saveThreadProvisionContext({
        db: harness.db,
        replace: true,
        threadId: thread.id,
        context,
      });
      harness.db
        .update(threads)
        .set({ updatedAt: 1 })
        .where(eq(threads.id, thread.id))
        .run();
      await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
      expect(getThread(harness.db, thread.id)?.updatedAt).toBe(1);
      for (const missing of ["thread", "context"] as const) {
        if (missing === "thread") {
          harness.db
            .update(threads)
            .set({ environmentId: null })
            .where(eq(threads.id, thread.id))
            .run();
        } else {
          context.state.environmentId = null;
          saveThreadProvisionContext({
            db: harness.db,
            replace: true,
            threadId: thread.id,
            context,
          });
        }
        await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
        expect(getThread(harness.db, thread.id)?.environmentId).toBe(
          environment.id,
        );
        expect(
          getThreadProvisionContext(harness.db, thread.id)?.state.environmentId,
        ).toBe(environment.id);
      }
      reserveEnvironment(harness.db, {
        projectId: project.id,
        hostId: host.id,
        ownerThreadId: thread.id,
        environmentProviderId: "reserved-provider",
        status: "ready",
        path: "/tmp/reserved-other-workspace",
      });
      await expect(
        advanceEnvironmentProvisioning(harness.deps, {
          environmentId: environment.id,
          threadId: thread.id,
        }),
      ).rejects.toThrow("Provisioning must attach its reserved environment");
    }));

  it("marks workspace-ready thread starts interrupted instead of reissuing RPC after restart", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-start-recovery",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/thread-start-recovery",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "starting",
      });
      appendThreadProvisioningEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        provisioningId: "tpv_thread_start_recovery",
        status: "active",
        entries: buildCwdBranchEntries({
          path: "/tmp/thread-start-recovery",
          branchName: null,
          headSha: null,
        }),
      });

      await runThreadLifecycleSweep(harness.deps);

      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toEqual([]);
      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "error",
      });
      expect(
        listEvents(harness.db, { threadId: thread.id }).map(
          (event) => event.type,
        ),
      ).toEqual(["system/thread-provisioning", "system/error"]);
    });
  });

  it("does not fail a live start when provisioning advances again after dispatch", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-live-thread-start-recovery",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/live-thread-start-recovery",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "starting",
      });
      const requestedContext = createThreadStartup({
        initiator: "user",
        senderThreadId: null,
        clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        environmentIntent: {
          type: "reuse",
          environmentId: environment.id,
        },
        execution: THREAD_START_EXECUTION,
        fork: null,
        input: textInput("start after workspace ready"),
        titleProvided: true,
        seedWithoutRun: false,
      });
      const attachedContext = {
        ...requestedContext,
        state: { ...requestedContext.state, environmentId: environment.id },
      };
      const workspaceReadyEventSequence = appendThreadProvisioningEvent(
        harness.deps,
        {
          threadId: thread.id,
          environmentId: environment.id,
          provisioningId: attachedContext.state.provisioningId,
          status: "active",
          entries: buildCwdBranchEntries({
            path: "/tmp/live-thread-start-recovery",
            branchName: null,
            headSha: null,
          }),
        },
      );
      saveThreadProvisionContext({
        replace: false,
        db: harness.db,
        threadId: thread.id,
        context: {
          ...attachedContext,
          state: { ...attachedContext.state, workspaceReadyEventSequence },
        },
      });

      let startCommand: QueuedCommand | null = null;
      try {
        await runThreadLifecycleSweep(harness.deps);
        startCommand = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.start" && command.threadId === thread.id,
        );

        await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
        expect(
          listQueuedThreadCommands(harness, "thread.start", thread.id),
        ).toHaveLength(1);
        expect(getThread(harness.db, thread.id)?.status).toBe("starting");
        expect(
          listEvents(harness.db, { threadId: thread.id }).map(
            (event) => event.type,
          ),
        ).not.toContain("system/error");
      } finally {
        if (startCommand !== null) {
          await reportQueuedCommandError(harness, startCommand, {
            errorCode: "test_live_start_cleanup",
            errorMessage: "Test settled live thread start",
          });
        }
      }
    });
  });

  it("does not fail an already active thread when provisioning is advanced again", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-late-provisioning-advance",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/late-provisioning-advance",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "active",
      });
      appendThreadProvisioningEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        provisioningId: "tpv_late_provisioning_advance",
        status: "completed",
        entries: [],
      });

      await advanceThreadProvisioning(harness.deps, {
        threadId: thread.id,
      });

      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "active",
      });
      expect(
        listEvents(harness.db, { threadId: thread.id }).map(
          (event) => event.type,
        ),
      ).toEqual(["system/thread-provisioning"]);
    });
  });

  it("does not fail a thread start that settled before the first turn started event", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-settled-start-before-turn",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/settled-start-before-turn",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "starting",
      });
      const requestedContext = createThreadStartup({
        initiator: "user",
        senderThreadId: null,
        clientRequestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        environmentIntent: {
          type: "reuse",
          environmentId: environment.id,
        },
        execution: THREAD_START_EXECUTION,
        fork: null,
        input: textInput("start before first turn event"),
        titleProvided: true,
        seedWithoutRun: false,
      });
      const attachedContext = {
        ...requestedContext,
        state: { ...requestedContext.state, environmentId: environment.id },
      };
      const workspaceReadyEventSequence = appendThreadProvisioningEvent(
        harness.deps,
        {
          threadId: thread.id,
          environmentId: environment.id,
          provisioningId: attachedContext.state.provisioningId,
          status: "active",
          entries: buildCwdBranchEntries({
            path: "/tmp/settled-start-before-turn",
            branchName: null,
            headSha: null,
          }),
        },
      );
      saveThreadProvisionContext({
        replace: false,
        db: harness.db,
        threadId: thread.id,
        context: {
          ...attachedContext,
          state: { ...attachedContext.state, workspaceReadyEventSequence },
        },
      });

      await runThreadLifecycleSweep(harness.deps);
      const startCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );

      await reportQueuedCommandSuccess(harness, startCommand, {
        providerThreadId: "provider-settled-start-before-turn",
      });
      await advanceThreadProvisioning(harness.deps, {
        threadId: thread.id,
      });

      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "active",
      });
      expect(
        listEvents(harness.db, { threadId: thread.id }).map(
          (event) => event.type,
        ),
      ).not.toContain("system/error");
    });
  });

  it("starts an errored pre-start thread when retry happens after the environment is ready", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-ready-retry-after-lost-provision",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/ready-retry-after-lost-provision",
        status: "ready",
        environmentProviderId: "personal-workspace",
        environmentProviderPluginId: "bb-plugin-environment-personal-workspace",
        isGitRepo: false,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "error",
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
          input: [{ type: "text", text: "initial lost start" }],
          target: { kind: "new-turn" },
          execution: THREAD_START_EXECUTION,
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });

      let startCommand: QueuedCommand | null = null;
      try {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/send`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              input: [{ type: "text", text: "retry after ready" }],
              mode: "auto",
            }),
          },
        );

        expect(response.status).toBe(200);
        startCommand = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.start" && command.threadId === thread.id,
        );
        expect(getThread(harness.db, thread.id)?.status).toBe("active");
        expect(
          listEvents(harness.db, { threadId: thread.id }).map(
            (event) => event.type,
          ),
        ).toContain("client/turn/requested");
      } finally {
        if (startCommand !== null) {
          await reportQueuedCommandError(harness, startCommand, {
            errorCode: "test_live_start_cleanup",
            errorMessage: "Test settled live thread start",
          });
        }
      }
    });
  });

  it("reprovisions an errored pre-start thread when retry happens before the environment is ready", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-error-retry-before-late-ready",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/error-retry-before-late-ready",
        status: "error",
        environmentProviderId: "personal-workspace",
        environmentProviderPluginId: "bb-plugin-environment-personal-workspace",
        isGitRepo: false,
      });
      harness.db
        .update(environments)
        .set({ path: null, updatedAt: Date.now() })
        .where(eq(environments.id, environment.id))
        .run();
      installFakeEnvironmentProvider({
        id: "personal-workspace",
        pluginId: "bb-plugin-environment-personal-workspace",
        displayName: "Personal folder",
        requires: {
          projectCheckout: false,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        decide: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/error-retry-before-late-ready-rebuilt",
          },
        }),
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "error",
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
          input: [{ type: "text", text: "initial lost start" }],
          target: { kind: "new-turn" },
          execution: THREAD_START_EXECUTION,
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });

      let startCommand: QueuedCommand | null = null;
      try {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/send`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              input: [{ type: "text", text: "retry before ready" }],
              mode: "auto",
            }),
          },
        );

        expect(response.status).toBe(200);
        expect(getThread(harness.db, thread.id)?.status).toBe("starting");
        await reportNextEnvironmentAttachSuccess(harness, thread.id);
        startCommand = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.start" && command.threadId === thread.id,
        );

        const rebuilt = getEnvironment(
          harness.db,
          getThread(harness.db, thread.id)?.environmentId ?? "",
        );
        expect(rebuilt?.status).toBe("ready");
        expect(rebuilt?.path).toBe(
          "/tmp/error-retry-before-late-ready-rebuilt",
        );
      } finally {
        if (startCommand !== null) {
          await reportQueuedCommandError(harness, startCommand, {
            errorCode: "test_live_start_cleanup",
            errorMessage: "Test settled live thread start",
          });
        }
      }
    });
  });
});

it.each(["metadata", "workspace"])(
  "recovers %s preparation from the thread after losing process state",
  async (stage) => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-durable-start",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/durable-start",
        status: stage === "workspace" ? "provisioning" : "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "starting",
      });
      const { context: requested } = requestThreadProvision(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        author: { initiator: "user", senderThreadId: null },
        thread,
        environmentIntent: { type: "reuse", environmentId: environment.id },
        execution: THREAD_START_EXECUTION,
        fork: null,
        input: textInput("preserve this first message"),
        startedOnBehalfOf: null,
        titleProvided: true,
      });
      if (stage === "workspace") {
        const sequence = appendThreadProvisioningEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          provisioningId: requested.state.provisioningId,
          status: "active",
          entries: [],
        });
        saveThreadProvisionContext({
          db: harness.db,
          replace: false,
          threadId: thread.id,
          context: {
            ...{
              ...requested,
              state: { ...requested.state, environmentId: environment.id },
            },
            state: {
              ...{
                ...requested,
                state: { ...requested.state, environmentId: environment.id },
              }.state,
              provisionEventSequence: sequence,
            },
          },
        });
      }
      clearThreadProvisionSchedule(thread.id);
      expect(
        readThreadProvisionContext(harness.db, thread.id)?.state.provisioningId,
      ).toBe(requested.state.provisioningId);
      const advance =
        stage === "workspace"
          ? runEnvironmentProvisioningSweep(harness.deps)
          : advanceThreadProvisioning(harness.deps, { threadId: thread.id });
      if (stage === "workspace") {
        await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "environment.attach" &&
            command.environmentId === environment.id,
        );
        await reportNextEnvironmentAttachSuccess(harness, thread.id);
      }
      const command = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );
      expect(command.command).toMatchObject({
        input: textInput("preserve this first message"),
      });
      clearThreadProvisionSchedule(thread.id);
      expect(readThreadProvisionContext(harness.db, thread.id)).toBeNull();
      await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(1);
      expect(getThread(harness.db, thread.id)?.environmentId).toBe(
        environment.id,
      );
      await reportQueuedCommandError(harness, command, {
        errorCode: "test_cleanup",
        errorMessage: "test cleanup",
      });
      await advance;
    });
  },
);

it("rejects an older startup checkpoint after a new attempt has been persisted", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps, { id: "host-startup-cas" });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/startup-cas",
      status: "ready",
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      status: "starting",
    });
    const args = {
      thread,
      environmentIntent: {
        type: "reuse" as const,
        environmentId: environment.id,
      },
      execution: THREAD_START_EXECUTION,
      fork: null,
      startedOnBehalfOf: null,
      titleProvided: true,
    };
    const { context: first } = requestThreadProvision(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      author: { initiator: "user", senderThreadId: null },
      ...args,
      input: textInput("first"),
    });
    const { context: second } = requestThreadProvision(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      author: { initiator: "user", senderThreadId: null },
      ...args,
      input: textInput("second"),
    });
    saveThreadProvisionContext({
      db: harness.db,
      replace: false,
      threadId: thread.id,
      context: first,
    });
    expect(
      getThreadProvisionContext(harness.db, thread.id)?.state.provisioningId,
    ).toBe(second.state.provisioningId);
    clearThreadProvisionSchedule(thread.id);
    expect(
      readThreadProvisionContext(harness.db, thread.id)?.request.input,
    ).toEqual(textInput("second"));
  });
});

it("retries failed setup on the same environment without reallocating its workspace", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/retry-existing-setup",
      status: "error",
      environmentProviderId: "git-worktree",
      environmentProviderSelection: {
        machine: { type: "existing", hostId: host.id },
        inputs: {},
      },
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "error",
    });
    const dispatched = await dispatchTurnDuringReprovision({
      senderUserId: null,
      originPluginId: null,
      deps: harness.deps,
      thread,
      environment,
      execution: THREAD_START_EXECUTION,
      input: textInput("retry original input"),
      initiator: "user",
      senderThreadId: null,
    });
    expect(dispatched).toEqual({
      messageSequence: listEvents(harness.db, { threadId: thread.id })
        .filter((event) => event.type === "client/turn/requested")
        .at(-1)?.sequence,
    });
    const attach = await waitForQueuedCommand(
      harness,
      ({ command }) => command.type === "environment.attach",
    );
    expect(attach.command).toMatchObject({
      environmentId: environment.id,
      path: environment.path,
    });
    expect(getEnvironment(harness.db, environment.id)).toMatchObject({
      attempt: 1,
      status: "provisioning",
    });
    await reportNextEnvironmentAttachSuccess(harness, thread.id);
    const start = await waitForQueuedCommand(
      harness,
      ({ command }) => command.type === "thread.start",
    );
    expect(start.command).toMatchObject({
      input: textInput("retry original input"),
    });
    expect(getThread(harness.db, thread.id)?.environmentId).toBe(
      environment.id,
    );
    expect(getEnvironment(harness.db, environment.id)?.status).toBe("ready");
  });
});

it.each(["success", "failure"])(
  "preserves cancellation after attachment when setup later reports %s",
  async (outcome) => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/cancel-attached-setup",
        status: "provisioning",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "starting",
      });
      requestThreadProvision(harness.deps, {
        senderUserId: null,
        originPluginId: null,
        author: { initiator: "user", senderThreadId: null },
        thread,
        environmentIntent: { type: "reuse", environmentId: environment.id },
        execution: THREAD_START_EXECUTION,
        fork: null,
        input: textInput("cancel during setup"),
        startedOnBehalfOf: null,
        titleProvided: true,
      });
      await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
      const attach = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "environment.attach",
      );
      requestThreadStopForCurrentState(
        harness.deps,
        getThread(harness.db, thread.id)!,
      );
      const cancel = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "environment.attach.cancel",
      );
      await reportQueuedCommandSuccess(harness, cancel, { aborted: true });
      if (outcome === "success")
        await reportQueuedCommandSuccess(harness, attach, {
          path: environment.path!,
          isGitRepo: false,
          isWorktree: false,
          branchName: null,
          defaultBranch: null,
        });
      else
        await reportQueuedCommandError(harness, attach, {
          errorCode: "provision_cancelled",
          errorMessage: "Setup was cancelled",
        });
      expect(getThread(harness.db, thread.id)?.status).toBe("idle");
      expect(getEnvironment(harness.db, environment.id)?.status).toBe("ready");
      expect(
        listEvents(harness.db, { threadId: thread.id }).some(
          (event) => event.type === "system/error",
        ),
      ).toBe(false);
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
    });
  },
);

it("waits for the host to reconnect before recovering workspace setup", async () => {
  await withTestHarness(async (harness) => {
    const host = seedHost(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/reconnect-setup",
      status: "provisioning",
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "starting",
    });
    requestThreadProvision(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      author: { initiator: "user", senderThreadId: null },
      thread,
      environmentIntent: { type: "reuse", environmentId: environment.id },
      execution: THREAD_START_EXECUTION,
      fork: null,
      input: textInput("recover after reconnect"),
      startedOnBehalfOf: null,
      titleProvided: true,
    });
    await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
    await runEnvironmentProvisioningSweep(harness.deps);
    expect(getThread(harness.db, thread.id)?.status).toBe("starting");
    expect(getEnvironment(harness.db, environment.id)?.status).toBe(
      "provisioning",
    );
    seedSession(harness.deps, host.id);
    await runEnvironmentProvisioningSweep(harness.deps);
    const attach = await waitForQueuedCommand(
      harness,
      ({ command }) => command.type === "environment.attach",
    );
    expect(attach.command).toMatchObject({ environmentId: environment.id });
    await reportNextEnvironmentAttachSuccess(harness, thread.id);
    await waitForQueuedCommand(
      harness,
      ({ command }) => command.type === "thread.start",
    );
    expect(getEnvironment(harness.db, environment.id)?.status).toBe("ready");
  });
});

it("resumes workspace setup when the same daemon reconnects", async () => {
  await withTestHarness(async (harness) => {
    const { host, session } = seedHostSession(harness.deps, {
      id: "host-provision-reconnect",
    });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/provision-reconnect",
      status: "provisioning",
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "starting",
    });
    requestThreadProvision(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      author: { initiator: "user", senderThreadId: null },
      thread,
      environmentIntent: { type: "reuse", environmentId: environment.id },
      execution: THREAD_START_EXECUTION,
      fork: null,
      input: textInput("resume after reconnect"),
      startedOnBehalfOf: null,
      titleProvided: true,
    });
    await advanceThreadProvisioning(harness.deps, { threadId: thread.id });
    handleDaemonSocketClosed(harness.deps, { sessionId: session.id });

    const response = await harness.app.request("/internal/session/open", {
      method: "POST",
      headers: internalAuthHeaders(harness, { hostId: host.id }),
      body: JSON.stringify({
        hostId: host.id,
        instanceId: session.instanceId,
        hostName: host.name,
        hasMachineCredential: false,
        platform: "darwin",
        dataDir: "/tmp/provision-reconnect-host-data",
        localApiPort: null,
        protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
        activeThreads: [],
        openThreadWork: [],
      }),
    });
    expect(response.status).toBe(201);
    const reconnectedSession = getLatestSessionForHost(harness.db, {
      hostId: host.id,
    });
    expect(reconnectedSession).not.toBeNull();
    const socket = registerTestHostRpcCapture(harness, {
      hostId: host.id,
      sessionId: reconnectedSession!.id,
    });
    onDaemonSocketOpen(harness.deps, {
      hostId: host.id,
      sessionId: reconnectedSession!.id,
      socket,
    });

    const attach = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "environment.attach" &&
        command.environmentId === environment.id,
    );
    expect(attach.command).toMatchObject({ environmentId: environment.id });
    expect(getEnvironment(harness.db, environment.id)?.status).toBe(
      "provisioning",
    );
    await reportQueuedCommandError(harness, attach, {
      errorCode: "test_cleanup",
      errorMessage: "test cleanup",
    });
  });
});

it("keeps workspace setup waiting while the host stays disconnected", async () => {
  await withTestHarness(async (harness) => {
    const { host, session } = seedHostSession(harness.deps, {
      id: "host-provision-disconnect-grace",
    });
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/provision-disconnect-grace",
      status: "provisioning",
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "starting",
    });
    requestThreadProvision(harness.deps, {
      senderUserId: null,
      originPluginId: null,
      author: { initiator: "user", senderThreadId: null },
      thread,
      environmentIntent: { type: "reuse", environmentId: environment.id },
      execution: THREAD_START_EXECUTION,
      fork: null,
      input: textInput("survive a brief disconnect"),
      startedOnBehalfOf: null,
      titleProvided: true,
    });
    await advanceThreadProvisioning(harness.deps, { threadId: thread.id });

    vi.useFakeTimers();
    try {
      handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(getEnvironment(harness.db, environment.id)?.status).toBe(
        "provisioning",
      );
      expect(getThread(harness.db, thread.id)?.status).toBe("starting");
      harness.hub.cancelPendingDaemonDisconnect(session.id);
    } finally {
      vi.useRealTimers();
    }
  });
});

it.each(["pending", "starting"] as const)(
  "starts a follow-up after stopping %s setup before an environment attaches",
  async (status) => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/stopped-before-attachment",
        status: "ready",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        status,
      });
      const startup = {
        environmentIntent: {
          type: "reuse" as const,
          environmentId: environment.id,
        },
        fork: null,
        startedOnBehalfOf: null,
        titleProvided: true,
      };
      if (status === "pending") {
        setThreadStartupContext(harness.db, {
          threadId: thread.id,
          startupContext: JSON.stringify({ kind: "pending", ...startup }),
        });
      } else {
        requestThreadProvision(harness.deps, {
          senderUserId: null,
          originPluginId: null,
          author: { initiator: "user", senderThreadId: null },
          ...startup,
          thread,
          execution: THREAD_START_EXECUTION,
          input: textInput("cancelled initial prompt"),
        });
      }
      const stopped = await harness.app.request(
        `/api/v1/threads/${thread.id}/stop`,
        { method: "POST" },
      );
      expect(stopped.status).toBe(200);
      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: status === "pending" ? "pending" : "idle",
        environmentId: null,
      });
      expect(intendedThreadHostId(harness.deps, thread.id)).toBe(host.id);
      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input: textInput("new follow-up after stop"),
            mode: "auto",
            model: THREAD_START_EXECUTION.model,
          }),
        },
      );
      expect(response.status, await response.text()).toBe(200);
      const start = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );
      expect(start.command).toMatchObject({
        input: textInput("new follow-up after stop"),
        threadId: thread.id,
      });
      expect(getThread(harness.db, thread.id)?.environmentId).toBe(
        environment.id,
      );
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(1);
      await reportQueuedCommandError(harness, start, {
        errorCode: "test_cleanup",
        errorMessage: "Settle pending test start",
      });
    });
  },
);

it.each(["startup", "periodic"] as const)(
  "finishes deleting an unattached thread after asynchronous cleanup during %s recovery",
  async (sweep) => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        status: "starting",
      });
      const other = seedThread(harness.deps, {
        projectId: project.id,
        status: "idle",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        status: "error",
      });
      harness.db
        .update(environments)
        .set({ ownerThreadId: thread.id, teardownStatus: "running" })
        .where(eq(environments.id, environment.id))
        .run();
      markThreadDeleted(harness.db, harness.hub, { threadId: thread.id });
      await (sweep === "startup"
        ? runThreadLifecycleSweep(harness.deps)
        : runPeriodicSweeps({
            ...harness.deps,
            pluginSchedules: harness.pluginService,
            plugins: harness.pluginService,
          }));
      expect(getThread(harness.db, thread.id)).toMatchObject({
        id: thread.id,
        deletedAt: expect.any(Number),
      });
      harness.db
        .update(environments)
        .set({ status: "destroyed", teardownStatus: "removed" })
        .where(eq(environments.id, environment.id))
        .run();
      await (sweep === "startup"
        ? runThreadLifecycleSweep(harness.deps)
        : runPeriodicSweeps({
            ...harness.deps,
            pluginSchedules: harness.pluginService,
            plugins: harness.pluginService,
          }));
      await runThreadPurges(harness.deps);
      expect(getThread(harness.db, thread.id)).toBeNull();
      expect(getThread(harness.db, other.id)?.deletedAt).toBeNull();
    });
  },
);

it("preserves ask permissionEscalation across reprovision when dispatched with a senderThreadId", async () => {
  await withTestHarness(async (harness) => {
    const { host } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/reprovision-agent-sender",
      status: "error",
      environmentProviderId: "git-worktree",
      environmentProviderSelection: {
        machine: { type: "existing", hostId: host.id },
        inputs: {},
      },
    });
    const thread = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "error",
    });
    const sender = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      status: "idle",
    });

    await dispatchTurnDuringReprovision({
      originPluginId: null,
      deps: harness.deps,
      thread,
      environment,
      execution: {
        ...THREAD_START_EXECUTION,
        permissionMode: "auto",
      },
      input: textInput("agent reprovision turn"),
      initiator: "agent",
      senderThreadId: sender.id,
    });

    await reportNextEnvironmentAttachSuccess(harness, thread.id);
    const start = await waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "thread.start" && command.threadId === thread.id,
    );
    if (start.command.type !== "thread.start") {
      throw new Error("Expected thread.start");
    }
    expect(start.command.options).toMatchObject({
      permissionMode: "auto",
      permissionEscalation: "ask",
    });
  });
});
