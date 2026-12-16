import { getLatestThreadSequence, getOwnerUserId } from "@bb/db";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { threadScope, turnScope } from "@bb/domain";
import { definePlugin } from "@get-bb/plugin/server";
import {
  InteractionLifecycle,
  ThreadLifecycle,
  EnvironmentLifecycle,
  HostLifecycle,
  TerminalLifecycle,
} from "@get-bb/plugin/lifecycle";
import { installServiceEntry } from "../../helpers/service-reader.js";
import { moveThreadStatus } from "../../helpers/thread-status.js";
import { beginProjectDeletion } from "../../../src/services/projects/project-deletion.js";
import { createThreadRecord } from "../../../src/services/threads/thread-create-helpers.js";
import { archiveThreadAndReleaseChildren } from "../../../src/services/threads/thread-ownership.js";
import type { ThreadCreateServiceRequest } from "../../../src/services/threads/thread-create-request.js";
import {
  seedEvent,
  seedThreadFixture,
  seedThreadRuntimeState,
  seedTurnStarted,
  seedThread,
} from "../../helpers/seed.js";
import { createUserQuestionPayload } from "../../helpers/pending-interactions.js";
import {
  createTestAppHarness,
  testLogger,
  type TestAppHarness,
} from "../../helpers/test-app.js";

interface RecordedThreadPayload {
  thread: {
    deletedAt?: number | null;
    id: string;
    projectId?: string;
    status: string;
    visibility?: "hidden" | "visible";
  };
  lastAssistantText?: string | null;
  error?: string | null;
}

interface RecordedInteractionPayload extends RecordedThreadPayload {
  interaction: {
    id: string;
    payload: { kind: string };
    status: string;
    threadId: string;
  };
}

const globals = globalThis as Record<string, unknown>;

