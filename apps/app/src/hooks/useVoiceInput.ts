import { createMicrophoneRecordingStream } from "@/lib/microphone-recording-stream";
import {
  arePromptDraftStatesEqual,
  type PromptDraftState,
} from "@bb/client-core";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { getNativeShell } from "@/lib/native-shell/native-shell";
import {
  startMediaRecorderCapture,
  startNativeVoiceCapture,
  type VoiceCapture,
} from "@/lib/voice-capture";
import type { VoiceLevels } from "@/lib/voice-levels";
import { useMicrophoneSignal } from "./useMicrophoneSignal";
import { useAudioInputDevices } from "./useAudioInputDevices";
import { appToast } from "@/components/ui/app-toast";
import { saveFile } from "@/lib/save-file";
import {
  deleteVoiceRecording,
  deleteVoiceRecordingsForKey,
  failVoiceRecording,
  isVoiceFieldSettled,
  saveVoiceRecording,
  startVoiceRecordingRetry,
  finishVoiceRecordingRetry,
  useFailedVoiceRecordings,
  type FailedVoiceRecording,
  type VoiceDelivery,
  type VoiceRecording,
} from "@/lib/voice-recording-store";
import {
  requestAudioInputStream,
  useAudioInputDevicePreferenceValue,
} from "@/lib/audio-input-device-preference";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";
import {
  readVoiceSupportEnvironment,
  resolveVoiceSupport,
  voiceUnsupportedMessage,
} from "./voice-input-support";

type VoiceInputState = "idle" | "recording" | "transcribing" | "error";

interface UseVoiceInputOptions {
  recordingKey: string | null;
  recordingPlace?: string;
  onTranscript: (
    transcript: string,
    delivery: VoiceDelivery,
  ) => void | Promise<void>;
  onTranscribe: (args: {
    file: File;
    promptContext?: string;
    signal?: AbortSignal;
  }) => Promise<string>;
  getPromptContext?: () => string | undefined;
  getDraft?: () => PromptDraftState;
  playCompletionTransition?: () => Promise<void> | undefined;
}

type TranscriptionResult =
  | { kind: "transcript"; text: string }
  | { kind: "empty" }
  | { kind: "cancelled" }
  | { kind: "failed"; message: string };

const MIN_RECORDING_DURATION_MS = 1_000;
const CHUNK_TIMESLICE_MS = 250;
let nextEphemeralRecordingKey = 0;

const HTML_DOCUMENT_PATTERN = /<!doctype html|<html[\s>]/i;

function normalizeTranscript(rawText: string): string {
  return rawText.replace(/\s+/g, " ").trim();
}

function sanitizeErrorMessage(raw: string): string | null {
  let normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) {
    return null;
  }

  const htmlDocumentMatch = normalized.search(HTML_DOCUMENT_PATTERN);
  if (htmlDocumentMatch >= 0) {
    normalized = normalized.slice(0, htmlDocumentMatch).trim();
  }
  if (normalized.length === 0) {
    return null;
  }

  normalized = normalized.replace(/^HTTP\s+\d{3}:\s*/i, "").trim();
  if (normalized.length === 0) {
    return null;
  }

  return normalized;
}

function resolveRecordingErrorMessage(
  error: unknown,
  hasPreferredAudioInput = false,
): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone permission denied";
      case "NotFoundError":
      case "DevicesNotFoundError":
        return hasPreferredAudioInput
          ? "Selected microphone was not found"
          : "No microphone was found";
      case "NotReadableError":
      case "TrackStartError":
        return "Microphone is unavailable or already in use";
      case "AbortError":
        return "Voice capture was aborted";
      default:
        return "Failed to start voice recording";
    }
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    const message = sanitizeErrorMessage(error.message);
    if (message) {
      return message;
    }
  }
  return "Voice input failed";
}

function resolvePreferredAudioMimeType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = ["audio/webm", "audio/mp4", "audio/ogg"];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return null;
}

function createEphemeralRecordingKey(): string {
  nextEphemeralRecordingKey += 1;
  return `ephemeral/${nextEphemeralRecordingKey}`;
}

