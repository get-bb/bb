import { decodeBase64Bytes } from "@/lib/base64-bytes";
import type { NativeShell } from "@/lib/native-shell/native-shell";
import type { VoiceLevels } from "@bb/shared-ui/lib/voice-levels";

export interface VoiceCapture {
  levels: VoiceLevels | null;
  stop(): Promise<File | null>;
  discard(): Promise<void>;
}

function createRecordingFile(audioBlob: Blob, mimeType: string): File {
  const extension = mimeType.includes("ogg")
    ? "ogg"
    : mimeType.includes("mp4")
      ? "mp4"
      : "webm";
  return new File([audioBlob], `recording.${extension}`, {
    type: mimeType,
  });
}

export function startMediaRecorderCapture({
  recorder,
  levels,
  fallbackMimeType,
  timesliceMs,
  onError,
}: {
  recorder: MediaRecorder;
  levels: VoiceLevels | null;
  fallbackMimeType: string;
  timesliceMs: number;
  onError: () => void;
}): VoiceCapture {
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onerror = onError;
  const stopped = new Promise<File | null>((resolve) => {
    recorder.onstop = () => {
      const mimeType = recorder.mimeType || fallbackMimeType;
      resolve(
        chunks.length
          ? createRecordingFile(new Blob(chunks, { type: mimeType }), mimeType)
          : null,
      );
    };
  });
  recorder.start(timesliceMs);
  return {
    levels,
    async stop() {
      recorder.stop();
      return stopped;
    },
    async discard() {
      recorder.stop();
      await stopped;
    },
  };
}

export async function startNativeVoiceCapture(
  shell: NativeShell,
): Promise<VoiceCapture> {
  let level: number | null = null;
  const unsubscribe = shell.subscribe((event) => {
    if (event.type === "voice-level") level = event.level;
  });
  try {
    await shell.request("voice-recording", { action: "start" });
  } catch (error) {
    unsubscribe();
    throw error;
  }
  const finish = async (action: "stop" | "discard") => {
    try {
      return await shell.request("voice-recording", { action });
    } finally {
      unsubscribe();
    }
  };
  return {
    levels: { read: () => level },
    async stop() {
      const data = await finish("stop");
      if (typeof data !== "string") throw new Error("Invalid voice recording");
      return data
        ? new File([decodeBase64Bytes(data)], "recording.m4a", {
            type: "audio/mp4",
          })
        : null;
    },
    async discard() {
      await finish("discard");
    },
  };
}
