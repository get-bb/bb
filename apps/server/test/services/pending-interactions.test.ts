import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  events as eventTable,
  listPendingInteractionsByThread,
  pendingInteractions as pendingInteractionTable,
  setPendingInteractionResolving,
} from "@bb/db";
import {
  threadScope,
  turnScope,
  type PendingInteractionCreate,
} from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import {
  disconnectImportedDaemonSessions,
  handleDaemonSocketClosed,
  handleHostRemoved,
  handleHostSessionOpened,
} from "../../src/internal/session-owner-side-effects.js";
import { finishThreadLifecycle } from "../../src/services/threads/lifecycle/finish.js";
import { onDaemonSocketOpen } from "../../src/ws/daemon-protocol.js";
import { toPendingInteraction } from "../../src/services/interactions/pending-interaction-serialization.js";
import { PendingInteractionLifecycle } from "../../src/services/interactions/pending-interactions.js";
import type { AppDeps } from "../../src/types.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedSession,
  seedStoredEvent,
  seedThread,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  createAllowForSessionResolution,
  createAllowOnceResolution,
  createCommandApprovalPayload,
  createDenyResolution,
  createFileChangeApprovalPayload,
  createPermissionGrantApprovalPayload,
  createToolUseApprovalPayload,
  createUserAnswerResolution,
  createUserQuestionPayload,
} from "../helpers/pending-interactions.js";
import { advanceUntilSettled } from "../helpers/fake-timers.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { createMockHubSocket } from "../helpers/mock-hub-socket.js";
import {
  forgetQueuedCommand,
  internalAuthHeaders,
  registerTestHostRpcCapture,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  type QueuedCommand,
} from "../helpers/commands.js";
import {
  SERVER_MOVE_FROZEN_RETRY_MS,
  setServerMoveFrozen,
} from "../../src/services/server-move/freeze-state.js";

function registerPendingInteraction(
  deps: Pick<AppDeps, "db" | "hub">,
  lifecycle: PendingInteractionLifecycle,
  interaction: PendingInteractionCreate,
) {
  seedTurnStarted(deps, {
    threadId: interaction.threadId,
    turnId: interaction.turnId,
    providerThreadId: interaction.providerThreadId,
  });
  return lifecycle.registerPendingInteraction({
    interaction,
  });
}

function seedPluginInteractionThread(deps: AppDeps, suffix: string) {
  const { host } = seedHostSession(deps, {
    id: `host-plugin-interaction-${suffix}`,
  });
  const { project } = seedProjectWithSource(deps, { hostId: host.id });
  const environment = seedEnvironment(deps, {
    hostId: host.id,
    projectId: project.id,
  });
  return seedThread(deps, {
    projectId: project.id,
    environmentId: environment.id,
  });
}

const PLUGIN_OWNER = { pluginId: "secrets" };

function requestPluginInteraction(
  deps: AppDeps,
  args: {
    threadId: string;
    name?: string;
    signal?: AbortSignal;
  },
) {
  return deps.pendingInteractions.requestPluginInteraction({
    pluginId: "secrets",
    threadId: args.threadId,
    rendererId: "secret-request",
    title: "Add secrets",
    payload: { fields: [{ name: args.name ?? "API_KEY" }] },
    presentation: {
      label: {
        pending: "Waiting for Add secrets",
        completed: "Submitted Add secrets",
      },
      icon: { glyph: "Toolbox" },
    },
    describeSubmission: null,
    timeoutMs: 10_000,
    owner: PLUGIN_OWNER,
    ...(args.signal ? { signal: args.signal } : {}),
  });
}

