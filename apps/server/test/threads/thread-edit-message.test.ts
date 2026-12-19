import {
  claimQueuedThreadMessageGroup,
  createQueuedThreadMessage,
  createPendingInteraction,
  createPromptHistoryEntry,
  getThread,
  listActiveBackgroundTaskCountsByThreadIds,
  listOpenBackgroundTaskItemRowsForThread,
  listQueuedThreadMessages,
  listStoredProjectPromptHistoryRows,
  listStoredThreadPromptHistoryRows,
} from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  type PromptInput,
  type ThreadEventTurnStatus,
  type ThreadStatus,
} from "@bb/domain";
import { threadResponseSchema } from "@bb/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPluginThreadEventEmitter } from "../../src/services/plugins/plugin-thread-events.js";
import { recordQueuedMessageEvents } from "../helpers/plugin-thread-events.js";
import { editThreadMessage } from "../../src/services/threads/thread-edit-message.js";
import { requestThreadStopForCurrentState } from "../../src/services/threads/thread-lifecycle.js";
import {
  listQueuedThreadCommands,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
  waitForQueuedCommandAfter,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedStoredEvent,
  seedThread,
} from "../helpers/seed.js";
import { readJson } from "../helpers/json.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { listEvents } from "@bb/db/testing";

const MESSAGE_EDIT_PROVIDERS = ["codex", "pi", "claude-code"] as const;
const MESSAGE_EDIT_SCENARIOS = [
  {
    name: "regular edit",
    precedingCompletionStatus: "completed",
    selectedCompletionStatus: "completed",
    threadStatus: "idle",
  },
  {
    name: "failed edit",
    precedingCompletionStatus: "completed",
    selectedCompletionStatus: "failed",
    threadStatus: "error",
  },
  {
    name: "interrupted edit",
    precedingCompletionStatus: "completed",
    selectedCompletionStatus: "interrupted",
    threadStatus: "idle",
  },
  {
    name: "preceding failed",
    precedingCompletionStatus: "failed",
    selectedCompletionStatus: "completed",
    threadStatus: "idle",
  },
  {
    name: "preceding interrupted",
    precedingCompletionStatus: "interrupted",
    selectedCompletionStatus: "completed",
    threadStatus: "idle",
  },
] as const satisfies readonly {
  name: string;
  precedingCompletionStatus: ThreadEventTurnStatus;
  selectedCompletionStatus: ThreadEventTurnStatus;
  threadStatus: ThreadStatus;
}[];
const MESSAGE_EDIT_PROVIDER_STATUS_MATRIX = MESSAGE_EDIT_PROVIDERS.flatMap(
  (providerId) =>
    MESSAGE_EDIT_SCENARIOS.map((scenario) => ({ providerId, ...scenario })),
);

function seedTurn(
  harness: TestAppHarness,
  args: {
    providerThreadId: string;
    providerCheckpointId?: string;
    completionStatus?: ThreadEventTurnStatus | null;
    inputGroups?: PromptInput[][];
    initiator?: "agent" | "user";
    leadingAgentOnlyInput?: PromptInput[];
    requestSequence: number;
    senderThreadId?: string;
    text: string;
    threadId: string;
    turnId: string;
  },
): void {
  const requestId = encodeClientTurnRequestIdNumber({
    value: args.requestSequence,
  });
  seedStoredEvent(harness.deps, {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    sequence: args.requestSequence,
    type: "client/turn/requested",
    scope: threadScope(),
    data: {
      direction: "outbound",
      requestId,
      input: args.inputGroups?.flatMap((group, index) =>
        index === 0
          ? group
          : [{ type: "text" as const, text: "\n\n", mentions: [] }, ...group],
      ) ?? [
        ...(args.leadingAgentOnlyInput ?? []),
        { type: "text", text: args.text, mentions: [] },
      ],
      ...(args.inputGroups !== undefined
        ? { inputGroups: args.inputGroups }
        : {}),
      target:
        args.requestSequence === 2
          ? { kind: "thread-start" }
          : { kind: "new-turn" },
      execution: {
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium" as const,
        permissionMode: "full",
        source: "client/turn/requested",
      },
      initiator: args.initiator ?? "user",
      senderThreadId: args.senderThreadId ?? null,
      request: { method: "turn/start", params: {} },
      source: "tell",
    },
  });
  seedStoredEvent(harness.deps, {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    sequence: args.requestSequence + 1,
    type: "turn/started",
    scope: turnScope(args.turnId),
    data: { providerThreadId: args.providerThreadId },
  });
  seedStoredEvent(harness.deps, {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    sequence: args.requestSequence + 2,
    type: "turn/input/accepted",
    scope: turnScope(args.turnId),
    data: {
      providerThreadId: args.providerThreadId,
      clientRequestId: requestId,
    },
  });
  seedStoredEvent(harness.deps, {
    threadId: args.threadId,
    providerThreadId: args.providerThreadId,
    sequence: args.requestSequence + 3,
    type: "item/completed",
    scope: turnScope(args.turnId),
    itemId: `message-${args.turnId}`,
    itemKind: "agentMessage",
    data: {
      item: {
        id: `message-${args.turnId}`,
        type: "agentMessage",
        text: `Reply to ${args.text}`,
      },
    },
  });
  if (args.completionStatus !== null) {
    seedStoredEvent(harness.deps, {
      threadId: args.threadId,
      providerThreadId: args.providerThreadId,
      sequence: args.requestSequence + 4,
      type: "turn/completed",
      scope: turnScope(args.turnId),
      data: {
        providerThreadId: args.providerThreadId,
        status: args.completionStatus ?? "completed",
        ...(args.providerCheckpointId !== undefined
          ? { providerCheckpointId: args.providerCheckpointId }
          : {}),
      },
    });
  }
}

