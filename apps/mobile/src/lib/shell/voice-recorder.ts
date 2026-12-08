import {
  AudioModule,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  setIsAudioActiveAsync,
  type AudioRecorder,
} from "expo-audio";
import { File } from "expo-file-system";

const dictationOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  numberOfChannels: 1,
  bitRate: 64000,
  isMeteringEnabled: true,
};

const LEVEL_INTERVAL_MS = 33;

function decibelsToAmplitude(decibels: number): number {
  return Math.min(1, Math.max(0, 10 ** (decibels / 20)));
}

export class ShellVoiceRecorder {
  private recorder: AudioRecorder | null = null;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private pending = Promise.resolve();

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const next = this.pending.then(action);
    this.pending = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private stopLevels() {
    if (this.levelTimer !== null) clearInterval(this.levelTimer);
    this.levelTimer = null;
  }

  start(onLevel: (level: number) => void) {
    return this.serialize(async () => {
      if (this.recorder) throw new Error("Voice recording already started");
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) throw new Error("Microphone permission denied");
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        interruptionMode: "doNotMix",
      });
      try {
        await setIsAudioActiveAsync(true);
        const recorder = new AudioModule.AudioRecorder({
          ...dictationOptions,
          ...dictationOptions.ios,
        });
        this.recorder = recorder;
        await recorder.prepareToRecordAsync(dictationOptions);
        recorder.record();
        if (!recorder.isRecording)
          throw new Error("The microphone could not start recording");
        this.levelTimer = setInterval(() => {
          const { metering } = recorder.getStatus();
          if (metering !== undefined) onLevel(decibelsToAmplitude(metering));
        }, LEVEL_INTERVAL_MS);
      } catch (error) {
        const file = this.recorder?.uri ? new File(this.recorder.uri) : null;
        this.recorder?.release();
        this.recorder = null;
        await setIsAudioActiveAsync(false);
        if (file?.exists) file.delete();
        throw error;
      }
    });
  }

  finish(action: "stop" | "discard") {
    return this.serialize(async () => {
      const recorder = this.recorder;
      if (!recorder) {
        if (action === "discard") return null;
        throw new Error("No voice recording is running");
      }
      this.recorder = null;
      this.stopLevels();
      const file = recorder.uri ? new File(recorder.uri) : null;
      try {
        try {
          await recorder.stop();
        } finally {
          recorder.release();
          await setIsAudioActiveAsync(false);
        }
        if (action === "discard") return null;
        if (!file) throw new Error("Missing voice recording");
        return await file.base64();
      } finally {
        if (file?.exists) file.delete();
      }
    });
  }
}
