import { useEffect, useMemo } from "react";

export interface VoiceLevels {
  read(): number | null;
}

export const VOICE_LEVEL_FFT_SIZE = 2048;

export function createAnalyserVoiceLevels(
  context: BaseAudioContext,
  analyser: AnalyserNode,
): VoiceLevels {
  const samples = new Float32Array(analyser.fftSize);
  return {
    read() {
      if (context.state !== "running") return null;
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      return Math.sqrt(energy / samples.length);
    },
  };
}

function openStreamVoiceLevels(
  stream: MediaStream,
): { levels: VoiceLevels; close(): void } | null {
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch {
    return null;
  }
  try {
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = VOICE_LEVEL_FFT_SIZE;
    source.connect(analyser);
    void context.resume().catch(() => {});
    return {
      levels: createAnalyserVoiceLevels(context, analyser),
      close() {
        source.disconnect();
        analyser.disconnect();
        void context.close().catch(() => {});
      },
    };
  } catch {
    void context.close().catch(() => {});
    return null;
  }
}

function createStreamVoiceLevelsSource(stream: MediaStream) {
  let current: VoiceLevels | null = null;
  return {
    levels: { read: () => current?.read() ?? null },
    open() {
      if (typeof AudioContext === "undefined") return undefined;
      const opened = openStreamVoiceLevels(stream);
      if (!opened) return undefined;
      current = opened.levels;
      return () => {
        current = null;
        opened.close();
      };
    },
  };
}

export function useStreamVoiceLevels(
  stream: MediaStream | null,
): VoiceLevels | null {
  const source = useMemo(
    () => (stream ? createStreamVoiceLevelsSource(stream) : null),
    [stream],
  );
  useEffect(() => source?.open(), [source]);
  return source?.levels ?? null;
}