function seedEditableThread(
  harness: TestAppHarness,
  args: {
    firstCompletionStatus?: ThreadEventTurnStatus | null;
    firstProviderCheckpoint?: string | null;
    firstProviderThreadId?: string;
    firstTurnId?: string;
    firstTurnLeadingAgentOnlyInput?: PromptInput[];
    includeIdentity?: boolean;
    includeSecondTurn?: boolean;
    providerId?: string;
    selectedCompletionStatus?: ThreadEventTurnStatus;
    threadStatus?: ThreadStatus;
  } = {},
) {
  harness.db.$client
    .prepare(
      "INSERT INTO system_experiments (key, value, updated_at) VALUES ('editMessages', false, 1)",
    )
    .run();
  const { host } = seedHostSession(harness.deps, {
    id: "host-edit-message",
  });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/edit-message",
  });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: "/tmp/edit-message",
    status: "ready",
  });
  const thread = seedThread(harness.deps, {
    projectId: project.id,
    environmentId: environment.id,
    providerId: args.providerId ?? "codex",
    status: args.threadStatus ?? "idle",
  });
  if (args.includeIdentity !== false) {
    seedStoredEvent(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "provider-original",
      sequence: 1,
      type: "thread/identity",
      scope: threadScope(),
      data: {},
    });
  }
  seedTurn(harness, {
    providerThreadId: args.firstProviderThreadId ?? "provider-original",
    requestSequence: 2,
    text: "First message",
    threadId: thread.id,
    turnId: args.firstTurnId ?? "turn-first",
    ...(args.firstTurnLeadingAgentOnlyInput === undefined
      ? {}
      : { leadingAgentOnlyInput: args.firstTurnLeadingAgentOnlyInput }),
    ...(args.firstCompletionStatus !== undefined
      ? { completionStatus: args.firstCompletionStatus }
      : {}),
    ...(args.firstProviderCheckpoint !== null
      ? {
          providerCheckpointId:
            args.firstProviderCheckpoint ?? "checkpoint-first",
        }
      : {}),
  });
  createPromptHistoryEntry(harness.db, {
    input: [{ type: "text", text: "First message", mentions: [] }],
    projectId: project.id,
    requestSequence: 2,
    scope: "project",
    threadId: thread.id,
  });
  if (args.includeSecondTurn !== false) {
    seedTurn(harness, {
      completionStatus: args.selectedCompletionStatus,
      providerThreadId: "provider-original",
      requestSequence: 7,
      text: "Original last message",
      threadId: thread.id,
      turnId: "turn-last",
      providerCheckpointId: "checkpoint-last",
    });
    createPromptHistoryEntry(harness.db, {
      input: [{ type: "text", text: "Original last message", mentions: [] }],
      projectId: project.id,
      requestSequence: 7,
      scope: "thread",
      threadId: thread.id,
    });
  }
  return { environment, thread };
}

afterEach(() => {
  setPluginThreadEventEmitter(undefined);
});

