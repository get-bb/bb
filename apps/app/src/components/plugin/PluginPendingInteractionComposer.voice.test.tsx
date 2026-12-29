// @vitest-environment jsdom

import "fake-indexeddb/auto";
import { createDeferredPromise } from "@bb/test-helpers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { PluginPendingInteraction } from "@bb/domain";
import { QuestionForm } from "@bb/shared-ui/question-form";
import type { Question } from "@bb/shared-ui/question-form-state";
import type { PluginPendingInteractionProps } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { transcribeVoiceInput } from "@/lib/api";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { sdk } from "@/lib/sdk";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { PluginPendingInteractionComposer } from "./PluginPendingInteractionComposer";

vi.mock("@/components/ui/app-toast", () => ({ appToast: { error: vi.fn() } }));
vi.mock(
  "@/hooks/queries/system-queries",
  () => import("@/test/question-shortcuts-system-queries-mock"),
);
vi.mock("@/lib/bb-desktop", () => ({ getBbDesktopInfo: () => null }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<object>()),
  transcribeVoiceInput: vi.fn(),
}));

class Recorder {
  static isTypeSupported = () => true;
  mimeType = "audio/webm";
  state = "inactive";
  onstart = () => {};
  ondataavailable = (_event: { data: Blob }) => {};
  onstop = async () => {};
  start() {
    this.state = "recording";
    this.onstart();
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable({ data: new Blob(["recorded audio"]) });
    return this.onstop();
  }
}

const question = (id: string, shortLabel: string): Question => ({
  id,
  shortLabel,
  prompt: `${shortLabel}?`,
  multiSelect: false,
  allowFreeText: true,
  required: true,
  options: [],
});

function Questions({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  return (
    <QuestionForm
      draftKey={`${interaction.threadId}:${interaction.id}`}
      questions={[question("q0", "Database"), question("q1", "Region")]}
      disabled={false}
      cancelDisabled={false}
      onSubmit={(answers) => submit(JSON.parse(JSON.stringify(answers)))}
      onCancel={cancel}
    />
  );
}

function cancelledInteraction(): PluginPendingInteraction {
  return {
    id: interactionId,
    threadId: "thr_1",
    turnId: null,
    origin: { kind: "plugin", pluginId: "questions", rendererId: "form" },
    status: "interrupted",
    payload: { kind: "plugin", title: "Questions", data: {} },
    resolution: null,
    statusReason: null,
    createdAt: 1,
    expiresAt: null,
    resolvedAt: 2,
  };
}

let interactionSequence = 0;
let interactionId = "";

function openQuestion(id = interactionId) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <AppCommandProvider>
        <PluginPendingInteractionComposer
          collapsedByDefault={false}
          interaction={{
            id,
            threadId: "thr_1",
            createdAt: 1,
            expiresAt: null,
          }}
          request={{
            pluginId: "questions",
            rendererId: "form",
            title: "Questions",
            data: {},
          }}
          origin="plugin"
        />
      </AppCommandProvider>
    </QueryClientProvider>,
  );
}

async function record() {
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Start voice input" })),
  );
  await waitFor(() =>
    screen.getByRole("button", { name: "Stop and add text" }),
  );
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
}

async function recordAndStop() {
  await record();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Stop and add text" })),
  );
}

const savedRecording = () =>
  screen.queryByRole("group", { name: "Voice input failed" });
const answer = () => screen.getByRole<HTMLTextAreaElement>("textbox").value;

beforeEach(() => {
  interactionSequence += 1;
  interactionId = `pint_${interactionSequence}`;
  window.localStorage.clear();
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  vi.stubGlobal("MediaRecorder", Recorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: vi.fn() }],
        getAudioTracks: () => [],
      }),
      enumerateDevices: vi.fn().mockResolvedValue([]),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
  setPluginSlotRegistrations(
    "questions",
    makePluginRegistrationSet({
      pendingInteractions: [{ id: "form", component: Questions }],
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  resetPluginSlotStoreForTest();
});

it("keeps a recording that failed, and adds it after a retry in the reopened question", async () => {
  vi.mocked(transcribeVoiceInput).mockRejectedValueOnce(new Error("ASR down"));
  const view = openQuestion();
  await recordAndStop();
  expect(savedRecording()?.textContent).toContain("ASR down");

  view.unmount();
  openQuestion();

  expect(savedRecording()).not.toBeNull();
  expect(screen.getByRole("button", { name: "Download" })).not.toBeNull();
  vi.mocked(transcribeVoiceInput).mockResolvedValueOnce({ text: "Postgres" });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Retry" })),
  );
  expect(answer()).toBe("Postgres");
  expect(savedRecording()).toBeNull();
});

it.each([
  ["fails", () => Promise.reject(new Error("ASR down"))],
  ["succeeds", () => Promise.resolve({ text: "Late words" })],
])(
  "keeps a recording whose transcription %s after the question closed, and does not touch newer text",
  async (_name, settle) => {
    const transcription = createDeferredPromise<{ text: string }>();
    vi.mocked(transcribeVoiceInput).mockReturnValueOnce(transcription.promise);
    const view = openQuestion();
    await recordAndStop();
    view.unmount();
    openQuestion();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Typed later" },
    });

    await act(async () => {
      settle().then(transcription.resolve, transcription.reject);
    });

    expect(answer()).toBe("Typed later");
    expect(savedRecording()).not.toBeNull();
    expect(appToast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't transcribe your recording",
      expect.objectContaining({
        description: "It's saved in its text box so you can retry.",
      }),
    );
  },
);

it("keeps a recording that was still running when the question closed", async () => {
  const view = openQuestion();
  await record();

  view.unmount();
  await act(async () => {});
  openQuestion();

  expect(savedRecording()).not.toBeNull();
  expect(transcribeVoiceInput).not.toHaveBeenCalled();
});

it("shows a recording only in the question it was made for", async () => {
  vi.mocked(transcribeVoiceInput).mockRejectedValueOnce(new Error("ASR down"));
  const view = openQuestion();
  await recordAndStop();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "x" } });
  fireEvent.click(screen.getByRole("button", { name: /Next/ }));
  expect(screen.getByRole("textbox", { name: "Region answer" })).not.toBeNull();
  expect(savedRecording()).toBeNull();
  view.unmount();

  const other = openQuestion(`${interactionId}_other`);
  expect(savedRecording()).toBeNull();
  other.unmount();
  openQuestion();
  fireEvent.click(screen.getByRole("button", { name: /Previous|Back/ }));
  expect(savedRecording()).not.toBeNull();
});

it("drops the recordings of a question once it is cancelled, but not when cancelling fails", async () => {
  const cancel = vi
    .spyOn(sdk.threads.interactions, "cancel")
    .mockRejectedValueOnce(new Error("offline"));
  vi.mocked(transcribeVoiceInput).mockRejectedValueOnce(new Error("ASR down"));
  const view = openQuestion();
  await recordAndStop();
  const cancelButton = () => screen.getByRole("button", { name: /^Cancel/ });
  await act(async () => fireEvent.click(cancelButton()));
  expect(savedRecording()).not.toBeNull();

  await record();
  cancel.mockImplementationOnce(async () => {
    view.unmount();
    return cancelledInteraction();
  });
  await act(async () =>
    fireEvent.click(screen.getAllByRole("button", { name: /^Cancel/ }).at(-1)!),
  );

  openQuestion();
  expect(savedRecording()).toBeNull();
  expect(appToast.error).not.toHaveBeenCalled();
});
