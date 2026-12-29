// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingInteraction } from "@bb/domain";
import type { ThreadFailedTurn } from "@bb/server-contract";
import type {
  ThreadTimelineEditMessageHandler,
  UseThreadTimelineControllerResult,
} from "@/components/thread/timeline";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { sdk } from "@/lib/sdk";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import type { ThreadDetailSentMessageEdit } from "./ThreadDetailPromptArea";
import { ThreadScreen, type ThreadScreenPresentation } from "./ThreadScreen";

const mocks = vi.hoisted(() => ({
  editMessageMutateAsync: vi.fn(),
  pendingInteractions: [] as PendingInteraction[],
  promptAreaProps: [] as Array<Record<string, unknown>>,
  surfaceProps: [] as Array<Record<string, unknown>>,
  timeline: null as UseThreadTimelineControllerResult | null,
  toastWarning: vi.fn(),
}));

vi.mock("@/components/ui/app-toast", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/ui/app-toast")>();
  return {
    ...actual,
    appToast: { ...actual.appToast, warning: mocks.toastWarning },
  };
});

vi.mock("@/hooks/queries/thread-queries", () => ({
  useChildThreads: () => ({ data: [] }),
  useThread: () => ({ data: undefined }),
  useThreadPendingInteractions: () => ({ data: mocks.pendingInteractions }),
}));

vi.mock("@/hooks/queries/child-thread-pending-interactions", () => ({
  useChildThreadPendingAttention: () => [],
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({ data: undefined }),
  useProviderDirectory: () => ({ data: undefined }),
}));

vi.mock(
  "@/hooks/mutations/thread-runtime-mutations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/mutations/thread-runtime-mutations")
      >();
    return {
      ...actual,
      useEditThreadMessage: () => ({
        isPending: false,
        mutateAsync: mocks.editMessageMutateAsync,
      }),
      useSendThreadMessage: () => ({ isPending: false, mutateAsync: vi.fn() }),
    };
  },
);

vi.mock("@/components/thread/timeline", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/thread/timeline")>();
  const { useSelectionAddToChat } =
    await import("@/components/text-selection/SelectionAddToChatContext");
  return {
    ...actual,
    useThreadTimelineController: () => mocks.timeline,
    ThreadTimelineSurface: (props: Record<string, unknown>) => {
      mocks.surfaceProps.push(props);
      const addToChat = useSelectionAddToChat();
      return (
        <button type="button" onClick={() => addToChat?.("Quoted line")}>
          Add selection to chat
        </button>
      );
    },
  };
});

vi.mock("./ThreadDetailPromptArea", () => ({
  ThreadDetailPromptArea: (props: Record<string, unknown>) => {
    mocks.promptAreaProps.push(props);
    return (
      <div data-testid="prompt-area">{props.failedTurnNotice as ReactNode}</div>
    );
  },
}));

const THREAD = makeThreadResponse({
  id: "thr_screen",
  projectId: "proj_screen",
  status: "active",
  runtime: { displayStatus: "active" },
});

const TIMELINE: UseThreadTimelineControllerResult = {
  activeBackgroundCommands: [],
  activePromptMode: null,
  activeThinking: null,
  activeWorkflows: [],
  contextBoundarySeq: null,
  contextWindowUsage: undefined,
  hasOlderTimelineRows: false,
  isCatchingUpTimeline: false,
  isLoadingOlderTimelineRows: false,
  loadOlderTimelineRows: async () => {},
  releaseRowsAboveLatestWindow: () => {},
  modelFallback: null,
  pendingTodos: null,
  providerCommands: null,
  sessionOptions: null,
  timelineError: null,
  timelineLoading: false,
  timelineRows: [],
};

function renderScreen(
  presentation: ThreadScreenPresentation,
  timeline: UseThreadTimelineControllerResult = TIMELINE,
  thread = THREAD,
) {
  mocks.timeline = timeline;
  const { wrapper: Wrapper } = createQueryClientTestHarness();
  return render(screenElement(presentation, thread), { wrapper: Wrapper });
}

