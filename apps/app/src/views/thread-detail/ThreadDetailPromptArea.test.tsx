// @vitest-environment jsdom

import { promptAreaMocks as mocks } from "@/test/thread-detail-prompt-area-harness";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type {
  PendingInteraction,
  PromptTextMention,
  ThreadQueuedMessage,
  ThreadTimelineActivePromptMode,
  ThreadTimelineModelFallback,
  ThreadWithRuntime,
} from "@bb/domain";
import {
  cleanup,
  fireEvent,
  act,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  TimelineWorkflowWorkRow,
  ThreadTimelineSessionOption,
} from "@bb/server-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import {
  makeThreadQueuedMessage as makeThreadQueuedMessageFixture,
  makeThreadWithRuntime as makeThreadWithRuntimeFixture,
} from "@bb/test-helpers/domain-fixtures";
import { MemoryRouter } from "react-router-dom";
import { StrictMode, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LazyQueuedMessagesList } from "@/components/promptbox/banner/LazyQueuedMessagesList";
import { workflowRow } from "@/test/fixtures/thread-timeline-rows";
import type { PromptDraftAttachment, PromptDraftState } from "@bb/client-core";
import {
  getPromptDraftAccessor,
  usePromptDraftController,
  type PromptDraftController,
} from "@/hooks/usePromptDraftStorage";
import { BbHttpError, sdk } from "@/lib/sdk";
import type { ExperimentalComposerSelection } from "@get-bb/plugin-sdk";
import { setComposerTextEffect } from "@/lib/composer-text-effects";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  ThreadDetailPromptArea,
  type ThreadDetailSentMessageEdit,
} from "./ThreadDetailPromptArea";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { ThreadProviderContext } from "@/components/thread/thread-provider-context";

vi.mock("@/hooks/usePromptDraftStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/usePromptDraftStorage")>()),
  usePromptDraftController: vi.fn(),
}));

function makeQueuedMessage(
  overrides: Partial<ThreadQueuedMessage> = {},
): ThreadQueuedMessage {
  return makeThreadQueuedMessageFixture({
    id: "qmsg_1",
    threadId: "thr_1",
    content: [{ type: "text", text: "Already queued", mentions: [] }],
    model: "gpt-5",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

function makeThread(
  overrides: Partial<ThreadWithRuntime> = {},
): ThreadWithRuntime {
  return makeThreadWithRuntimeFixture({
    environmentId: null,
    id: "thr_1",
    projectId: "proj_1",
    ...overrides,
  });
}

const activePlan = {
  mode: "plan",
  providerId: "codex",
  prompt: "Plan the work",
} satisfies ThreadTimelineActivePromptMode;

function makePendingInteraction(): PendingInteraction {
  return {
    id: "interaction-1",
    threadId: "thr_1",
    turnId: "turn-1",
    providerId: "codex",
    providerThreadId: "provider-thread-1",
    providerRequestId: "provider-request-1",
    origin: {
      kind: "provider",
      providerId: "codex",
      providerThreadId: "provider-thread-1",
      providerRequestId: "provider-request-1",
    },
    payload: {
      kind: "user_question",
      questions: [
        {
          id: "question-1",
          prompt: "Continue?",
          multiSelect: false,
          allowFreeText: true,
          required: true,
        },
      ],
    },
    resolution: null,
    status: "pending",
    statusReason: null,
    createdAt: 1,
    resolvedAt: null,
  };
}

interface RenderPromptAreaOptions {
  activePromptMode?: ThreadTimelineActivePromptMode | null;
  activeWorkflows?: TimelineWorkflowWorkRow[];
  childThreadsSection?: ComponentProps<
    typeof ThreadDetailPromptArea
  >["childThreadsSection"];
  modelFallback?: ThreadTimelineModelFallback | null;
  failedTurnNotice?: ReactNode;
  pendingInteractions?: readonly PendingInteraction[];
  permissionPolicy?: ComponentProps<
    typeof ThreadDetailPromptArea
  >["permissionPolicy"];
  environmentGoneStatus?: ComponentProps<
    typeof ThreadDetailPromptArea
  >["environmentGoneStatus"];
  queuedMessageCount?: number;
  sentMessageEdit?: ThreadDetailSentMessageEdit;
  sessionOptions?: readonly ThreadTimelineSessionOption[] | null;
  thread?: ThreadWithRuntime;
}

let testQueryClient: QueryClient;

function buildPromptAreaElement({
  activePromptMode = null,
  activeWorkflows = [],
  childThreadsSection = null,
  modelFallback = null,
  failedTurnNotice = null,
  pendingInteractions = [],
  permissionPolicy = "editable",
  environmentGoneStatus = null,
  queuedMessageCount = 0,
  sentMessageEdit,
  sessionOptions = null,
  thread = makeThread(),
}: RenderPromptAreaOptions = {}) {
  return (
    <QueryClientProvider client={testQueryClient}>
      <ThreadDetailPromptArea
        activeBackgroundCommands={[]}
        activePromptMode={activePromptMode}
        activeWorkflows={activeWorkflows}
        childThreadsSection={childThreadsSection}
        composerFocusRequestKey={0}
        composerId="thread-detail-follow-up-composer"
        isPrimaryComposer
        permissionPolicy={permissionPolicy}
        canRestoreEnvironment={false}
        environmentGoneStatus={environmentGoneStatus}
        providerCommands={null}
        sessionOptions={sessionOptions}
        modelFallback={modelFallback}
        failedTurnNotice={failedTurnNotice}
        pendingInteractions={pendingInteractions}
        queuedMessageCount={queuedMessageCount}
        pendingTodos={null}
        projectId="proj_1"
        contextEnvironmentId={null}
        resolveMentionLink={() => null}
        sendMessage={{
          isPending: false,
          mutateAsync: mocks.sendMessageMutateAsync,
        }}
        sentMessageEdit={sentMessageEdit}
        steerActiveThreadOnEnter={false}
        thread={thread}
      />
    </QueryClientProvider>
  );
}

function renderPromptArea(options: RenderPromptAreaOptions = {}) {
  return render(buildPromptAreaElement(options));
}

await LazyQueuedMessagesList.preload();

describe("shared draft submission ownership", () => {
  let nextId = 0;

  beforeEach(async () => {
    const storage = await vi.importActual<
      typeof import("@/hooks/usePromptDraftStorage")
    >("@/hooks/usePromptDraftStorage");
    vi.mocked(usePromptDraftController).mockImplementation(
      storage.usePromptDraftController,
    );
  });

  afterEach(() => {
    mocks.sendMessageMutateAsync.mockReset().mockResolvedValue(undefined);
  });

  function openComposer(threadId: string) {
    const mounted = renderPromptArea({
      thread: makeThread({
        id: threadId,
        status: "active",
        runtime: { displayStatus: "active", failure: null },
      }),
    });
    fireEvent.click(
      within(mounted.container).getByRole("button", {
        name: "Capture plugin host",
      }),
    );
    const ordinary = mocks.composerSubmit;
    const modifier = mocks.composerModifierSubmit;
    if (!ordinary || !modifier) throw new Error("Missing composer actions");
    return { ...mounted, ordinary, modifier };
  }

  function draftFor(threadId: string) {
    return getPromptDraftAccessor({
      kind: "thread",
      projectId: "proj_1",
      threadId,
    });
  }

  describe.each(["same callback", "remount", "sibling"])("%s", (lifetime) => {
    it.each([
      ["ordinary", "ordinary"],
      ["ordinary", "modifier"],
      ["modifier", "ordinary"],
      ["modifier", "modifier"],
    ] as const)(
      "serializes %s then %s and merges the failed send into newer edits",
      async (firstAction, secondAction) => {
        const threadId = `thr_lock_${++nextId}`;
        const draft = draftFor(threadId);
        const original = {
          text: "first message",
          mentions: [],
          attachments: [
            {
              type: "localFile" as const,
              path: "uploads/first.txt",
              name: "first.txt",
            },
          ],
        };
        const newer = { ...original, text: "edited while pending" };
        draft.setDraft(original);
        const response = createDeferredPromise<void>();
        mocks.sendMessageMutateAsync.mockReturnValue(response.promise);
        const firstView = openComposer(threadId);
        const sibling = lifetime === "sibling" ? openComposer(threadId) : null;
        let firstAttempt: Promise<unknown> = Promise.resolve();
        let secondAttempt: Promise<unknown> = Promise.resolve();
        let calls = 0;
        let pendingVisible = false;
        try {
          act(() => {
            firstAttempt = Promise.resolve(firstView[firstAction]()).catch(
              (error) => error,
            );
            draft.setDraft(newer);
            if (lifetime === "same callback") {
              secondAttempt = Promise.resolve(firstView[secondAction]()).catch(
                (error) => error,
              );
            }
          });
          if (lifetime !== "same callback") {
            if (lifetime === "remount") firstView.unmount();
            const nextView = sibling ?? openComposer(threadId);
            pendingVisible =
              within(nextView.container).queryByRole("button", {
                name: "Modifier submit",
              }) === null;
            act(() => {
              secondAttempt = Promise.resolve(nextView[secondAction]()).catch(
                (error) => error,
              );
            });
          }
          calls = mocks.sendMessageMutateAsync.mock.calls.length;
        } finally {
          await act(async () => {
            response.reject(new Error("Simulated transport failure"));
            await Promise.all([firstAttempt, secondAttempt]);
          });
        }
        expect({ requests: calls, draft: draft.getCurrent() }).toEqual({
          requests: 1,
          draft: {
            ...original,
            text: "first message\n\nedited while pending",
          },
        });
        expect(await secondAttempt).toBeInstanceOf(Error);
        if (lifetime !== "same callback") expect(pendingVisible).toBe(true);
        const retry = openComposer(threadId);
        mocks.sendMessageMutateAsync.mockResolvedValue(undefined);
        await act(async () => {
          await retry.ordinary();
        });
        expect(mocks.sendMessageMutateAsync).toHaveBeenCalledTimes(2);
      },
    );
  });

  it("allows a different thread to submit while one scope is pending", async () => {
    const firstId = `thr_parallel_${++nextId}`;
    const secondId = `${firstId}_other`;
    draftFor(firstId).setDraft({ text: "one", mentions: [], attachments: [] });
    draftFor(secondId).setDraft({ text: "two", mentions: [], attachments: [] });
    const response = createDeferredPromise<void>();
    mocks.sendMessageMutateAsync
      .mockReturnValueOnce(response.promise)
      .mockResolvedValue(undefined);
    const firstView = openComposer(firstId);
    let firstAttempt: Promise<unknown> = Promise.resolve();
    try {
      act(() => {
        firstAttempt = Promise.resolve(firstView.ordinary());
      });
      firstView.unmount();
      const otherView = openComposer(secondId);
      await act(async () => {
        await otherView.modifier();
      });
      expect(mocks.sendMessageMutateAsync).toHaveBeenCalledTimes(2);
      expect(mocks.sendMessageMutateAsync).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: secondId }),
      );
    } finally {
      await act(async () => {
        response.resolve();
        await firstAttempt;
      });
    }
  });

  it("merges a failed handoff back into a draft typed while it was pending", async () => {
    const threadId = `thr_handoff_${++nextId}`;
    const draft = draftFor(threadId);
    draft.setDraft({ text: "hand this off", mentions: [], attachments: [] });
    const created = createDeferredPromise<{ id: string; projectId: string }>();
    mocks.createThreadMutateAsync.mockReturnValueOnce(created.promise);
    const view = renderPromptArea({ thread: makeThread({ id: threadId }) });
    fireEvent.click(
      within(view.container).getByRole("button", { name: "Start handoff" }),
    );
    fireEvent.click(
      within(view.container).getByRole("button", {
        name: "Capture plugin host",
      }),
    );
    const submit = mocks.composerSubmit;
    if (!submit) throw new Error("Missing composer submit");
    const submitted = draft.getCurrent();

    let attempt: Promise<unknown> = Promise.resolve();
    act(() => {
      attempt = Promise.resolve(submit()).catch((error: unknown) => error);
    });
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledOnce(),
    );
    expect(draft.getCurrent().text).toBe("");
    act(() => {
      draft.setDraft({ text: "newer idea", mentions: [], attachments: [] });
    });
    await act(async () => {
      created.reject(new Error("Simulated transport failure"));
      await attempt;
    });

    expect(await attempt).toBeInstanceOf(Error);
    expect(draft.getCurrent()).toEqual({
      text: `${submitted.text}\n\nnewer idea`,
      mentions: submitted.mentions,
      attachments: [],
    });
  });
});

