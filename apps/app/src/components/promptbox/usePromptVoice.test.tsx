// @vitest-environment jsdom

import "fake-indexeddb/auto";
import { emptyPromptDraftState, type PromptDraftState } from "@bb/client-core";
import { createDeferredPromise } from "@bb/test-helpers";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { transcribeVoiceInput } from "@/lib/api";
import type { PromptBoxHandle } from "./ComposerBox";
import { usePromptVoice } from "./usePromptVoice";

vi.mock("@/components/ui/app-toast", () => ({ appToast: { error: vi.fn() } }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<object>()),
  transcribeVoiceInput: vi.fn(),
}));

class Recorder {
  static isTypeSupported = () => true;
  mimeType = "audio/webm";
  onstart = () => {};
  ondataavailable = (_event: { data: Blob }) => {};
  onstop = async () => {};
  start() {
    this.onstart();
  }
  stop() {
    this.ondataavailable({ data: new Blob(["recorded audio"]) });
    return this.onstop();
  }
}

let draft: PromptDraftState = emptyPromptDraftState();
const type = (text: string) => {
  draft = { ...draft, text };
};
const sent = vi.fn();
const target = {
  getCurrent: () => draft,
  setDraft: (next: PromptDraftState) => {
    draft = next;
  },
  submit: () => {
    sent(draft.text);
    draft = emptyPromptDraftState();
  },
};

const promptBox: PromptBoxHandle = {
  focusEnd: () => {},
  voice: {
    textBeforeCursor: () => null,
    playCompletionTransition: async () => {},
    deliverTranscript: (text, delivery) => {
      type([draft.text, text].filter(Boolean).join(" "));
      if (delivery === "send") target.submit();
    },
  },
};

let keySequence = 0;
let recordingKey = "";
const openComposer = () =>
  renderHook(() =>
    usePromptVoice({ current: promptBox }, target, recordingKey),
  );

async function dictateAndSend(
  composer: ReturnType<typeof openComposer>,
): Promise<void> {
  await act(() => composer.result.current.start());
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
  await act(async () => composer.result.current.send());
}

beforeEach(() => {
  recordingKey = `thread/voice-${++keySequence}`;
  draft = emptyPromptDraftState();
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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("sends the dictated message after its composer closed", async () => {
  const transcription = createDeferredPromise<{ text: string }>();
  vi.mocked(transcribeVoiceInput).mockReturnValueOnce(transcription.promise);
  type("First");
  const composer = openComposer();
  await dictateAndSend(composer);
  composer.unmount();

  await act(async () => transcription.resolve({ text: "dictated words" }));

  expect(sent).toHaveBeenCalledExactlyOnceWith("First dictated words");
  expect(appToast.error).not.toHaveBeenCalled();
});

it("adds the dictated words but sends nothing when the draft changed after Send", async () => {
  const transcription = createDeferredPromise<{ text: string }>();
  vi.mocked(transcribeVoiceInput).mockReturnValueOnce(transcription.promise);
  const composer = openComposer();
  await dictateAndSend(composer);
  composer.unmount();
  openComposer();
  type("Newer unfinished text");

  await act(async () => transcription.resolve({ text: "dictated words" }));

  expect(sent).not.toHaveBeenCalled();
  expect(draft.text).toBe("Newer unfinished text dictated words");
  expect(appToast.error).toHaveBeenCalledExactlyOnceWith(
    "Your dictated message wasn't sent",
    expect.anything(),
  );
});

it("sends nothing when the draft changed while a failed recording is retried", async () => {
  const retry = createDeferredPromise<{ text: string }>();
  vi.mocked(transcribeVoiceInput)
    .mockRejectedValueOnce(new Error("ASR down"))
    .mockReturnValueOnce(retry.promise);
  const composer = openComposer();
  await dictateAndSend(composer);
  const [failed] = composer.result.current.failedRecordings;
  if (!failed) throw new Error("Missing failed recording");
  act(() => composer.result.current.retry(failed));
  type("Newer unfinished text");

  await act(async () => retry.resolve({ text: "dictated words" }));

  expect(sent).not.toHaveBeenCalled();
  expect(draft.text).toBe("Newer unfinished text dictated words");
});

it("sends a retried recording with the text that was there when Retry was pressed", async () => {
  vi.mocked(transcribeVoiceInput)
    .mockRejectedValueOnce(new Error("ASR down"))
    .mockResolvedValueOnce({ text: "dictated words" });
  const composer = openComposer();
  await dictateAndSend(composer);
  type("Typed before the retry");
  const [failed] = composer.result.current.failedRecordings;
  if (!failed) throw new Error("Missing failed recording");

  await act(async () => composer.result.current.retry(failed));

  expect(sent).toHaveBeenCalledExactlyOnceWith(
    "Typed before the retry dictated words",
  );
});