function screenElement(
  presentation: ThreadScreenPresentation,
  thread = THREAD,
) {
  return (
    <ThreadScreen
      composer={{
        environmentCheckout: undefined,
        environmentChrome: undefined,
        contextEnvironmentId: null,
        focusRequest: null,
        onCreateNewThreadInEnvironment: null,
        onOpenThreadInfo: null,
        permissionPolicy: "snapshot",
      }}
      environment={null}
      presentation={presentation}
      projectId={THREAD.projectId}
      resolveMentionLink={() => null}
      thread={thread}
      timelineEnabled
      timelineHost={{
        instanceMessageActions: [],
        environmentHostName: null,
        leadingContent: null,
        messageActionSurface: "thread-view",
        onTitleAction: null,
        unreadDividerAutoScroll: false,
        unreadDividerPlacement: null,
      }}
    />
  );
}

function timelineWithRowIds(
  rowIds: readonly string[],
): UseThreadTimelineControllerResult {
  return {
    ...TIMELINE,
    timelineRows: rowIds.map((id) =>
      conversationRow({ id, role: "user", text: "/compact" }),
    ),
  };
}

function latestSentMessageEdit(): ThreadDetailSentMessageEdit | undefined {
  return mocks.promptAreaProps.at(-1)!.sentMessageEdit as
    | ThreadDetailSentMessageEdit
    | undefined;
}

function startEditingMessage(messageId: string) {
  const onEditMessage = mocks.surfaceProps.at(-1)!
    .onEditMessage as ThreadTimelineEditMessageHandler;
  act(() => {
    onEditMessage({
      expectedRequestSequence: 1,
      input: [{ type: "text", text: "/compact", mentions: [] }],
      messageId,
    });
  });
}

function submitSentMessageEdit() {
  act(() => {
    latestSentMessageEdit()!.onSubmit({
      execution: null,
      input: [{ type: "text", text: "/compact keep it short", mentions: [] }],
    });
  });
}

beforeEach(() => {
  mocks.editMessageMutateAsync.mockReset();
  mocks.toastWarning.mockReset();
  mocks.pendingInteractions = [];
  mocks.promptAreaProps = [];
  mocks.surfaceProps = [];
  mocks.timeline = null;
});

afterEach(() => {
  cleanup();
  getPromptDraftAccessor({
    kind: "thread",
    projectId: THREAD.projectId,
    threadId: THREAD.id,
  }).setDraft({ text: "", mentions: [], attachments: [] });
});

function failedThread(failedTurn: ThreadFailedTurn) {
  return makeThreadResponse({
    ...THREAD,
    status: "error",
    runtime: { displayStatus: "error" },
    failedTurn,
  });
}

