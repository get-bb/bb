import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { VoiceLevels } from "../lib/voice-levels.js";

const SIGNAL_THRESHOLD = 0.00002;
const SILENCE_WARNING_MS = 5000;

function monitorSilence(
  levels: VoiceLevels,
  setSilent: Dispatch<SetStateAction<boolean>>,
): () => void {
  let lastSignalAt = performance.now();
  const timer = window.setInterval(() => {
    const level = levels.read();
    const now = performance.now();
    if (level === null || level > SIGNAL_THRESHOLD) lastSignalAt = now;
    setSilent(now - lastSignalAt >= SILENCE_WARNING_MS);
  }, 100);
  return () => window.clearInterval(timer);
}

export function useMicrophoneSignal(levels: VoiceLevels | null) {
  const [silent, setSilent] = useState(false);
  const [signalSource, setSignalSource] = useState(levels);
  if (signalSource !== levels) {
    setSignalSource(levels);
    setSilent(false);
  }

  useEffect(() => {
    if (!levels) return;
    return monitorSilence(levels, setSilent);
  }, [levels]);

  return { silent };
}
