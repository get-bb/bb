import { RecordingPresets } from "expo-audio";
import { beforeEach, expect, it, vi } from "vitest";
import { ShellVoiceRecorder } from "./voice-recorder";

const audio = vi.hoisted(() => ({
  permission: vi.fn(),
  mode: vi.fn(),
  active: vi.fn(),
  prepare: vi.fn(),
  stop: vi.fn(),
  release: vi.fn(),
  read: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("expo-audio", () => ({
  RecordingPresets: {
    HIGH_QUALITY: { extension: ".m4a", ios: { outputFormat: "aac " } },
  },
  requestRecordingPermissionsAsync: audio.permission,
  setAudioModeAsync: audio.mode,
  setIsAudioActiveAsync: audio.active,

  AudioModule: {
    AudioRecorder: class {
      uri = "file:///voice-test.m4a";
      prepareToRecordAsync = audio.prepare;
      isRecording = false;
      record() {
        this.isRecording = true;
      }
      stop = audio.stop;
      release = audio.release;
    },
  },
}));
vi.mock("expo-file-system", () => ({
  File: class {
    exists = true;
    base64 = audio.read;
    delete = audio.remove;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  audio.permission.mockResolvedValue({ granted: true });
});

it("pauses other audio and releases it before reading the recording for transcription", async () => {
  audio.read.mockResolvedValue("c3BlZWNo");
  const recorder = new ShellVoiceRecorder();
  await recorder.start();
  expect(audio.mode).toHaveBeenCalledWith(
    expect.objectContaining({ interruptionMode: "doNotMix" }),
  );
  expect(audio.prepare).toHaveBeenCalledWith({
    ...RecordingPresets.HIGH_QUALITY,
    numberOfChannels: 1,
    bitRate: 64000,
  });
  await expect(recorder.finish("stop")).resolves.toBe("c3BlZWNo");
  expect(audio.active.mock.calls).toEqual([[true], [false]]);
  expect(audio.stop.mock.invocationCallOrder[0]).toBeLessThan(
    audio.active.mock.invocationCallOrder[1]!,
  );
  expect(audio.active.mock.invocationCallOrder[1]).toBeLessThan(
    audio.read.mock.invocationCallOrder[0]!,
  );
  expect(audio.remove).toHaveBeenCalledOnce();
});

it("releases the interruption on failed microphone preparation", async () => {
  audio.prepare.mockRejectedValueOnce(new Error("input unavailable"));
  await expect(new ShellVoiceRecorder().start()).rejects.toThrow(
    "input unavailable",
  );
  expect(audio.active.mock.calls).toEqual([[true], [false]]);
  expect(audio.release).toHaveBeenCalledOnce();
});

it("discards a recording when navigation races the permission dialog", async () => {
  const recorder = new ShellVoiceRecorder();
  await Promise.all([recorder.start(), recorder.finish("discard")]);
  expect(audio.active.mock.calls).toEqual([[true], [false]]);
  expect(audio.remove).toHaveBeenCalledOnce();
  expect(audio.read).not.toHaveBeenCalled();
});