describe("ThreadScreen", () => {
  it("resends a failed turn the agent never received", async () => {
    const retry = vi.spyOn(sdk.threads, "retry").mockResolvedValue({
      ok: true,
      delivery: "sent",
      turnRequestId: "creq_1111111111",
      attempt: 2,
    });
    try {
      const thread = failedThread({
        turnRequestId: "creq_1111111111",
        inputAccepted: false,
        retryQueued: false,
      });
      renderScreen({ kind: "page" }, TIMELINE, thread);

      expect(screen.getByText("Not delivered")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Resend" }));

      await waitFor(() =>
        expect(retry).toHaveBeenCalledExactlyOnceWith({
          threadId: thread.id,
          turnRequestId: "creq_1111111111",
        }),
      );
    } finally {
      retry.mockRestore();
    }
  });

  it("offers Continue instead of Resend for a failed turn the agent had received", () => {
    renderScreen(
      { kind: "page" },
      TIMELINE,
      failedThread({
        turnRequestId: "creq_1111111111",
        inputAccepted: true,
        retryQueued: false,
      }),
    );

    expect(screen.getByText("Turn failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resend" })).toBeNull();
  });

  it("hides the failed-turn notice while a retry of it is queued", () => {
    renderScreen(
      { kind: "page" },
      TIMELINE,
      failedThread({
        turnRequestId: "creq_1111111111",
        inputAccepted: false,
        retryQueued: true,
      }),
    );

    expect(screen.queryByRole("region", { name: "Failed turn" })).toBeNull();
  });

  it("quotes a diff or file selection into the thread draft and focuses the composer", () => {
    renderScreen({ kind: "page" });
    const focusKeyBefore =
      mocks.promptAreaProps.at(-1)!.composerFocusRequestKey;

    fireEvent.click(
      screen.getByRole("button", { name: "Add selection to chat" }),
    );

    const draft = getPromptDraftAccessor({
      kind: "thread",
      projectId: THREAD.projectId,
      threadId: THREAD.id,
    }).getCurrent();
    expect(draft.text).toContain("Quoted line");
    expect(mocks.promptAreaProps.at(-1)!.composerFocusRequestKey).not.toBe(
      focusKeyBefore,
    );
  });

  it("keeps a submitted edit quiet when its own rewrite removes the edited message first", async () => {
    let resolveEdit!: () => void;
    mocks.editMessageMutateAsync.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveEdit = resolve;
      }),
    );
    const view = renderScreen({ kind: "page" }, timelineWithRowIds(["msg_1"]));
    startEditingMessage("msg_1");
    submitSentMessageEdit();

    mocks.timeline = timelineWithRowIds(["msg_2"]);
    view.rerender(screenElement({ kind: "page" }));
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(latestSentMessageEdit()).toBeDefined();

    await act(async () => {
      resolveEdit();
    });
    expect(latestSentMessageEdit()).toBeUndefined();
    expect(mocks.toastWarning).not.toHaveBeenCalled();
  });

  it("discards an unsubmitted edit whose message leaves the timeline", () => {
    const view = renderScreen({ kind: "page" }, timelineWithRowIds(["msg_1"]));
    startEditingMessage("msg_1");

    mocks.timeline = timelineWithRowIds(["msg_2"]);
    view.rerender(screenElement({ kind: "page" }));

    expect(mocks.toastWarning).toHaveBeenCalledWith(
      "The message being edited is no longer available.",
    );
    expect(latestSentMessageEdit()).toBeUndefined();
  });

  it("moves a changed edit into the composer when its message leaves the timeline", () => {
    const draft = getPromptDraftAccessor({
      kind: "thread",
      projectId: THREAD.projectId,
      threadId: THREAD.id,
    });
    draft.setDraft({
      text: "newer composer text",
      mentions: [],
      attachments: [],
    });
    const view = renderScreen({ kind: "page" }, timelineWithRowIds(["msg_1"]));
    startEditingMessage("msg_1");
    act(() => {
      latestSentMessageEdit()!.updateDraft((current) => ({
        ...current,
        text: "/compact keep it short",
      }));
    });

    mocks.timeline = timelineWithRowIds(["msg_2"]);
    view.rerender(screenElement({ kind: "page" }));

    expect(latestSentMessageEdit()).toBeUndefined();
    expect(draft.getCurrent().text).toBe(
      "/compact keep it short\n\nnewer composer text",
    );
    expect(mocks.toastWarning).toHaveBeenCalledWith(
      "Your message edit is in the composer",
      { description: "The message being edited is no longer available." },
    );
  });

  it("discards a failed edit whose message left the timeline while it was submitting", async () => {
    let rejectEdit!: (error: Error) => void;
    mocks.editMessageMutateAsync.mockReturnValue(
      new Promise<void>((_resolve, reject) => {
        rejectEdit = reject;
      }),
    );
    const view = renderScreen({ kind: "page" }, timelineWithRowIds(["msg_1"]));
    startEditingMessage("msg_1");
    submitSentMessageEdit();
    mocks.timeline = timelineWithRowIds(["msg_2"]);
    view.rerender(screenElement({ kind: "page" }));
    expect(mocks.toastWarning).not.toHaveBeenCalled();

    await act(async () => {
      rejectEdit(new Error("edit failed"));
    });

    expect(mocks.toastWarning).toHaveBeenCalledWith(
      "The message being edited is no longer available.",
    );
    expect(latestSentMessageEdit()).toBeUndefined();
  });
});
