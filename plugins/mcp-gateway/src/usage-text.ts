import { durationLabel } from "./activity-text.js";

export type ExposureName = "auto" | "listed" | "on_demand";

export const EXPOSURE_CHOICES: readonly {
  value: ExposureName;
  label: string;
}[] = [
  { value: "auto", label: "Automatic" },
  { value: "listed", label: "Always listed" },
  { value: "on_demand", label: "On demand" },
];

export const EXPOSURE_NOTE =
  "Automatic lists a connection's tools when it has at most 40, and keeps them on demand above that. A change reaches threads that start after it. A running thread keeps what it started with, so its tool list never changes in the middle of a conversation. Tools on demand are not listed but still callable: agents find them with bb_mcp_search_tools.";

const SIGN_IN_WORDS: Record<string, string> = {
  refused: "refused",
  denied: "not completed",
  issuer_mismatch: "wrong issuer",
  exchange_failed: "exchange failed",
  refresh_failed: "renewal failed",
};

const ERROR_WORDS: readonly [string, string][] = [
  ["error", "tool errors"],
  ["failed", "failed"],
  ["timed_out", "timed out"],
  ["stopped", "stopped"],
  ["task", "tasks started"],
];

export type SuggestionView =
  | { kind: "on_demand"; used: number; tools: number; threads: number }
  | { kind: "listed"; called: number; threads: number };

export function suggestionText(suggestion: SuggestionView): {
  text: string;
  apply: string;
} {
  if (suggestion.kind === "on_demand") {
    return {
      text:
        "Agents used " +
        String(suggestion.used) +
        " of its " +
        String(suggestion.tools) +
        " tools in " +
        String(suggestion.threads) +
        " threads that had them listed. Keep its tools on demand in new threads? They stay callable through bb_mcp_search_tools.",
      apply: "Keep on demand",
    };
  }
  return {
    text:
      "Agents called it from " +
      String(suggestion.called) +
      " of " +
      String(suggestion.threads) +
      " threads where its tools were on demand. List its tools in new threads?",
    apply: "List in new threads",
  };
}

export function countLabel(count: number): string {
  if (count < 1_000) return String(count);
  if (count < 10_000)
    return (count / 1_000).toFixed(1).replace(/\.0$/u, "") + "k";
  if (count < 1_000_000) return String(Math.round(count / 1_000)) + "k";
  return (count / 1_000_000).toFixed(1).replace(/\.0$/u, "") + "M";
}

export function bytesLabel(bytes: number): string {
  if (bytes < 1_024) return String(bytes) + " B";
  if (bytes < 1_024 * 1_024) return String(Math.round(bytes / 1_024)) + " KB";
  return (bytes / (1_024 * 1_024)).toFixed(1).replace(/\.0$/u, "") + " MB";
}

export function shareLabel(part: number, whole: number): string {
  if (whole === 0 || part === 0) return "0%";
  const share = (part / whole) * 100;
  if (share < 1) return "<1%";
  return String(Math.round(share)) + "%";
}

export function errorsOf(outcomes: Record<string, number>): number {
  return (
    (outcomes.error ?? 0) + (outcomes.failed ?? 0) + (outcomes.timed_out ?? 0)
  );
}

export function usageLine(calls: number, errors: number): string | null {
  if (calls === 0) return null;
  const called = countLabel(calls) + (calls === 1 ? " call" : " calls");
  return errors === 0
    ? called + " · 30 days"
    : called + " · " + shareLabel(errors, calls) + " errors · 30 days";
}

export function outcomeBreakdown(outcomes: Record<string, number>): string {
  return ERROR_WORDS.flatMap(([key, words]) => {
    const count = outcomes[key] ?? 0;
    return count === 0 ? [] : [String(count) + " " + words];
  }).join(" · ");
}

function stepLabel(ms: number): string {
  return ms < 1_000 ? String(ms) + " ms" : durationLabel(ms);
}

export function latencyLabel(p50: number | null, p95: number | null): string {
  if (p50 === null || p95 === null) return "No calls";
  return "p50 " + stepLabel(p50) + " · p95 " + stepLabel(p95);
}

export function signInLabel(
  failures: readonly { kind: string; count: number }[],
): string | null {
  const total = failures.reduce((sum, failure) => sum + failure.count, 0);
  if (total === 0) return null;
  return (
    String(total) +
    " failed: " +
    failures
      .map(
        (failure) =>
          String(failure.count) +
          " " +
          (SIGN_IN_WORDS[failure.kind] ?? failure.kind),
      )
      .join(", ")
  );
}

export function listsLabel(lists: {
  tools: { count: number; bytes: number } | null;
  resources: { count: number; bytes: number } | null;
  prompts: { count: number; bytes: number } | null;
}): string | null {
  const parts: string[] = [];
  if (lists.tools !== null) {
    parts.push(
      String(lists.tools.count) +
        (lists.tools.count === 1 ? " tool" : " tools") +
        " (" +
        bytesLabel(lists.tools.bytes) +
        ")",
    );
  }
  if (lists.resources !== null && lists.resources.count > 0) {
    parts.push(
      String(lists.resources.count) +
        (lists.resources.count === 1 ? " resource" : " resources"),
    );
  }
  if (lists.prompts !== null && lists.prompts.count > 0) {
    parts.push(
      String(lists.prompts.count) +
        (lists.prompts.count === 1 ? " prompt" : " prompts"),
    );
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

export function threadsLabel(threads: {
  listed: number;
  onDemand: number;
  called: number;
}): string | null {
  const parts: string[] = [];
  if (threads.listed > 0) parts.push("listed in " + String(threads.listed));
  if (threads.onDemand > 0) {
    parts.push("on demand in " + String(threads.onDemand));
  }
  if (threads.called > 0) parts.push("called from " + String(threads.called));
  return parts.length === 0 ? null : "Threads: " + parts.join(", ");
}