async function setUpPluginHarness(serverSource: string): Promise<{
  harness: TestAppHarness;
  cleanup(): Promise<void>;
}> {
  const harness = await createTestAppHarness();
  const workDir = await mkdtemp(join(tmpdir(), "bb-plugin-events-"));
  const rootDir = join(workDir, "bb-plugin-observer");
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: "bb-plugin-observer",
      version: "0.1.0",
      bb: {
        name: "Observer fixture",
        description: "Thread events plugin fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), serverSource);
  const entry = await harness.pluginService.installPath(rootDir);
  expect(entry.status).toBe("running");
  return {
    harness,
    async cleanup() {
      await harness.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await harness.cleanup();
    },
  };
}

function lifecycleDeps(harness: TestAppHarness) {
  return {
    db: harness.db,
    hub: harness.hub,
    logger: testLogger,
    providerRegistry: harness.deps.providerRegistry,
  };
}

describe("plugin thread lifecycle events", () => {
  it("matches installed lifecycle snapshots without granting any product methods", async () => {
    const names = [
      "thread.created",
      "thread.active",
      "thread.idle",
      "thread.failed",
      "thread.archived",
      "thread.unarchived",
      "thread.deleted",
      "experimental_thread.parentChanged",
      "experimental_thread.read",
      "experimental_thread.events",
      "experimental_environment.removed",
      "experimental_host.deleted",
      "experimental_terminal.input",
    ];
    const previous = vi.fn();
    const read = vi.fn();
    vi.stubGlobal("__recordLifecycle", previous);
    const { harness, cleanup } = await setUpPluginHarness(`export default bb=>{
    for(const name of ${JSON.stringify(names)})bb.events.on(name,value=>globalThis.__recordLifecycle(name,value))
   }`);
    const plugins = harness.pluginService;
    try {
      const { host, thread, environment } = seedThreadFixture(harness, {
        thread: { visibility: "hidden" },
      });
      await installServiceEntry(
        harness,
        "timeline-observer",
        definePlugin({
          inject: [
            ThreadLifecycle,
            EnvironmentLifecycle,
            HostLifecycle,
            TerminalLifecycle,
          ],
          apply(ctx) {
            for (const key of [
              "threads",
              "hosts",
              "environments",
              "terminals",
              "threadsRetention",
            ])
              expect(ctx).not.toHaveProperty(key);
            const save = (name: string) => (value: unknown) => {
              read(name, value);
            };
            ctx.on("threads/lifecycle/created", save("thread.created"));
            ctx.on("threads/lifecycle/active", save("thread.active"));
            ctx.on("threads/lifecycle/idle", save("thread.idle"));
            ctx.on("threads/lifecycle/failed", save("thread.failed"));
            ctx.on("threads/lifecycle/archived", save("thread.archived"));
            ctx.on("threads/lifecycle/unarchived", save("thread.unarchived"));
            ctx.on("threads/lifecycle/deleted", save("thread.deleted"));
            ctx.on(
              "threads/lifecycle/parentChanged",
              save("experimental_thread.parentChanged"),
            );
            ctx.on("threads/lifecycle/read", save("experimental_thread.read"));
            ctx.on(
              "threads/lifecycle/events",
              save("experimental_thread.events"),
            );
            ctx.on(
              "environments/lifecycle/removed",
              save("experimental_environment.removed"),
            );
            ctx.on(
              "hosts/lifecycle/deleted",
              save("experimental_host.deleted"),
            );
            ctx.on(
              "terminals/lifecycle/input",
              save("experimental_terminal.input"),
            );
            ctx.on("threads/lifecycle/deleted", ({ thread }) => {
              thread.title = "changed by observer";
              throw Error("listener failed");
            });
          },
        }),
      );
      const emit = plugins.events;
      const path = "/fixture";
      const removal = {
        environmentId: environment.id,
        hostId: host.id,
        removedAt: 1,
        path,
        providerOwnedPath: false,
      };
      const terminal = {
        id: "term_1",
        hostId: host.id,
        environmentId: environment.id,
        threadId: thread.id,
        title: "fixture",
        initialCwd: path,
        cols: 80,
        rows: 24,
        status: "running" as const,
        exitCode: null,
        closeReason: null,
        createdAt: 1,
        updatedAt: 2,
        lastUserInputAt: 2,
      };
      previous.mockClear();
      emit.emitThreadCreated(thread);
      emit.emitThreadActive(thread);
      emit.emitThreadIdle(thread);
      emit.emitThreadFailed(thread);
      emit.emitThreadArchived(thread);
      emit.emitThreadUnarchived(thread);
      emit.emitThreadDeleted(thread);
      emit.emitThreadParentChanged(thread, "old-parent");
      emit.emitThreadRead(thread.id);
      emit.emitThreadEvents(thread.id);
      emit.emitEnvironmentRemoved(removal);
      emit.emitHostDeleted(host);
      emit.emitTerminalInput(terminal);
      expect(read).not.toHaveBeenCalled();
      await vi.waitFor(() =>
        expect(previous).toHaveBeenCalledTimes(names.length),
      );
      expect(previous.mock.calls.map(([name]) => name)).toEqual(names);
      expect(read.mock.calls).toEqual(previous.mock.calls);
      expect(read).toHaveBeenCalledWith(
        "thread.deleted",
        expect.objectContaining({
          thread: expect.objectContaining({
            visibility: "hidden",
            title: thread.title,
          }),
        }),
      );
      expect(read).toHaveBeenCalledWith(
        "experimental_thread.parentChanged",
        expect.objectContaining({ previousParentThreadId: "old-parent" }),
      );
      expect(read).toHaveBeenCalledWith("experimental_host.deleted", {
        host: expect.objectContaining({ id: host.id, status: "disconnected" }),
      });
      expect(read).toHaveBeenCalledWith("experimental_terminal.input", {
        terminal,
      });
      expect(read).toHaveBeenCalledWith("experimental_environment.removed", {
        removal,
      });
      expect(
        plugins.list().find((row) => row.id === "timeline-observer")
          ?.statusDetail,
      ).toContain("listener failed");
      await plugins.setEnabled("timeline-observer", false);
      emit.emitThreadCreated(thread);
      emit.emitHostDeleted(host);
      await vi.waitFor(() =>
        expect(previous).toHaveBeenCalledTimes(names.length + 2),
      );
      expect(read).toHaveBeenCalledTimes(names.length);
    } finally {
      await cleanup();
      vi.unstubAllGlobals();
    }
  });
  it("delivers thread.active once when run.started enters active", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__activeEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.active", (payload: any) => {
          (globalThis as any).__activeEvents.push(payload);
        });
      }
    `);
    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "starting" },
      });

      const started = moveThreadStatus(lifecycleDeps(harness), {
        move: "run.started",
        threadId: thread.id,
      });
      expect(started.applied).toBe(true);

      const duplicate = moveThreadStatus(lifecycleDeps(harness), {
        move: "run.started",
        threadId: thread.id,
      });
      expect(duplicate.applied).toBe(false);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.thread.status).toBe("active");
    } finally {
      delete globals.__activeEvents;
      await cleanup();
    }
  });

  it("delivers thread.idle with the public DTO and lastAssistantText", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__idleEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.idle", (payload: any) => {
          (globalThis as any).__idleEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-1",
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-1",
        scope: turnScope("turn-1"),
        sequence: 2,
        type: "item/completed",
        data: {
          item: { type: "agentMessage", id: "assistant-1", text: "All done." },
        },
      });

      const outcome = moveThreadStatus(lifecycleDeps(harness), {
        move: "run.succeeded",
        threadId: thread.id,
      });
      expect(outcome.applied).toBe(true);
      expect(
        moveThreadStatus(lifecycleDeps(harness), {
          move: "run.succeeded",
          threadId: thread.id,
        }).applied,
      ).toBe(false);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.thread.status).toBe("idle");
      expect(recorded[0]?.lastAssistantText).toBe("All done.");

      const entry = harness.pluginService
        .list()
        .find((plugin) => plugin.id === "observer");
      expect(entry?.handlerStats.count).toBe(1);
      expect(entry?.handlerStats.errorCount).toBe(0);
    } finally {
      delete globals.__idleEvents;
      await cleanup();
    }
  });

  it("reports only the ended turn's root reply in thread.idle and the output route", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__turnIdleEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.idle", (payload: any) => {
          (globalThis as any).__turnIdleEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      const runTurn = async (
        turnId: string,
        messages: { text: string; parentToolCallId?: string }[],
      ) => {
        seedTurnStarted(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          turnId,
        });
        for (const [index, message] of messages.entries()) {
          seedEvent(harness.deps, {
            threadId: thread.id,
            environmentId: environment.id,
            providerThreadId: `provider-${turnId}`,
            scope: turnScope(turnId),
            sequence:
              getLatestThreadSequence(harness.db, {
                threadId: thread.id,
              }) + 1,
            type: "item/completed",
            data: {
              item: {
                type: "agentMessage",
                id: `${turnId}-message-${index}`,
                text: message.text,
                ...(message.parentToolCallId
                  ? { parentToolCallId: message.parentToolCallId }
                  : {}),
              },
            },
          });
        }
        moveThreadStatus(lifecycleDeps(harness), {
          move: "run.succeeded",
          threadId: thread.id,
        });
        await vi.waitFor(() => expect(recorded.length).toBeGreaterThan(0));
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/output`,
        );
        const { output } = (await response.json()) as { output: string | null };
        const idleText = recorded.pop()?.lastAssistantText;
        moveThreadStatus(lifecycleDeps(harness), {
          move: "run.started",
          threadId: thread.id,
        });
        return { idleText, output };
      };

      await expect(
        runTurn("turn-1", [
          { text: "Subagent detail.", parentToolCallId: "spawn-1" },
          { text: "First result." },
        ]),
      ).resolves.toEqual({
        idleText: "First result.",
        output: "First result.",
      });
      await expect(runTurn("turn-2", [])).resolves.toEqual({
        idleText: null,
        output: null,
      });
      await expect(
        runTurn("turn-3", [
          { text: "Nested only.", parentToolCallId: "spawn-3" },
        ]),
      ).resolves.toEqual({ idleText: null, output: null });
    } finally {
      delete globals.__turnIdleEvents;
      await cleanup();
    }
  });

  it("delivers thread.failed with the latest system/error message", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__failedEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.failed", (payload: any) => {
          (globalThis as any).__failedEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        scope: threadScope(),
        sequence: 1,
        type: "system/error",
        data: { code: "provider_process_exited", message: "provider exploded" },
      });

      const outcome = moveThreadStatus(lifecycleDeps(harness), {
        move: "run.failed",
        threadId: thread.id,
      });
      expect(outcome.applied).toBe(true);
      expect(
        moveThreadStatus(lifecycleDeps(harness), {
          move: "run.failed",
          threadId: thread.id,
        }).applied,
      ).toBe(false);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.thread.status).toBe("error");
      expect(recorded[0]?.error).toBe("provider exploded");
    } finally {
      delete globals.__failedEvents;
      await cleanup();
    }
  });

  it("delivers thread.failed with the failed turn's provider/error and its classification", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__failedEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.failed", (payload: any) => {
          (globalThis as any).__failedEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      const providerThreadId = "pi-session";
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        scope: threadScope(),
        sequence: 1,
        type: "system/error",
        data: { code: "provider_process_exited", message: "earlier turn" },
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId,
        sequenceStart: 2,
        threadId: thread.id,
      });
      const rateLimitDetail =
        '429: {"code":"1302","message":"Rate limit reached for requests"}';
      for (const [sequence, willRetry] of [
        [4, true],
        [5, true],
        [6, undefined],
      ] as const) {
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          scope: threadScope(),
          sequence,
          type: "provider/error",
          data: {
            providerThreadId,
            message: "Provider error",
            detail: willRetry === undefined ? rateLimitDetail : "retrying 429",
            ...(willRetry === undefined ? {} : { willRetry }),
            errorInfo: {
              category: "rate-limit",
              providerCode: null,
              httpStatusCode: 429,
            },
          },
        });
      }

      expect(
        moveThreadStatus(lifecycleDeps(harness), {
          move: "run.failed",
          threadId: thread.id,
        }).applied,
      ).toBe(true);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.error).toBe(
        `${rateLimitDetail} (rate-limit, HTTP 429)`,
      );
    } finally {
      delete globals.__failedEvents;
      await cleanup();
    }
  });

  it("does not report an earlier turn's error for a failure without one", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__failedEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.failed", (payload: any) => {
          (globalThis as any).__failedEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        scope: threadScope(),
        sequence: 1,
        type: "system/error",
        data: { code: "provider_process_exited", message: "earlier turn" },
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        providerThreadId: "provider-session",
        sequenceStart: 2,
        threadId: thread.id,
      });

      expect(
        moveThreadStatus(lifecycleDeps(harness), {
          move: "run.failed",
          threadId: thread.id,
        }).applied,
      ).toBe(true);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.error).toBeNull();
    } finally {
      delete globals.__failedEvents;
      await cleanup();
    }
  });

  it("delivers interaction.pending after the interaction is committed", async () => {
    const recorded: RecordedInteractionPayload[] = [];
    globals.__pendingInteractionEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("interaction.pending", (payload: any) => {
          (globalThis as any).__pendingInteractionEvents.push(payload);
        });
      }
    `);
    try {
      const pending = vi.fn();
      await installServiceEntry(
        harness,
        "question",
        definePlugin({
          inject: [InteractionLifecycle],
          apply(ctx) {
            expect(ctx).not.toHaveProperty("interactions");
            ctx.on("interactions/lifecycle/pending", (value) => {
              pending(value);
            });
          },
        }),
      );
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        turnId: "turn-pending-event",
        providerThreadId: "provider-thread-pending-event",
      });

      const result =
        harness.deps.pendingInteractions.registerPendingInteraction({
          interaction: {
            threadId: thread.id,
            turnId: "turn-pending-event",
            providerId: "codex",
            providerThreadId: "provider-thread-pending-event",
            providerRequestId: "request-pending-event",
            payload: createUserQuestionPayload({
              prompt: "Deploy to production?",
            }),
          },
        });

      expect(result.outcome).toBe("created");
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread).toMatchObject({
        id: thread.id,
        status: "active",
      });
      if (result.outcome === "rejected") {
        throw new Error(result.reason);
      }
      expect(recorded[0]?.interaction).toEqual(result.interaction);
      expect(pending).toHaveBeenCalledExactlyOnceWith(recorded[0]);
      const plugin = {
        threadId: thread.id,
        id: "form",
        status: "pending" as const,
        statusReason: null,
        createdAt: 1,
        resolvedAt: null,
        turnId: null,
        origin: {
          kind: "plugin" as const,
          pluginId: "owner",
          rendererId: "request",
        },
        payload: {
          kind: "plugin" as const,
          title: "Question",
          data: { key: [1, 2] },
        },
        resolution: null,
      };
      harness.pluginService.events.emitInteractionPending(thread, plugin);
      await vi.waitFor(() => expect(recorded).toHaveLength(2));
      expect(pending).toHaveBeenCalledTimes(2);
      expect(pending.mock.calls[1]?.[0]).toEqual(recorded[1]);
      expect(pending.mock.calls[1]?.[0].interaction.payload.data).not.toBe(
        plugin.payload.data,
      );
    } finally {
      vi.unstubAllGlobals();
      delete globals.__pendingInteractionEvents;
      await cleanup();
    }
  });

  it("delivers thread.created from the thread creation seam", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__createdEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.created", (payload: any) => {
          (globalThis as any).__createdEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, project } = seedThreadFixture(harness);
      const request: ThreadCreateServiceRequest = {
        environment: { type: "reuse", environmentId: environment.id },
        input: [],
        createdByUserId: getOwnerUserId(harness.db),
        origin: null,
        pluginMetadata: null,
        projectId: project.id,
        providerId: "codex",
        startedOnBehalfOf: null,
        titleFallback: "Plugin event test thread",
        visibility: "visible",
        parentNotifications: "auto",
      };
      const thread = createThreadRecord(
        { db: harness.db, hub: harness.hub },
        { environmentId: environment.id, request },
      );

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.id).toBe(thread.id);
      expect(recorded[0]?.thread.status).toBe("pending");
    } finally {
      delete globals.__createdEvents;
      await cleanup();
    }
  });

  it("broadcasts hidden lifecycle events like visible lifecycle events", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__hiddenCreatedEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.created", (payload: any) => {
          (globalThis as any).__hiddenCreatedEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, project } = seedThreadFixture(harness);
      const createHidden = (originPluginId: string) =>
        createThreadRecord(
          { db: harness.db, hub: harness.hub },
          {
            environmentId: environment.id,
            request: {
              environment: { type: "reuse", environmentId: environment.id },
              input: [],
              createdByUserId: getOwnerUserId(harness.db),
              origin: "plugin",
              originPluginId,
              pluginMetadata: null,
              projectId: project.id,
              providerId: "codex",
              startedOnBehalfOf: null,
              titleFallback: "Hidden plugin worker",
              visibility: "hidden",
              parentNotifications: "auto",
            },
          },
        );

      createHidden("other-plugin");
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.thread.visibility).toBe("hidden");

      const owned = createHidden("observer");
      await vi.waitFor(() => expect(recorded).toHaveLength(2));
      expect(recorded[1]?.thread).toMatchObject({
        id: owned.id,
        visibility: "hidden",
      });
    } finally {
      delete globals.__hiddenCreatedEvents;
      await cleanup();
    }
  });

  it("delivers thread.deleted when thread creation rolls back after insert", async () => {
    const deleted: RecordedThreadPayload[] = [];
    globals.__rollbackDeletedEvents = deleted;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.deleted", (payload: any) => {
          (globalThis as any).__rollbackDeletedEvents.push(payload);
        });
      }
    `);
    try {
      const { environment, project } = seedThreadFixture(harness);

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          providerId: "codex",
          origin: "app",
          title: "Rollback event test",
          input: [{ type: "text", text: "hello", mentions: [] }],
          model: "gpt-5",
          reasoningLevel: "ultracode",
          environment: { type: "reuse", environmentId: environment.id },
        }),
      });

      expect(response.status).toBe(400);
      await vi.waitFor(() => expect(deleted).toHaveLength(1));
      expect(deleted[0]?.thread.id).toEqual(expect.stringMatching(/^thr_/));
      expect(deleted[0]?.thread.projectId).toBe(project.id);
      expect(deleted[0]?.thread.deletedAt).toEqual(expect.any(Number));
    } finally {
      delete globals.__rollbackDeletedEvents;
      await cleanup();
    }
  });

  it("delivers one delete event per live dependent from route-driven deletion", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__deletedEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.deleted", (payload: any) => {
          (globalThis as any).__deletedEvents.push(payload);
        });
      }
    `);
    try {
      const { project, thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      const alreadyDeleted = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });
      const liveChild = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });

      const childResponse = await harness.app.request(
        `/api/v1/threads/${alreadyDeleted.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );
      expect(childResponse.status).toBe(200);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: true }),
        },
      );

      expect(response.status).toBe(200);
      await vi.waitFor(() => expect(recorded).toHaveLength(3));
      expect(recorded.map(({ thread }) => thread.id).sort()).toEqual(
        [thread.id, alreadyDeleted.id, liveChild.id].sort(),
      );
      for (const event of recorded) {
        expect(event.thread.projectId).toBe(project.id);
        expect(event.thread.deletedAt).toEqual(expect.any(Number));
      }
    } finally {
      delete globals.__deletedEvents;
      await cleanup();
    }
  });

  it("delivers one archive and unarchive event per transitioned thread", async () => {
    const recorded: Array<{ kind: string; threadId: string }> = [];
    const recordedProjectIds: string[] = [];
    globals.__cascadeEvents = recorded;
    globals.__cascadeProjectIds = recordedProjectIds;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        for (const kind of ["thread.archived", "thread.unarchived"]) {
          bb.events.on(kind, ({ thread }: any) => {
            (globalThis as any).__cascadeEvents.push({ kind, threadId: thread.id });
            (globalThis as any).__cascadeProjectIds.push(thread.projectId);
          });
        }
      }
    `);
    try {
      const { project, thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      const child = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });
      const archived = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-all`,
        { method: "POST" },
      );
      expect(archived.status).toBe(200);
      const repeatedArchive = await harness.app.request(
        `/api/v1/threads/${thread.id}/archive-all`,
        { method: "POST" },
      );
      expect(repeatedArchive.status).toBe(200);
      await vi.waitFor(() => expect(recorded).toHaveLength(2));
      expect(recorded).toEqual(
        expect.arrayContaining([
          { kind: "thread.archived", threadId: thread.id },
          { kind: "thread.archived", threadId: child.id },
        ]),
      );
      for (const threadId of [thread.id, child.id]) {
        const response = await harness.app.request(
          `/api/v1/threads/${threadId}/unarchive`,
          { method: "POST" },
        );
        expect(response.status).toBe(200);
        const repeated = await harness.app.request(
          `/api/v1/threads/${threadId}/unarchive`,
          { method: "POST" },
        );
        expect(repeated.status).toBe(200);
      }
      await vi.waitFor(() => expect(recorded).toHaveLength(4));
      expect(recorded.slice(2)).toEqual([
        { kind: "thread.unarchived", threadId: thread.id },
        { kind: "thread.unarchived", threadId: child.id },
      ]);
      expect(new Set(recordedProjectIds)).toEqual(new Set([project.id]));
    } finally {
      delete globals.__cascadeEvents;
      delete globals.__cascadeProjectIds;
      await cleanup();
    }
  });

  it("delivers a parent change for a moved thread and each child released by an archive", async () => {
    const recorded: Array<{
      threadId: string;
      parentThreadId: string | null;
      previousParentThreadId: string | null;
    }> = [];
    globals.__parentChangedEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("experimental_thread.parentChanged", ({ thread, previousParentThreadId }: any) => {
          (globalThis as any).__parentChangedEvents.push({
            threadId: thread.id,
            parentThreadId: thread.parentThreadId,
            previousParentThreadId,
          });
        });
      }
    `);
    try {
      const { project, thread: parent } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      const child = seedThread(harness.deps, { projectId: project.id });
      const sibling = seedThread(harness.deps, {
        projectId: project.id,
        parentThreadId: parent.id,
      });
      const move = (body: unknown) =>
        harness.app.request(`/api/v1/threads/${child.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      expect((await move({ parentThreadId: parent.id })).status).toBe(200);
      expect((await move({ parentThreadId: parent.id })).status).toBe(200);
      expect((await move({ title: "Renamed" })).status).toBe(200);
      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      archiveThreadAndReleaseChildren(harness.deps, { threadId: parent.id });
      await vi.waitFor(() => expect(recorded).toHaveLength(3));
      expect(recorded[0]).toEqual({
        threadId: child.id,
        parentThreadId: parent.id,
        previousParentThreadId: null,
      });
      expect(recorded.slice(1)).toEqual(
        expect.arrayContaining(
          [child.id, sibling.id].map((threadId) => ({
            threadId,
            parentThreadId: null,
            previousParentThreadId: parent.id,
          })),
        ),
      );
    } finally {
      delete globals.__parentChangedEvents;
      await cleanup();
    }
  });

  it("delivers a read event when a thread is marked read but not unread", async () => {
    const recorded: Array<{ threadId: string; read: boolean }> = [];
    globals.__readEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("experimental_thread.read", ({ thread }: any) => {
          (globalThis as any).__readEvents.push({
            threadId: thread.id,
            read: (thread.lastReadAt ?? 0) >= thread.latestAttentionAt,
          });
        });
      }
    `);
    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      const post = (action: "read" | "unread") =>
        harness.app.request(`/api/v1/threads/${thread.id}/${action}`, {
          method: "POST",
        });

      expect((await post("unread")).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(recorded).toEqual([]);
      expect((await post("read")).status).toBe(200);
      await vi.waitFor(() =>
        expect(recorded).toEqual([{ threadId: thread.id, read: true }]),
      );
    } finally {
      delete globals.__readEvents;
      await cleanup();
    }
  });

  it("delivers one delete event per thread when deleting a project", async () => {
    const recorded: string[] = [];
    globals.__projectDeletedEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.deleted", ({ thread }: any) => {
          (globalThis as any).__projectDeletedEvents.push(thread.id);
        });
      }
    `);
    try {
      const { project, thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });
      const child = seedThread(harness.deps, {
        projectId: project.id,
        lifecycleOwnerThreadId: thread.id,
      });
      beginProjectDeletion(harness.deps, { projectId: project.id });
      beginProjectDeletion(harness.deps, { projectId: project.id });
      await vi.waitFor(() => expect(recorded).toHaveLength(2));
      expect(recorded.sort()).toEqual([thread.id, child.id].sort());
    } finally {
      delete globals.__projectDeletedEvents;
      await cleanup();
    }
  });

  it("isolates a throwing thread.deleted handler and still deletes", async () => {
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.deleted", () => {
          throw new Error("delete handler boom");
        });
      }
    `);
    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "idle" },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );

      expect(response.status).toBe(200);
      await vi.waitFor(() => {
        const entry = harness.pluginService
          .list()
          .find((plugin) => plugin.id === "observer");
        expect(entry?.handlerStats.count).toBe(1);
        expect(entry?.handlerStats.errorCount).toBe(1);
        expect(entry?.status).toBe("running");
        expect(entry?.statusDetail).toContain("thread.deleted handler failed");
      });
    } finally {
      await cleanup();
    }
  });

  it("isolates a throwing handler, keeps the transition, and records metrics", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__survivorEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.idle", () => {
          throw new Error("handler boom");
        });
        bb.events.on("thread.idle", (payload: any) => {
          (globalThis as any).__survivorEvents.push(payload);
        });
      }
    `);
    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });

      const outcome = moveThreadStatus(lifecycleDeps(harness), {
        move: "run.succeeded",
        threadId: thread.id,
      });
      expect(outcome.applied).toBe(true);

      await vi.waitFor(() => expect(recorded).toHaveLength(1));
      expect(recorded[0]?.lastAssistantText).toBeNull();

      await vi.waitFor(() => {
        const entry = harness.pluginService
          .list()
          .find((plugin) => plugin.id === "observer");
        expect(entry?.handlerStats.count).toBe(2);
        expect(entry?.handlerStats.errorCount).toBe(1);
        expect(entry?.handlerStats.maxMs).toBeGreaterThanOrEqual(0);
        expect(entry?.status).toBe("running");
        expect(entry?.statusDetail).toContain("thread.idle handler failed");
      });

      const response = await harness.app.request("/api/v1/plugins");
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        plugins: Array<{ id: string; handlerStats: { count: number } }>;
      };
      expect(
        body.plugins.find((plugin) => plugin.id === "observer")?.handlerStats
          .count,
      ).toBe(2);
    } finally {
      delete globals.__survivorEvents;
      await cleanup();
    }
  });

  it("stops delivering to a disabled plugin", async () => {
    const recorded: RecordedThreadPayload[] = [];
    globals.__disabledEvents = recorded;
    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(bb: any) {
        bb.events.on("thread.idle", (payload: any) => {
          (globalThis as any).__disabledEvents.push(payload);
        });
      }
    `);
    try {
      const { thread } = seedThreadFixture(harness, {
        thread: { status: "active" },
      });
      moveThreadStatus(lifecycleDeps(harness), {
        move: "run.succeeded",
        threadId: thread.id,
      });
      await vi.waitFor(() => expect(recorded).toHaveLength(1));

      await harness.pluginService.setEnabled("observer", false);
      moveThreadStatus(lifecycleDeps(harness), {
        move: "run.started",
        threadId: thread.id,
      });
      moveThreadStatus(lifecycleDeps(harness), {
        move: "run.succeeded",
        threadId: thread.id,
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(recorded).toHaveLength(1);
    } finally {
      delete globals.__disabledEvents;
      await cleanup();
    }
  });
});
