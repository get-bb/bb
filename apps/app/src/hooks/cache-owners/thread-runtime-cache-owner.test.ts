import type { ThreadListEntry, ThreadQueuedMessage } from "@bb/domain";
import type {
  SidebarBootstrapResponse,
  ThreadSearchResponse,
  ThreadTimelineResponse,
  TimelineRow,
} from "@bb/server-contract";
import { QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "@/lib/query-client";
import {
  makeThreadListEntry as makeThreadListEntryFixture,
  makeThreadQueuedMessage as makeThreadQueuedMessageFixture,
} from "@bb/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { makeThreadTimelineResponse as makeTimelineResponse } from "@/test/fixtures/thread-responses";
import {
  sidebarNavigationQueryKey,
  threadListQueryKey,
  threadPromptHistoryQueryKey,
  threadQueryKey,
  threadQueuedMessagesQueryKey,
  threadSearchQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import { threadDefaultExecutionOptionsQueryKey } from "../queries/thread-default-execution-options-query";
import {
  applyQueuedMessageSendResult,
  applyQueuedMessageUpdateResult,
  applySendThreadMessageSuccess,
  applyThreadPlanCancellationResult,
  beginRemoveQueuedMessageTransaction,
  beginReorderQueuedMessageTransaction,
  beginSendQueuedMessageTransaction,
  beginSendThreadMessageTransaction,
  beginUpdateQueuedMessageTransaction,
  rollbackRemoveQueuedMessageTransaction,
  rollbackSendThreadMessageTransaction,
  rollbackUpdateQueuedMessageTransaction,
} from "./thread-runtime-cache-owner";

function makeThreadListEntry(id = "thread-1"): ThreadListEntry {
  return makeThreadListEntryFixture({
    id,
    projectId: "project-1",
    environmentId: "env-1",
    status: "active",
    lastReadAt: null,
    latestAttentionAt: 50,
    createdAt: 1,
    updatedAt: 1,
    runtime: {
      displayStatus: "active",
    },
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 1,
    },
    environmentHostId: "host-1",
    environmentName: "Environment",
    environmentBranchName: "main",
  });
}

function makeSidebarNavigation(
  threads: ThreadListEntry[],
): SidebarBootstrapResponse {
  return makeSidebarBootstrapResponse({
    projects: [
      makeProjectWithThreadsResponse({
        id: "project-1",
        name: "Project",
        createdAt: 1,
        updatedAt: 1,
        threads,
      }),
    ],
  });
}

function makeSearchResponse(thread: ThreadListEntry): ThreadSearchResponse {
  return {
    active: {
      total: 1,
      totalCapped: false,
      results: [{ thread, matches: [] }],
    },
    archived: { total: 0, totalCapped: false, results: [] },
  };
}

function makeQueuedMessage(
  message: Partial<ThreadQueuedMessage> = {},
): ThreadQueuedMessage {
  return makeThreadQueuedMessageFixture({
    id: "qmsg-1",
    threadId: "thread-1",
    model: "codex-test",
    createdAt: 1,
    updatedAt: 1,
    ...message,
  });
}

describe("thread runtime cache owner", () => {
  it("reconciles authoritative Plan cancellation across banner caches while preserving independent state", () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const thread = makeThreadListEntry();
    const listKey = threadListQueryKey({
      archived: false,
      projectId: "project-1",
    });
    const secondListKey = threadListQueryKey({
      archived: false,
      projectId: undefined,
    });
    const searchKey = threadSearchQueryKey({
      query: "work",
      limitPerGroup: 20,
    });
    queryClient.setQueryData(listKey, [thread]);
    queryClient.setQueryData(secondListKey, [thread]);
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarNavigation([thread]),
    );
    queryClient.setQueryData(searchKey, makeSearchResponse(thread));
    queryClient.setQueryData(threadTimelineQueryKey("thread-1"), {
      ...makeTimelineResponse(),
      activePromptMode: {
        mode: "plan",
        providerId: "codex",
        prompt: "Plan the work",
      },
      extensionStates: { "provider-codex/goal": { status: "active" } },
    });

    applyThreadPlanCancellationResult({ queryClient, threadId: "thread-1" });

    const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey("thread-1"),
    );
    expect(timeline?.activePromptMode).toBeNull();
    expect(timeline?.extensionStates).toEqual({
      "provider-codex/goal": { status: "active" },
    });

    const listEntries = [listKey, secondListKey].map(
      (queryKey) => queryClient.getQueryData<ThreadListEntry[]>(queryKey)?.[0],
    );
    const sidebarEntry = queryClient.getQueryData<SidebarBootstrapResponse>(
      sidebarNavigationQueryKey(),
    )?.projects[0]?.threads[0];
    const searchEntry =
      queryClient.getQueryData<ThreadSearchResponse>(searchKey)?.active
        .results[0]?.thread;

    for (const entry of [...listEntries, sidebarEntry, searchEntry]) {
      expect(entry?.activity).toMatchObject({
        activePlanModeCount: 0,
        activeWorkflowCount: 0,
      });
    }
  });

  it("omits agent-only text from optimistic user messages", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );

    await beginSendThreadMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        mode: "auto",
        input: [
          {
            type: "text",
            text: "Hidden source context",
            mentions: [],
            visibility: "agent-only",
          },
          {
            type: "text",
            text: "Visible question",
            mentions: [],
          },
        ],
      },
    });

    const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey("thread-1"),
    );
    expect(timeline?.rows).toHaveLength(1);
    expect(timeline?.rows[0]).toMatchObject({
      kind: "conversation",
      role: "user",
      text: "Visible question",
    });
  });

  it("updates queued message content without changing its queue position", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-first" }),
      makeQueuedMessage({ id: "qmsg-edit", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-last" }),
    ];
    queryClient.setQueryData(
      threadQueuedMessagesQueryKey("thread-1"),
      previousQueue,
    );
    const request = {
      expectedUpdatedAt: 1,
      id: "thread-1",
      input: [{ type: "text" as const, text: "Edited", mentions: [] }],
      queuedMessageId: "qmsg-edit",
    };

    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });
    expect(
      queryClient
        .getQueryData<ThreadQueuedMessage[]>(
          threadQueuedMessagesQueryKey("thread-1"),
        )
        ?.map((queuedMessage) => ({
          content: queuedMessage.content,
          groupWithNext: queuedMessage.groupWithNext,
          id: queuedMessage.id,
        })),
    ).toEqual([
      expect.objectContaining({ id: "qmsg-first" }),
      {
        content: [{ type: "text", text: "Edited", mentions: [] }],
        groupWithNext: true,
        id: "qmsg-edit",
      },
      expect.objectContaining({ id: "qmsg-last" }),
    ]);

    applyQueuedMessageUpdateResult({
      queryClient,
      queuedMessage: makeQueuedMessage({
        id: "qmsg-edit",
        content: [{ type: "text", text: "Edited", mentions: [] }],
        groupWithNext: true,
        updatedAt: 2,
      }),
      threadId: "thread-1",
    });
    expect(
      queryClient
        .getQueryData<ThreadQueuedMessage[]>(
          threadQueuedMessagesQueryKey("thread-1"),
        )
        ?.map((queuedMessage) => queuedMessage.id),
    ).toEqual(["qmsg-first", "qmsg-edit", "qmsg-last"]);

    expect(transaction.previousQueuedMessage).toEqual(previousQueue[1]);
  });

  it("rolls back only edited fields while preserving concurrent queue changes", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const first = makeQueuedMessage({ id: "qmsg-first" });
    const edited = makeQueuedMessage({
      id: "qmsg-edit",
      content: [{ type: "text", text: "Original", mentions: [] }],
      groupWithNext: true,
      updatedAt: 5,
    });
    const last = makeQueuedMessage({ id: "qmsg-last" });
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      first,
      edited,
      last,
    ]);
    const request = {
      expectedUpdatedAt: edited.updatedAt,
      id: "thread-1",
      input: [{ type: "text" as const, text: "Edited", mentions: [] }],
      queuedMessageId: edited.id,
    };
    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });
    const added = makeQueuedMessage({ id: "qmsg-added" });
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      last,
      {
        ...edited,
        content: request.input,
        groupWithNext: false,
        updatedAt: transaction.optimisticUpdatedAt!,
      },
      added,
    ]);

    rollbackUpdateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });

    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toEqual([last, { ...edited, groupWithNext: false }, added]);
  });

  it("does not roll back a newer update to the same queued message", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const edited = makeQueuedMessage({
      id: "qmsg-edit",
      content: [{ type: "text", text: "Original", mentions: [] }],
      updatedAt: 5,
    });
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      edited,
    ]);
    const request = {
      expectedUpdatedAt: edited.updatedAt,
      id: "thread-1",
      input: [{ type: "text" as const, text: "First edit", mentions: [] }],
      queuedMessageId: edited.id,
    };
    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });
    const newerQueuedMessage = {
      ...edited,
      content: [{ type: "text" as const, text: "Newer edit", mentions: [] }],
      updatedAt: transaction.optimisticUpdatedAt! + 1,
    };
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      newerQueuedMessage,
    ]);

    rollbackUpdateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual([newerQueuedMessage]);
  });

  it("does not resurrect an edited message removed before rollback", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const edited = makeQueuedMessage({ id: "qmsg-edit", updatedAt: 5 });
    const remaining = makeQueuedMessage({ id: "qmsg-remaining" });
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      edited,
      remaining,
    ]);
    const request = {
      expectedUpdatedAt: edited.updatedAt,
      id: "thread-1",
      input: [{ type: "text" as const, text: "Edited", mentions: [] }],
      queuedMessageId: edited.id,
    };
    const transaction = await beginUpdateQueuedMessageTransaction({
      queryClient,
      request,
    });
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      remaining,
    ]);

    rollbackUpdateQueuedMessageTransaction({
      queryClient,
      request,
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual([remaining]);
  });

  it.each([
    "active",
    "provisioning",
    "starting",
    "stopping",
    "waiting-for-host",
  ] as const)(
    "optimistically queues queue-if-active sends while %s",
    async (displayStatus) => {
      const queryClient = createAppQueryClient({
        defaultOptions: { queries: { gcTime: Infinity, retry: false } },
        showMutationErrorToasts: false,
      });
      queryClient.setQueryData(threadQueryKey("thread-1"), {
        status: "active",
        runtime: { displayStatus },
      });
      queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), []);

      const transaction = await beginSendThreadMessageTransaction({
        queryClient,
        request: {
          id: "thread-1",
          mode: "queue-if-active",
          input: [{ type: "text", text: "Queue through send", mentions: [] }],
        },
      });

      expect(transaction.kind).toBe("queued-message");
      expect(
        queryClient.getQueryData<ThreadQueuedMessage[]>(
          threadQueuedMessagesQueryKey("thread-1"),
        ),
      ).toMatchObject([
        {
          id: expect.stringMatching(/^optimistic-queued-/u),
          content: [{ type: "text", text: "Queue through send", mentions: [] }],
        },
      ]);

      rollbackSendThreadMessageTransaction({
        queryClient,
        request: {
          id: "thread-1",
          mode: "queue-if-active",
          input: [{ type: "text", text: "Queue through send", mentions: [] }],
        },
        transaction,
      });
      expect(
        queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
      ).toEqual([]);
    },
  );

  it("optimistically queues a scheduled send even when the cached thread is idle", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const sendAt = Date.now() + 3_600_000;
    queryClient.setQueryData(threadQueryKey("thread-1"), { status: "idle" });
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), []);
    const request = {
      id: "thread-1",
      mode: "auto" as const,
      input: [{ type: "text" as const, text: "Send later", mentions: [] }],
      sendAt,
    };

    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });

    expect(transaction.kind).toBe("queued-message");
    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toMatchObject([{ sendAt, waitingOn: { kind: "time" } }]);

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: makeQueuedMessage({
          id: "qmsg-scheduled",
          content: request.input,
          sendAt,
          waitingOn: { kind: "time" },
        }),
        experimental_blockedBy: null,
      },
      transaction,
    });

    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toMatchObject([
      { id: "qmsg-scheduled", sendAt, waitingOn: { kind: "time" } },
    ]);
  });

  it("clears optimistic group edges when deleting a grouped successor", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-2" }),
      makeQueuedMessage({ id: "qmsg-3" }),
    ];
    queryClient.setQueryData(
      threadQueuedMessagesQueryKey("thread-1"),
      previousQueue,
    );

    const transaction = await beginRemoveQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        queuedMessageId: "qmsg-2",
      },
    });

    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toMatchObject([
      { id: "qmsg-1", groupWithNext: false },
      { id: "qmsg-3", groupWithNext: false },
    ]);

    rollbackRemoveQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        queuedMessageId: "qmsg-2",
      },
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual(previousQueue);
  });

  it("preserves grouping when optimistically reordering without a boundary", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-2" }),
      makeQueuedMessage({ id: "qmsg-3" }),
    ];
    queryClient.setQueryData(
      threadQueuedMessagesQueryKey("thread-1"),
      previousQueue,
    );

    await beginReorderQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        queuedMessageId: "qmsg-3",
        previousQueuedMessageId: null,
        nextQueuedMessageId: "qmsg-1",
      },
    });

    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toMatchObject([
      { id: "qmsg-3", groupWithNext: false },
      { id: "qmsg-1", groupWithNext: false },
      { id: "qmsg-2", groupWithNext: false },
    ]);
  });

  it("optimistically projects sent queued messages into the timeline", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousQueue = [makeQueuedMessage({ id: "qmsg-1" })];
    queryClient.setQueryData(
      threadQueuedMessagesQueryKey("thread-1"),
      previousQueue,
    );
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        mode: "auto",
        queuedMessageId: "qmsg-1",
      },
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual([]);
    const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey("thread-1"),
    );
    expect(timeline?.rows).toHaveLength(1);
    expect(timeline?.rows[0]).toMatchObject({
      kind: "conversation",
      role: "user",
      text: "Queued message",
    });

    rollbackRemoveQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        queuedMessageId: "qmsg-1",
      },
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual(previousQueue);
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toEqual([]);
  });

  it("restores a queued row and removes its optimistic turn when delivery remains queued", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousQueue = [
      makeQueuedMessage({
        id: "qmsg-1",
        waitingOn: { kind: "thread-busy" },
      }),
    ];
    const previousThread = {
      id: "thread-1",
      status: "starting",
      updatedAt: 1,
      runtime: {
        displayStatus: "provisioning",
      },
    };
    queryClient.setQueryData(
      threadQueuedMessagesQueryKey("thread-1"),
      previousQueue,
    );
    queryClient.setQueryData(threadQueryKey("thread-1"), previousThread);
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );
    const request = {
      id: "thread-1",
      mode: "steer" as const,
      queuedMessageId: "qmsg-1",
    };
    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request,
    });

    applyQueuedMessageSendResult({
      queryClient,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: makeQueuedMessage({
          id: "qmsg-1",
          waitingOn: { kind: "provisioning" },
          updatedAt: 2,
        }),
      },
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual([
      makeQueuedMessage({
        id: "qmsg-1",
        waitingOn: { kind: "provisioning" },
        updatedAt: 2,
      }),
    ]);
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toEqual([]);
    expect(queryClient.getQueryData(threadQueryKey("thread-1"))).toEqual(
      previousThread,
    );
  });

  it("does not duplicate a queued-row steer or overwrite newer thread state after realtime wins", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const queuedMessage = makeQueuedMessage({
      waitingOn: { kind: "thread-busy" },
    });
    const previousThread = {
      id: "thread-1",
      status: "starting",
      updatedAt: 1,
      runtime: {
        displayStatus: "provisioning",
      },
    };
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      queuedMessage,
    ]);
    queryClient.setQueryData(threadQueryKey("thread-1"), previousThread);
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );
    const request = {
      id: "thread-1",
      mode: "steer" as const,
      queuedMessageId: queuedMessage.id,
    };
    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request,
    });
    const authoritativeQueuedMessage = makeQueuedMessage({
      waitingOn: { kind: "provisioning" },
      updatedAt: 2,
    });
    const realtimeThread = {
      ...previousThread,
      title: "Realtime title",
      updatedAt: 2,
    };
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      authoritativeQueuedMessage,
    ]);
    queryClient.setQueryData(threadQueryKey("thread-1"), realtimeThread);

    applyQueuedMessageSendResult({
      queryClient,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: authoritativeQueuedMessage,
      },
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual([authoritativeQueuedMessage]);
    expect(queryClient.getQueryData(threadQueryKey("thread-1"))).toEqual(
      realtimeThread,
    );
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toEqual([]);
  });

  it("clears optimistic group edges when sending a grouped successor", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
      makeQueuedMessage({ id: "qmsg-2" }),
      makeQueuedMessage({ id: "qmsg-3" }),
    ];
    queryClient.setQueryData(
      threadQueuedMessagesQueryKey("thread-1"),
      previousQueue,
    );
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        mode: "auto",
        queuedMessageId: "qmsg-2",
      },
    });

    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toMatchObject([
      { id: "qmsg-1", groupWithNext: false },
      { id: "qmsg-3", groupWithNext: false },
    ]);

    rollbackRemoveQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        queuedMessageId: "qmsg-2",
      },
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual(previousQueue);
  });

  it("optimistically removes the lead queued-message group without merging timeline text", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousQueue = [
      makeQueuedMessage({ id: "qmsg-1", groupWithNext: true }),
      makeQueuedMessage({
        id: "qmsg-2",
        content: [{ type: "text", text: "Second", mentions: [] }],
      }),
      makeQueuedMessage({
        id: "qmsg-3",
        content: [{ type: "text", text: "Third", mentions: [] }],
      }),
    ];
    queryClient.setQueryData(
      threadQueuedMessagesQueryKey("thread-1"),
      previousQueue,
    );
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );

    const transaction = await beginSendQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        mode: "auto",
        queuedMessageId: "qmsg-1",
      },
    });

    expect(
      queryClient
        .getQueryData<ThreadQueuedMessage[]>(
          threadQueuedMessagesQueryKey("thread-1"),
        )
        ?.map((queuedMessage) => queuedMessage.id),
    ).toEqual(["qmsg-3"]);
    const timeline = queryClient.getQueryData<ThreadTimelineResponse>(
      threadTimelineQueryKey("thread-1"),
    );
    expect(timeline?.rows).toEqual([]);

    rollbackRemoveQueuedMessageTransaction({
      queryClient,
      request: {
        id: "thread-1",
        queuedMessageId: "qmsg-1",
      },
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual(previousQueue);
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toEqual([]);
  });
  it("moves an optimistic turn into the queue when the server holds an idle send", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    queryClient.setQueryData(threadQueryKey("thread-1"), {
      id: "thread-1",
      status: "idle",
      updatedAt: 1,
      runtime: { displayStatus: "idle" },
    });
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), []);
    const request = {
      id: "thread-1",
      mode: "queue-if-active" as const,
      input: [{ type: "text" as const, text: "ship the notes", mentions: [] }],
    };
    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });
    expect(transaction.kind).toBe("accepted-turn");

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: makeQueuedMessage({
          content: request.input,
          waitingOn: { kind: "plugin", pluginId: "limiter", reason: "busy" },
        }),
        experimental_blockedBy: null,
      },
      transaction,
    });
    await Promise.resolve();

    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toEqual([]);
    expect(queryClient.getQueryData(threadQueryKey("thread-1"))).toMatchObject({
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    expect(
      queryClient.getQueryData(threadPromptHistoryQueryKey("thread-1")),
    ).toMatchObject([{ input: request.input }]);
    expect(
      queryClient.getQueryState(threadQueuedMessagesQueryKey("thread-1"))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toMatchObject([
      {
        content: request.input,
        waitingOn: { kind: "plugin", pluginId: "limiter" },
      },
    ]);
  });

  it("keeps newer realtime queue and thread state when it arrives before send success", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const previousThread = {
      id: "thread-1",
      status: "idle",
      updatedAt: 1,
      runtime: { displayStatus: "idle" },
    };
    queryClient.setQueryData(threadQueryKey("thread-1"), previousThread);
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), []);
    const request = {
      id: "thread-1",
      mode: "auto" as const,
      input: [{ type: "text" as const, text: "Wait for input", mentions: [] }],
    };
    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });
    const authoritativeQueuedMessage = makeQueuedMessage({
      id: "qmsg-realtime",
      content: request.input,
      waitingOn: { kind: "interaction" },
      updatedAt: 5,
    });
    const realtimeThread = {
      ...previousThread,
      status: "starting",
      updatedAt: 5,
      runtime: {
        displayStatus: "provisioning",
      },
    };
    queryClient.setQueryData(threadQueuedMessagesQueryKey("thread-1"), [
      authoritativeQueuedMessage,
    ]);
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );
    queryClient.setQueryData(threadQueryKey("thread-1"), realtimeThread);

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: {
        ok: true,
        delivery: "queued",
        queuedMessage: authoritativeQueuedMessage,
        experimental_blockedBy: null,
      },
      transaction,
    });

    expect(
      queryClient.getQueryData(threadQueuedMessagesQueryKey("thread-1")),
    ).toEqual([authoritativeQueuedMessage]);
    expect(queryClient.getQueryData(threadQueryKey("thread-1"))).toEqual(
      realtimeThread,
    );
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toEqual([]);
  });

  it("keeps an accepted send local while realtime is connected: prompt history is prepended, not refetched, and default execution options only go stale", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    queryClient.setQueryData(threadQueryKey("thread-1"), {
      id: "thread-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    const promptHistoryQueryFn = vi.fn(async () => []);
    const defaultExecutionOptionsQueryFn = vi.fn(async () => null);
    const promptHistoryObserver = new QueryObserver(queryClient, {
      queryKey: threadPromptHistoryQueryKey("thread-1"),
      queryFn: promptHistoryQueryFn,
      staleTime: Infinity,
    });
    const defaultExecutionOptionsObserver = new QueryObserver(queryClient, {
      queryKey: threadDefaultExecutionOptionsQueryKey("thread-1"),
      queryFn: defaultExecutionOptionsQueryFn,
      staleTime: Infinity,
    });
    const unsubscribers = [
      promptHistoryObserver.subscribe(() => {}),
      defaultExecutionOptionsObserver.subscribe(() => {}),
    ];
    await vi.waitFor(() => {
      expect(promptHistoryQueryFn).toHaveBeenCalledTimes(1);
      expect(defaultExecutionOptionsQueryFn).toHaveBeenCalledTimes(1);
    });
    const request = {
      id: "thread-1",
      mode: "auto" as const,
      input: [{ type: "text" as const, text: "Accepted prompt", mentions: [] }],
    };
    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });
    expect(transaction.kind).toBe("accepted-turn");

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: { ok: true, delivery: "sent", messageSequence: 1 },
      transaction,
    });
    await Promise.resolve();

    expect(
      queryClient.getQueryData(threadPromptHistoryQueryKey("thread-1")),
    ).toMatchObject([{ input: request.input }]);
    expect(promptHistoryQueryFn).toHaveBeenCalledTimes(1);
    expect(
      queryClient.getQueryState(threadPromptHistoryQueryKey("thread-1"))
        ?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryState(
        threadDefaultExecutionOptionsQueryKey("thread-1"),
      )?.isInvalidated,
    ).toBe(true);
    expect(defaultExecutionOptionsQueryFn).toHaveBeenCalledTimes(1);

    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  });

  it.each(["sent", "failed"] as const)(
    "preserves a pending queue refresh when a direct send is %s",
    async (outcome) => {
      const queryClient = createAppQueryClient({
        defaultOptions: { queries: { gcTime: Infinity, retry: false } },
        showMutationErrorToasts: false,
      });
      const queryKey = threadQueuedMessagesQueryKey("thread-1");
      queryClient.setQueryData(queryKey, [
        makeQueuedMessage({ waitingOn: { kind: "provisioning" } }),
      ]);
      let completeRefresh!: (messages: ThreadQueuedMessage[]) => void;
      const response = new Promise<ThreadQueuedMessage[]>((resolve) => {
        completeRefresh = resolve;
      });
      let refreshSignal: AbortSignal | undefined;
      const observer = new QueryObserver(queryClient, {
        queryKey,
        queryFn: ({ signal }) => {
          refreshSignal = signal;
          return response;
        },
        staleTime: Infinity,
      });
      const unsubscribe = observer.subscribe(() => {});
      try {
        const refresh = queryClient.invalidateQueries({ queryKey });
        expect(refreshSignal).toBeDefined();
        const request = {
          id: "thread-1",
          mode: "auto" as const,
          input: [{ type: "text" as const, text: "orange", mentions: [] }],
        };
        const transaction = await beginSendThreadMessageTransaction({
          queryClient,
          request,
        });
        expect(transaction.kind).toBe("accepted-turn");
        if (outcome === "sent") {
          applySendThreadMessageSuccess({
            queryClient,
            realtimeConnected: true,
            request,
            result: { ok: true, delivery: "sent", messageSequence: 1 },
            transaction,
          });
        } else {
          rollbackSendThreadMessageTransaction({
            queryClient,
            request,
            transaction,
          });
        }
        completeRefresh([]);
        await refresh;
        expect(queryClient.getQueryData(queryKey)).toEqual([]);
        expect(refreshSignal?.aborted).toBe(false);
      } finally {
        unsubscribe();
        queryClient.clear();
      }
    },
  );

  const serverUserRow: TimelineRow = {
    id: "row-server",
    kind: "conversation",
    role: "user",
    threadId: "thread-1",
    turnId: "turn-1",
    messageSeq: 7,
    sourceSeqStart: 7,
    sourceSeqEnd: 7,
    startedAt: 2,
    createdAt: 2,
    text: "Steered prompt",
    mentions: [],
    attachments: null,
    initiator: "user",
    senderThreadId: null,
    systemMessageKind: "unlabeled",
    systemMessageSubject: null,
    turnRequest: { isGrouped: false, kind: "steer", status: "accepted" },
  };
  const unrelatedRow: TimelineRow = {
    ...serverUserRow,
    id: "row-unrelated",
    role: "assistant",
    messageSeq: 6,
    sourceSeqStart: 6,
    sourceSeqEnd: 6,
    text: "Background agent progress",
    turnRequest: null,
  };

  it.each([
    {
      name: "the refreshed timeline already contains the message",
      refreshed: { rows: [serverUserRow], maxSeq: 7 },
      messageSequence: 7,
      expectedTexts: ["Steered prompt"],
    },
    {
      name: "an unrelated refresh landed before the message",
      refreshed: { rows: [unrelatedRow], maxSeq: 6 },
      messageSequence: 7,
      expectedTexts: ["Background agent progress", "Steered prompt"],
    },
    {
      name: "the server recorded no message position",
      refreshed: { rows: [unrelatedRow], maxSeq: 6 },
      messageSequence: null,
      expectedTexts: ["Background agent progress", "Steered prompt"],
    },
  ])(
    "shows a predicted queued send that was steered exactly once when $name",
    async ({ expectedTexts, messageSequence, refreshed }) => {
      const queryClient = createAppQueryClient({
        defaultOptions: { queries: { gcTime: Infinity, retry: false } },
        showMutationErrorToasts: false,
      });
      queryClient.setQueryData(threadQueryKey("thread-1"), {
        status: "active",
        updatedAt: 1,
        runtime: { displayStatus: "active" },
      });
      queryClient.setQueryData(
        threadTimelineQueryKey("thread-1"),
        makeTimelineResponse({ maxSeq: 5 }),
      );
      const request = {
        id: "thread-1",
        mode: "queue-if-active" as const,
        input: [
          { type: "text" as const, text: "Steered prompt", mentions: [] },
        ],
      };
      const transaction = await beginSendThreadMessageTransaction({
        queryClient,
        request,
      });
      expect(transaction.kind).toBe("queued-message");
      queryClient.setQueryData(
        threadTimelineQueryKey("thread-1"),
        makeTimelineResponse(refreshed),
      );

      applySendThreadMessageSuccess({
        queryClient,
        realtimeConnected: true,
        request,
        result: { ok: true, delivery: "sent", messageSequence },
        transaction,
      });

      expect(
        queryClient
          .getQueryData<ThreadTimelineResponse>(
            threadTimelineQueryKey("thread-1"),
          )
          ?.rows.map((row) => (row.kind === "conversation" ? row.text : null)),
      ).toEqual(expectedTexts);
    },
  );

  it("moves a predicted queued send into the timeline when the server sends it", async () => {
    const queryClient = createAppQueryClient({
      defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      showMutationErrorToasts: false,
    });
    const activeThread = {
      status: "active",
      updatedAt: 1,
      runtime: {
        displayStatus: "active",
      },
    };
    queryClient.setQueryData(threadQueryKey("thread-1"), activeThread);
    queryClient.setQueryData(
      threadTimelineQueryKey("thread-1"),
      makeTimelineResponse(),
    );
    const queuedMessagesQueryFn = vi.fn(async () => []);
    const promptHistoryQueryFn = vi.fn(async () => []);
    const threadQueryFn = vi.fn(async () => activeThread);
    const observers = [
      new QueryObserver(queryClient, {
        queryKey: threadQueuedMessagesQueryKey("thread-1"),
        queryFn: queuedMessagesQueryFn,
        staleTime: Infinity,
      }),
      new QueryObserver(queryClient, {
        queryKey: threadPromptHistoryQueryKey("thread-1"),
        queryFn: promptHistoryQueryFn,
        staleTime: Infinity,
      }),
      new QueryObserver(queryClient, {
        queryKey: threadQueryKey("thread-1"),
        queryFn: threadQueryFn,
        staleTime: Infinity,
      }),
    ];
    const unsubscribers = observers.map((observer) =>
      observer.subscribe(() => {}),
    );
    await vi.waitFor(() => {
      expect(queuedMessagesQueryFn).toHaveBeenCalledTimes(1);
      expect(promptHistoryQueryFn).toHaveBeenCalledTimes(1);
    });
    const request = {
      id: "thread-1",
      mode: "queue-if-active" as const,
      input: [{ type: "text" as const, text: "Queued prompt", mentions: [] }],
    };
    const transaction = await beginSendThreadMessageTransaction({
      queryClient,
      request,
    });
    expect(transaction.kind).toBe("queued-message");

    applySendThreadMessageSuccess({
      queryClient,
      realtimeConnected: true,
      request,
      result: { ok: true, delivery: "sent", messageSequence: 1 },
      transaction,
    });
    await vi.waitFor(() => {
      expect(queuedMessagesQueryFn).toHaveBeenCalledTimes(2);
    });

    expect(
      queryClient.getQueryData(threadPromptHistoryQueryKey("thread-1")),
    ).toMatchObject([{ input: request.input }]);
    expect(promptHistoryQueryFn).toHaveBeenCalledTimes(1);
    expect(threadQueryFn).not.toHaveBeenCalled();
    expect(
      queryClient.getQueryState(threadQueryKey("thread-1"))?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryData<ThreadQueuedMessage[]>(
        threadQueuedMessagesQueryKey("thread-1"),
      ),
    ).toEqual([]);
    expect(
      queryClient.getQueryData<ThreadTimelineResponse>(
        threadTimelineQueryKey("thread-1"),
      )?.rows,
    ).toMatchObject([{ kind: "conversation", text: "Queued prompt" }]);

    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  });
});
