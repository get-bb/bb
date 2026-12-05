import type { PendingRequest, ThreadState } from "@bb-box/agents-protocol";
import {
  EnvironmentId,
  RuntimeRequestId,
  ThreadId,
} from "@bb-box/agents-shared/types";
import { useLayoutEffect, useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import {
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "../../pendingUserInput";

vi.mock(import("../ChatMarkdown"), async (importOriginal) => ({
  ...(await importOriginal()),
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { act, fakeTimers, render } from "../../../test/render";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";
import { usePendingThreadRequests } from "./usePendingThreadRequests";

const threadRef = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
};

const prompt = {
  requestId: RuntimeRequestId.make("question-navigation"),
  dismissible: false,
  questions: [0, 1, 2].map((index) => ({
    id: `question-${index}`,
    header: `Question ${index + 1}`,
    question: `Choose for question ${index + 1}`,
    options: [{ label: "Incremental", description: "One module at a time" }],
    multiSelect: false,
  })),
};

function Questions({ initialIndex = 0 }: { initialIndex?: number }) {
  const [questionIndex, setQuestionIndex] = useState(initialIndex);
  const [answers, setAnswers] = useState<
    Record<string, PendingUserInputDraftAnswer>
  >({});
  const advance = () => setQuestionIndex(questionIndex + 1);
  return (
    <>
      <output>{questionIndex}</output>
      <button onClick={advance}>Next</button>
      <button onClick={() => setQuestionIndex(questionIndex - 1)}>
        Previous
      </button>
      <ComposerPendingUserInputPanel
        pendingUserInputs={[prompt]}
        cwd="/repo"
        threadRef={threadRef}
        disabled={false}
        respondingRequestIds={[]}
        answers={answers}
        questionIndex={questionIndex}
        onAdvance={advance}
        onToggleOption={(questionId, value) => {
          const question = prompt.questions.find(
            (entry) => entry.id === questionId,
          )!;
          setAnswers((existing) => ({
            ...existing,
            [questionId]: togglePendingUserInputOptionSelection(
              question,
              existing[questionId],
              value,
            ),
          }));
        }}
        onDismiss={() => {}}
      />
    </>
  );
}

function buttonWithText(text: string) {
  const button = [...document.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(text),
  );
  expect(button, `button ${text}`).toBeDefined();
  return button!;
}

async function chooseOption() {
  await act(async () => buttonWithText("Incremental").click());
}

async function navigate(label: string) {
  await act(async () => buttonWithText(label).click());
}

function activeIndex() {
  return document.querySelector("output")!.textContent;
}

it("does not skip the next unanswered question after manual advance", async () => {
  using _timers = fakeTimers();
  await using _screen = await render(<Questions />);
  await chooseOption();
  await navigate("Next");
  expect(activeIndex()).toBe("1");
  await act(async () => vi.advanceTimersByTime(200));
  expect(activeIndex()).toBe("1");

  await chooseOption();
  await act(async () => vi.advanceTimersByTime(200));
  expect(activeIndex()).toBe("2");
});

it("does not undo previous-question navigation with a stale timer", async () => {
  using _timers = fakeTimers();
  await using _screen = await render(<Questions initialIndex={1} />);
  await chooseOption();
  await navigate("Previous");
  await act(async () => vi.advanceTimersByTime(200));
  expect(activeIndex()).toBe("0");
});

it("still auto-advances once after the answer draft rerenders the same question", async () => {
  using _timers = fakeTimers();
  await using _screen = await render(<Questions />);
  await chooseOption();
  await act(async () => vi.advanceTimersByTime(200));
  expect(activeIndex()).toBe("1");
  await act(async () => vi.advanceTimersByTime(200));
  expect(activeIndex()).toBe("1");
});

// A thread waiting on two questions of the ask plugin (threadRequests.ts reads them).
function questionChat(threadId: ThreadId, requestIds = ["first", "second"]) {
  const requests: PendingRequest[] = requestIds.map((id, index) => ({
    id,
    plugin: "ask",
    kind: "question",
    title: `Choose ${id}`,
    actions: [{ id: "incremental", label: "Incremental" }],
    data: { allowOther: true },
    createdAt: Date.UTC(2026, 9, 9) + index,
  }));
  return { threadId, state: { requests } as ThreadState };
}

let requests: ReturnType<typeof usePendingThreadRequests>;

function PendingRequestsProbe({
  chat,
  loading = false,
}: {
  chat: ReturnType<typeof questionChat>;
  loading?: boolean;
}) {
  const promptRef = useRef("");
  const composerRef = useRef(null);
  const state = usePendingThreadRequests({
    activeThreadId: chat.threadId,
    activeThread: { id: chat.threadId },
    serverChat: loading ? null : chat,
    composerDraftTarget: { threadId: chat.threadId },
    setComposerDraftPrompt: () => {},
    promptRef,
    composerRef,
    setThreadError: () => {},
  });
  useLayoutEffect(() => {
    requests = state;
  });
  return null;
}

it("retains answers and selections after leaving chat, including while the thread reloads", async () => {
  using _timers = fakeTimers();
  const chat = questionChat(threadRef.threadId);
  const probe = (loading = false) => (
    <PendingRequestsProbe chat={chat} loading={loading} />
  );
  await using screen = await render(probe());
  expect(requests.activePendingUserInput?.requestId).toBe("first");
  await act(() =>
    requests.onChangeActivePendingUserInputCustomAnswer(
      "answer",
      "Keep my text",
    ),
  );
  const expected = {
    activePendingQuestionIndex: 0,
    activePendingDraftAnswers: { answer: { customAnswer: "Keep my text" } },
  };
  expect(requests).toMatchObject(expected);

  // New thread and Settings both unmount the chat that owns this hook.
  await screen.rerender(null);
  await screen.rerender(probe());
  expect(requests).toMatchObject(expected);

  await screen.rerender(null);
  await screen.rerender(probe(true));
  expect(requests.activePendingUserInput).toBeNull();
  await screen.rerender(probe());
  expect(requests).toMatchObject(expected);

  await act(() =>
    requests.onSelectActivePendingUserInputOption("answer", "incremental"),
  );
  expect(requests.activePendingDraftAnswers.answer).toMatchObject({
    selectedOptionValues: ["incremental"],
  });
});