async function switchRecordingMicrophone({
  deviceId,
  recordingStreamRef,
  deviceRequestRef,
  streamRef,
  setStream,
  setCaptureError,
  refreshDevices,
}: {
  deviceId: string | null;
  recordingStreamRef: RefObject<ReturnType<
    typeof createMicrophoneRecordingStream
  > | null>;
  deviceRequestRef: RefObject<number>;
  streamRef: RefObject<MediaStream | null>;
  setStream: (stream: MediaStream) => void;
  setCaptureError: (error: string | null) => void;
  refreshDevices: () => Promise<void>;
}): Promise<void> {
  const recordingStream = recordingStreamRef.current;
  if (!recordingStream) return;
  const request = ++deviceRequestRef.current;
  try {
    const next = await requestAudioInputStream(
      navigator.mediaDevices,
      deviceId,
    );
    if (
      deviceRequestRef.current !== request ||
      recordingStreamRef.current !== recordingStream
    ) {
      next.getTracks().forEach((track) => track.stop());
      return;
    }
    try {
      recordingStream.replace(next);
    } catch (error) {
      next.getTracks().forEach((track) => track.stop());
      throw error;
    }
    const previous = streamRef.current;
    streamRef.current = next;
    setStream(next);
    previous?.getTracks().forEach((track) => track.stop());
    setCaptureError(null);
    void refreshDevices();
  } catch (error) {
    if (
      deviceRequestRef.current === request &&
      recordingStreamRef.current === recordingStream
    ) {
      setCaptureError(resolveRecordingErrorMessage(error));
    }
  }
}

async function runVoiceTranscription(
  options: Pick<UseVoiceInputOptions, "onTranscribe">,
  recording: VoiceRecording,
  signal: AbortSignal,
  beforeDelivery: (() => Promise<void> | undefined) | undefined,
): Promise<TranscriptionResult> {
  try {
    const transcript = await options.onTranscribe({
      file: recording.file,
      promptContext: recording.promptContext,
      signal,
    });
    const text = normalizeTranscript(transcript);
    if (!signal.aborted && text.length === 0) return { kind: "empty" };
    await beforeDelivery?.();
    return signal.aborted
      ? { kind: "cancelled" }
      : { kind: "transcript", text };
  } catch (error) {
    return signal.aborted ||
      (error instanceof DOMException && error.name === "AbortError")
      ? { kind: "cancelled" }
      : { kind: "failed", message: resolveRecordingErrorMessage(error) };
  }
}

