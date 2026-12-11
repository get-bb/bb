export const ACTIVITY_CHANNEL = "activity";

export type CallOutcomeName =
  | "ok"
  | "error"
  | "failed"
  | "timed_out"
  | "stopped"
  | "task";

const OUTCOME_WORDS: Record<CallOutcomeName, string | null> = {
  ok: null,
  error: "Error",
  failed: "Failed",
  timed_out: "Timed out",
  stopped: "Stopped",
  task: "Task started",
};

export function outcomeWord(outcome: CallOutcomeName): string | null {
  return OUTCOME_WORDS[outcome];
}

export function durationLabel(ms: number): string {
  if (ms < 50) return "<0.1 s";
  if (ms < 59_950) return `${(Math.max(ms, 0) / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 3600) {
    const rest = seconds % 60;
    return rest === 0
      ? `${Math.floor(seconds / 60)} min`
      : `${Math.floor(seconds / 60)} min ${rest} s`;
  }
  const minutes = Math.round(seconds / 60);
  const rest = minutes % 60;
  return rest === 0
    ? `${Math.floor(minutes / 60)} h`
    : `${Math.floor(minutes / 60)} h ${rest} min`;
}

export function agoLabel(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export function isActivityFor(payload: unknown, connectionId: string): boolean {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "connectionId" in payload &&
    payload.connectionId === connectionId
  );
}