beforeEach(() => {
  const draftListeners = new Set<() => void>();
  mocks.promptDraft.subscribe.mockImplementation((listener: () => void) => {
    draftListeners.add(listener);
    return () => {
      draftListeners.delete(listener);
    };
  });
  const promptDraftController: PromptDraftController = {
    storageKey: mocks.promptDraft.storageKey,
    getCurrent: mocks.promptDraft.getCurrent,
    subscribe: mocks.promptDraft.subscribe,
    setDraft: mocks.promptDraft.setDraft,
    setTextAndMentions: mocks.promptDraft.setTextAndMentions,
    setAttachments: vi.fn(),
    addAttachment: mocks.promptDraft.addAttachment,
    updateAttachments: mocks.promptDraft.updateAttachments,
    clear: vi.fn(),
    clearIfCurrentMatches: mocks.promptDraft.clearIfCurrentMatches,
    restoreUnsent: mocks.promptDraft.restoreUnsent,
    seedIfEmpty: mocks.promptDraft.seedIfEmpty,
  };
  vi.mocked(usePromptDraftController).mockImplementation(
    () => promptDraftController,
  );
  testQueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mocks.defaultExecutionOptions = null;
  mocks.executionInputSources = {};
  mocks.unknownReasoning = false;
  mocks.pluginComposerHost = null;
  mocks.composerSubmit = null;
  mocks.composerModifierSubmit = null;
  mocks.promptDraft.text = "";
  mocks.promptDraft.mentions = [];
  mocks.promptDraft.attachments = [];
  let currentDraft: PromptDraftState | null = null;
  mocks.promptDraft.getCurrent.mockImplementation(() => {
    if (
      currentDraft === null ||
      currentDraft.text !== mocks.promptDraft.text ||
      currentDraft.mentions !== mocks.promptDraft.mentions ||
      currentDraft.attachments !== mocks.promptDraft.attachments
    ) {
      currentDraft = {
        attachments: mocks.promptDraft.attachments,
        mentions: mocks.promptDraft.mentions,
        text: mocks.promptDraft.text,
      };
    }
    return currentDraft;
  });
  mocks.promptDraft.setDraft.mockImplementation(
    (draft: {
      attachments: PromptDraftAttachment[];
      mentions: PromptTextMention[];
      text: string;
    }) => {
      mocks.promptDraft.attachments = draft.attachments;
      mocks.promptDraft.mentions = draft.mentions;
      mocks.promptDraft.text = draft.text;
      for (const listener of [...draftListeners]) listener();
    },
  );
  mocks.queuedMessages = [];
  mocks.serviceTier = undefined;
  mocks.supportsServiceTier = false;
  mocks.updateQueuedMessageMutateAsync.mockResolvedValue(undefined);
  mocks.useThreadCreationOptions.mockClear();
  mocks.useThreadDefaultExecutionOptions.mockClear();
  mocks.useThreadPromptHistory.mockClear();
  mocks.useThreadQueuedMessages.mockClear();
});

afterEach(() => {
  cleanup();
  document
    .querySelectorAll("[data-sent-message-editor-test-host]")
    .forEach((element) => element.remove());
  resetPluginSlotStoreForTest();
  vi.clearAllMocks();
});