export function useVoiceInput(options: UseVoiceInputOptions) {
  const preferredAudioInputDeviceId = useAudioInputDevicePreferenceValue();
  const {
    devices,
    hasDeviceAccess,
    refresh: refreshDevices,
  } = useAudioInputDevices();
  const [captureError, setCaptureError] = useState<string | null>(null);
  const recordingStreamRef = useRef<ReturnType<
    typeof createMicrophoneRecordingStream
  > | null>(null);
  const deviceRequestRef = useRef(0);
  const startingRef = useRef(false);
  const recordingPreferenceRef = useRef(preferredAudioInputDeviceId);
  const activeRecordingRef = useRef<{ end(save: boolean): void } | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startedAtMsRef = useRef<number | null>(null);
  const promptContextRef = useRef<string | undefined>(undefined);
  const shouldTranscribeRef = useRef(true);
  const deliveryRef = useRef<VoiceDelivery>("insert");
  const acceptedDraftRef = useRef<PromptDraftState | undefined>(undefined);
  const mountedRef = useRef(true);
  const acceptedRecordingPendingRef = useRef(false);
  const acceptOnUnmountRef = useRef(false);
  const transcriptionAbortRef = useRef<AbortController | null>(null);
  const wakeLockSentinelRef = useRef<WakeLockSentinel | null>(null);
  const wakeLockRequestRef = useRef<Promise<void> | null>(null);
  const shouldHoldWakeLockRef = useRef(false);

  const [state, setState] = useState<VoiceInputState>("idle");
  const [delivery, setDelivery] = useState<VoiceDelivery>("insert");
  const [ephemeralRecordingKey] = useState(createEphemeralRecordingKey);
  const recordingKey = options.recordingKey ?? ephemeralRecordingKey;
  const persistRecordings = options.recordingKey !== null;
  const failedRecordings = useFailedVoiceRecordings(recordingKey);
  const [{ isSupported, reason: unsupportedReason }] = useState(() =>
    resolveVoiceSupport(readVoiceSupportEnvironment()),
  );
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [levels, setLevels] = useState<VoiceLevels | null>(null);

  const { silent } = useMicrophoneSignal(levels);

  const [captureErrorDeviceId, setCaptureErrorDeviceId] = useState(
    preferredAudioInputDeviceId,
  );
  if (captureErrorDeviceId !== preferredAudioInputDeviceId) {
    setCaptureErrorDeviceId(preferredAudioInputDeviceId);
    setCaptureError(null);
  }

  useEffect(() => {
    if (!stream) return;
    const tracks = stream.getAudioTracks();
    const update = () => {
      setCaptureError(
        tracks.some((track) => track.readyState === "ended")
          ? "Microphone disconnected during recording. Choose another microphone."
          : tracks.some((track) => track.muted)
            ? "Microphone is not providing audio. Check your microphone or choose another."
            : null,
      );
    };
    update();
    for (const track of tracks) {
      track.addEventListener("mute", update);
      track.addEventListener("unmute", update);
      track.addEventListener("ended", update);
    }
    return () => {
      for (const track of tracks) {
        track.removeEventListener("mute", update);
        track.removeEventListener("unmute", update);
        track.removeEventListener("ended", update);
      }
    };
  }, [stream]);

  const showError = useCallback((message: string) => {
    setState("error");
    appToast.error("Voice input failed", { description: message });
  }, []);

  const stopMediaStream = useCallback(() => {
    deviceRequestRef.current += 1;
    recordingStreamRef.current?.close();
    recordingStreamRef.current = null;
    setLevels(null);
    const stream = streamRef.current;
    if (!stream) return;
    stream.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setStream(null);
  }, []);

  const switchMicrophone = useCallback(
    (deviceId: string | null) =>
      switchRecordingMicrophone({
        deviceId,
        recordingStreamRef,
        deviceRequestRef,
        streamRef,
        setStream,
        setCaptureError,
        refreshDevices,
      }),
    [refreshDevices],
  );

  useEffect(() => {
    if (state !== "recording" || !stream) return;
    const recover = () => {
      if (!recordingStreamRef.current) return;
      setCaptureError(
        "Microphone disconnected. Switching to an available microphone…",
      );
      void switchMicrophone(null);
    };
    const tracks = stream.getAudioTracks();
    for (const track of tracks) track.addEventListener("ended", recover);
    return () => {
      for (const track of tracks) track.removeEventListener("ended", recover);
    };
  }, [state, stream, switchMicrophone]);

  useEffect(() => {
    if (
      state === "recording" &&
      recordingPreferenceRef.current !== preferredAudioInputDeviceId
    ) {
      recordingPreferenceRef.current = preferredAudioInputDeviceId;
      void switchMicrophone(preferredAudioInputDeviceId);
    }
  }, [state, preferredAudioInputDeviceId, switchMicrophone]);

  const requestRecordingWakeLock = useCallback(() => {
    if (
      typeof window === "undefined" ||
      typeof navigator === "undefined" ||
      typeof document === "undefined" ||
      !("wakeLock" in navigator) ||
      window.isSecureContext === false ||
      document.visibilityState !== "visible"
    ) {
      return;
    }

    const wakeLock = navigator.wakeLock;
    if (!wakeLock) {
      return;
    }

    const currentSentinel = wakeLockSentinelRef.current;
    if (currentSentinel && !currentSentinel.released) {
      return;
    }
    if (wakeLockRequestRef.current) {
      return;
    }

    wakeLockRequestRef.current = wakeLock
      .request("screen")
      .then((sentinel) => {
        if (!shouldHoldWakeLockRef.current) {
          if (!sentinel.released) {
            void sentinel.release().catch(() => {});
          }
          return;
        }

        wakeLockSentinelRef.current = sentinel;
        sentinel.addEventListener("release", () => {
          if (wakeLockSentinelRef.current === sentinel) {
            wakeLockSentinelRef.current = null;
          }
        });
      })
      .catch(() => {})
      .finally(() => {
        wakeLockRequestRef.current = null;
      });
  }, []);

  const releaseRecordingWakeLock = useCallback(() => {
    shouldHoldWakeLockRef.current = false;

    const sentinel = wakeLockSentinelRef.current;
    wakeLockSentinelRef.current = null;
    if (!sentinel || sentinel.released) {
      return;
    }

    void sentinel.release().catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      const active = activeRecordingRef.current;
      if (active) {
        if (acceptOnUnmountRef.current) {
          deliveryRef.current = "insert";
          shouldTranscribeRef.current = true;
          acceptedRecordingPendingRef.current = true;
        } else {
          shouldTranscribeRef.current = false;
        }
        active.end(acceptOnUnmountRef.current);
      }
      const acceptedRecordingPending = acceptedRecordingPendingRef.current;
      if (!acceptedRecordingPending) {
        startedAtMsRef.current = null;
        promptContextRef.current = undefined;
      }
      releaseRecordingWakeLock();
      if (!acceptedRecordingPending) stopMediaStream();
    };
  }, [releaseRecordingWakeLock, stopMediaStream]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (persistRecordings) return;
    return () => deleteVoiceRecordingsForKey(recordingKey);
  }, [persistRecordings, recordingKey]);

  useEffect(() => {
    return subscribeToDocumentVisibility(() => {
      if (isDocumentVisible() && shouldHoldWakeLockRef.current) {
        requestRecordingWakeLock();
      }
    });
  }, [requestRecordingWakeLock]);

  const runTranscription = useCallback(
    (
      recording: VoiceRecording,
      signal: AbortSignal,
      beforeDelivery: (() => Promise<void> | undefined) | undefined,
    ): Promise<TranscriptionResult> =>
      runVoiceTranscription(options, recording, signal, beforeDelivery),
    [options],
  );

  const keepSendForAcceptedDraft = useCallback(
    (
      recording: VoiceRecording,
      result: TranscriptionResult,
      acceptedDraft: PromptDraftState | undefined,
    ): VoiceRecording => {
      const currentDraft = options.getDraft?.();
      if (
        result.kind !== "transcript" ||
        recording.delivery !== "send" ||
        acceptedDraft === undefined ||
        currentDraft === undefined ||
        arePromptDraftStatesEqual(acceptedDraft, currentDraft)
      ) {
        return recording;
      }
      appToast.error("Your dictated message wasn't sent", {
        description:
          "The draft changed while your voice was transcribed. The words were added to it.",
      });
      return { ...recording, delivery: "insert" };
    },
    [options],
  );

  const settleTranscription = useCallback(
    async (
      recording: VoiceRecording,
      result: TranscriptionResult,
      onCancel: "discard" | "keep",
    ) => {
      if (result.kind === "cancelled") {
        if (onCancel === "discard") {
          void deleteVoiceRecording(recording.id);
        }
        return;
      }
      if (result.kind === "empty") {
        void deleteVoiceRecording(recording.id);
        return;
      }
      if (result.kind === "failed") {
        if (mountedRef.current) {
          failVoiceRecording(recording.id, result.message);
        } else if (persistRecordings && !isVoiceFieldSettled(recording.key)) {
          failVoiceRecording(recording.id, result.message);
          appToast.error("Couldn't transcribe your recording", {
            description: `It's saved in its ${options.recordingPlace ?? "composer"} so you can retry.`,
          });
        } else {
          void deleteVoiceRecording(recording.id);
        }
        return;
      }
      try {
        const delivered = options.onTranscript(result.text, recording.delivery);
        void deleteVoiceRecording(recording.id);
        await delivered;
      } catch (error) {
        failVoiceRecording(recording.id, resolveRecordingErrorMessage(error));
        appToast.error("Voice input failed", {
          description: resolveRecordingErrorMessage(error),
        });
      }
    },
    [options, persistRecordings],
  );

  const transcribeRecording = useCallback(
    async (
      recording: VoiceRecording,
      acceptedDraft: PromptDraftState | undefined,
    ) => {
      setState("transcribing");
      setDelivery(recording.delivery);
      const abortController = new AbortController();
      transcriptionAbortRef.current = abortController;
      const result = await runTranscription(
        recording,
        abortController.signal,
        options.playCompletionTransition,
      );
      if (transcriptionAbortRef.current === abortController) {
        transcriptionAbortRef.current = null;
      }
      await settleTranscription(
        keepSendForAcceptedDraft(recording, result, acceptedDraft),
        result,
        "discard",
      );
      setState("idle");
    },
    [keepSendForAcceptedDraft, options, runTranscription, settleTranscription],
  );

  const start = useCallback(async () => {
    if (!isSupported) {
      showError(voiceUnsupportedMessage(unsupportedReason));
      return;
    }
    if (
      startingRef.current ||
      state === "recording" ||
      state === "transcribing"
    ) {
      return;
    }

    startingRef.current = true;
    const request = ++deviceRequestRef.current;
    const finishRecording = async (audioFile: File | null) => {
      acceptedRecordingPendingRef.current = false;
      releaseRecordingWakeLock();
      stopMediaStream();

      if (!shouldTranscribeRef.current) {
        shouldTranscribeRef.current = true;
        promptContextRef.current = undefined;
        setState("idle");
        return;
      }

      const startedAtMs = startedAtMsRef.current ?? Date.now();
      startedAtMsRef.current = null;
      const durationMs = Date.now() - startedAtMs;

      if (durationMs < MIN_RECORDING_DURATION_MS) {
        showError("Recording too short (minimum 1 second)");
        promptContextRef.current = undefined;
        return;
      }

      if (!audioFile) {
        showError("No audio was captured");
        promptContextRef.current = undefined;
        return;
      }

      const promptContext = promptContextRef.current;
      promptContextRef.current = undefined;

      const recording = saveVoiceRecording(
        {
          key: recordingKey,
          file: audioFile,
          promptContext,
          delivery: deliveryRef.current,
        },
        { persist: persistRecordings },
      );
      await transcribeRecording(recording, acceptedDraftRef.current);
    };

    const startBrowserCapture = async (): Promise<VoiceCapture | null> => {
      const stream = await requestAudioInputStream(
        navigator.mediaDevices,
        preferredAudioInputDeviceId,
      ).catch((error: unknown) => {
        setCaptureError(
          resolveRecordingErrorMessage(
            error,
            preferredAudioInputDeviceId !== null,
          ),
        );
        throw error;
      });
      if (request !== deviceRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return null;
      }
      void refreshDevices();
      streamRef.current = stream;
      setStream(stream);

      const recordingStream =
        typeof AudioContext === "undefined"
          ? null
          : createMicrophoneRecordingStream(stream);
      recordingStreamRef.current = recordingStream;
      if (recordingStream) await recordingStream.resume();
      if (request !== deviceRequestRef.current) return null;
      const recorderInput = recordingStream?.stream ?? stream;
      const preferredMimeType = resolvePreferredAudioMimeType();
      return startMediaRecorderCapture({
        recorder: preferredMimeType
          ? new MediaRecorder(recorderInput, { mimeType: preferredMimeType })
          : new MediaRecorder(recorderInput),
        levels: recordingStream?.levels ?? null,
        fallbackMimeType: preferredMimeType ?? "audio/webm",
        timesliceMs: CHUNK_TIMESLICE_MS,
        onError: () => showError("Voice recording failed"),
      });
    };

    const beginRecording = async () => {
      const shell =
        preferredAudioInputDeviceId === null ? getNativeShell() : null;
      const capture = shell?.has("voice-recording")
        ? await startNativeVoiceCapture(shell)
        : await startBrowserCapture();
      if (!capture) return;
      if (request !== deviceRequestRef.current) {
        await capture.discard();
        return;
      }
      setCaptureError(null);
      recordingPreferenceRef.current = preferredAudioInputDeviceId;
      startedAtMsRef.current = Date.now();
      promptContextRef.current = options.getPromptContext?.();
      shouldTranscribeRef.current = true;
      acceptedRecordingPendingRef.current = false;
      acceptOnUnmountRef.current = persistRecordings;
      shouldHoldWakeLockRef.current = true;
      requestRecordingWakeLock();
      setLevels(capture.levels);
      activeRecordingRef.current = {
        end(save) {
          activeRecordingRef.current = null;
          const audioFile = save
            ? capture.stop()
            : capture.discard().then(() => null);
          void audioFile.then(finishRecording, handleRecordingError);
        },
      };
      setState("recording");
    };
    const handleRecordingError = (error: unknown) => {
      stopMediaStream();
      activeRecordingRef.current = null;
      startedAtMsRef.current = null;
      promptContextRef.current = undefined;
      shouldTranscribeRef.current = true;
      acceptedRecordingPendingRef.current = false;
      transcriptionAbortRef.current = null;
      releaseRecordingWakeLock();
      showError(
        resolveRecordingErrorMessage(
          error,
          preferredAudioInputDeviceId !== null,
        ),
      );
    };
    await beginRecording()
      .then(undefined, handleRecordingError)
      .finally(() => {
        startingRef.current = false;
      });
  }, [
    isSupported,
    options,
    unsupportedReason,
    persistRecordings,
    preferredAudioInputDeviceId,
    recordingKey,
    releaseRecordingWakeLock,
    refreshDevices,
    requestRecordingWakeLock,
    showError,
    state,
    stopMediaStream,
    transcribeRecording,
  ]);

  const stop = useCallback(
    (nextDelivery: VoiceDelivery) => {
      if (state !== "recording") {
        return;
      }

      const active = activeRecordingRef.current;
      if (!active) {
        return;
      }
      deliveryRef.current = nextDelivery;
      acceptedDraftRef.current = options.getDraft?.();
      setDelivery(nextDelivery);
      shouldTranscribeRef.current = true;
      acceptedRecordingPendingRef.current = true;
      active.end(true);
    },
    [options, state],
  );

  const retry = useCallback(
    (recording: FailedVoiceRecording) => {
      const signal = startVoiceRecordingRetry(recording.id);
      if (!signal) return;
      const acceptedDraft = options.getDraft?.();
      void runTranscription(recording, signal, undefined).then((result) => {
        if (!finishVoiceRecordingRetry(recording.id, signal)) return;
        return settleTranscription(
          keepSendForAcceptedDraft(recording, result, acceptedDraft),
          result,
          "keep",
        );
      });
    },
    [keepSendForAcceptedDraft, options, runTranscription, settleTranscription],
  );

  const discard = useCallback((recording: FailedVoiceRecording) => {
    void deleteVoiceRecording(recording.id);
  }, []);

  const download = useCallback((recording: FailedVoiceRecording) => {
    void saveFile({ blob: recording.file, fileName: recording.file.name });
  }, []);

  const cancel = useCallback(() => {
    if (state === "recording") {
      const active = activeRecordingRef.current;
      shouldTranscribeRef.current = false;
      acceptedRecordingPendingRef.current = false;
      if (active) {
        active.end(false);
      } else {
        transcriptionAbortRef.current?.abort();
      }
      return;
    }

    if (state === "transcribing") {
      const abortController = transcriptionAbortRef.current;
      if (abortController) {
        abortController.abort();
        transcriptionAbortRef.current = null;
      }
      setState("idle");
    }
  }, [state]);

  return {
    state,
    microphoneWarning:
      captureError ??
      (state === "recording" && silent
        ? "No audio detected. Check your microphone or choose another."
        : null) ??
      (hasDeviceAccess && devices.length === 0
        ? "No microphones are available. Connect a microphone or check microphone access."
        : null),
    isSupported,
    unsupportedReason,
    stream,
    levels,
    isRecording: state === "recording",
    isProcessing: state === "transcribing",
    isListening: state === "recording" || state === "transcribing",
    delivery,
    failedRecordings,
    start,
    stop,
    retry,
    discard,
    download,
    cancel,
  };
}
