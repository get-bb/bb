import {
  createAnalyserVoiceLevels,
  VOICE_LEVEL_FFT_SIZE,
} from "@bb/shared-ui/lib/voice-levels";

export function createMicrophoneRecordingStream(input: MediaStream) {
  const context = new AudioContext();
  try {
    const destination = context.createMediaStreamDestination();
    const analyser = context.createAnalyser();
    analyser.fftSize = VOICE_LEVEL_FFT_SIZE;
    let source = context.createMediaStreamSource(input);
    source.connect(destination);
    source.connect(analyser);
    return {
      stream: destination.stream,
      levels: createAnalyserVoiceLevels(context, analyser),
      resume: () => context.resume(),
      replace(next: MediaStream) {
        const nextSource = context.createMediaStreamSource(next);
        nextSource.connect(destination);
        nextSource.connect(analyser);
        source.disconnect();
        source = nextSource;
      },
      close() {
        source.disconnect();
        analyser.disconnect();
        destination.stream.getTracks().forEach((track) => track.stop());
        void context.close().catch(() => {});
      },
    };
  } catch (error) {
    void context.close().catch(() => {});
    throw error;
  }
}