describe("agent session options", () => {
  const modeOption: ThreadTimelineSessionOption = {
    type: "select",
    id: "mode",
    label: "Mode",
    description: null,
    category: "mode",
    value: "agent",
    pendingValue: null,
    values: [
      { id: "agent", label: "Agent", description: null, group: null },
      { id: "plan", label: "Plan", description: null, group: null },
    ],
  };

  it("saves a choice on the thread and shows it at once, then returns to the agent's value if the save fails", async () => {
    renderPromptArea({ sessionOptions: [modeOption] });
    const trigger = () => screen.getByRole("button", { name: "Agent options" });
    expect(trigger().textContent).toContain("Agent");

    fireEvent.keyDown(trigger(), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Plan" }));

    expect(mocks.updateThreadMutate).toHaveBeenCalledWith(
      { id: "thr_1", sessionOptions: { mode: "plan" } },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    await waitFor(() => expect(trigger().textContent).toContain("Plan"));

    const [, callbacks] = mocks.updateThreadMutate.mock.calls.at(-1) as [
      unknown,
      { onError: () => void },
    ];
    act(() => callbacks.onError());
    await waitFor(() => expect(trigger().textContent).toContain("Agent"));
  });

  it("keeps the mode in the footer and moves every other option into the model picker", async () => {
    renderPromptArea({
      sessionOptions: [
        modeOption,
        {
          type: "boolean",
          id: "web",
          label: "Web search",
          description: null,
          category: null,
          value: false,
          pendingValue: null,
        },
      ],
    });

    fireEvent.keyDown(screen.getByRole("button", { name: "Agent options" }), {
      key: "Enter",
    });
    await screen.findByRole("menuitem", { name: "Plan" });
    expect(screen.queryByRole("menuitem", { name: "On" })).toBeNull();

    const pickerOption = () =>
      within(screen.getByTestId("picker-agent-options")).getByRole("button", {
        hidden: true,
      });
    expect(pickerOption().textContent).toBe("Web search: Off");
    fireEvent.click(pickerOption());

    expect(mocks.updateThreadMutate).toHaveBeenCalledWith(
      { id: "thr_1", sessionOptions: { web: true } },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
    await waitFor(() =>
      expect(pickerOption().textContent).toBe("Web search: On (next turn)"),
    );
  });
});

describe("ThreadDetailPromptArea", () => {
  it("sends plugin data through the send endpoint while Enter queues", async () => {
    mocks.promptDraft.text = "Queue this with data";
    renderPromptArea({
      thread: makeThread({
        runtime: { displayStatus: "active", failure: null },
        status: "active",
      }),
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );
    const pluginSubmission = { pluginId: "drafts", data: { kind: "draft" } };

    await act(async () => {
      await mocks.composerSubmit?.({ pluginSubmission });
    });

    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "thr_1",
        mode: "queue-if-active",
        pluginSubmission,
      }),
    );
  });

  it("lets the server decide whether an Enter submitted while the thread looks busy queues", async () => {
    mocks.promptDraft.text = "Try again";
    renderPromptArea({
      thread: makeThread({
        runtime: { displayStatus: "stopping", failure: null },
        status: "stopping",
      }),
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    await act(async () => {
      await mocks.composerSubmit?.();
    });

    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "thr_1",
        mode: "queue-if-active",
        input: [{ type: "text", text: "Try again", mentions: [] }],
      }),
    );
  });

  it("steers with sendAt and plugin data from the modifier action", async () => {
    mocks.promptDraft.text = "Steer this later";
    renderPromptArea({
      thread: makeThread({
        runtime: { displayStatus: "active", failure: null },
        status: "active",
      }),
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );
    const pluginSubmission = { pluginId: "drafts", data: { kind: "note" } };

    await act(async () => {
      await mocks.composerModifierSubmit?.({
        sendAt: 1234567890,
        pluginSubmission,
      });
    });

    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "thr_1",
        mode: "steer-if-active",
        sendAt: 1234567890,
        pluginSubmission,
      }),
    );
  });

  it("refuses sendAt when the modifier action would steer the next queued message", async () => {
    mocks.queuedMessages = [makeQueuedMessage()];
    renderPromptArea({
      thread: makeThread({
        runtime: { displayStatus: "idle", failure: null },
        status: "idle",
      }),
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    await expect(
      mocks.composerModifierSubmit?.({ sendAt: 1234567890 }),
    ).rejects.toThrow("There is no new message to schedule or attach data to.");
    expect(mocks.sendQueuedMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("preserves the reasoning preference on follow-ups when the selected model's levels are unknown", async () => {
    mocks.unknownReasoning = true;
    mocks.executionInputSources = { reasoningLevel: "explicit" };
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Continue";
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );
    await act(async () => {
      await mocks.composerSubmit?.();
    });
    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledOnce();
    const request = mocks.sendMessageMutateAsync.mock.calls[0]?.[0];
    expect(request.reasoningLevel).toBe("medium");
    expect(request.executionInputSources.reasoningLevel).toBe("explicit");
  });

  it("preserves plugin submission data through a follow-up composer", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Keep this follow-up queued";
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );
    const pluginSubmission = {
      pluginId: "drafts",
      data: { kind: "draft" } as const,
    };

    await act(async () => {
      await mocks.composerSubmit?.({ pluginSubmission });
    });

    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        executionInputSources: {},
        id: "thr_1",
        pluginSubmission,
      }),
    );
  });

  it("keeps sent-message edit submission out of the normal send path", () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Untouched follow-up draft";
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const updateDraft = vi.fn();
    const hostElement = document.createElement("div");
    hostElement.dataset.sentMessageEditorTestHost = "";
    document.body.append(hostElement);

    renderPromptArea({
      sentMessageEdit: {
        draft: {
          text: "Edited request",
          mentions: [],
          attachments: [],
        },
        hostElement,
        isSubmitting: false,
        operationId: "edit-operation-1",
        onCancel,
        onSubmit,
        updateDraft,
      },
    });

    const inlineEditor = within(hostElement);
    const editingLabel = inlineEditor.getByText("Editing message");
    const editingFrame = editingLabel.closest(
      '[data-inline-message-editor-frame="cap"]',
    );
    expect(editingFrame).not.toBeNull();
    expect(inlineEditor.getByTestId("submit-title").textContent).toBe(
      "Submit edit (Enter)",
    );
    expect(
      inlineEditor.getByTestId("plugin-customizations-suppressed").textContent,
    ).toBe("true");
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    expect(mocks.pluginComposerHost?.getSelection?.()).toEqual({
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Edited request");
    const bottomComposer = screen
      .getAllByTestId("follow-up-prompt-box")
      .find((element) => !hostElement.contains(element));
    expect(bottomComposer).toBeDefined();
    expect(
      (
        within(bottomComposer!).getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Untouched follow-up draft");
    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Simulate plugin replacement",
      }),
    );
    expect(updateDraft).toHaveBeenCalledTimes(1);
    expect(mocks.promptDraft.setDraft).not.toHaveBeenCalled();

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );

    expect(onSubmit).toHaveBeenCalledWith({
      execution: {
        model: "gpt-5",
        permissionMode: "auto",
        reasoningLevel: "medium",
        serviceTier: undefined,
        supportsServiceTier: false,
        executionInputSources: {},
      },
      input: [{ type: "text", text: "Edited request", mentions: [] }],
    });
    expect(mocks.promptDraft.clearIfCurrentMatches).not.toHaveBeenCalled();

    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Stop editing sent message",
      }),
    );
    expect(onCancel).toHaveBeenCalledTimes(1);

    expect(
      within(bottomComposer!).queryByRole("button", {
        name: "Escape composer",
      }),
    ).toBeNull();
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Escape composer" }),
    );
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("allows a staged sent-message edit while another message is queued", () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.queuedMessages = [makeQueuedMessage()];
    const hostElement = document.createElement("div");
    hostElement.dataset.sentMessageEditorTestHost = "";
    document.body.append(hostElement);
    const onSubmit = vi.fn();

    renderPromptArea({
      sentMessageEdit: {
        draft: { text: "Edited request", mentions: [], attachments: [] },
        hostElement,
        isSubmitting: false,
        operationId: "edit-operation-1",
        onCancel: vi.fn(),
        onSubmit,
        updateDraft: vi.fn(),
      },
    });

    const inlineEditor = within(hostElement);
    expect(inlineEditor.getByTestId("submit-mode").textContent).toBe("ready:");
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it.each(["active", "stopping"] as const)(
    "submits a sent-message edit while the thread is %s",
    (status) => {
      const hostElement = document.createElement("div");
      hostElement.dataset.sentMessageEditorTestHost = "";
      document.body.append(hostElement);
      const onSubmit = vi.fn();

      renderPromptArea({
        thread: makeThread({
          runtime: { displayStatus: status, failure: null },
          status,
        }),
        sentMessageEdit: {
          draft: { text: "Edited request", mentions: [], attachments: [] },
          hostElement,
          isSubmitting: false,
          operationId: "edit-operation-1",
          onCancel: vi.fn(),
          onSubmit,
          updateDraft: vi.fn(),
        },
      });

      fireEvent.click(
        within(hostElement).getByRole("button", { name: "Submit composer" }),
      );

      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          input: [{ type: "text", text: "Edited request", mentions: [] }],
        }),
      );
      expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    },
  );

  it("sends the next queued message with the modifier shortcut after a stopped thread becomes idle", async () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea({
      thread: makeThread({
        runtime: {
          displayStatus: "idle",
          failure: null,
        },
        status: "idle",
      }),
    });

    expect(screen.getByTestId("submit-mode").textContent).toBe("ready:");
    fireEvent.click(screen.getByRole("button", { name: "Modifier submit" }));

    await waitFor(() => {
      expect(mocks.sendQueuedMessageMutateAsync).toHaveBeenCalledWith({
        id: "thr_1",
        mode: "steer",
        queuedMessageId: "qmsg_1",
      });
    });
  });

  it("steers a queued row once a provisioning thread is ready", async () => {
    mocks.queuedMessages = [
      makeQueuedMessage({ waitingOn: { kind: "provisioning" } }),
    ];

    renderPromptArea({
      thread: makeThread({
        runtime: {
          displayStatus: "provisioning",
          failure: null,
        },
        status: "starting",
      }),
    });

    const queue = screen.getByTestId("queued-message-list");
    expect(queue.dataset.sendAction).toBe("steer-when-ready");
    expect(queue.dataset.sendDisabled).toBeUndefined();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Steer queued message 1 when ready",
      }),
    );

    await waitFor(() => {
      expect(mocks.sendQueuedMessageMutateAsync).toHaveBeenCalledWith({
        id: "thr_1",
        mode: "steer",
        queuedMessageId: "qmsg_1",
      });
    });
  });

  it("binds the normal plugin composer host to the rendered pane thread", () => {
    renderPromptArea({ thread: makeThread({ id: "thr_nonfocused" }) });

    expect(screen.getByTestId("plugin-composer-scope").textContent).toBe(
      "thread:thr_nonfocused",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Simulate plugin replacement" }),
    );
    expect(mocks.promptDraft.setDraft).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Plugin-enhanced queued message" }),
    );
  });

  it("updates an inline-edited queue item without touching the bottom draft", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Keep this bottom draft";
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea();
    expect(screen.getByTestId("composer-location").textContent).toBe("bottom");
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );
    expect(screen.getByTestId("queued-message-count").textContent).toBe("1");
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLTextAreaElement
      ).value,
    ).toBe("Already queued");
    const bottomComposer = screen
      .getAllByRole("textbox", { name: "Composer message" })
      .find(
        (element) =>
          element.closest('[data-testid="inline-queued-message-editor"]') ===
          null,
      ) as HTMLInputElement;
    expect(bottomComposer.value).toBe("Keep this bottom draft");
    fireEvent.change(bottomComposer, {
      target: { value: "Still-usable bottom draft" },
    });
    expect(mocks.promptDraft.text).toBe("Still-usable bottom draft");
    mocks.promptDraft.setDraft.mockClear();
    fireEvent.change(
      inlineEditor.getByRole("textbox", { name: "Composer message" }),
      { target: { value: "Edited queued message" } },
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );

    await waitFor(() => {
      expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledWith({
        expectedUpdatedAt: 1,
        id: "thr_1",
        input: [{ type: "text", text: "Edited queued message", mentions: [] }],
        queuedMessageId: "qmsg_1",
      });
    });
    expect(mocks.deleteQueuedMessageMutateAsync).not.toHaveBeenCalled();
    expect(mocks.promptDraft.setDraft).not.toHaveBeenCalled();
    expect(mocks.promptDraft.text).toBe("Still-usable bottom draft");
    await waitFor(() => {
      expect(
        (
          screen.getByRole("textbox", {
            name: "Composer message",
          }) as HTMLTextAreaElement
        ).value,
      ).toBe("Still-usable bottom draft");
    });
    expect(screen.getByTestId("composer-location").textContent).toBe("bottom");
  });

  it("saves the inline editor's model and permission picks onto the queued message only", async () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );
    const queued = mocks.queuedMessages[0]!;
    expect(inlineEditor.getByTestId("selected-model").textContent).toBe(
      queued.model,
    );

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Choose model gpt-5-mini" }),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Choose permission full" }),
    );
    expect(inlineEditor.getByTestId("selected-model").textContent).toBe(
      "gpt-5-mini",
    );
    expect(inlineEditor.getByTestId("selected-permission").textContent).toBe(
      "full",
    );
    expect(mocks.setPermissionMode).not.toHaveBeenCalled();
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );

    await waitFor(() => {
      expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledWith({
        expectedUpdatedAt: 1,
        id: "thr_1",
        input: [{ type: "text", text: "Already queued", mentions: [] }],
        model: "gpt-5-mini",
        permissionMode: "full",
        queuedMessageId: "qmsg_1",
      });
    });
  });

  it("exposes the inline queued draft to plugins without dropping attachments", async () => {
    mocks.queuedMessages = [
      makeQueuedMessage({
        content: [
          { type: "text", text: "Already queued", mentions: [] },
          {
            type: "localFile",
            path: "uploads/queued-spec.md",
            name: "queued-spec.md",
            sizeBytes: 42,
          },
        ],
      }),
    ];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    expect(inlineEditor.getByTestId("plugin-composer-scope").textContent).toBe(
      "queued-message:qmsg_1",
    );
    expect(inlineEditor.getByTestId("attachment-count").textContent).toBe("1");

    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Simulate plugin replacement",
      }),
    );
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Plugin-enhanced queued message");
    expect(inlineEditor.getByTestId("attachment-count").textContent).toBe("1");

    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );
    await waitFor(() => {
      expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledWith({
        expectedUpdatedAt: 1,
        id: "thr_1",
        input: [
          {
            mentions: [],
            text: "Plugin-enhanced queued message",
            type: "text",
          },
          {
            name: "queued-spec.md",
            path: "uploads/queued-spec.md",
            sizeBytes: 42,
            type: "localFile",
          },
        ],
        queuedMessageId: "qmsg_1",
      });
    });
  });

  it("keeps back-to-back plugin updates in the active queued draft", () => {
    mocks.queuedMessages = [makeQueuedMessage()];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", {
        name: "Simulate chained plugin updates",
      }),
    );

    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("First plugin update + second plugin update");
  });

  it("scopes thread and queued-message composers to the thread's project and current environment", () => {
    mocks.queuedMessages = [makeQueuedMessage({ id: "qmsg_1" })];
    const thread = makeThread({ projectId: "proj_vault", environmentId: null });
    const mounted = renderPromptArea({ thread });
    const captureBottomHost = () => {
      fireEvent.click(
        within(mounted.container).getByRole("button", {
          name: "Capture plugin host",
        }),
      );
      return mocks.pluginComposerHost;
    };
    expect(captureBottomHost()?.scope).toEqual({
      kind: "thread",
      threadId: thread.id,
      projectId: "proj_vault",
      environmentId: null,
    });

    mounted.rerender(
      buildPromptAreaElement({
        thread: { ...thread, environmentId: "env_vault" },
      }),
    );
    expect(captureBottomHost()?.scope).toEqual({
      kind: "thread",
      threadId: thread.id,
      projectId: "proj_vault",
      environmentId: "env_vault",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    fireEvent.click(
      within(screen.getByTestId("inline-queued-message-editor")).getByRole(
        "button",
        { name: "Capture plugin host" },
      ),
    );
    expect(mocks.pluginComposerHost?.scope).toEqual({
      kind: "queued-message",
      threadId: thread.id,
      queuedMessageId: "qmsg_1",
      projectId: "proj_vault",
      environmentId: "env_vault",
    });
  });

  it("renders text effects only for the active queued edit session", () => {
    mocks.queuedMessages = [
      makeQueuedMessage({ id: "qmsg_1" }),
      makeQueuedMessage({ id: "qmsg_2" }),
    ];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    let inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    const firstHost = mocks.pluginComposerHost!;
    act(() => {
      setComposerTextEffect(firstHost.textEffectKey, "composer-effect-test", {
        className: "queued-test-effect",
      });
    });
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "queued-test-effect",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 2" }),
    );
    inlineEditor = within(screen.getByTestId("inline-queued-message-editor"));
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "none",
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    const secondHost = mocks.pluginComposerHost!;
    expect(secondHost.textEffectKey).not.toBe(firstHost.textEffectKey);

    act(() => {
      setComposerTextEffect(firstHost.textEffectKey, "composer-effect-test", {
        className: "stale-queued-test-effect",
      });
    });
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "none",
    );
    act(() => {
      setComposerTextEffect(secondHost.textEffectKey, "composer-effect-test", {
        className: "queued-test-effect",
      });
    });
    expect(inlineEditor.getByTestId("composer-text-effect").textContent).toBe(
      "queued-test-effect",
    );

    act(() => {
      setComposerTextEffect(
        firstHost.textEffectKey,
        "composer-effect-test",
        null,
      );
      setComposerTextEffect(
        secondHost.textEffectKey,
        "composer-effect-test",
        null,
      );
    });
  });

  it("ignores a stale plugin write after the queued edit changes", () => {
    mocks.queuedMessages = [
      makeQueuedMessage({
        id: "qmsg_1",
        content: [{ type: "text", text: "First queued draft", mentions: [] }],
      }),
      makeQueuedMessage({
        id: "qmsg_2",
        content: [{ type: "text", text: "Second queued draft", mentions: [] }],
      }),
    ];

    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    let inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    const staleHost = mocks.pluginComposerHost;
    expect(staleHost?.scope).toMatchObject({
      kind: "queued-message",
      queuedMessageId: "qmsg_1",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 2" }),
    );
    inlineEditor = within(screen.getByTestId("inline-queued-message-editor"));
    expect(inlineEditor.getByTestId("plugin-composer-scope").textContent).toBe(
      "queued-message:qmsg_2",
    );

    act(() => {
      staleHost?.setDraft({
        ...staleHost.getCurrent(),
        text: "Late plugin replacement",
      });
    });
    expect(
      (
        inlineEditor.getByRole("textbox", {
          name: "Composer message",
        }) as HTMLInputElement
      ).value,
    ).toBe("Second queued draft");
  });

  it("keeps queued execution and commands source-locked during a bottom handoff", () => {
    mocks.defaultExecutionOptions = {
      model: "bottom-model",
      permissionMode: "auto",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.queuedMessages = [
      makeQueuedMessage({
        model: "queued-model",
        permissionMode: "full",
        reasoningLevel: "high",
        serviceTier: "fast",
      }),
    ];

    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Switch provider" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    const inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );

    expect(inlineEditor.getByTestId("selected-provider").textContent).toBe(
      "codex",
    );
    expect(inlineEditor.getByTestId("command-suggestions").textContent).toBe(
      "codex:thread",
    );
    const inlineHost = screen.getByTestId("inline-queued-message-editor");
    for (const name of ["Switch provider", "Complete handoff flow"]) {
      expect(inlineEditor.queryByRole("button", { name })).toBeNull();
      expect(screen.getByRole("button", { name })).not.toBeNull();
    }
    expect(
      screen
        .getAllByTestId("selected-provider")
        .filter((element) => !inlineHost.contains(element))
        .map((element) => element.textContent),
    ).toEqual(["claude-code"]);
    expect(
      screen
        .getAllByTestId("command-suggestions")
        .filter((element) => !inlineHost.contains(element))
        .map((element) => element.textContent),
    ).toEqual(["claude-code:new-thread"]);
    expect(inlineEditor.getByTestId("selected-model").textContent).toBe(
      "queued-model",
    );
    expect(inlineEditor.getByTestId("selected-reasoning").textContent).toBe(
      "high",
    );
    expect(inlineEditor.getByTestId("selected-service-tier").textContent).toBe(
      "fast",
    );
    expect(inlineEditor.getByTestId("selected-permission").textContent).toBe(
      "full",
    );
    expect(inlineEditor.getByTestId("execution-read-only").textContent).toBe(
      "false",
    );
    expect(inlineEditor.getByTestId("permission-read-only").textContent).toBe(
      "false",
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Capture plugin host" }),
    );
    expect(mocks.pluginComposerHost?.getSelection?.()).toEqual({
      providerId: "codex",
      model: "queued-model",
      reasoningLevel: "high",
      permissionMode: "full",
    });
  });

  it("dismisses an inline edit when its thread changes or its live row disappears", async () => {
    mocks.promptDraft.text = "Untouched bottom draft";
    mocks.queuedMessages = [makeQueuedMessage()];
    const view = renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    view.rerender(
      buildPromptAreaElement({ thread: makeThread({ id: "thr_2" }) }),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "Composer message",
          }) as HTMLInputElement
        ).value,
      ).toBe("Untouched bottom draft"),
    );

    view.rerender(buildPromptAreaElement());
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    mocks.queuedMessages = [];
    view.rerender(buildPromptAreaElement());
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: "Composer message",
          }) as HTMLInputElement
        ).value,
      ).toBe("Untouched bottom draft"),
    );
    expect(mocks.promptDraft.setDraft).not.toHaveBeenCalled();
  });

  it("saves separately picked inline attachments in pick order even when they finish in reverse", async () => {
    mocks.queuedMessages = [makeQueuedMessage()];
    const names = ["a.png", "b.png", "c.png"];
    const uploads = names.map((name) => {
      const upload = createDeferredPromise<PromptDraftAttachment>();
      mocks.uploadPromptAttachmentMutateAsync.mockReturnValueOnce(
        upload.promise,
      );
      return { name, upload };
    });
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    const editor = within(screen.getByTestId("inline-queued-message-editor"));
    for (const _ of uploads) {
      fireEvent.click(editor.getByRole("button", { name: "Attach file" }));
    }
    expect(mocks.uploadPromptAttachmentMutateAsync).toHaveBeenCalledTimes(3);
    for (const { name, upload } of uploads.reverse()) {
      await act(async () => {
        upload.resolve({ type: "localImage", name, path: "uploads/" + name });
      });
    }
    fireEvent.click(editor.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledTimes(1),
    );
    expect(mocks.updateQueuedMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        input: [
          { type: "text", text: "Already queued", mentions: [] },
          ...names.map((name) => ({
            type: "localImage",
            path: "uploads/" + name,
          })),
        ],
      }),
    );
  });

  it("does not attach a delayed queued upload to a later edit or the bottom draft", async () => {
    const upload = createDeferredPromise<{
      mimeType: string;
      name: string;
      path: string;
      sizeBytes: number;
      type: "localFile";
    }>();
    mocks.uploadPromptAttachmentMutateAsync.mockReturnValueOnce(upload.promise);
    mocks.queuedMessages = [makeQueuedMessage({ id: "qmsg_1" })];
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    let inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );
    fireEvent.click(inlineEditor.getByRole("button", { name: "Attach file" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel queued edit" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    inlineEditor = within(screen.getByTestId("inline-queued-message-editor"));

    upload.resolve({
      mimeType: "text/plain",
      name: "queued.txt",
      path: "thread-storage/uploads/queued.txt",
      sizeBytes: 6,
      type: "localFile",
    });

    await waitFor(() =>
      expect(mocks.uploadPromptAttachmentMutateAsync).toHaveBeenCalledTimes(1),
    );
    expect(inlineEditor.getByTestId("attachment-count").textContent).toBe("0");
    expect(mocks.promptDraft.addAttachment).not.toHaveBeenCalled();
  });

  it("keeps a delayed bottom upload owned by the bottom draft", async () => {
    const upload = createDeferredPromise<{
      mimeType: string;
      name: string;
      path: string;
      sizeBytes: number;
      type: "localFile";
    }>();
    const uploaded = {
      mimeType: "text/plain",
      name: "queued.txt",
      path: "thread-storage/uploads/queued.txt",
      sizeBytes: 6,
      type: "localFile" as const,
    };
    mocks.uploadPromptAttachmentMutateAsync.mockReturnValueOnce(upload.promise);
    mocks.queuedMessages = [makeQueuedMessage()];
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Attach file" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );

    upload.resolve(uploaded);

    await waitFor(() =>
      expect(mocks.promptDraft.addAttachment).toHaveBeenCalledWith(uploaded),
    );
    expect(
      within(screen.getByTestId("inline-queued-message-editor")).getByTestId(
        "attachment-count",
      ).textContent,
    ).toBe("0");
  });

  it("dismisses a missing queued message but keeps a stale edit recoverable", async () => {
    mocks.queuedMessages = [makeQueuedMessage()];
    mocks.updateQueuedMessageMutateAsync.mockRejectedValueOnce(
      new BbHttpError({
        body: null,
        code: "invalid_request",
        status: 409,
        message: "Queued message changed",
      }),
    );
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit queued message 1" }),
    );
    let inlineEditor = within(
      screen.getByTestId("inline-queued-message-editor"),
    );
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Failed to update queued message",
        {
          description: "Queued message changed",
        },
      ),
    );
    expect(
      screen.getByRole("button", { name: "Cancel queued edit" }),
    ).toBeTruthy();

    mocks.updateQueuedMessageMutateAsync.mockRejectedValueOnce(
      new BbHttpError({
        body: null,
        code: "invalid_request",
        status: 404,
        message: "Queued message not found",
      }),
    );
    inlineEditor = within(screen.getByTestId("inline-queued-message-editor"));
    fireEvent.click(
      inlineEditor.getByRole("button", { name: "Submit composer" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Cancel queued edit" }),
      ).toBeNull(),
    );
  });

  describe("unsaved queued message edits", () => {
    const fixLogin = makeThread({ title: "Fix login" });
    const mainDraft = () =>
      getPromptDraftAccessor({
        kind: "thread",
        projectId: "proj_1",
        threadId: "thr_1",
      });

    beforeEach(() => {
      mainDraft().setDraft({
        text: "newer composer text",
        mentions: [],
        attachments: [],
      });
      mocks.queuedMessages = [makeQueuedMessage()];
    });

    afterEach(() => {
      vi.restoreAllMocks();
      mainDraft().clear();
    });

    function typeInEditor(text: string) {
      fireEvent.change(
        within(screen.getByTestId("inline-queued-message-editor")).getByRole(
          "textbox",
          { name: "Composer message" },
        ),
        { target: { value: text } },
      );
    }

    function editQueuedMessage(text: string | null) {
      const view = render(buildPromptAreaElement({ thread: fixLogin }), {
        wrapper: StrictMode,
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Edit queued message 1" }),
      );
      if (text !== null) typeInEditor(text);
      return view;
    }

    it("moves the edit into the composer when the message leaves the queue", () => {
      const view = editQueuedMessage("Already queued, but edited");

      mocks.queuedMessages = [];
      view.rerender(buildPromptAreaElement({ thread: fixLogin }));

      expect(screen.queryByTestId("inline-queued-message-editor")).toBeNull();
      expect(mainDraft().getCurrent().text).toBe(
        "Already queued, but edited\n\nnewer composer text",
      );
      expect(mocks.toastWarning).toHaveBeenCalledWith(
        'Your queued message edit is in the composer of "Fix login"',
        {
          description: "The message left the queue before the edit was saved.",
        },
      );
    });

    it("leaves the composer alone when the edit had no changes", () => {
      const view = editQueuedMessage(null);

      mocks.queuedMessages = [];
      view.rerender(buildPromptAreaElement({ thread: fixLogin }));

      expect(screen.queryByTestId("inline-queued-message-editor")).toBeNull();
      expect(mainDraft().getCurrent().text).toBe("newer composer text");
      expect(mocks.toastWarning).not.toHaveBeenCalled();
    });

    it("moves the edit into the composer when saving finds the message gone", async () => {
      mocks.updateQueuedMessageMutateAsync.mockRejectedValueOnce(
        new BbHttpError({
          body: null,
          code: "invalid_request",
          status: 404,
          message: "Queued message not found",
        }),
      );
      editQueuedMessage("Already queued, but edited");

      fireEvent.click(
        within(screen.getByTestId("inline-queued-message-editor")).getByRole(
          "button",
          { name: "Submit composer" },
        ),
      );

      await waitFor(() =>
        expect(mainDraft().getCurrent().text).toBe(
          "Already queued, but edited\n\nnewer composer text",
        ),
      );
      expect(screen.queryByTestId("inline-queued-message-editor")).toBeNull();
    });

    const notSavedToast = [
      'Your queued message edit is in the composer of "Fix login"',
      {
        description:
          "The edit was not saved. If the message is still queued, its original text will be sent.",
      },
    ];
    const otherDraft = () =>
      getPromptDraftAccessor({
        kind: "thread",
        projectId: "proj_1",
        threadId: "thr_2",
      });
    type View = ReturnType<typeof editQueuedMessage>;
    const switchThread = (view: View) => {
      mocks.queuedMessages = [];
      view.rerender(
        buildPromptAreaElement({
          thread: makeThread({ id: "thr_2", title: "Other" }),
        }),
      );
    };
    const closePane = (view: View) => view.unmount();
    const reloadPage = () => fireEvent(window, new Event("pagehide"));
    const openOtherEdit = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Edit queued message 2" }),
      );
    const collapseQueue = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Collapse queued messages" }),
      );
    const saveEdit = () =>
      fireEvent.click(
        within(screen.getByTestId("inline-queued-message-editor")).getByRole(
          "button",
          { name: "Submit composer" },
        ),
      );

    it.each([
      ["another thread opens in the pane", switchThread],
      ["the pane closes", closePane],
      ["the page reloads", reloadPage],
    ])("moves the edit into its thread's composer when %s", (_name, leave) => {
      const view = editQueuedMessage("Already queued, but edited");

      leave(view);

      expect(mainDraft().getCurrent().text).toBe(
        "Already queued, but edited\n\nnewer composer text",
      );
      expect(otherDraft().getCurrent().text).toBe("");
      expect(mocks.toastWarning.mock.calls).toEqual([notSavedToast]);
    });

    it("moves the edit into the composer when another queued message is edited", () => {
      mocks.queuedMessages = [
        makeQueuedMessage(),
        makeQueuedMessage({
          id: "qmsg_2",
          content: [{ type: "text", text: "Second message", mentions: [] }],
        }),
      ];
      editQueuedMessage("Already queued, but edited");

      openOtherEdit();

      expect(
        (
          within(screen.getByTestId("inline-queued-message-editor")).getByRole(
            "textbox",
            { name: "Composer message" },
          ) as HTMLTextAreaElement
        ).value,
      ).toBe("Second message");
      expect(mainDraft().getCurrent().text).toBe(
        "Already queued, but edited\n\nnewer composer text",
      );
      expect(mocks.toastWarning.mock.calls).toEqual([notSavedToast]);
    });

    it("moves the edit into the composer when the queue collapses", () => {
      editQueuedMessage("Already queued, but edited");

      collapseQueue();

      expect(screen.queryByTestId("inline-queued-message-editor")).toBeNull();
      expect(mainDraft().getCurrent().text).toBe(
        "Already queued, but edited\n\nnewer composer text",
      );
      expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["another thread opens in the pane", switchThread],
      ["the pane closes", closePane],
      ["another queued message is edited", openOtherEdit],
      ["the queue collapses", collapseQueue],
    ])("drops an unchanged edit silently when %s", (_name, leave) => {
      mocks.queuedMessages = [
        makeQueuedMessage(),
        makeQueuedMessage({ id: "qmsg_2" }),
      ];
      const view = editQueuedMessage(null);

      leave(view);

      expect(mainDraft().getCurrent().text).toBe("newer composer text");
      expect(mocks.toastWarning).not.toHaveBeenCalled();
    });

    it.each([
      ["stays open", () => {}],
      ["closes with its pane", closePane],
    ])(
      "keeps text typed during a save that succeeds when the editor %s",
      async (_name, leave) => {
        const save = createDeferredPromise<undefined>();
        mocks.updateQueuedMessageMutateAsync.mockReturnValueOnce(save.promise);
        const view = editQueuedMessage("Saved text");
        saveEdit();
        typeInEditor("Saved text and more");

        leave(view);
        await act(async () => save.resolve(undefined));

        expect(screen.queryByTestId("inline-queued-message-editor")).toBeNull();
        expect(mainDraft().getCurrent().text).toBe(
          "Saved text and more\n\nnewer composer text",
        );
        expect(mocks.toastWarning.mock.calls).toEqual([
          [
            'Your queued message edit is in the composer of "Fix login"',
            {
              description: "The message was saved without your latest changes.",
            },
          ],
        ]);
      },
    );

    it.each([
      ["stays open", () => {}],
      ["closes with its pane", closePane],
    ])(
      "does not point to a deleted thread's composer when the editor %s",
      async (_name, leave) => {
        const save = createDeferredPromise<undefined>();
        mocks.updateQueuedMessageMutateAsync.mockReturnValueOnce(save.promise);
        const view = editQueuedMessage("Already queued, but edited");
        saveEdit();

        leave(view);
        await act(async () =>
          save.reject(
            new BbHttpError({
              body: null,
              code: "thread_not_found",
              status: 404,
              message: "Thread not found",
            }),
          ),
        );

        expect(screen.queryByTestId("inline-queued-message-editor")).toBeNull();
        expect(mocks.toastError).toHaveBeenCalledWith(
          "Failed to update queued message",
          { description: "Thread not found" },
        );
        expect(mainDraft().getCurrent().text).toBe("newer composer text");
        expect(mocks.toastWarning).not.toHaveBeenCalled();
      },
    );

    it("does not point to a deleted thread's composer when the edit hold is rejected", async () => {
      const hold = createDeferredPromise<{ leaseMs: number }>();
      vi.spyOn(
        sdk.threads.queuedMessages,
        "experimental_holdForEdit",
      ).mockReturnValue(hold.promise);
      editQueuedMessage("Already queued, but edited");

      await act(async () =>
        hold.reject(
          new BbHttpError({
            body: null,
            code: "thread_not_found",
            status: 404,
            message: "Thread not found",
          }),
        ),
      );

      await waitFor(() =>
        expect(screen.queryByTestId("inline-queued-message-editor")).toBeNull(),
      );
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Failed to edit queued message",
        { description: "Thread not found" },
      );
      expect(mocks.toastWarning).not.toHaveBeenCalled();
    });

    it("keeps the next edit open when the save of the previous edit settles", async () => {
      const save = createDeferredPromise<undefined>();
      mocks.updateQueuedMessageMutateAsync.mockReturnValueOnce(save.promise);
      mocks.queuedMessages = [
        makeQueuedMessage(),
        makeQueuedMessage({ id: "qmsg_2" }),
      ];
      editQueuedMessage("Saved text");
      saveEdit();
      openOtherEdit();
      typeInEditor("Second edit");

      await act(async () => save.resolve(undefined));

      expect(
        within(
          screen.getByTestId("inline-queued-message-editor"),
        ).getByRole<HTMLTextAreaElement>("textbox", {
          name: "Composer message",
        }).value,
      ).toBe("Second edit");
      expect(mainDraft().getCurrent().text).toBe("newer composer text");
      expect(mocks.toastWarning).not.toHaveBeenCalled();
    });

    it("discards a cancelled edit", () => {
      const view = editQueuedMessage("Already queued, but edited");

      fireEvent.click(
        screen.getByRole("button", { name: "Cancel queued edit" }),
      );
      view.unmount();

      expect(mainDraft().getCurrent().text).toBe("newer composer text");
      expect(mocks.toastWarning).not.toHaveBeenCalled();
    });

    describe.each([
      ["another thread opens in the pane", switchThread],
      ["the pane closes", closePane],
      [
        "the saved message is sent",
        (view: View) => {
          mocks.queuedMessages = [];
          view.rerender(buildPromptAreaElement({ thread: fixLogin }));
        },
      ],
    ])("when %s while the edit is being saved", (_name, leave) => {
      it("does not bring back an edit that was saved", async () => {
        const save = createDeferredPromise<undefined>();
        mocks.updateQueuedMessageMutateAsync.mockReturnValueOnce(save.promise);
        const view = editQueuedMessage("Already queued, but edited");
        saveEdit();

        leave(view);
        await act(async () => save.resolve(undefined));

        expect(mainDraft().getCurrent().text).toBe("newer composer text");
        expect(mocks.toastWarning).not.toHaveBeenCalled();
      });

      it("moves the edit into its thread's composer when the save fails", async () => {
        const save = createDeferredPromise<undefined>();
        mocks.updateQueuedMessageMutateAsync.mockReturnValueOnce(save.promise);
        const view = editQueuedMessage("Already queued, but edited");
        saveEdit();

        leave(view);
        await act(async () => save.reject(new Error("offline")));

        expect(mainDraft().getCurrent().text).toBe(
          "Already queued, but edited\n\nnewer composer text",
        );
        expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
      });
    });
  });

  it("keeps other agents' queued messages out of a chat that hides its activity", () => {
    mocks.queuedMessages = [
      makeQueuedMessage({ id: "qmsg_agent", initiator: "agent" }),
      makeQueuedMessage({ id: "qmsg_person" }),
    ];
    const view = (providerId: string) => (
      <MemoryRouter>
        <ThreadProviderContext.Provider
          value={{ providerId, pluginId: "quiet-owner" }}
        >
          {buildPromptAreaElement()}
        </ThreadProviderContext.Provider>
      </MemoryRouter>
    );
    setPluginSlotRegistrations(
      "quiet-owner",
      makePluginRegistrationSet({
        providerIcons: [
          {
            providerKind: "agent",
            providerId: "quiet",
            icon: () => null,
            activity: "hidden",
          },
        ],
      }),
    );
    const { rerender } = render(view("other"));
    const sends = () =>
      screen.getAllByRole("button", { name: /^(Send|Steer) queued message/ });
    expect(sends()).toHaveLength(2);
    rerender(view("quiet"));
    expect(sends()).toHaveLength(1);
  });

  it("shows only child threads that need input when the agent hides its activity", () => {
    const child = (
      id: string,
      title: string,
      hasPendingInteraction: boolean,
    ) => ({
      id,
      title,
      href: "/threads/" + id,
      hasPendingInteraction,
    });
    const view = (waiting: boolean, providerId = "quiet") => (
      <MemoryRouter>
        <ThreadProviderContext.Provider
          value={{ providerId, pluginId: "quiet-owner" }}
        >
          {buildPromptAreaElement({
            activeWorkflows: [
              workflowRow({
                id: "row-wf",
                status: "pending",
                taskStatus: "running",
                workflowName: "nightly-sweep",
              }),
            ],
            childThreadsSection: {
              items: [
                child("thr_busy", "Busy helper", false),
                child("thr_asking", "Asking helper", waiting),
              ],
              pendingInteractions: [],
            },
          })}
        </ThreadProviderContext.Provider>
      </MemoryRouter>
    );
    setPluginSlotRegistrations(
      "quiet-owner",
      makePluginRegistrationSet({
        providerIcons: [
          {
            providerKind: "agent",
            providerId: "quiet",
            icon: () => null,
            activity: "hidden",
          },
        ],
      }),
    );
    const { container, rerender } = render(view(false));
    expect(container.textContent).toContain("0 child threads");
    expect(container.textContent).not.toContain("nightly-sweep");
    rerender(view(true));
    expect(container.textContent).toContain("1 child threads");
    expect(container.textContent).not.toContain("nightly-sweep");
    rerender(view(false, "other"));
    expect(container.textContent).toMatch(/nightly-sweep.*2 child threads/);
  });

  it("auto-collapses concurrently running workflows into a stack that expands to independently expandable cards", () => {
    renderPromptArea({
      activeWorkflows: [
        workflowRow({
          id: "row-wf-late",
          status: "pending",
          taskStatus: "running",
          workflowName: "rfn-visual-identity",
        }),
        workflowRow({
          id: "row-wf-early",
          status: "pending",
          taskStatus: "running",
          workflowName: "rfn-pass-a-balance",
        }),
      ],
    });

    const stack = screen.getByRole("button", {
      name: "2 workflows running. Show all",
    });
    expect(stack.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("workflow-summary").textContent).toBe(
      "rfn-visual-identity",
    );
    expect(screen.queryAllByTestId("workflow-card")).toHaveLength(0);

    fireEvent.click(stack);
    const collapse = screen.getByRole("button", {
      name: "Collapse 2 workflows",
    });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(collapse);
    const cards = screen.getAllByTestId("workflow-card");
    expect(cards.map((card) => card.textContent)).toEqual([
      "rfn-visual-identity",
      "rfn-pass-a-balance",
    ]);

    fireEvent.click(cards[1]!);
    expect(
      screen
        .getAllByTestId("workflow-card")
        .map((card) => card.getAttribute("data-expanded")),
    ).toEqual(["false", "true"]);

    fireEvent.click(
      screen.getByRole("button", { name: "Collapse 2 workflows" }),
    );
    expect(screen.queryAllByTestId("workflow-card")).toHaveLength(0);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "2 workflows running. Show all" }),
    );
  });

  it("re-collapses the workflow stack after the running count drops below two", () => {
    const first = workflowRow({
      id: "row-wf-a",
      status: "pending",
      taskStatus: "running",
      workflowName: "wf-a",
    });
    const second = workflowRow({
      id: "row-wf-b",
      status: "pending",
      taskStatus: "running",
      workflowName: "wf-b",
    });
    const { rerender } = renderPromptArea({ activeWorkflows: [first, second] });

    fireEvent.click(
      screen.getByRole("button", { name: "2 workflows running. Show all" }),
    );
    expect(
      screen.getByRole("button", { name: "Collapse 2 workflows" }),
    ).toBeTruthy();

    rerender(buildPromptAreaElement({ activeWorkflows: [first] }));
    rerender(buildPromptAreaElement({ activeWorkflows: [first, second] }));

    expect(
      screen.getByRole("button", { name: "2 workflows running. Show all" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Collapse 2 workflows" }),
    ).toBeNull();
  });

  it("keeps the same child threads banner while the parent asks and answers its own question", () => {
    const childThreadsSection = {
      items: [
        {
          id: "thr_child",
          title: "Install workspace tools",
          href: "/threads/thr_child",
          hasPendingInteraction: true,
        },
      ],
      pendingInteractions: [],
    };
    const { rerender } = renderPromptArea({ childThreadsSection });
    const banner = screen.getByTestId("child-threads-banner");

    rerender(
      buildPromptAreaElement({
        childThreadsSection,
        pendingInteractions: [makePendingInteraction()],
      }),
    );
    expect(screen.getByText("Pending interaction")).toBeTruthy();
    expect(screen.getByTestId("child-threads-banner")).toBe(banner);

    rerender(buildPromptAreaElement({ childThreadsSection }));
    expect(screen.queryByText("Pending interaction")).toBeNull();
    expect(screen.getByTestId("child-threads-banner")).toBe(banner);
  });

  it("keeps plugin banners mounted while pending interaction suspends editor regions", () => {
    setPluginSlotRegistrations(
      "pending-plugin",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "pending",
            scopes: ["thread"],
            actions: [
              { id: "action", component: () => <button>Editor action</button> },
            ],
            plusMenu: [{ id: "menu", label: "Editor menu", run: () => {} }],
            banners: [
              {
                id: "banner",
                component: () => <div>Persistent plugin banner</div>,
              },
            ],
            richText: {
              effects: [
                {
                  id: "rule",
                  className: "pending-rule",
                  match: (text) => [{ from: 0, to: text.length }],
                },
              ],
            },
          },
        ],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderPromptArea({ pendingInteractions: [makePendingInteraction()] });

    expect(screen.getByText("Persistent plugin banner")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Editor action" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prompt actions" })).toBeNull();
    expect(document.querySelector(".pending-rule")).toBeNull();
    expect(screen.getByTestId("composer-hidden").textContent).toBe("true");
    expect(screen.getByTestId("submit-mode").textContent).toBe(
      "blocked:pending-interaction",
    );
    expect(screen.queryByTestId("queued-message-list")).toBeNull();
  });

  it("selects the provider fallback model for the next turn", () => {
    mocks.defaultExecutionOptions = {
      model: "claude-fable-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };

    renderPromptArea({
      modelFallback: {
        sourceSeq: 42,
        detectedAt: 123,
        originalModel: "claude-fable-5",
        fallbackModel: "claude-opus-4-8",
        reason: "refusal",
        message: "Switched to Opus.",
      },
    });

    expect(mocks.useThreadCreationOptions).toHaveBeenCalledWith(
      expect.objectContaining({ initialModel: "claude-opus-4-8" }),
    );
    expect(screen.getByTestId("selected-model").textContent).toBe(
      "claude-opus-4-8",
    );
    expect(screen.getByText("Model fallback")).toBeTruthy();
  });

  it("stacks the failed-turn notice with the other prompt cards", () => {
    renderPromptArea({
      failedTurnNotice: <div data-testid="failed-turn-notice" />,
    });

    expect(
      within(screen.getByTestId("prompt-stack")).getByTestId(
        "failed-turn-notice",
      ),
    ).toBeTruthy();
  });

  async function settledSelection(
    promise: Promise<ExperimentalComposerSelection>,
  ): Promise<ExperimentalComposerSelection> {
    let result: ExperimentalComposerSelection | null = null;
    let failure: unknown = null;
    void promise.then(
      (value) => {
        result = value;
      },
      (error: unknown) => {
        failure = error;
      },
    );
    await waitFor(() => {
      expect(result !== null || failure !== null).toBe(true);
    });
    if (failure !== null) throw failure;
    return result as unknown as ExperimentalComposerSelection;
  }

  it("pins a snapshot-policy composer to the thread's permission mode", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.promptDraft.text = "Keep going";
    renderPromptArea({ permissionPolicy: "snapshot" });
    expect(screen.getByTestId("permission-read-only").textContent).toBe("true");
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    const result = await settledSelection(
      mocks.pluginComposerHost!.setSelection!({ permissionMode: "auto" }),
    );

    expect(result.permissionMode).toBe("full");
    expect(mocks.setPermissionMode).not.toHaveBeenCalled();
    await act(async () => {
      await mocks.composerSubmit?.();
    });
    expect(mocks.sendMessageMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: "thr_1", permissionMode: "full" }),
    );
  });

  it("starts a handoff when a plugin sets another provider, and drops the fields a thread has no picker for", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );
    const host = mocks.pluginComposerHost;
    expect(host?.setSelection).toBeDefined();

    const result = await settledSelection(
      host!.setSelection!({
        projectId: "proj_other",
        environment: { type: "project-default" },
        providerId: "claude-code",
        model: "claude-opus-5",
        serviceTier: "fast",
      }),
    );

    expect(result).toEqual({
      providerId: "claude-code",
      model: "claude-opus-5",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    expect(host!.getSelection?.()).toEqual(result);
    expect(screen.getByTestId("submit-label").textContent).toBe("New thread");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "claude-code:new-thread",
    );
    expect(screen.getByTestId("selected-model").textContent).toBe(
      "claude-opus-5",
    );
    expect(mocks.promptDraft.text).not.toBe("Keep going");
    expect(mocks.promptDraft.text.endsWith("Keep going")).toBe(true);
    expect(mocks.setServiceTier).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "claude-code",
          model: "claude-opus-5",
        }),
      ),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("sets a same-provider model in place without starting a handoff", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.supportsServiceTier = true;
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Capture plugin host" }),
    );

    const result = await settledSelection(
      mocks.pluginComposerHost!.setSelection!({
        model: "gpt-5-mini",
        reasoningLevel: "high",
        serviceTier: "fast",
        permissionMode: "full",
      }),
    );

    expect(result).toEqual({
      providerId: "codex",
      model: "gpt-5-mini",
      reasoningLevel: "medium",
      permissionMode: "auto",
    });
    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5-mini");
    expect(screen.getByTestId("submit-label").textContent).toBe("");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "codex:thread",
    );
    expect(mocks.promptDraft.text).toBe("Keep going");
    expect(mocks.setReasoningLevel).toHaveBeenCalledWith("high");
    expect(mocks.setServiceTier).toHaveBeenCalledWith("fast");
    expect(mocks.setPermissionMode).toHaveBeenCalledWith("full");
  });

  it("creates a new thread with a changed model from the same provider", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(
      screen.getByRole("button", { name: "Same provider handoff" }),
    );
    expect(screen.getByTestId("submit-label").textContent).toBe("New thread");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "codex:new-thread",
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "codex",
          model: "gpt-5-mini",
          executionInputSources: {
            providerId: "explicit",
            model: "explicit",
            reasoningLevel: "explicit",
            permissionMode: "explicit",
          },
        }),
      ),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("creates a same-provider handoff with unchanged execution marked explicit", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "codex",
          model: "gpt-5",
          executionInputSources: {
            providerId: "explicit",
            model: "explicit",
            reasoningLevel: "explicit",
            permissionMode: "explicit",
          },
        }),
      ),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
  });

  it("creates the handoff of a child thread next to its source", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea({
      thread: makeThread({
        parentThreadId: "thr_coordinator",
        parentNotifications: "stuck",
        sectionId: "sec_work",
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          parentThreadId: "thr_coordinator",
          parentNotifications: "stuck",
          sectionId: "sec_work",
        }),
      ),
    );
  });

  it("marks a supported handoff service tier explicit", async () => {
    mocks.promptDraft.text = "Keep going";
    mocks.serviceTier = "fast";
    mocks.supportsServiceTier = true;
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          serviceTier: "fast",
          executionInputSources: expect.objectContaining({
            serviceTier: "explicit",
          }),
        }),
      ),
    );
  });

  it("exits a same-provider handoff and preserves draft edits", () => {
    mocks.promptDraft.text = "Keep going";
    renderPromptArea();
    fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
    expect(screen.getByTestId("submit-label").textContent).toBe("New thread");
    fireEvent.click(
      screen.getByRole("button", { name: "Same provider handoff" }),
    );
    mocks.promptDraft.text += " with tests";
    fireEvent.click(screen.getByRole("button", { name: "Exit handoff" }));
    expect(mocks.promptDraft.getCurrent().text).toBe("Keep going with tests");
    expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5");
    expect(screen.getByTestId("submit-label").textContent).toBe("");
    expect(screen.getByTestId("command-suggestions").textContent).toBe(
      "codex:thread",
    );
  });

  it.each(["Switch provider", "Complete handoff flow"])(
    "%s prepares a handoff and restores the draft on return",
    (entryAction) => {
      mocks.promptDraft.text = "Keep going";
      renderPromptArea();
      expect(screen.getByTestId("submit-title").textContent).toBe("Submit");
      expect(screen.getByTestId("submit-label").textContent).toBe("");

      fireEvent.click(screen.getByRole("button", { name: entryAction }));

      expect(screen.getByTestId("submit-label").textContent).toBe("New thread");
      expect(screen.getByTestId("submit-icon").textContent).toBe(
        "MessageSquarePlus",
      );
      expect(screen.getByTestId("submit-title").textContent).toBe(
        "Create new thread (Enter)",
      );
      expect(screen.getByTestId("selected-model").textContent).toBe(
        "claude-opus-5",
      );
      expect(screen.getByTestId("submit-mode").textContent).toBe("ready:");
      expect(mocks.promptDraft.setDraft).toHaveBeenLastCalledWith(
        expect.objectContaining({
          text: "Continue from @thread:thr_1\n\nKeep going",
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: "Exit handoff" }));

      expect(mocks.promptDraft.setDraft).toHaveBeenLastCalledWith({
        attachments: [],
        mentions: [],
        text: "Keep going",
      });
      expect(screen.getByTestId("submit-label").textContent).toBe("");
      expect(screen.getByTestId("submit-icon").textContent).toBe("");
      expect(screen.getByTestId("submit-title").textContent).toBe("Submit");
    },
  );

  it("shows destination permissions instead of the source active Plan mode", async () => {
    mocks.defaultExecutionOptions = {
      model: "gpt-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
      source: "client/turn/requested",
    };
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_1",
    });
    renderPromptArea({ activePromptMode: activePlan });
    expect(screen.getByTestId("active-permission-mode").textContent).toBe(
      "plan",
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch provider" }));
    expect(screen.getByTestId("active-permission-mode").textContent).toBe("");
    expect(screen.getByTestId("selected-permission").textContent).toBe("full");
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));
    await waitFor(() =>
      expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "claude-code",
          permissionMode: "full",
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Exit handoff" }));
    expect(screen.getByTestId("active-permission-mode").textContent).toBe(
      "plan",
    );
  });

  it.each([false, true])(
    "keeps the destination model after a source fallback (scheduled: %s)",
    async (scheduled) => {
      const thread = makeThread({
        providerId: "claude-code",
        environmentId: "env_1",
      });
      mocks.createThreadMutateAsync.mockResolvedValue({
        id: "thr_new",
        projectId: "proj_1",
      });
      const { rerender } = renderPromptArea({ thread });
      fireEvent.click(
        screen.getByRole("button", { name: "Switch provider back" }),
      );
      rerender(
        buildPromptAreaElement({
          thread,
          modelFallback: {
            sourceSeq: 43,
            detectedAt: 123,
            originalModel: "claude-fable-5",
            fallbackModel: "claude-opus-4-8",
            reason: "refusal",
            message: "Switched to Opus.",
          },
        }),
      );
      expect(screen.getByTestId("selected-model").textContent).toBe("gpt-5");
      expect(screen.getByTestId("preview-environment").textContent).toBe(
        "env_1",
      );
      if (scheduled) {
        fireEvent.click(
          screen.getByRole("button", { name: "Capture plugin host" }),
        );
        await act(async () => {
          await mocks.composerSubmit?.({ sendAt: 1234567890 });
        });
      } else {
        fireEvent.click(
          screen.getByRole("button", { name: "Submit composer" }),
        );
      }
      await waitFor(() =>
        expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            providerId: "codex",
            model: "gpt-5",
            ...(scheduled ? { sendAt: 1234567890 } : {}),
          }),
        ),
      );
    },
  );

  it("creates a new thread from the draft as typed and navigates to it", async () => {
    mocks.promptDraft.text = "Refactor the tests";
    mocks.createThreadMutateAsync.mockResolvedValue({
      id: "thr_new",
      projectId: "proj_source",
    });

    renderPromptArea({
      thread: makeThread({
        environmentId: "env_1",
        id: "thr_source",
        projectId: "proj_source",
        runtime: { displayStatus: "active", failure: null },
        status: "active",
        title: "Source thread",
        titleFallback: null,
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Switch provider" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        "/projects/proj_source/threads/thr_new",
      ),
    );
    expect(mocks.createThreadMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: { type: "reuse", environmentId: "env_1" },
        input: [
          expect.objectContaining({
            type: "text",
            text: "Continue from @thread:thr_source\n\nRefactor the tests",
            mentions: [
              expect.objectContaining({
                start: 14,
                end: 32,
                resource: expect.objectContaining({ threadId: "thr_source" }),
              }),
            ],
          }),
        ],
        model: "claude-opus-5",
        projectId: "proj_source",
        providerId: "claude-code",
        executionInputSources: {
          providerId: "explicit",
          model: "explicit",
          reasoningLevel: "explicit",
          permissionMode: "explicit",
        },
      }),
    );
    expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
    expect(mocks.promptDraft.clearIfCurrentMatches).toHaveBeenCalledTimes(1);
  });
  describe("/handoff command", () => {
    const HANDOFF_COMMAND_MENTION: PromptTextMention = {
      start: 0,
      end: 8,
      resource: {
        kind: "command",
        trigger: "/",
        name: "handoff",
        source: "command",
        origin: "builtin",
        label: "handoff",
        argumentHint: null,
      },
    };

    function notifyingDraftStore() {
      const listeners = new Set<() => void>();
      const notify = () => listeners.forEach((listener) => listener());
      mocks.promptDraft.subscribe.mockImplementation((listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      });
      return {
        edit(text: string, mentions: PromptTextMention[]) {
          act(() => {
            mocks.promptDraft.text = text;
            mocks.promptDraft.mentions = mentions;
            notify();
          });
        },
        clearOnSend() {
          mocks.promptDraft.clearIfCurrentMatches.mockImplementation(() => {
            mocks.promptDraft.text = "";
            mocks.promptDraft.mentions = [];
            notify();
            return true;
          });
        },
      };
    }

    it("starts a handoff from a picked /handoff instead of sending it", async () => {
      mocks.promptDraft.text = "/handoff keep going";
      mocks.promptDraft.mentions = [HANDOFF_COMMAND_MENTION];
      renderPromptArea();

      fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

      await waitFor(() =>
        expect(screen.getByTestId("submit-label").textContent).toBe(
          "New thread",
        ),
      );
      expect(mocks.promptDraft.getCurrent().text).toMatch(
        /^Continue from @thread:thr_1\n\nkeep going$/,
      );
      expect(mocks.sendMessageMutateAsync).not.toHaveBeenCalled();
      expect(mocks.createThreadMutateAsync).not.toHaveBeenCalled();
    });

    it("exits the handoff when its source thread pill is deleted", () => {
      const store = notifyingDraftStore();
      mocks.promptDraft.text = "Keep going";
      renderPromptArea();
      fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));
      expect(screen.getByTestId("submit-label").textContent).toBe("New thread");

      store.edit("Continue from \n\nKeep going", []);

      expect(screen.getByTestId("submit-label").textContent).toBe("");
      expect(mocks.promptDraft.getCurrent().text).toBe("Keep going");
    });

    it("keeps the handoff while the draft is cleared to send it", async () => {
      const store = notifyingDraftStore();
      store.clearOnSend();
      const created = createDeferredPromise<{
        id: string;
        projectId: string;
      }>();
      mocks.createThreadMutateAsync.mockReturnValue(created.promise);
      mocks.promptDraft.text = "Keep going";
      renderPromptArea();
      fireEvent.click(screen.getByRole("button", { name: "Start handoff" }));

      fireEvent.click(screen.getByRole("button", { name: "Submit composer" }));

      await waitFor(() =>
        expect(mocks.createThreadMutateAsync).toHaveBeenCalled(),
      );
      expect(screen.getByTestId("submit-label").textContent).toBe("New thread");
      await act(async () => {
        created.resolve({ id: "thr_new", projectId: "proj_1" });
        await created.promise;
      });
    });
  });
});