describe("pending interaction lifecycle", () => {
  it("announces each committed plugin prompt once without read duplicates", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(harness.deps, "pending-event");
      const emit = vi.spyOn(
        harness.pluginService.events,
        "emitInteractionPending",
      );
      const controller = new AbortController();
      try {
        const pending = requestPluginInteraction(harness.deps, {
          threadId: thread.id,
          signal: controller.signal,
        });
        const [interaction] =
          harness.deps.pendingInteractions.listPendingThreadInteractions(
            thread.id,
          );
        expect(interaction).toMatchObject({
          origin: { kind: "plugin" },
          status: "pending",
          threadId: thread.id,
        });
        expect(emit).toHaveBeenCalledExactlyOnceWith(thread, interaction);
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
        listPendingInteractionsByThread(harness.db, {
          threadId: thread.id,
        }).map(toPendingInteraction);
        expect(emit).toHaveBeenCalledTimes(1);
        controller.abort();
        await expect(pending).resolves.toMatchObject({ outcome: "cancelled" });
      } finally {
        controller.abort();
        emit.mockRestore();
      }
    });
  });

  it("holds a plugin interaction timeout while the server is moving", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(
        harness.deps,
        "frozen-timeout",
      );
      const listPending = () =>
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      vi.useFakeTimers();
      try {
        const pending = requestPluginInteraction(harness.deps, {
          threadId: thread.id,
        });
        setServerMoveFrozen(harness.db, true);
        await vi.advanceTimersByTimeAsync(10_000 + SERVER_MOVE_FROZEN_RETRY_MS);
        expect(listPending()).toMatchObject([{ status: "pending" }]);

        setServerMoveFrozen(harness.db, false);
        await expect(
          advanceUntilSettled(pending, SERVER_MOVE_FROZEN_RETRY_MS),
        ).resolves.toEqual({
          outcome: "cancelled",
          reason: "timeout",
        });
        expect(listPending()).toEqual([]);
      } finally {
        setServerMoveFrozen(harness.db, false);
        vi.useRealTimers();
      }
    });
  });

  it("returns a plugin response only through memory and persists metadata only", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(harness.deps, "memory-only");
      const pending = requestPluginInteraction(harness.deps, {
        threadId: thread.id,
      });
      const [interaction] =
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      expect(interaction?.payload.kind).toBe("plugin");

      await harness.deps.pendingInteractions.respondToPluginInteraction({
        threadId: thread.id,
        interactionId: interaction!.id,
        value: { values: { API_KEY: "sentinel-secret-value" } },
      });

      await expect(pending).resolves.toEqual({
        outcome: "submitted",
        value: { values: { API_KEY: "sentinel-secret-value" } },
      });
      const [stored] = harness.db
        .select()
        .from(pendingInteractionTable)
        .where(eq(pendingInteractionTable.id, interaction!.id))
        .all();
      expect(JSON.stringify(stored)).not.toContain("sentinel-secret-value");
      expect(stored?.resolution).toBe('{"kind":"plugin_submitted"}');
      expect(
        JSON.stringify(harness.db.select().from(eventTable).all()),
      ).not.toContain("sentinel-secret-value");
    });
  });

  it("delivers a plugin response before terminal side effects run", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(harness.deps, "delivery");
      const pending = requestPluginInteraction(harness.deps, {
        threadId: thread.id,
      });
      const [interaction] =
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      vi.spyOn(harness.hub, "notifyThread").mockImplementationOnce(() => {
        throw new Error("timeline notification failed");
      });

      await expect(
        harness.deps.pendingInteractions.respondToPluginInteraction({
          threadId: thread.id,
          interactionId: interaction!.id,
          value: { values: { API_KEY: "sentinel-secret-value" } },
        }),
      ).resolves.toMatchObject({ status: "resolved" });
      await expect(pending).resolves.toEqual({
        outcome: "submitted",
        value: { values: { API_KEY: "sentinel-secret-value" } },
      });
    });
  });

  it("persists what the plugin describes for a submitted form and nothing else", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(harness.deps, "describe");
      const describeSubmission = vi.fn((value: unknown) => ({
        title: "Added API_KEY to .env",
        detail: `- ${Object.keys((value as { values: object }).values).join(", ")}`,
        payload: { names: ["API_KEY"] },
      }));
      const pending = harness.deps.pendingInteractions.requestPluginInteraction(
        {
          pluginId: "secrets",
          threadId: thread.id,
          rendererId: "secret-request",
          title: "Add secrets",
          payload: { fields: [{ name: "API_KEY" }] },
          presentation: {
            label: { pending: "Adding secrets", completed: "Added secrets" },
            icon: { glyph: "Lock" },
          },
          describeSubmission,
          timeoutMs: 10_000,
          owner: PLUGIN_OWNER,
        },
      );
      const [interaction] =
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      expect(interaction?.payload).toMatchObject({
        kind: "plugin",
        presentation: { label: { pending: "Adding secrets" } },
      });

      const resolved =
        await harness.deps.pendingInteractions.respondToPluginInteraction({
          threadId: thread.id,
          interactionId: interaction!.id,
          value: { values: { API_KEY: "sentinel-secret-value" } },
        });
      expect(describeSubmission).toHaveBeenCalledExactlyOnceWith({
        values: { API_KEY: "sentinel-secret-value" },
      });
      expect(resolved.resolution).toEqual({
        kind: "plugin_submitted",
        description: {
          title: "Added API_KEY to .env",
          detail: "- API_KEY",
          payload: { names: ["API_KEY"] },
        },
      });
      await expect(pending).resolves.toMatchObject({ outcome: "submitted" });
      const lifecycle = harness.db
        .select()
        .from(eventTable)
        .where(eq(eventTable.threadId, thread.id))
        .all()
        .filter((row) => row.type === "system/interaction/lifecycle")
        .map((row) => JSON.parse(row.data) as { interaction: unknown });
      expect(lifecycle.at(-1)?.interaction).toMatchObject({
        payload: { kind: "plugin", presentation: { icon: { glyph: "Lock" } } },
        resolution: { description: { title: "Added API_KEY to .env" } },
      });
      expect(JSON.stringify(lifecycle)).not.toContain("sentinel-secret-value");
    });
  });

  it("rejects a concurrent submission before describing it", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(
        harness.deps,
        "concurrent-submit",
      );
      let finishDescription!: (value: { title: string }) => void;
      const describeSubmission = vi.fn(
        () =>
          new Promise<{ title: string }>((resolve) => {
            finishDescription = resolve;
          }),
      );
      const pending = harness.deps.pendingInteractions.requestPluginInteraction(
        {
          pluginId: "secrets",
          threadId: thread.id,
          rendererId: "secret-request",
          title: "Add secrets",
          payload: {},
          presentation: {
            label: { pending: "Adding secrets", completed: "Added secrets" },
            icon: { glyph: "Lock" },
          },
          describeSubmission,
          timeoutMs: 10_000,
          owner: PLUGIN_OWNER,
        },
      );
      const [interaction] =
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      const args = {
        threadId: thread.id,
        interactionId: interaction!.id,
        value: "first",
      };
      const first =
        harness.deps.pendingInteractions.respondToPluginInteraction(args);
      const second =
        harness.deps.pendingInteractions.respondToPluginInteraction({
          ...args,
          value: "second",
        });
      const rejection = expect(second).rejects.toMatchObject({ status: 409 });
      finishDescription({ title: "Added secrets" });
      await rejection;
      await expect(first).resolves.toMatchObject({ status: "resolved" });
      await expect(pending).resolves.toEqual({
        outcome: "submitted",
        value: "first",
      });
      expect(describeSubmission).toHaveBeenCalledExactlyOnceWith("first");
    });
  });

  it("keeps the completed label when describe throws", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(
        harness.deps,
        "describe-throws",
      );
      const pending = harness.deps.pendingInteractions.requestPluginInteraction(
        {
          pluginId: "secrets",
          threadId: thread.id,
          rendererId: "secret-request",
          title: "Add secrets",
          payload: {},
          presentation: {
            label: { pending: "Adding secrets", completed: "Added secrets" },
            icon: { glyph: "Lock" },
          },
          describeSubmission: () => {
            throw new Error("plugin bug");
          },
          timeoutMs: 10_000,
          owner: PLUGIN_OWNER,
        },
      );
      const [interaction] =
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      const resolved =
        await harness.deps.pendingInteractions.respondToPluginInteraction({
          threadId: thread.id,
          interactionId: interaction!.id,
          value: { values: {} },
        });
      expect(resolved.resolution).toEqual({ kind: "plugin_submitted" });
      await expect(pending).resolves.toMatchObject({ outcome: "submitted" });
    });
  });

  it("interrupts a plugin interaction when its creation side effects fail", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(harness.deps, "setup-failure");
      vi.spyOn(harness.hub, "notifyThread").mockImplementationOnce(() => {
        throw new Error("timeline notification failed");
      });

      await expect(
        Promise.resolve().then(() =>
          requestPluginInteraction(harness.deps, {
            threadId: thread.id,
          }),
        ),
      ).rejects.toThrow("timeline notification failed");
      expect(
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        ),
      ).toEqual([]);
      expect(
        listPendingInteractionsByThread(harness.db, {
          threadId: thread.id,
        }).map(toPendingInteraction),
      ).toMatchObject([{ status: "interrupted" }]);
    });
  });

  it("settles every plugin waiter before batch terminal side effects", async () => {
    await withTestHarness(async (harness) => {
      const firstThread = seedPluginInteractionThread(harness.deps, "batch-1");
      const secondThread = seedPluginInteractionThread(harness.deps, "batch-2");
      const first = requestPluginInteraction(harness.deps, {
        threadId: firstThread.id,
        name: "FIRST",
      });
      const second = requestPluginInteraction(harness.deps, {
        threadId: secondThread.id,
        name: "SECOND",
      });
      vi.spyOn(harness.hub, "notifyThread").mockImplementationOnce(() => {
        throw new Error("timeline notification failed");
      });

      expect(() =>
        harness.deps.pendingInteractions.interruptPluginInteractions("secrets"),
      ).toThrow("timeline notification failed");
      await expect(Promise.all([first, second])).resolves.toEqual([
        { outcome: "cancelled", reason: "plugin-disposed" },
        { outcome: "cancelled", reason: "plugin-disposed" },
      ]);
    });
  });

  it("includes project and pending state metadata in interaction change notifications", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-notification-metadata",
      });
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
      });
      const notifyThread = vi.spyOn(harness.hub, "notifyThread");

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-notification-metadata-1",
          providerId: "codex",
          providerThreadId: "provider-thread-notification-metadata",
          providerRequestId: "request-notification-metadata",
          payload: createCommandApprovalPayload({
            itemId: "item-notification-metadata-1",
            reason: "Needs approval",
            command: "git status",
            cwd: "/tmp/project",
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      expect(notifyThread).toHaveBeenCalledWith(
        thread.id,
        ["interactions-changed"],
        { hasPendingInteraction: true, projectId: project.id },
      );

      harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: created.interaction.id,
            resolution: createAllowOnceResolution(),
          },
        ),
      );

      expect(notifyThread).toHaveBeenCalledWith(
        thread.id,
        ["interactions-changed"],
        { hasPendingInteraction: false, projectId: project.id },
      );
    });
  });

  it("skips corrupt rows when listing pending interactions", async () => {
    await withTestHarness(async (harness) => {
      const logger = {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
      };
      const lifecycle = new PendingInteractionLifecycle({
        config: harness.deps.config,
        db: harness.db,
        hub: harness.hub,
        lifecycleDedupers: harness.deps.lifecycleDedupers,
        logger,
        machineAuth: harness.deps.machineAuth,
        threadTokens: harness.deps.threadTokens,
        providerRegistry: harness.deps.providerRegistry,
        aiServices: harness.deps.aiServices,
        pluginHostArtifacts: harness.deps.pluginHostArtifacts,
        agentSkills: harness.deps.agentSkills,
        skillTreeRegistry: harness.deps.skillTreeRegistry,
        telemetry: harness.deps.telemetry,
        terminalSessions: harness.deps.terminalSessions,
      });
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-corrupt-list",
      });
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
      });

      const corrupt = registerPendingInteraction(harness.deps, lifecycle, {
        threadId: thread.id,
        turnId: "turn-corrupt-list-1",
        providerId: "codex",
        providerThreadId: "provider-thread-corrupt-list",
        providerRequestId: "request-corrupt-list-1",
        payload: createCommandApprovalPayload({
          itemId: "item-corrupt-list-1",
          reason: "Needs approval",
          command: "git push",
          cwd: "/tmp/project",
        }),
      });
      if (corrupt.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${corrupt.reason}`,
        );
      }

      harness.db
        .update(pendingInteractionTable)
        .set({
          status: "resolved",
          resolution: "{",
          resolvedAt: Date.now(),
        })
        .where(eq(pendingInteractionTable.id, corrupt.interaction.id))
        .run();

      const valid = registerPendingInteraction(harness.deps, lifecycle, {
        threadId: thread.id,
        turnId: "turn-corrupt-list-2",
        providerId: "codex",
        providerThreadId: "provider-thread-corrupt-list",
        providerRequestId: "request-corrupt-list-2",
        payload: createCommandApprovalPayload({
          itemId: "item-corrupt-list-2",
          reason: "Needs approval",
          command: "git status",
          cwd: "/tmp/project",
        }),
      });
      if (valid.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${valid.reason}`,
        );
      }
      harness.db
        .update(pendingInteractionTable)
        .set({ status: "resolving", resolvedAt: null })
        .where(eq(pendingInteractionTable.id, corrupt.interaction.id))
        .run();

      expect(lifecycle.listPendingThreadInteractions(thread.id)).toEqual([
        valid.interaction,
      ]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          field: "resolution",
          interactionId: corrupt.interaction.id,
        }),
        "Skipping corrupt pending interaction row",
      );
      expect(() =>
        lifecycle.getThreadInteraction({
          threadId: thread.id,
          interactionId: corrupt.interaction.id,
        }),
      ).toThrow("Stored pending interaction resolution is invalid");
    });
  });

  it("resolves user-question interactions with user answers", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-user-question-answer",
      });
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
        providerId: "claude-code",
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-user-question-answer",
          providerId: "claude-code",
          providerThreadId: "provider-thread-user-question-answer",
          providerRequestId: "request-user-question-answer",
          payload: createUserQuestionPayload(),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      const answerResolution = createUserAnswerResolution({
        freeText: "Use staging until QA signs off.",
      });
      const resolving =
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: answerResolution,
        });

      expect(resolving).toMatchObject({
        id: created.interaction.id,
        resolution: answerResolution,
        status: "resolving",
      });

      const completed = harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: created.interaction.id,
            resolution: answerResolution,
          },
        ),
      );

      expect(completed).toMatchObject({
        id: created.interaction.id,
        resolution: answerResolution,
        status: "resolved",
      });
    });
  });

  it("interrupts pending user-question interactions without orphaning state", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-user-question-interrupted",
      });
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
        providerId: "claude-code",
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-user-question-interrupted",
          providerId: "claude-code",
          providerThreadId: "provider-thread-user-question-interrupted",
          providerRequestId: "request-user-question-interrupted",
          payload: createUserQuestionPayload(),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      const interrupted = harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.interruptPendingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: created.interaction.id,
            reason: "Provider exited",
          },
        ),
      );

      expect(interrupted).toMatchObject({
        id: created.interaction.id,
        resolution: null,
        status: "interrupted",
        statusReason: "Provider exited",
      });
      expect(() =>
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createUserAnswerResolution(),
        }),
      ).toThrowError(
        `Pending interaction ${created.interaction.id} is already interrupted`,
      );
    });
  });

  it("rejects reused provider request ids after the original interaction is terminal", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-terminal-dedupe",
      });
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
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-terminal-dedupe-1",
          providerId: "codex",
          providerThreadId: "provider-thread-terminal-dedupe",
          providerRequestId: "request-terminal-dedupe",
          payload: createCommandApprovalPayload({
            itemId: "item-terminal-dedupe-1",
            reason: "Needs approval",
            command: "git push",
            cwd: "/tmp/project",
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId: created.interaction.id,
        resolution: createAllowOnceResolution(),
      });
      harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: created.interaction.id,
            resolution: createAllowOnceResolution(),
          },
        ),
      );

      expect(
        registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: thread.id,
            turnId: "turn-terminal-dedupe-2",
            providerId: "codex",
            providerThreadId: "provider-thread-terminal-dedupe",
            providerRequestId: "request-terminal-dedupe",
            payload: createCommandApprovalPayload({
              itemId: "item-terminal-dedupe-2",
              reason: "Needs approval again",
              command: "git push",
              cwd: "/tmp/project",
              availableDecisions: ["allow_once", "deny"],
            }),
          },
        ),
      ).toEqual({
        outcome: "rejected",
        reason:
          "Provider request request-terminal-dedupe was already handled and cannot be reused",
      });
    });
  });

  describe("same daemon instance reconnect", () => {
    const request = {
      providerId: "codex",
      providerThreadId: "provider-thread-same-instance-reconnect",
      providerRequestId: "request-same-instance-reconnect",
    };

    function seedQuestion(harness: TestAppHarness) {
      const { host, session } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-same-instance-reconnect",
      });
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
      });
      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-same-instance-reconnect",
          ...request,
          payload: createUserQuestionPayload(),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }
      return { host, interaction: created.interaction, session, thread };
    }

    function readStatus(harness: TestAppHarness, interactionId: string) {
      return harness.db
        .select()
        .from(pendingInteractionTable)
        .where(eq(pendingInteractionTable.id, interactionId))
        .get()?.status;
    }

    function stillWaiting(threadId: string) {
      return [
        {
          threadId,
          backgroundItemIds: [],
          interactiveRequests: [{ threadId, ...request }],
        },
      ];
    }

    function isResolveFor(interactionId: string) {
      return ({ command }: QueuedCommand) =>
        command.type === "interactive.resolve" &&
        command.interactionId === interactionId;
    }

    it("keeps a question the provider still waits on", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        const opened = await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: stillWaiting(thread.id),
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });

        expect(readStatus(harness, interaction.id)).toBe("pending");
        expect(opened.endedInteractiveRequests).toEqual([]);
      });
    });

    it("interrupts a question the provider no longer waits on", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session } = seedQuestion(harness);
        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: [],
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });

        expect(readStatus(harness, interaction.id)).toBe("interrupted");
      });
    });

    it("keeps a question while the thread's buffered events are still arriving", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: [],
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [thread.id],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });

        expect(readStatus(harness, interaction.id)).toBe("pending");
      });
    });

    it("tells the connected daemon to end the wait when the server closes a question", async () => {
      await withTestHarness(async (harness) => {
        const { host, session, thread } = seedQuestion(harness);
        const socket = createMockHubSocket();
        harness.deps.hub.registerDaemon(session.id, host.id, socket);

        harness.deps.pendingInteractions.interruptPendingInteractionsForThreadIds(
          { threadIds: [thread.id], reason: "answer could not be delivered" },
        );

        expect(
          socket.messages
            .map((message) => JSON.parse(message) as { type: string })
            .filter((message) => message.type === "interactive-requests.end"),
        ).toEqual([
          {
            type: "interactive-requests.end",
            requests: [{ threadId: thread.id, ...request }],
            reason: "answer could not be delivered",
          },
        ]);
      });
    });

    it("tells the daemon to end a wait whose question the server already closed", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        harness.deps.pendingInteractions.interruptPendingInteractionsForThreadIds(
          { threadIds: [thread.id], reason: "answer could not be delivered" },
        );

        const opened = await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: stillWaiting(thread.id),
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });

        expect(readStatus(harness, interaction.id)).toBe("interrupted");
        expect(opened.endedInteractiveRequests).toEqual([
          { threadId: thread.id, ...request },
        ]);
      });
    });

    it("keeps an answer whose delivery the dropped socket cut off and re-sends it once the daemon is back", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: interaction.id,
          resolution: createUserAnswerResolution(),
        });
        const first = await waitForQueuedCommand(
          harness,
          isResolveFor(interaction.id),
        );
        const settled = vi.spyOn(
          harness.deps.pendingInteractions,
          "settleInteractiveResolveCommandResultInTransaction",
        );

        handleDaemonSocketClosed(harness.deps, { sessionId: session.id });
        harness.hub.cancelPendingDaemonDisconnect(session.id);
        await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
        forgetQueuedCommand(first);
        expect(readStatus(harness, interaction.id)).toBe("resolving");

        const opened = seedSession(harness.deps, host.id);
        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: stillWaiting(thread.id),
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: opened,
          previousSession: session,
        });
        const resend = await waitForQueuedCommand(
          harness,
          isResolveFor(interaction.id),
        );
        expect(resend.command).toMatchObject({
          resolution: createUserAnswerResolution(),
        });
        await reportQueuedCommandSuccess(harness, resend, {});

        expect(readStatus(harness, interaction.id)).toBe("resolved");
      });
    });

    it("completes an answered question whose delivery ack was lost", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session } = seedQuestion(harness);
        setPendingInteractionResolving(harness.db, {
          id: interaction.id,
          resolution: JSON.stringify(createUserAnswerResolution()),
        });

        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: [],
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });

        expect(readStatus(harness, interaction.id)).toBe("resolved");
      });
    });

    it("re-sends a saved answer the provider is still waiting for", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        setPendingInteractionResolving(harness.db, {
          id: interaction.id,
          resolution: JSON.stringify(createUserAnswerResolution()),
        });

        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: stillWaiting(thread.id),
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });

        expect(readStatus(harness, interaction.id)).toBe("resolving");
        const resend = await waitForQueuedCommand(
          harness,
          isResolveFor(interaction.id),
        );
        expect(resend.command).toMatchObject({
          resolution: createUserAnswerResolution(),
        });
      });
    });

    it("marks a re-sent answer resolved when the daemon no longer waits for it", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        setPendingInteractionResolving(harness.db, {
          id: interaction.id,
          resolution: JSON.stringify(createUserAnswerResolution()),
        });
        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: stillWaiting(thread.id),
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });
        const resend = await waitForQueuedCommand(
          harness,
          isResolveFor(interaction.id),
        );

        await reportQueuedCommandError(harness, resend, {
          errorCode: "stale_interactive_request",
          errorMessage: "no longer awaiting a provider response",
        });

        expect(readStatus(harness, interaction.id)).toBe("resolved");
      });
    });

    it("rejects a question for a turn that already ended", async () => {
      await withTestHarness(async (harness) => {
        const { thread } = seedQuestion(harness);
        seedStoredEvent(harness.deps, {
          threadId: thread.id,
          sequence: 100,
          type: "turn/completed",
          scope: turnScope("turn-same-instance-reconnect"),
          data: { status: "interrupted" },
        });

        const outcome =
          harness.deps.pendingInteractions.registerPendingInteraction({
            interaction: {
              threadId: thread.id,
              turnId: "turn-same-instance-reconnect",
              ...request,
              providerRequestId: "question-after-turn-ended",
              payload: createUserQuestionPayload(),
            },
          });

        expect(outcome.outcome).toBe("rejected");
      });
    });

    it("re-sends a saved answer the provider still waits on while the thread's buffered events are still arriving", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        setPendingInteractionResolving(harness.db, {
          id: interaction.id,
          resolution: JSON.stringify(createUserAnswerResolution()),
        });

        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: stillWaiting(thread.id),
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [thread.id],
          hostId: host.id,
          openedSession: seedSession(harness.deps, host.id),
          previousSession: session,
        });

        await waitForQueuedCommand(harness, isResolveFor(interaction.id));
      });
    });

    it("re-sends a saved answer when the daemon's socket opens after the first delivery could not reach it", async () => {
      await withTestHarness(async (harness) => {
        const { host, interaction, session, thread } = seedQuestion(harness);
        setPendingInteractionResolving(harness.db, {
          id: interaction.id,
          resolution: JSON.stringify(createUserAnswerResolution()),
        });
        const opened = seedSession(harness.deps, host.id);
        harness.deps.hub.unregisterDaemon(opened.id);
        const socketWait = vi
          .spyOn(harness.deps.hub, "waitForDaemonForHost")
          .mockResolvedValue(false);

        await handleHostSessionOpened(harness.deps, {
          activeThreads: [],
          openThreadWork: stillWaiting(thread.id),
          turnCommandThreadIds: [],
          undeliveredEventThreadIds: [],
          hostId: host.id,
          openedSession: opened,
          previousSession: session,
        });
        await vi.waitFor(() => expect(socketWait).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        socketWait.mockRestore();
        expect(readStatus(harness, interaction.id)).toBe("resolving");

        onDaemonSocketOpen(harness.deps, {
          hostId: host.id,
          sessionId: opened.id,
          socket: registerTestHostRpcCapture(harness.deps, {
            hostId: host.id,
            sessionId: opened.id,
          }),
        });

        await waitForQueuedCommand(harness, isResolveFor(interaction.id));
      });
    });
  });

  describe("host daemon restart with a new instance", () => {
    it("preserves server-side plugin interactions while interrupting provider interactions", async () => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-daemon-restart-plugin-preserved",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });
        const providerThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const pluginThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const createdProvider = registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: providerThread.id,
            turnId: "turn-daemon-restart",
            providerId: "codex",
            providerThreadId: "provider-thread-daemon-restart",
            providerRequestId: "request-daemon-restart",
            payload: createUserQuestionPayload(),
          },
        );
        if (createdProvider.outcome === "rejected") {
          throw new Error(
            `Expected provider interaction to register: ${createdProvider.reason}`,
          );
        }

        const controller = new AbortController();
        let settled = false;
        const pluginPromise = requestPluginInteraction(harness.deps, {
          threadId: pluginThread.id,
          signal: controller.signal,
        }).then((result) => {
          settled = true;
          return result;
        });

        try {
          const [pluginInteraction] =
            harness.deps.pendingInteractions.listPendingThreadInteractions(
              pluginThread.id,
            );
          expect(pluginInteraction).toBeDefined();

          const nextSession = seedSession(harness.deps, host.id, {
            instanceId: "daemon-instance-after-restart",
          });
          await handleHostSessionOpened(harness.deps, {
            activeThreads: [],
            openThreadWork: [],
            turnCommandThreadIds: [],
            undeliveredEventThreadIds: [],
            hostId: host.id,
            openedSession: nextSession,
            previousSession: session,
          });

          const providerRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(
              eq(pendingInteractionTable.id, createdProvider.interaction.id),
            )
            .get();
          expect(providerRow?.status).toBe("interrupted");

          const pluginRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(eq(pendingInteractionTable.id, pluginInteraction!.id))
            .get();
          expect(pluginRow?.status).toBe("pending");
          expect(settled).toBe(false);

          const submitted =
            await harness.deps.pendingInteractions.respondToPluginInteraction({
              threadId: pluginThread.id,
              interactionId: pluginInteraction!.id,
              value: { ok: true },
            });
          expect(submitted.status).toBe("resolved");
          await expect(pluginPromise).resolves.toMatchObject({
            outcome: "submitted",
            value: { ok: true },
          });
        } finally {
          controller.abort();
        }
      });
    });

    it("preserves a plugin interaction on an active thread when its host daemon restarts", async () => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-daemon-restart-active-plugin-preserved",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });
        const activeThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          status: "active",
        });
        const createdProvider = registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: activeThread.id,
            turnId: "turn-active-daemon-restart",
            providerId: "codex",
            providerThreadId: "provider-thread-active-daemon-restart",
            providerRequestId: "request-active-daemon-restart",
            payload: createUserQuestionPayload(),
          },
        );
        if (createdProvider.outcome === "rejected") {
          throw new Error(
            `Expected provider interaction to register: ${createdProvider.reason}`,
          );
        }

        const controller = new AbortController();
        const pluginPromise = requestPluginInteraction(harness.deps, {
          threadId: activeThread.id,
          signal: controller.signal,
        });

        try {
          const pluginInteraction = harness.deps.pendingInteractions
            .listPendingThreadInteractions(activeThread.id)
            .find((item) => item.origin?.kind === "plugin");
          expect(pluginInteraction).toBeDefined();

          const nextSession = seedSession(harness.deps, host.id, {
            instanceId: "daemon-instance-after-active-restart",
          });
          await handleHostSessionOpened(harness.deps, {
            activeThreads: [],
            openThreadWork: [],
            turnCommandThreadIds: [],
            undeliveredEventThreadIds: [],
            hostId: host.id,
            openedSession: nextSession,
            previousSession: session,
          });

          const providerRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(
              eq(pendingInteractionTable.id, createdProvider.interaction.id),
            )
            .get();
          expect(providerRow?.status).toBe("interrupted");

          const pluginRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(eq(pendingInteractionTable.id, pluginInteraction!.id))
            .get();
          expect(pluginRow?.status).toBe("pending");

          const submitted =
            await harness.deps.pendingInteractions.respondToPluginInteraction({
              threadId: activeThread.id,
              interactionId: pluginInteraction!.id,
              value: { ok: true },
            });
          expect(submitted.status).toBe("resolved");
          await expect(pluginPromise).resolves.toMatchObject({
            outcome: "submitted",
            value: { ok: true },
          });
        } finally {
          controller.abort();
        }
      });
    });

    it("preserves plugin interactions when an imported daemon session disconnects while interrupting provider interactions", async () => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-lost-connection-plugin-preserved",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });
        const providerThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const pluginThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const createdProvider = registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: providerThread.id,
            turnId: "turn-lost-connection",
            providerId: "codex",
            providerThreadId: "provider-thread-lost-connection",
            providerRequestId: "request-lost-connection",
            payload: createUserQuestionPayload(),
          },
        );
        if (createdProvider.outcome === "rejected") {
          throw new Error(
            `Expected provider interaction to register: ${createdProvider.reason}`,
          );
        }

        const controller = new AbortController();
        const pluginPromise = requestPluginInteraction(harness.deps, {
          threadId: pluginThread.id,
          signal: controller.signal,
        });
        try {
          const [pluginInteraction] =
            harness.deps.pendingInteractions.listPendingThreadInteractions(
              pluginThread.id,
            );
          expect(pluginInteraction).toBeDefined();

          disconnectImportedDaemonSessions(harness.deps, {
            sessions: [{ hostId: host.id, id: session.id }],
          });

          const providerRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(
              eq(pendingInteractionTable.id, createdProvider.interaction.id),
            )
            .get();
          expect(providerRow?.status).toBe("interrupted");

          const pluginRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(eq(pendingInteractionTable.id, pluginInteraction!.id))
            .get();
          expect(pluginRow?.status).toBe("pending");

          const submitted =
            await harness.deps.pendingInteractions.respondToPluginInteraction({
              threadId: pluginThread.id,
              interactionId: pluginInteraction!.id,
              value: { ok: true },
            });
          expect(submitted.status).toBe("resolved");
          await expect(pluginPromise).resolves.toMatchObject({
            outcome: "submitted",
            value: { ok: true },
          });
        } finally {
          controller.abort();
        }
      });
    });

    it("preserves plugin interactions when a provider process exits on the thread", async () => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-provider-exit-plugin-preserved",
        });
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
        const createdProvider = registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: thread.id,
            turnId: "turn-provider-exit",
            providerId: "codex",
            providerThreadId: "provider-thread-provider-exit",
            providerRequestId: "request-provider-exit",
            payload: createUserQuestionPayload(),
          },
        );
        if (createdProvider.outcome === "rejected") {
          throw new Error(
            `Expected provider interaction to register: ${createdProvider.reason}`,
          );
        }

        const controller = new AbortController();
        const pluginPromise = requestPluginInteraction(harness.deps, {
          threadId: thread.id,
          signal: controller.signal,
        });
        try {
          const pluginInteraction = harness.deps.pendingInteractions
            .listPendingThreadInteractions(thread.id)
            .find((item) => item.origin?.kind === "plugin");
          expect(pluginInteraction).toBeDefined();

          const response = await harness.app.request(
            "/internal/session/events",
            {
              method: "POST",
              headers: internalAuthHeaders(harness),
              body: JSON.stringify({
                sessionId: session.id,
                eventGroups: groupHostDaemonEvents([
                  {
                    threadId: thread.id,
                    event: {
                      type: "system/error",
                      threadId: thread.id,
                      scope: threadScope(),
                      code: "provider_process_exited",
                      message: "Provider process exited",
                    },
                  },
                ]),
              }),
            },
          );
          expect(response.status).toBe(200);

          const providerRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(
              eq(pendingInteractionTable.id, createdProvider.interaction.id),
            )
            .get();
          expect(providerRow?.status).toBe("interrupted");

          const pluginRow = harness.db
            .select()
            .from(pendingInteractionTable)
            .where(eq(pendingInteractionTable.id, pluginInteraction!.id))
            .get();
          expect(pluginRow?.status).toBe("pending");

          const submitted =
            await harness.deps.pendingInteractions.respondToPluginInteraction({
              threadId: thread.id,
              interactionId: pluginInteraction!.id,
              value: { ok: true },
            });
          expect(submitted.status).toBe("resolved");
          await expect(pluginPromise).resolves.toMatchObject({
            outcome: "submitted",
            value: { ok: true },
          });
        } finally {
          controller.abort();
        }
      });
    });

    it("still interrupts plugin interactions on host removal, manual stop, and server restart", async () => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: "host-full-interruption-check",
        });
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });

        const manualStopThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const manualStopPromise = requestPluginInteraction(harness.deps, {
          threadId: manualStopThread.id,
        });
        await finishThreadLifecycle(harness.deps, {
          threadId: manualStopThread.id,
          thread: manualStopThread,
          previousStatus: "active",
          statusChanged: false,
          refusal: null,
          stopRoute: "none",
          effects: [
            { kind: "end-pending-interactions", reason: "manual-stop" },
          ],
        });
        await expect(manualStopPromise).resolves.toMatchObject({
          outcome: "cancelled",
        });

        const serverRestartThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const serverRestartPromise = requestPluginInteraction(harness.deps, {
          threadId: serverRestartThread.id,
        });
        await finishThreadLifecycle(harness.deps, {
          threadId: serverRestartThread.id,
          thread: serverRestartThread,
          previousStatus: "active",
          statusChanged: false,
          refusal: null,
          stopRoute: "none",
          effects: [
            { kind: "end-pending-interactions", reason: "server-restarted" },
          ],
        });
        await expect(serverRestartPromise).resolves.toMatchObject({
          outcome: "cancelled",
        });

        const hostRemovedThread = seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });
        const hostRemovedPromise = requestPluginInteraction(harness.deps, {
          threadId: hostRemovedThread.id,
        });
        handleHostRemoved(harness.deps, {
          hostId: host.id,
          sessionId: session.id,
        });
        await expect(hostRemovedPromise).resolves.toMatchObject({
          outcome: "cancelled",
        });
      });
    });
  });

  it("rejects active provider request reuse with a different payload", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-reconnect-payload-mismatch",
      });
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
      });
      const baseInteraction: PendingInteractionCreate = {
        threadId: thread.id,
        turnId: "turn-reconnect-payload-mismatch",
        providerId: "codex",
        providerThreadId: "provider-thread-reconnect-payload-mismatch",
        providerRequestId: "request-reconnect-payload-mismatch",
        payload: createCommandApprovalPayload({
          itemId: "item-reconnect-payload-mismatch",
          reason: "Needs approval",
          command: "git push",
          cwd: "/tmp/project",
        }),
      };

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        baseInteraction,
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      expect(
        registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            ...baseInteraction,
            payload: createCommandApprovalPayload({
              itemId: "item-reconnect-payload-mismatch",
              reason: "Different approval",
              command: "git push",
              cwd: "/tmp/project",
            }),
          },
        ),
      ).toEqual({
        outcome: "rejected",
        reason:
          "Provider request request-reconnect-payload-mismatch is already awaiting a different interaction payload",
      });
    });
  });

  it("rejects interactions from providers that do not own the thread", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-provider-mismatch",
      });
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
        providerId: "codex",
      });

      expect(
        registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: thread.id,
            turnId: "turn-provider-mismatch",
            providerId: "claude-code",
            providerThreadId: "provider-thread-provider-mismatch",
            providerRequestId: "request-provider-mismatch",
            payload: createCommandApprovalPayload({
              itemId: "item-provider-mismatch",
              reason: "Needs approval",
              command: "git push",
              cwd: "/tmp/project",
              availableDecisions: ["allow_once", "deny"],
            }),
          },
        ),
      ).toEqual({
        outcome: "rejected",
        reason: `Thread ${thread.id} belongs to provider codex, not claude-code`,
      });
    });
  });

  it("treats reordered permission grants as idempotent resolution retries", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-idempotent-permissions",
      });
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
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-idempotent-permissions",
          providerId: "codex",
          providerThreadId: "provider-thread-idempotent-permissions",
          providerRequestId: "request-idempotent-permissions",
          payload: createPermissionGrantApprovalPayload({
            itemId: "item-idempotent-permissions",
            reason: "Needs workspace access",
            toolName: "Bash",
            permissions: {
              network: null,
              fileSystem: {
                read: ["/tmp/project/a", "/tmp/project/b"],
                write: ["/tmp/project/c", "/tmp/project/d"],
              },
            },
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      const firstResolution =
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createAllowOnceResolution({
            network: null,
            fileSystem: {
              read: ["/tmp/project/a", "/tmp/project/b"],
              write: ["/tmp/project/c", "/tmp/project/d"],
            },
          }),
        });
      expect(firstResolution.status).toBe("resolving");

      const retryResolution =
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createAllowOnceResolution({
            network: null,
            fileSystem: {
              read: ["/tmp/project/b", "/tmp/project/a"],
              write: ["/tmp/project/d", "/tmp/project/c"],
            },
          }),
        });

      expect(retryResolution).toMatchObject({
        id: created.interaction.id,
        status: "resolving",
        resolution: firstResolution.resolution,
      });
      const resolvingRow = harness.db
        .select()
        .from(pendingInteractionTable)
        .where(eq(pendingInteractionTable.id, created.interaction.id))
        .get();
      expect(resolvingRow).toMatchObject({
        status: "resolving",
        resolution: JSON.stringify(firstResolution.resolution),
      });

      const completed = harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: created.interaction.id,
            resolution: createAllowOnceResolution({
              network: null,
              fileSystem: {
                read: ["/tmp/project/a", "/tmp/project/b"],
                write: ["/tmp/project/c", "/tmp/project/d"],
              },
            }),
          },
        ),
      );
      expect(completed?.status).toBe("resolved");
      const resolvedRow = harness.db
        .select()
        .from(pendingInteractionTable)
        .where(eq(pendingInteractionTable.id, created.interaction.id))
        .get();
      expect(resolvedRow).toMatchObject({
        status: "resolved",
      });
    });
  });

  it("rejects permission allow resolutions that grant nothing", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-empty-grant",
      });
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
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-empty-grant",
          providerId: "codex",
          providerThreadId: "provider-thread-empty-grant",
          providerRequestId: "request-empty-grant",
          payload: createPermissionGrantApprovalPayload({
            itemId: "item-empty-grant",
            reason: "Needs network access",
            toolName: "WebFetch",
            permissions: {
              network: { enabled: true },
              fileSystem: null,
            },
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      expect(() =>
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createAllowForSessionResolution({
            network: null,
            fileSystem: null,
          }),
        }),
      ).toThrow(
        "Allowed permission resolutions must grant at least one permission",
      );

      expect(
        harness.deps.pendingInteractions.getThreadInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
        }).status,
      ).toBe("pending");
    });
  });

  it("accepts tool-use approvals without a timeline item of their own", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-tool-use",
      });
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
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-tool-use",
          providerId: "codex",
          providerThreadId: "provider-thread-tool-use",
          providerRequestId: "request-tool-use",
          payload: createToolUseApprovalPayload({ itemId: "mcp-call-1" }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }
      const itemEventsFor = () =>
        harness.db
          .select()
          .from(eventTable)
          .where(eq(eventTable.threadId, thread.id))
          .all()
          .filter((row) => row.type.startsWith("item/"));
      expect(itemEventsFor()).toEqual([]);

      expect(
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createDenyResolution(),
        }),
      ).toEqual(
        expect.objectContaining({
          status: "resolving",
          resolution: expect.objectContaining({ decision: "deny" }),
        }),
      );
      expect(itemEventsFor()).toEqual([]);
    });
  });

  it("appends one interaction lifecycle event per status change, paired with the resolution, for every kind", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-lifecycle-event",
      });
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
      });
      const lifecycleEvents = () =>
        harness.db
          .select()
          .from(eventTable)
          .where(eq(eventTable.threadId, thread.id))
          .all()
          .filter((row) => row.type === "system/interaction/lifecycle")
          .map((row) => ({
            scope:
              row.scopeKind === "turn"
                ? { kind: "turn", turnId: row.turnId }
                : { kind: "thread" },
            interaction: JSON.parse(row.data).interaction,
          }));

      const grant = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-lifecycle",
          providerId: "codex",
          providerThreadId: "provider-thread-lifecycle",
          providerRequestId: "request-lifecycle-grant",
          payload: createPermissionGrantApprovalPayload({
            itemId: "item-grant",
          }),
        },
      );
      if (grant.outcome === "rejected") {
        throw new Error(`Expected registration to succeed: ${grant.reason}`);
      }
      const resolution = createAllowForSessionResolution({
        network: null,
        fileSystem: null,
      });
      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId: grant.interaction.id,
        resolution,
      });
      harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: grant.interaction.id,
            resolution,
          },
        ),
      );

      expect(lifecycleEvents()).toEqual([
        {
          scope: { kind: "turn", turnId: "turn-lifecycle" },
          interaction: expect.objectContaining({
            id: grant.interaction.id,
            status: "pending",
            statusReason: null,
            origin: {
              kind: "provider",
              providerId: "codex",
              providerRequestId: "request-lifecycle-grant",
            },
            payload: {
              kind: "approval",
              reason: "Grant permission",
              subject: expect.objectContaining({
                kind: "permission_grant",
                itemId: "item-grant",
              }),
            },
            resolution: null,
          }),
        },
        {
          scope: { kind: "turn", turnId: "turn-lifecycle" },
          interaction: expect.objectContaining({
            id: grant.interaction.id,
            status: "resolving",
            resolution,
          }),
        },
        {
          scope: { kind: "turn", turnId: "turn-lifecycle" },
          interaction: expect.objectContaining({
            id: grant.interaction.id,
            status: "resolved",
            resolution,
          }),
        },
      ]);
      expect(lifecycleEvents()[0]?.interaction.payload).not.toHaveProperty(
        "availableDecisions",
      );

      const questionPayload = createUserQuestionPayload();
      const question = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-lifecycle",
          providerId: "codex",
          providerThreadId: "provider-thread-lifecycle",
          providerRequestId: "request-lifecycle-question",
          payload: questionPayload,
        },
      );
      if (question.outcome === "rejected") {
        throw new Error(`Expected registration to succeed: ${question.reason}`);
      }
      const answer = createUserAnswerResolution({ freeText: "Ship it." });
      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId: question.interaction.id,
        resolution: answer,
      });
      harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          { interactionId: question.interaction.id, resolution: answer },
        ),
      );
      expect(
        lifecycleEvents()
          .filter((event) => event.interaction.id === question.interaction.id)
          .map((event) => ({ scope: event.scope, ...event.interaction })),
      ).toEqual([
        {
          scope: { kind: "turn", turnId: "turn-lifecycle" },
          id: question.interaction.id,
          status: "pending",
          statusReason: null,
          origin: {
            kind: "provider",
            providerId: "codex",
            providerRequestId: "request-lifecycle-question",
          },
          payload: questionPayload,
          resolution: null,
        },
        expect.objectContaining({ status: "resolving", resolution: answer }),
        expect.objectContaining({ status: "resolved", resolution: answer }),
      ]);

      const pending = requestPluginInteraction(harness.deps, {
        threadId: thread.id,
        name: "SENTINEL_FIELD",
      });
      const [pluginInteraction] =
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        );
      await harness.deps.pendingInteractions.respondToPluginInteraction({
        threadId: thread.id,
        interactionId: pluginInteraction!.id,
        value: { values: { API_KEY: "x" } },
      });
      await pending;
      const pluginEvents = lifecycleEvents().filter(
        (event) => event.interaction.id === pluginInteraction!.id,
      );
      expect(pluginEvents.map((event) => event.interaction.status)).toEqual([
        "pending",
        "resolved",
      ]);
      expect(pluginEvents[0]).toEqual({
        scope: { kind: "thread" },
        interaction: {
          id: pluginInteraction!.id,
          status: "pending",
          statusReason: null,
          origin: {
            kind: "plugin",
            pluginId: "secrets",
            rendererId: "secret-request",
          },
          payload: {
            kind: "plugin",
            title: "Add secrets",
            presentation: {
              label: {
                pending: "Waiting for Add secrets",
                completed: "Submitted Add secrets",
              },
              icon: { glyph: "Toolbox" },
            },
          },
          resolution: null,
        },
      });
      expect(JSON.stringify(pluginEvents)).not.toContain("SENTINEL_FIELD");
      expect(pluginEvents[1]?.interaction.resolution).toEqual({
        kind: "plugin_submitted",
      });
    });
  });

  it("writes a command approval's lifecycle record before its item at every status that touches the item", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-item-order",
      });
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
      });
      const writes = () =>
        harness.db
          .select()
          .from(eventTable)
          .where(eq(eventTable.threadId, thread.id))
          .orderBy(eventTable.sequence)
          .all()
          .filter(
            (row) =>
              row.type === "system/interaction/lifecycle" ||
              row.type.startsWith("item/"),
          )
          .map((row) => ({
            type: row.type,
            turnId: row.turnId,
            environmentId: row.environmentId,
            providerThreadId: row.providerThreadId,
          }));
      const lifecycle = {
        type: "system/interaction/lifecycle",
        turnId: "turn-item-order",
        environmentId: environment.id,
        providerThreadId: null,
      };
      const item = (type: "item/started" | "item/completed") => ({
        type,
        turnId: "turn-item-order",
        environmentId: environment.id,
        providerThreadId: "provider-thread-item-order",
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-item-order",
          providerId: "codex",
          providerThreadId: "provider-thread-item-order",
          providerRequestId: "request-item-order",
          payload: createCommandApprovalPayload({ itemId: "item-order" }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(`Expected registration to succeed: ${created.reason}`);
      }
      expect(writes()).toEqual([lifecycle, item("item/started")]);

      const resolution = createDenyResolution();
      harness.deps.pendingInteractions.resolvePendingInteraction({
        threadId: thread.id,
        interactionId: created.interaction.id,
        resolution,
      });
      expect(writes().slice(2)).toEqual([lifecycle]);

      harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: created.interaction.id,
            resolution,
          },
        ),
      );
      expect(writes().slice(3)).toEqual([lifecycle, item("item/completed")]);
    });
  });

  it("leaves a withdrawn approval's item for the provider to settle", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-withdrawn",
      });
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
      });
      const writes = () =>
        harness.db
          .select()
          .from(eventTable)
          .where(eq(eventTable.threadId, thread.id))
          .orderBy(eventTable.sequence)
          .all()
          .filter(
            (row) =>
              row.type === "system/interaction/lifecycle" ||
              row.type.startsWith("item/"),
          )
          .map((row) => row.type);
      const request = {
        threadId: thread.id,
        turnId: "turn-withdrawn",
        providerId: "codex",
        providerThreadId: "provider-thread-withdrawn",
        providerRequestId: "request-withdrawn",
      };
      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          ...request,
          payload: createCommandApprovalPayload({ itemId: "item-withdrawn" }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(`Expected registration to succeed: ${created.reason}`);
      }

      const withdrawn =
        harness.deps.pendingInteractions.interruptWithdrawnProviderRequest({
          ...request,
          reason: "The agent stopped waiting for this answer",
        });

      expect(withdrawn).toMatchObject({
        id: created.interaction.id,
        status: "interrupted",
      });
      expect(writes()).toEqual([
        "system/interaction/lifecycle",
        "item/started",
        "system/interaction/lifecycle",
      ]);
      expect(
        harness.deps.pendingInteractions.listPendingThreadInteractions(
          thread.id,
        ),
      ).toEqual([]);
    });
  });

  it("carries a provider's plugin-defined request to the plugin form and its answer back as a request answer", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-plugin-request",
      });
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
        providerId: "acp-grok",
      });

      const request = {
        threadId: thread.id,
        turnId: "turn-plugin-request",
        providerId: "acp-grok",
        providerThreadId: "provider-thread-plugin-request",
        providerRequestId: "request-plugin-request",
        payload: {
          kind: "secrets/secret-request" as const,
          title: "Add a token",
          data: { fields: ["SENTINEL_TOKEN"] },
        },
      };
      expect(
        registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          request,
        ),
      ).toEqual({
        outcome: "rejected",
        reason: expect.stringContaining('Plugin "secrets" is not loaded'),
      });
      harness.deps.pendingInteractions.setPluginDirectory({
        isLoaded: (pluginId) => pluginId === "secrets",
      });
      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        request,
      );
      if (created.outcome === "rejected") {
        throw new Error(`Expected registration to succeed: ${created.reason}`);
      }

      const oversized = { blob: "x".repeat(64 * 1024) };
      await expect(
        harness.deps.pendingInteractions.respondToInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          value: oversized,
        }),
      ).rejects.toThrow(
        expect.objectContaining({
          status: 413,
          message: "Interaction response exceeds 64 KiB",
        }),
      );
      expect(() =>
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: { kind: "request_answer", value: oversized },
        }),
      ).toThrow(
        expect.objectContaining({
          status: 413,
          message: "Interaction response exceeds 64 KiB",
        }),
      );

      expect(() =>
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createDenyResolution(),
        }),
      ).toThrow("Only a request answer can resolve a plugin request");
      expect(() =>
        harness.deps.pendingInteractions.cancelPluginInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          reason: "user",
        }),
      ).toThrow("stop the turn instead");

      const answer = { kind: "request_answer", value: { TOKEN: "sentinel-x" } };
      const responding =
        await harness.deps.pendingInteractions.respondToInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          value: { TOKEN: "sentinel-x" },
        });
      expect(responding).toMatchObject({
        id: created.interaction.id,
        status: "resolving",
        resolution: answer,
      });
      const completed = harness.db.transaction((tx) =>
        harness.deps.pendingInteractions.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: created.interaction.id,
            resolution: {
              kind: "request_answer",
              value: { TOKEN: "sentinel-x" },
            },
          },
        ),
      );
      expect(completed).toMatchObject({
        status: "resolved",
        resolution: answer,
      });

      const lifecycle = harness.db
        .select()
        .from(eventTable)
        .where(eq(eventTable.threadId, thread.id))
        .all()
        .filter((row) => row.type === "system/interaction/lifecycle")
        .map((row) => JSON.parse(row.data).interaction);
      expect(lifecycle.map((record) => record.status)).toEqual([
        "pending",
        "resolving",
        "resolved",
      ]);
      expect(lifecycle[2]).toMatchObject({
        payload: { kind: "secrets/secret-request", title: "Add a token" },
        resolution: { kind: "request_answer" },
      });
      expect(JSON.stringify(lifecycle)).not.toContain("SENTINEL_TOKEN");
      expect(JSON.stringify(lifecycle)).not.toContain("sentinel-x");
    });
  });

  it("allows command session approvals when no BB session grant was requested", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-command-opaque-session",
      });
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
        providerId: "acp-opencode",
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-command-opaque-session",
          providerId: "acp-opencode",
          providerThreadId: "provider-thread-command-opaque-session",
          providerRequestId: "request-command-opaque-session",
          payload: createCommandApprovalPayload({
            itemId: "item-command-opaque-session",
            reason: "Needs provider-side session approval",
            command: "cd backend && pnpm test",
            sessionGrant: null,
            availableDecisions: ["allow_once", "allow_for_session", "deny"],
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      expect(
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createAllowForSessionResolution(null),
        }),
      ).toEqual(
        expect.objectContaining({
          status: "resolving",
          resolution: {
            decision: "allow_for_session",
            grantedPermissions: null,
          },
        }),
      );
    });
  });

  it("rejects narrowed command session approval grants", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-narrowed-command-grant",
      });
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
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-narrowed-command-grant",
          providerId: "codex",
          providerThreadId: "provider-thread-narrowed-command-grant",
          providerRequestId: "request-narrowed-command-grant",
          payload: createCommandApprovalPayload({
            itemId: "item-narrowed-command-grant",
            reason: "Needs network and file access",
            command: "curl https://example.com > out.txt",
            sessionGrant: {
              network: { enabled: true },
              fileSystem: {
                read: [],
                write: ["/tmp/project"],
              },
            },
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      expect(() =>
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createAllowForSessionResolution({
            network: { enabled: true },
            fileSystem: null,
          }),
        }),
      ).toThrow(
        "Command and file-change session approvals must grant the requested session permissions exactly",
      );
    });
  });

  it("rejects session command approvals without granted permissions", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-null-session-grant",
      });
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
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-null-session-grant",
          providerId: "codex",
          providerThreadId: "provider-thread-null-session-grant",
          providerRequestId: "request-null-session-grant",
          payload: createCommandApprovalPayload({
            itemId: "item-null-session-grant",
            reason: "Needs network",
            command: "curl https://example.com",
            sessionGrant: {
              network: { enabled: true },
              fileSystem: null,
            },
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      expect(() =>
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createAllowForSessionResolution(null),
        }),
      ).toThrow(
        "Session approval resolutions must include granted permissions",
      );
    });
  });

  it("rejects file-change approvals that try to grant write-scope permissions", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-file-change-grant",
      });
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
      });

      const created = registerPendingInteraction(
        harness.deps,
        harness.deps.pendingInteractions,
        {
          threadId: thread.id,
          turnId: "turn-file-change-grant",
          providerId: "codex",
          providerThreadId: "provider-thread-file-change-grant",
          providerRequestId: "request-file-change-grant",
          payload: createFileChangeApprovalPayload({
            itemId: "item-file-change-grant",
            reason: "Needs file write approval",
            writeScope: "/tmp/project",
            availableDecisions: ["allow_once", "allow_for_session", "deny"],
          }),
        },
      );
      if (created.outcome === "rejected") {
        throw new Error(
          `Expected interaction registration to succeed: ${created.reason}`,
        );
      }

      expect(() =>
        harness.deps.pendingInteractions.resolvePendingInteraction({
          threadId: thread.id,
          interactionId: created.interaction.id,
          resolution: createAllowForSessionResolution({
            network: null,
            fileSystem: {
              read: [],
              write: ["/tmp/project"],
            },
          }),
        }),
      ).toThrow(
        "This approval subject and decision cannot grant the requested permissions",
      );
    });
  });

  it("keeps a provider approval blocking alongside open plugin cards", async () => {
    await withTestHarness(async (harness) => {
      const thread = seedPluginInteractionThread(harness.deps, "alongside");
      const lifecycle = harness.deps.pendingInteractions;
      const notifyThread = vi.spyOn(harness.hub, "notifyThread");
      const olderCard = requestPluginInteraction(harness.deps, {
        threadId: thread.id,
        name: "OLDER",
      });

      const approval = registerPendingInteraction(harness.deps, lifecycle, {
        threadId: thread.id,
        turnId: "turn-alongside",
        providerId: "codex",
        providerThreadId: "provider-thread-alongside",
        providerRequestId: "request-alongside",
        payload: createCommandApprovalPayload({
          itemId: "item-alongside",
          reason: "Needs approval",
          command: "git push",
          cwd: "/tmp/project",
        }),
      });
      if (approval.outcome === "rejected") {
        throw new Error(`Expected the approval to open: ${approval.reason}`);
      }
      const newerCard = requestPluginInteraction(harness.deps, {
        threadId: thread.id,
        name: "NEWER",
      });

      expect(lifecycle.listPendingThreadInteractions(thread.id)).toHaveLength(
        3,
      );
      expect(lifecycle.hasTurnBoundPendingThreadInteraction(thread.id)).toBe(
        true,
      );

      harness.db.transaction((tx) =>
        lifecycle.completeResolvingInteractionInTransaction(
          { db: tx, hub: harness.deps.hub },
          {
            interactionId: approval.interaction.id,
            resolution: createAllowOnceResolution(),
          },
        ),
      );

      expect(lifecycle.hasTurnBoundPendingThreadInteraction(thread.id)).toBe(
        false,
      );
      expect(notifyThread).toHaveBeenLastCalledWith(
        thread.id,
        ["interactions-changed"],
        expect.objectContaining({ hasPendingInteraction: true }),
      );

      lifecycle.interruptPluginInteractions("secrets");
      await expect(Promise.all([olderCard, newerCard])).resolves.toEqual([
        { outcome: "cancelled", reason: "plugin-disposed" },
        { outcome: "cancelled", reason: "plugin-disposed" },
      ]);
      expect(notifyThread).toHaveBeenLastCalledWith(
        thread.id,
        ["interactions-changed"],
        expect.objectContaining({ hasPendingInteraction: false }),
      );
    });
  });

  it("rejects command approvals with no available decisions", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-pending-interaction-empty-decisions",
      });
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
      });

      expect(
        registerPendingInteraction(
          harness.deps,
          harness.deps.pendingInteractions,
          {
            threadId: thread.id,
            turnId: "turn-empty-decisions",
            providerId: "codex",
            providerThreadId: "provider-thread-empty-decisions",
            providerRequestId: "request-empty-decisions",
            payload: createCommandApprovalPayload({
              itemId: "item-empty-decisions",
              reason: "Needs approval",
              command: "git push",
              cwd: "/tmp/project",
              availableDecisions: [],
            }),
          },
        ),
      ).toEqual({
        outcome: "rejected",
        reason: "Approvals must include at least one available decision",
      });
    });
  });
});