describe("editThreadMessage", () => {
  it.each(["assistant", "user", "failed", "group", "answer-after-error"])(
    "rewrites OMP history in place: %s",
    async (scenario) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness, {
          providerId: "acp-omp",
          firstProviderCheckpoint: null,
          ...(scenario === "answer-after-error"
            ? {
                threadStatus: "error" as const,
                selectedCompletionStatus: "failed" as const,
              }
            : {}),
        });
        const group = scenario === "group";
        const user = scenario === "user" || group;
        const firstGroup = [
          { type: "text" as const, text: "Keep", mentions: [] },
        ];
        if (group) {
          seedTurn(harness, {
            inputGroups: [
              firstGroup,
              [{ type: "text", text: "Replace", mentions: [] }],
              [{ type: "text", text: "Discard", mentions: [] }],
            ],
            providerThreadId: "provider-original",
            requestSequence: 12,
            text: "Grouped request",
            threadId: thread.id,
            turnId: "turn-grouped",
          });
        }
        const original = listEvents(harness.db, { threadId: thread.id });
        const payload = {
          operationId: "omp-edit",
          expectedRequestSequence: group ? 12 : user ? 7 : 5,
          ...(group ? { inputGroupIndex: 1 } : {}),
          input: [{ type: "text" as const, text: "Changed", mentions: [] }],
        };
        const edit = editThreadMessage(harness.deps, {
          environment,
          thread,
          payload,
          senderUserId: null,
        });
        const stop = await waitForQueuedCommand(
          harness,
          (q) => q.command.type === "thread.stop",
        );
        await reportQueuedCommandSuccess(harness, stop, {
          providerCheckpointId: null,
        });
        const rewind = await waitForQueuedCommand(
          harness,
          (q) => q.command.type === "thread.rewind.prepare",
        );
        if (rewind.command.type !== "thread.rewind.prepare")
          throw new Error("Expected rewind");
        expect(
          JSON.parse(rewind.command.retainThroughProviderCheckpoint),
        ).toMatchObject(
          user
            ? { role: "user", action: "before" }
            : { role: "assistant", action: "replace", text: "Changed" },
        );
        if (scenario === "failed") {
          const failure = expect(edit).rejects.toThrow("Ambiguous entry");
          await reportQueuedCommandError(harness, rewind, {
            errorCode: "provider_error",
            errorMessage: "Ambiguous entry",
          });
          await failure;
          expect(listEvents(harness.db, { threadId: thread.id })).toEqual(
            original,
          );
          return;
        }
        await reportQueuedCommandSuccess(harness, rewind, {
          providerThreadId: "omp-edited",
        });
        const release = await waitForQueuedCommand(
          harness,
          (q) => q.command.type === "thread.rewind.discard",
        );
        await reportQueuedCommandSuccess(harness, release, {});
        const result = await edit;
        const history = listEvents(harness.db, { threadId: thread.id });
        expect(
          history.find((e) => e.sequence === result.requestSequence)?.type,
        ).toBe(user ? "client/turn/requested" : "item/completed");
        expect(
          history.some((e) =>
            e.data.includes(group ? "Discard" : "Original last message"),
          ),
        ).toBe(false);
        expect(
          history.filter((e) => e.type === "thread/identity").at(-1)
            ?.providerThreadId,
        ).toBe("omp-edited");
        if (!user) {
          expect(getThread(harness.db, thread.id)?.status).toBe("idle");
          expect(
            history
              .filter((e) => e.type === "item/completed")
              .map((e) => JSON.parse(e.data).item),
          ).toEqual([
            { type: "agentMessage", id: "message-turn-first", text: "Changed" },
          ]);
          expect(history.at(-1)?.type).toBe("turn/completed");
          expect(
            listQueuedThreadCommands(harness, "turn.submit", thread.id),
          ).toEqual([]);
        } else {
          expect(
            listQueuedThreadCommands(harness, "turn.submit", thread.id),
          ).toMatchObject([
            {
              resumeContext: {
                providerThreadId: "omp-edited",
                providerThreadPrompted: true,
              },
              ...(group
                ? { inputGroups: [firstGroup, payload.input] }
                : { input: payload.input }),
            },
          ]);
        }
        await expect(
          editThreadMessage(harness.deps, {
            environment,
            thread,
            payload,
            senderUserId: null,
          }),
        ).resolves.toEqual(result);
      });
    },
  );

  it("preserves an agent caller and applies agent permission policy", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        includeSecondTurn: false,
      });
      const senderThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: thread.projectId,
        providerId: "codex",
        status: "active",
      });

      await expect(
        editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-agent-caller",
            expectedRequestSequence: 2,
            input: [
              { type: "text", text: "Replacement by agent", mentions: [] },
            ],
            permissionMode: "accept-edits",
            senderThreadId: senderThread.id,
          },
        }),
      ).resolves.toMatchObject({ ok: true, requestSequence: 8 });

      const replacement = listEvents(harness.db, { threadId: thread.id }).find(
        (event) => event.sequence === 8,
      );
      expect(JSON.parse(replacement?.data ?? "null")).toMatchObject({
        initiator: "agent",
        senderThreadId: senderThread.id,
        execution: {
          permissionMode: "accept-edits",
        },
        input: [
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining("Replacement by agent"),
          }),
        ],
      });
      const start = await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === thread.id,
      );
      expect(start.command).toMatchObject({
        options: { permissionEscalation: "deny" },
      });
    });
  });

  it("rejects an unknown agent caller before rewriting history", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        includeSecondTurn: false,
      });

      await expect(
        editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-unknown-agent",
            expectedRequestSequence: 2,
            input: [{ type: "text", text: "Replacement", mentions: [] }],
            senderThreadId: "thread-does-not-exist",
          },
        }),
      ).rejects.toThrow("Sender thread is invalid");
      expect(listEvents(harness.db, { threadId: thread.id })).toHaveLength(6);
    });
  });

  it("targets the latest user message when expectedRequestSequence is omitted, skipping agent turns", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      seedTurn(harness, {
        initiator: "agent",
        providerCheckpointId: "checkpoint-agent",
        providerThreadId: "provider-original",
        requestSequence: 12,
        senderThreadId: "sender-thread",
        text: "Agent follow-up",
        threadId: thread.id,
        turnId: "turn-agent",
      });

      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-latest",
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      expect(rewind.command).toMatchObject({
        retainThroughProviderCheckpoint: "checkpoint-first",
      });
      if (rewind.command.type !== "thread.rewind.prepare") {
        throw new Error("Expected a thread.rewind.prepare command");
      }
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-rewind",
      });
      await expect(editPromise).resolves.toMatchObject({ ok: true });

      const marker = listEvents(harness.db, { threadId: thread.id }).find(
        (event) => event.type === "system/operation",
      );
      expect(JSON.parse(marker?.data ?? "null")).toMatchObject({
        metadata: { cutoffSequence: 7 },
      });
    });
  });

  it("replaces an earlier Codex turn and removes every later conversation turn", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);

      await expect(
        editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-earlier-turn",
            expectedRequestSequence: 2,
            input: [
              { type: "text", text: "Replacement first message", mentions: [] },
            ],
          },
        }),
      ).resolves.toEqual({
        ok: true,
        operationId: "edit-op-earlier-turn",
        requestSequence: 13,
      });

      expect(
        listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
      ).toHaveLength(0);
      await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === thread.id,
      );
      expect(
        listEvents(harness.db, { threadId: thread.id }).map(
          (event) => event.sequence,
        ),
      ).toEqual([1, 12, 13]);
    });
  });

  it("replaces a turn containing an accepted steer", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        includeSecondTurn: false,
      });
      seedTurn(harness, {
        completionStatus: null,
        providerThreadId: "provider-original",
        requestSequence: 7,
        text: "Original steered message",
        threadId: thread.id,
        turnId: "turn-steered",
      });
      const steerRequestId = encodeClientTurnRequestIdNumber({ value: 11 });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        providerThreadId: "provider-original",
        sequence: 11,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: steerRequestId,
          input: [{ type: "text", text: "Accepted steer", mentions: [] }],
          target: { kind: "steer", expectedTurnId: "turn-steered" },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: { method: "turn/start", params: {} },
          source: "tell",
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        providerThreadId: "provider-original",
        sequence: 12,
        type: "turn/input/accepted",
        scope: turnScope("turn-steered"),
        data: {
          providerThreadId: "provider-original",
          clientRequestId: steerRequestId,
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        providerThreadId: "provider-original",
        sequence: 13,
        type: "turn/completed",
        scope: turnScope("turn-steered"),
        data: {
          providerThreadId: "provider-original",
          providerCheckpointId: "checkpoint-steered",
          status: "completed",
        },
      });

      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-steered-turn",
          expectedRequestSequence: 7,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      expect(rewind.command).toMatchObject({
        retainThroughProviderCheckpoint: "checkpoint-first",
        sourceProviderThreadId: "provider-original",
      });
      if (rewind.command.type !== "thread.rewind.prepare") {
        throw new Error("Expected a thread.rewind.prepare command");
      }
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-steered-edit",
      });

      await expect(editPromise).resolves.toEqual({
        ok: true,
        operationId: "edit-op-steered-turn",
        requestSequence: 15,
      });
      const stored = listEvents(harness.db, { threadId: thread.id });
      expect(stored.map((event) => event.sequence)).toEqual([
        1, 2, 3, 4, 5, 6, 14, 15,
      ]);
      expect(
        stored.some((event) => event.data.includes("Accepted steer")),
      ).toBe(false);
      const replacement = await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === thread.id,
      );
      expect(replacement.command).toMatchObject({
        fork: { sourceProviderThreadId: "provider-staged-steered-edit" },
        input: [{ type: "text", text: "Replacement", mentions: [] }],
      });
    });
  });

  it.each(["codex", "claude-code", "pi"] as const)(
    "starts a fresh %s session when editing the first turn",
    async (providerId) => {
      await withTestHarness(async (harness) => {
        const anchor = {
          type: "text" as const,
          text: "Reply anchor",
          mentions: [],
          visibility: "agent-only" as const,
        };
        const { environment, thread } = seedEditableThread(harness, {
          firstTurnLeadingAgentOnlyInput: [anchor],
          includeIdentity: false,
          includeSecondTurn: false,
          providerId,
        });
        const operationId = `edit-op-first-turn-${providerId}`;

        await expect(
          editThreadMessage(harness.deps, {
            senderUserId: null,
            environment,
            thread,
            payload: {
              operationId,
              expectedRequestSequence: 2,
              input: [
                {
                  type: "text",
                  text: "Replacement first message",
                  mentions: [],
                },
              ],
            },
          }),
        ).resolves.toEqual({
          ok: true,
          operationId,
          requestSequence: 8,
        });

        expect(
          listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
        ).toHaveLength(0);
        const replacement = await waitForQueuedCommand(
          harness,
          (queued) =>
            queued.command.type === "thread.start" &&
            queued.command.threadId === thread.id,
        );
        expect(replacement.command).toMatchObject({
          input: [anchor, { text: "Replacement first message" }],
        });
        expect(
          listQueuedThreadCommands(harness, "thread.start", thread.id),
        ).toEqual([expect.not.objectContaining({ fork: expect.anything() })]);
        expect(
          listEvents(harness.db, { threadId: thread.id }).map(
            (event) => event.sequence,
          ),
        ).toEqual([7, 8]);
        expect(
          listStoredProjectPromptHistoryRows(harness.db, {
            projectId: thread.projectId,
            limit: 10,
          }).map((entry) => entry.requestSequence),
        ).toEqual([8]);
        expect(
          listStoredThreadPromptHistoryRows(harness.db, {
            threadId: thread.id,
            limit: 10,
          }),
        ).toEqual([]);
      });
    },
  );

  it("keeps history intact until the staged Codex rewind succeeds, then replaces the suffix", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const payload = {
        operationId: "edit-op-success",
        expectedRequestSequence: 7,
        input: [
          { type: "text" as const, text: "Replacement message", mentions: [] },
        ],
        model: "gpt-5",
        serviceTier: "default" as const,
        reasoningLevel: "medium" as const,
        permissionMode: "full" as const,
      };
      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload,
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      expect(rewind.command).toMatchObject({
        sourceProviderThreadId: "provider-original",
        retainThroughProviderCheckpoint: "checkpoint-first",
        threadId: thread.id,
      });
      expect(listEvents(harness.db, { threadId: thread.id })).toHaveLength(11);

      if (rewind.command.type !== "thread.rewind.prepare") {
        throw new Error("Expected a thread.rewind.prepare command");
      }
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-rewind",
      });
      await expect(editPromise).resolves.toEqual({
        ok: true,
        operationId: "edit-op-success",
        requestSequence: 13,
      });

      const stored = listEvents(harness.db, { threadId: thread.id });
      expect(stored.map((event) => event.sequence)).toEqual([
        1, 2, 3, 4, 5, 6, 12, 13,
      ]);
      const replacement = stored.find((event) => event.sequence === 13);
      expect(replacement).toMatchObject({ type: "client/turn/requested" });
      expect(JSON.parse(replacement?.data ?? "null")).toMatchObject({
        input: [{ type: "text", text: "Replacement message", mentions: [] }],
      });
      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "active",
      });
      const replacementStart = await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === thread.id,
      );
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toEqual([
        expect.objectContaining({
          fork: { sourceProviderThreadId: "provider-staged-rewind" },
          input: [{ type: "text", text: "Replacement message", mentions: [] }],
        }),
      ]);
      await reportQueuedCommandSuccess(harness, replacementStart, {
        providerThreadId: "provider-replacement",
      });
      const discard = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.discard",
      );
      expect(discard.command).toMatchObject({
        leaseId:
          rewind.command.type === "thread.rewind.prepare"
            ? rewind.command.leaseId
            : undefined,
        threadId: thread.id,
      });
      await reportQueuedCommandSuccess(harness, discard, {});
      await expect(
        editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload,
        }),
      ).resolves.toEqual({
        ok: true,
        operationId: "edit-op-success",
        requestSequence: 13,
      });
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
      expect(
        listStoredProjectPromptHistoryRows(harness.db, {
          projectId: thread.projectId,
          limit: 10,
        }).map((entry) => entry.requestSequence),
      ).toEqual([2]);
      expect(
        listStoredThreadPromptHistoryRows(harness.db, {
          threadId: thread.id,
          limit: 10,
        }).map((entry) => entry.requestSequence),
      ).toEqual([13]);
    });
  });

  it("keeps an edit refused as a competing turn out of the running turn", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-competing",
          expectedRequestSequence: 7,
          input: [{ type: "text", text: "Replacement message", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-rewind",
      });
      await editPromise;
      const replacementStart = await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === thread.id,
      );

      await reportQueuedCommandError(harness, replacementStart, {
        errorCode: "competing_turn",
        errorMessage: `Refusing to start a competing turn for thread "${thread.id}" while another turn is active or starting`,
      });

      expect(
        listQueuedThreadCommands(harness, "turn.submit", thread.id),
      ).toEqual([]);
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toEqual([]);
    });
  });

  it("returns the committed result to an overlapping retry of the same operation", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const payload = {
        operationId: "edit-op-overlapping-retry",
        expectedRequestSequence: 7,
        input: [
          { type: "text" as const, text: "Replacement message", mentions: [] },
        ],
      };

      const firstEdit = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload,
      });
      const secondEdit = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload,
      });
      const editsResult = expect(
        Promise.all([firstEdit, secondEdit]),
      ).resolves.toEqual([
        {
          ok: true,
          operationId: payload.operationId,
          requestSequence: 13,
        },
        {
          ok: true,
          operationId: payload.operationId,
          requestSequence: 13,
        },
      ]);
      const firstRewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      const secondRewind = await waitForQueuedCommandAfter(
        harness,
        firstRewind.row.cursor,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      await reportQueuedCommandSuccess(harness, firstRewind, {
        providerThreadId: "provider-staged-overlap",
      });
      await reportQueuedCommandSuccess(harness, secondRewind, {
        providerThreadId: "provider-staged-overlap",
      });

      const losingLeaseDiscard = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.discard",
      );
      await reportQueuedCommandSuccess(harness, losingLeaseDiscard, {});

      await editsResult;
      await waitForQueuedCommand(
        harness,
        (queued) =>
          queued.command.type === "thread.start" &&
          queued.command.threadId === thread.id,
      );
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(1);
    });
  });

  it.each(MESSAGE_EDIT_PROVIDER_STATUS_MATRIX)(
    "$providerId supports $name",
    async ({
      name,
      precedingCompletionStatus,
      providerId,
      selectedCompletionStatus,
      threadStatus,
    }) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness, {
          firstCompletionStatus: precedingCompletionStatus,
          providerId,
          selectedCompletionStatus,
          threadStatus,
        });
        const operationId = `edit-op-${providerId}-${name.replaceAll(" ", "-")}`;
        const editPromise = editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId,
            expectedRequestSequence: 7,
            input: [
              { type: "text", text: "Replacement message", mentions: [] },
            ],
          },
        });

        const rewind = await waitForQueuedCommand(
          harness,
          (queued) => queued.command.type === "thread.rewind.prepare",
        );
        expect(rewind.command).toMatchObject({
          providerId,
          retainThroughProviderCheckpoint: "checkpoint-first",
          sourceProviderThreadId: "provider-original",
        });
        if (rewind.command.type !== "thread.rewind.prepare") {
          throw new Error("Expected a thread.rewind.prepare command");
        }
        await reportQueuedCommandSuccess(harness, rewind, {
          providerThreadId: `provider-staged-${providerId}`,
        });
        await expect(editPromise).resolves.toMatchObject({
          ok: true,
          operationId,
        });
      });
    },
  );

  it("edits after stopping a Pi turn and completing the next turn", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        firstCompletionStatus: null,
        firstProviderCheckpoint: null,
        includeSecondTurn: false,
        providerId: "pi",
        threadStatus: "active",
      });

      requestThreadStopForCurrentState(harness.deps, thread);
      const stop = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.stop",
      );
      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: "pi-entry-after-abort",
      });

      seedTurn(harness, {
        providerCheckpointId: "pi-entry-next-completion",
        providerThreadId: "provider-original",
        requestSequence: 8,
        text: "Original last message",
        threadId: thread.id,
        turnId: "turn-last",
      });
      createPromptHistoryEntry(harness.db, {
        input: [{ type: "text", text: "Original last message", mentions: [] }],
        projectId: thread.projectId,
        requestSequence: 8,
        scope: "thread",
        threadId: thread.id,
      });

      const stoppedThread = getThread(harness.db, thread.id);
      if (!stoppedThread) {
        throw new Error("Expected stopped Pi thread");
      }
      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread: stoppedThread,
        payload: {
          operationId: "edit-op-pi-after-stopped-turn",
          expectedRequestSequence: 8,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });

      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      expect(rewind.command).toMatchObject({
        providerId: "pi",
        retainThroughProviderCheckpoint: "pi-entry-after-abort",
        sourceProviderThreadId: "provider-original",
      });
      if (rewind.command.type !== "thread.rewind.prepare") {
        throw new Error("Expected a thread.rewind.prepare command");
      }
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-pi-after-stop",
      });

      await expect(editPromise).resolves.toMatchObject({
        ok: true,
        operationId: "edit-op-pi-after-stopped-turn",
      });
    });
  });

  it("rejects grouped requests", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      seedTurn(harness, {
        inputGroups: [
          [{ type: "text", text: "Grouped first", mentions: [] }],
          [{ type: "text", text: "Grouped second", mentions: [] }],
        ],
        providerCheckpointId: "checkpoint-grouped",
        providerThreadId: "provider-original",
        requestSequence: 12,
        text: "Grouped request",
        threadId: thread.id,
        turnId: "turn-grouped",
      });

      await expect(
        editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-grouped",
            expectedRequestSequence: 12,
            input: [{ type: "text", text: "Replacement", mentions: [] }],
          },
        }),
      ).rejects.toThrow("Grouped messages cannot be edited yet");
    });
  });

  it("resolves the latest edit past ineligible candidates", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      seedTurn(harness, {
        inputGroups: [
          [{ type: "text", text: "Grouped a", mentions: [] }],
          [{ type: "text", text: "Grouped b", mentions: [] }],
        ],
        providerCheckpointId: "checkpoint-grouped",
        providerThreadId: "provider-original",
        requestSequence: 12,
        text: "Grouped request",
        threadId: thread.id,
        turnId: "turn-grouped",
      });

      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-paginated",
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rejectedEdit =
        expect(editPromise).rejects.toThrow("Codex fork failed");
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      expect(rewind.command).toMatchObject({
        retainThroughProviderCheckpoint: "checkpoint-first",
      });
      await reportQueuedCommandError(harness, rewind, {
        errorCode: "provider_error",
        errorMessage: "Codex fork failed",
      });
      await rejectedEdit;
    });
  });

  it("edits an idle selected turn without a completion event", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      seedTurn(harness, {
        completionStatus: null,
        providerThreadId: "provider-original",
        requestSequence: 12,
        text: "Incomplete request",
        threadId: thread.id,
        turnId: "turn-incomplete",
      });

      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-incomplete-turn",
          expectedRequestSequence: 12,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      if (rewind.command.type !== "thread.rewind.prepare") {
        throw new Error("Expected a thread.rewind.prepare command");
      }
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-incomplete-edit",
      });

      await expect(editPromise).resolves.toMatchObject({
        ok: true,
        operationId: "edit-op-incomplete-turn",
      });
    });
  });

  it("keeps the settlements of background work and delegations started before the edited message", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        includeSecondTurn: false,
        providerId: "claude-code",
      });
      const backgroundTask = (id: string, taskStatus: "running" | "stopped") =>
        ({
          id,
          type: "backgroundTask",
          taskType: "local_bash",
          description: `Command ${id}`,
          status: taskStatus === "running" ? "pending" : "interrupted",
          taskStatus,
          skipTranscript: false,
          foreground: false,
        }) as const;
      const seedTaskEvent = (args: {
        id: string;
        sequence: number;
        taskStatus: "running" | "stopped";
      }) =>
        seedStoredEvent(harness.deps, {
          threadId: thread.id,
          providerThreadId: "provider-original",
          sequence: args.sequence,
          ...(args.taskStatus === "running"
            ? {
                type: "item/started" as const,
                scope: turnScope("turn-first"),
              }
            : {
                type: "item/backgroundTask/completed" as const,
                scope: threadScope(),
              }),
          itemId: args.id,
          itemKind: "backgroundTask",
          data: {
            providerThreadId: "provider-original",
            item: backgroundTask(args.id, args.taskStatus),
          },
        });
      const seedDelegationEvent = (args: {
        id: string;
        sequence: number;
        status: "inProgress" | "completed";
      }) =>
        seedStoredEvent(harness.deps, {
          threadId: thread.id,
          providerThreadId: "provider-original",
          sequence: args.sequence,
          ...(args.status === "inProgress"
            ? {
                type: "item/started" as const,
                scope: turnScope("turn-first"),
              }
            : {
                type: "item/delegation/completed" as const,
                scope: threadScope(),
              }),
          itemId: args.id,
          itemKind: "delegation",
          data: {
            providerThreadId: "provider-original",
            item: {
              id: args.id,
              type: "delegation",
              childRef: `child-${args.id}`,
              label: `Agent ${args.id}`,
              status: args.status,
              background: true,
            },
          },
        });
      seedTaskEvent({ id: "task-before", sequence: 7, taskStatus: "running" });
      seedDelegationEvent({
        id: "delegation-before",
        sequence: 8,
        status: "inProgress",
      });
      seedTurn(harness, {
        completionStatus: "interrupted",
        providerCheckpointId: "checkpoint-last",
        providerThreadId: "provider-original",
        requestSequence: 9,
        text: "Original last message",
        threadId: thread.id,
        turnId: "turn-last",
      });
      seedDelegationEvent({
        id: "delegation-before",
        sequence: 14,
        status: "completed",
      });
      seedTaskEvent({ id: "task-before", sequence: 15, taskStatus: "stopped" });
      seedTaskEvent({ id: "task-after", sequence: 16, taskStatus: "running" });
      seedTaskEvent({ id: "task-after", sequence: 17, taskStatus: "stopped" });
      seedDelegationEvent({
        id: "delegation-after",
        sequence: 18,
        status: "inProgress",
      });
      seedDelegationEvent({
        id: "delegation-after",
        sequence: 19,
        status: "completed",
      });

      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-background-settlement",
          expectedRequestSequence: 9,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-background-edit",
      });

      await expect(editPromise).resolves.toEqual({
        ok: true,
        operationId: "edit-op-background-settlement",
        requestSequence: 23,
      });
      const remaining = listEvents(harness.db, { threadId: thread.id });
      expect(
        remaining
          .filter((event) => event.sequence >= 9)
          .map((event) => [event.sequence, event.type, event.itemId]),
      ).toEqual([
        [20, "system/operation", null],
        [21, "item/delegation/completed", "delegation-before"],
        [22, "item/backgroundTask/completed", "task-before"],
        [23, "client/turn/requested", null],
      ]);
      const [carriedDelegation, carriedTask] = remaining.slice(-3, -1);
      for (const carried of [carriedDelegation, carriedTask]) {
        expect(carried).toMatchObject({
          providerThreadId: "provider-original",
          scopeKind: "thread",
        });
      }
      expect(JSON.parse(carriedDelegation?.data ?? "null")).toMatchObject({
        item: { id: "delegation-before", status: "completed" },
      });
      expect(JSON.parse(carriedTask?.data ?? "null")).toMatchObject({
        item: {
          id: "task-before",
          status: "interrupted",
          taskStatus: "stopped",
        },
      });
      expect(
        listActiveBackgroundTaskCountsByThreadIds(harness.db, {
          threadIds: [thread.id],
        }),
      ).toEqual([]);
    });
  });

  it.each(["local_bash", "local_agent", "local_subagent", "local_workflow"])(
    "stops %s before replacing the session and retains its terminal card",
    async (taskType) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness);
        const item = {
          id: "background-retained",
          type: "backgroundTask",
          taskType,
          description: "Running work",
          status: "pending",
          taskStatus: "running",
          skipTranscript: false,
          foreground: false,
        };
        seedStoredEvent(harness.deps, {
          threadId: thread.id,
          sequence: 12,
          type: "item/started",
          scope: threadScope(),
          providerThreadId: "provider-original",
          itemId: item.id,
          itemKind: "backgroundTask",
          data: { providerThreadId: "provider-original", item },
        });
        seedTurn(harness, {
          threadId: thread.id,
          requestSequence: 13,
          turnId: "turn-edit",
          text: "Edit this",
          providerThreadId: "provider-original",
          providerCheckpointId: "checkpoint-edit",
        });
        seedStoredEvent(harness.deps, {
          threadId: thread.id,
          sequence: 18,
          type: "item/started",
          scope: threadScope(),
          providerThreadId: "provider-original",
          itemId: "background-removed",
          itemKind: "backgroundTask",
          data: {
            providerThreadId: "provider-original",
            item: { ...item, id: "background-removed" },
          },
        });
        const editing = editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-background",
            expectedRequestSequence: 13,
            input: [{ type: "text", text: "Replacement", mentions: [] }],
          },
        });
        const stop = await waitForQueuedCommand(
          harness,
          (queued) => queued.command.type === "thread.stop",
        );
        expect(stop.command).toMatchObject({ intent: "release" });
        expect(
          listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
        ).toHaveLength(0);
        await reportQueuedCommandSuccess(harness, stop, {
          providerCheckpointId: null,
        });
        const rewind = await waitForQueuedCommand(
          harness,
          (queued) => queued.command.type === "thread.rewind.prepare",
        );
        await reportQueuedCommandSuccess(harness, rewind, {
          providerThreadId: "replacement-session",
        });
        const result = await editing;
        const rows = listEvents(harness.db, { threadId: thread.id });
        expect(
          rows.find((row) => row.sequence === result.requestSequence)?.type,
        ).toBe("client/turn/requested");
        expect(
          rows.filter((row) => row.itemId === "background-removed"),
        ).toHaveLength(0);
        expect(
          rows
            .filter((row) => row.itemId === item.id)
            .map((row) => ({ type: row.type, data: JSON.parse(row.data) })),
        ).toMatchObject([
          { type: "item/started" },
          {
            type: "item/backgroundTask/completed",
            data: { item: { taskStatus: "stopped", status: "interrupted" } },
          },
        ]);
        expect(
          listOpenBackgroundTaskItemRowsForThread(harness.db, {
            threadId: thread.id,
          }),
        ).toEqual([]);
      });
    },
  );

  it("preserves history when stopping background work fails", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const item = {
        id: "background-task",
        type: "backgroundTask",
        taskType: "local_bash",
        description: "Background command",
        status: "pending",
        taskStatus: "running",
        skipTranscript: false,
        foreground: false,
      };
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 12,
        type: "item/started",
        scope: threadScope(),
        providerThreadId: "provider-original",
        itemId: item.id,
        itemKind: "backgroundTask",
        data: { providerThreadId: "provider-original", item },
      });
      seedTurn(harness, {
        threadId: thread.id,
        requestSequence: 13,
        turnId: "turn-edit",
        text: "Edit this",
        providerThreadId: "provider-original",
        providerCheckpointId: "checkpoint-edit",
      });
      const before = listEvents(harness.db, { threadId: thread.id });
      const editing = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-task-outcome",
          expectedRequestSequence: 13,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rejected = expect(editing).rejects.toThrow("Cannot stop provider");
      const stop = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.stop",
      );
      await reportQueuedCommandError(harness, stop, {
        errorCode: "provider_error",
        errorMessage: "Cannot stop provider",
      });
      await rejected;
      expect(listEvents(harness.db, { threadId: thread.id })).toEqual(before);
      expect(
        listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
      ).toHaveLength(0);
    });
  });

  it("stops an active selected turn before editing it", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        threadStatus: "active",
      });
      seedTurn(harness, {
        completionStatus: null,
        providerThreadId: "provider-original",
        requestSequence: 12,
        text: "Running request",
        threadId: thread.id,
        turnId: "turn-running",
      });

      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-active-turn",
          expectedRequestSequence: 12,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const stop = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.stop",
      );
      expect(getThread(harness.db, thread.id)).toMatchObject({
        status: "stopping",
      });
      expect(
        listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
      ).toHaveLength(0);
      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });

      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      if (rewind.command.type !== "thread.rewind.prepare") {
        throw new Error("Expected a thread.rewind.prepare command");
      }
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-active-edit",
      });

      await expect(editPromise).resolves.toMatchObject({
        ok: true,
        operationId: "edit-op-active-turn",
      });
    });
  });

  it("retains queued messages and reports the retry it discards as cancelled", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const queuedMessage = seedQueuedMessage(harness.deps, {
        content: [{ type: "text", text: "Keep this queued", mentions: [] }],
        threadId: thread.id,
      });
      const retry = createQueuedThreadMessage(harness.db, harness.deps.hub, {
        senderUserId: null,
        threadId: thread.id,
        content: [{ type: "text", text: "Original message", mentions: [] }],
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        waitingOn: { kind: "time" },
        sendAt: Date.now() + 60_000,
        payload: {
          kind: "retry",
          retryOfTurnRequestId: encodeClientTurnRequestIdNumber({ value: 7 }),
          attempt: 2,
          reason: "Rate limited",
        },
        systemNotice: null,
      });
      const events = recordQueuedMessageEvents();
      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-retain-queue",
          expectedRequestSequence: 7,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-retain-queue",
      });
      await expect(editPromise).resolves.toMatchObject({ ok: true });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        { id: queuedMessage.id },
      ]);
      expect(
        listQueuedThreadMessages(harness.db, thread.id),
      ).not.toContainEqual(expect.objectContaining({ id: retry.id }));
      expect(events).toEqual([{ event: "cancelled", id: retry.id }]);
    });
  });

  it("rechecks claimed queued messages after rewind preparation", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-queue-race",
          expectedRequestSequence: 7,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      const queuedMessage = seedQueuedMessage(harness.deps, {
        content: [
          { type: "text", text: "Queued while preparing", mentions: [] },
        ],
        threadId: thread.id,
      });
      expect(
        claimQueuedThreadMessageGroup(
          harness.db,
          harness.deps.hub,
          queuedMessage.id,
          { kind: "explicit-send" },
        ),
      ).not.toBeNull();
      const rejectedEdit = expect(editPromise).rejects.toThrow(
        "Wait for queued messages being sent before editing a message",
      );
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-queue-race",
      });
      const discard = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.discard",
      );
      expect(discard.command).toMatchObject({
        leaseId:
          rewind.command.type === "thread.rewind.prepare"
            ? rewind.command.leaseId
            : undefined,
      });
      await reportQueuedCommandSuccess(harness, discard, {});
      await rejectedEdit;
      expect(listEvents(harness.db, { threadId: thread.id })).toHaveLength(11);
    });
  });

  it("rechecks pending interactions in the edit commit transaction", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      let pendingInteractionChecks = 0;
      const originalHasPendingInteraction =
        harness.deps.pendingInteractions.hasTurnBoundPendingThreadInteraction.bind(
          harness.deps.pendingInteractions,
        );
      const pendingInteractionSpy = vi
        .spyOn(
          harness.deps.pendingInteractions,
          "hasTurnBoundPendingThreadInteraction",
        )
        .mockImplementation((threadId) => {
          pendingInteractionChecks += 1;
          if (pendingInteractionChecks === 2) {
            createPendingInteraction(harness.db, {
              originKind: "plugin",
              pluginId: "plugin-edit-race",
              rendererId: "renderer-edit-race",
              threadId,
              turnId: null,
              payload: JSON.stringify({ kind: "plugin", title: "Confirm" }),
            });
            return false;
          }
          return originalHasPendingInteraction(threadId);
        });
      try {
        const editPromise = editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-interaction-race",
            expectedRequestSequence: 7,
            input: [{ type: "text", text: "Replacement", mentions: [] }],
          },
        });
        const rewind = await waitForQueuedCommand(
          harness,
          (queued) => queued.command.type === "thread.rewind.prepare",
        );
        const rejectedEdit = expect(editPromise).rejects.toThrow(
          "Resolve the pending interaction before editing the message",
        );
        await reportQueuedCommandSuccess(harness, rewind, {
          providerThreadId: "provider-staged-interaction-race",
        });
        const discard = await waitForQueuedCommand(
          harness,
          (queued) => queued.command.type === "thread.rewind.discard",
        );
        await reportQueuedCommandSuccess(harness, discard, {});
        await rejectedEdit;
        expect(listEvents(harness.db, { threadId: thread.id })).toHaveLength(
          11,
        );
      } finally {
        pendingInteractionSpy.mockRestore();
      }
    });
  });

  it("discards the staged rewind when the thread changes before commit", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-high-water-race",
          expectedRequestSequence: 7,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      seedStoredEvent(harness.deps, {
        data: { operation: "concurrent-change" },
        sequence: 12,
        scope: threadScope(),
        threadId: thread.id,
        type: "system/operation",
      });
      const rejectedEdit = expect(editPromise).rejects.toThrow(
        "The thread changed while the edit was being prepared",
      );
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-high-water-race",
      });
      const discard = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.discard",
      );
      await reportQueuedCommandSuccess(harness, discard, {});
      await rejectedEdit;
      expect(
        listEvents(harness.db, { threadId: thread.id }).map(
          (event) => event.sequence,
        ),
      ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    });
  });

  it.each([0, 140])(
    "refuses an edit that erases a shared claim with a %i ms gap before preparing a rewind",
    async (gap) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness);
        const other = seedThread(harness.deps, {
          environmentId: environment.id,
          projectId: thread.projectId,
        });
        for (const [threadId, sequence, createdAt] of [
          [thread.id, 12, 1_787_775_164_121],
          [other.id, 1, 1_787_775_164_121 + gap],
        ] as const) {
          seedStoredEvent(harness.deps, {
            threadId,
            sequence,
            createdAt,
            environmentId: environment.id,
            providerThreadId: "provider-shared-after-first-turn",
            type: "thread/identity",
            scope: threadScope(),
            data: {},
          });
        }
        const before = listEvents(harness.db, { threadId: thread.id });
        await expect(
          editThreadMessage(harness.deps, {
            senderUserId: null,
            environment,
            thread,
            payload: {
              operationId: "edit-shared-claim",
              expectedRequestSequence: 7,
              input: [{ type: "text", text: "Replacement", mentions: [] }],
            },
          }),
        ).rejects.toThrow("would erase provider session ownership");
        expect(
          listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
        ).toHaveLength(0);
        expect(
          listQueuedThreadCommands(harness, "thread.start", thread.id),
        ).toHaveLength(0);
        expect(listEvents(harness.db, { threadId: thread.id })).toEqual(before);
      });
    },
  );

  it("discards a staged rewind without rewriting history when another thread claims the session before commit", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness);
      const other = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: thread.projectId,
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        sequence: 12,
        createdAt: 1_787_775_164_121,
        environmentId: environment.id,
        providerThreadId: "provider-shared-after-first-turn",
        type: "thread/identity",
        scope: threadScope(),
        data: {},
      });
      const before = listEvents(harness.db, { threadId: thread.id });
      const editing = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-racing-shared-claim",
          expectedRequestSequence: 7,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });
      const rejected = expect(editing).rejects.toThrow(
        "would erase provider session ownership",
      );
      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      seedStoredEvent(harness.deps, {
        threadId: other.id,
        sequence: 1,
        createdAt: 1_787_775_164_261,
        environmentId: environment.id,
        providerThreadId: "provider-shared-after-first-turn",
        type: "thread/identity",
        scope: threadScope(),
        data: {},
      });
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-claim-race",
      });
      const discard = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.discard",
      );
      await reportQueuedCommandSuccess(harness, discard, {});
      await rejected;
      expect(listEvents(harness.db, { threadId: thread.id })).toEqual(before);
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
    });
  });

  it("refuses to rewind through a turn recorded under another thread's provider session", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        firstProviderThreadId: "provider-foreign",
      });
      const owner = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: thread.projectId,
        providerId: "codex",
      });
      seedStoredEvent(harness.deps, {
        threadId: owner.id,
        environmentId: environment.id,
        providerThreadId: "provider-foreign",
        createdAt: 1,
        sequence: 1,
        type: "thread/identity",
        scope: threadScope(),
        data: {},
      });

      await expect(
        editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-foreign-session",
            expectedRequestSequence: 7,
            input: [{ type: "text", text: "Replacement", mentions: [] }],
          },
        }),
      ).rejects.toThrow("recorded under another thread's provider session");
      expect(
        listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
      ).toHaveLength(0);
      expect(
        listQueuedThreadCommands(harness, "thread.start", thread.id),
      ).toHaveLength(0);
    });
  });

  it("refuses to rewind through a turn whose session another thread announced in the same millisecond", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedEditableThread(harness, {
        firstProviderThreadId: "provider-tied",
      });
      const other = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: thread.projectId,
        providerId: "codex",
      });
      for (const [threadId, sequence] of [
        [thread.id, 100],
        [other.id, 1],
      ] as const) {
        seedStoredEvent(harness.deps, {
          threadId,
          environmentId: environment.id,
          providerThreadId: "provider-tied",
          createdAt: 1_787_789_348_554,
          sequence,
          type: "thread/identity",
          scope: threadScope(),
          data: {},
        });
      }
      const eventsBefore = listEvents(harness.db, { threadId: thread.id });

      await expect(
        editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-tied-session",
            expectedRequestSequence: 7,
            input: [{ type: "text", text: "Replacement", mentions: [] }],
          },
        }),
      ).rejects.toThrow(
        "recorded under a provider session another thread announced at the same moment",
      );
      expect(
        listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
      ).toHaveLength(0);
      expect(listEvents(harness.db, { threadId: thread.id })).toEqual(
        eventsBefore,
      );
    });
  });

  it.each(["claude-code", "pi"] as const)(
    "rejects a %s rewind through legacy history without a checkpoint",
    async (providerId) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness, {
          firstProviderCheckpoint: null,
          providerId,
        });

        await expect(
          editThreadMessage(harness.deps, {
            senderUserId: null,
            environment,
            thread,
            payload: {
              operationId: `edit-op-legacy-${providerId}`,
              expectedRequestSequence: 7,
              input: [{ type: "text", text: "Replacement", mentions: [] }],
            },
          }),
        ).rejects.toThrow("no editable history checkpoint");
        expect(
          listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
        ).toHaveLength(0);
      });
    },
  );

  it("falls back to a legacy Codex turn id when history has no checkpoint", async () => {
    await withTestHarness(async (harness) => {
      const legacyCodexTurnId = "019f1234-5678-7abc-8def-0123456789ab";
      const { environment, thread } = seedEditableThread(harness, {
        firstProviderCheckpoint: null,
        firstTurnId: legacyCodexTurnId,
      });
      const editPromise = editThreadMessage(harness.deps, {
        senderUserId: null,
        environment,
        thread,
        payload: {
          operationId: "edit-op-legacy-codex",
          expectedRequestSequence: 7,
          input: [{ type: "text", text: "Replacement", mentions: [] }],
        },
      });

      const rewind = await waitForQueuedCommand(
        harness,
        (queued) => queued.command.type === "thread.rewind.prepare",
      );
      expect(rewind.command).toMatchObject({
        retainThroughProviderCheckpoint: legacyCodexTurnId,
      });
      if (rewind.command.type !== "thread.rewind.prepare") {
        throw new Error("Expected a thread.rewind.prepare command");
      }
      await reportQueuedCommandSuccess(harness, rewind, {
        providerThreadId: "provider-staged-legacy-codex",
      });
      await expect(editPromise).resolves.toMatchObject({ ok: true });
    });
  });

  it.each(["completed", "failed", "interrupted"] as const)(
    "does not send a bb turn id to Codex when a %s turn has no checkpoint",
    async (firstCompletionStatus) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness, {
          firstCompletionStatus,
          firstProviderCheckpoint: null,
          firstTurnId: "da2f291120-t3",
        });

        await expect(
          editThreadMessage(harness.deps, {
            senderUserId: null,
            environment,
            thread,
            payload: {
              operationId: `edit-op-missing-${firstCompletionStatus}-codex-checkpoint`,
              expectedRequestSequence: 7,
              input: [{ type: "text", text: "Replacement", mentions: [] }],
            },
          }),
        ).rejects.toThrow("no editable history checkpoint");
        expect(
          listQueuedThreadCommands(harness, "thread.rewind.prepare", thread.id),
        ).toHaveLength(0);
      });
    },
  );

  it.each(["provider-original", "provider-other-session"])(
    "preserves history without guessing a repair when checkpoint session %s cannot stage the rewind",
    async (firstProviderThreadId) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness, {
          firstProviderThreadId,
        });
        const originalEvents = listEvents(harness.db, { threadId: thread.id });
        const editPromise = editThreadMessage(harness.deps, {
          senderUserId: null,
          environment,
          thread,
          payload: {
            operationId: "edit-op-failure",
            expectedRequestSequence: 7,
            input: [{ type: "text", text: "Replacement", mentions: [] }],
          },
        });
        const rejectedEdit = expect(editPromise).rejects.toThrow(
          "turn not found: checkpoint-first",
        );
        const rewind = await waitForQueuedCommand(
          harness,
          (queued) => queued.command.type === "thread.rewind.prepare",
        );
        await reportQueuedCommandError(harness, rewind, {
          errorCode: "provider_error",
          errorMessage: "turn not found: checkpoint-first",
        });

        await rejectedEdit;
        expect(rewind.command).toMatchObject({
          sourceProviderThreadId: firstProviderThreadId,
          retainThroughProviderCheckpoint: "checkpoint-first",
        });
        expect(listEvents(harness.db, { threadId: thread.id })).toEqual(
          originalEvents,
        );
        expect(
          listQueuedThreadCommands(harness, "thread.start", thread.id),
        ).toHaveLength(0);
      });
    },
  );

  it.each([
    {
      name: "a provider that declares no session rewind",
      providerId: "acp-grok",
      archived: false,
      refusal: "Editing messages is not supported for acp-grok",
    },
    {
      name: "an archived thread",
      providerId: "codex",
      archived: true,
      refusal: "The thread is not writable",
    },
  ])(
    "reports and enforces the same refusal for $name",
    async ({ providerId, archived, refusal }) => {
      await withTestHarness(async (harness) => {
        const { environment, thread } = seedEditableThread(harness, {
          providerId,
        });
        const canEditMessages = async () =>
          threadResponseSchema.parse(
            await readJson(
              await harness.app.request(`/api/v1/threads/${thread.id}`),
            ),
          ).canEditMessages;
        if (archived) {
          expect(await canEditMessages()).toBe(true);
          harness.db.$client
            .prepare("UPDATE threads SET archived_at = 1 WHERE id = ?")
            .run(thread.id);
        }

        expect(await canEditMessages()).toBe(false);
        await expect(
          editThreadMessage(harness.deps, {
            senderUserId: null,
            environment,
            thread,
            payload: {
              operationId: "edit-op-refused",
              expectedRequestSequence: 7,
              input: [{ type: "text", text: "Replacement", mentions: [] }],
            },
          }),
        ).rejects.toThrow(refusal);
      });
    },
  );
});