it("rejects a late answer when an abort callback settled the waiter but failed to update storage", async () => {
  await withTestHarness(async (harness) => {
    const thread = seedPluginInteractionThread(harness.deps, "orphan");
    const controller = new AbortController();
    const pending = requestPluginInteraction(harness.deps, {
      threadId: thread.id,
      signal: controller.signal,
    });
    const [interaction] =
      harness.deps.pendingInteractions.listPendingThreadInteractions(thread.id);
    const cancel = vi
      .spyOn(harness.deps.pendingInteractions, "cancelPluginInteraction")
      .mockImplementationOnce(() => {
        throw new Error("storage temporarily unavailable");
      });
    expect(() => controller.abort()).not.toThrow();
    await expect(pending).resolves.toEqual({
      outcome: "cancelled",
      reason: "request-aborted",
    });
    cancel.mockRestore();
    await expect(
      harness.deps.pendingInteractions.respondToPluginInteraction({
        threadId: thread.id,
        interactionId: interaction!.id,
        value: "lost answer",
      }),
    ).rejects.toThrow();
    expect(
      harness.deps.pendingInteractions.getThreadInteraction({
        threadId: thread.id,
        interactionId: interaction!.id,
      }),
    ).toMatchObject({ status: "interrupted", resolution: null });
  });
});
