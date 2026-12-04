import type { ScheduleCheck } from "./contract.ts";

/** How much of what a check printed the agent is shown. */
export const MAX_CHECK_OUTPUT_CHARS = 8_000;
/** How much of it is kept to say, next time, what changed. */
const MAX_SEEN_CHARS = 4_000;

/** What running a check came to: what it printed, or why it could not be run. */
export type CheckResult =
  | { ok: true; output: string }
  | { ok: false; error: string };

/** What a check printed the last time it was looked at, for one that wakes on a change. */
export type Seen = { hash: string; output: string };

export const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}\n… (cut short)` : text;

export const fenced = (text: string) => `\`\`\`\n${text}\n\`\`\``;

/** Where a check runs, in words. */
export const placeOf = (check: ScheduleCheck) =>
  check.computer ?? "the computer of the thread that asked";

export async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(bytes)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** The lines that went and the lines that came. */
export function changes(before: string, after: string): string {
  const was = new Set(before.split("\n"));
  const is = new Set(after.split("\n"));
  return [
    ...before
      .split("\n")
      .flatMap((line) => (is.has(line) ? [] : [`- ${line}`])),
    ...after
      .split("\n")
      .flatMap((line) => (was.has(line) ? [] : [`+ ${line}`])),
  ].join("\n");
}

/**
 * What a check's result means for the run that is waiting on it. `context` is what the agent is
 * started with, and null where it is not started.
 */
export type Verdict = {
  context: string | null;
  failed: boolean;
  /** Why it could not be run, for one that failed. */
  reason?: string;
  seen?: Seen;
};

export async function weigh(
  check: ScheduleCheck,
  result: CheckResult,
  record: { seen?: Seen; checkFailures?: number },
): Promise<Verdict> {
  if (!result.ok) {
    // It is told once, the first time. A check that stays broken does not start it every time.
    const first = (record.checkFailures ?? 0) === 0;
    return {
      failed: true,
      reason: clip(result.error, MAX_SEEN_CHARS),
      context: first
        ? `[This task has a check, a command that is run first to see whether there is anything for you to do: \`${check.command}\`, on ${placeOf(check)}. This time it could not be run, so nothing was checked:\n\n${fenced(clip(result.error, MAX_CHECK_OUTPUT_CHARS))}\n\nDo the task as well as you can without it. Then tell the user that the check is failing and how you would fix it: a scheduled run cannot change it, and until it works again the task is skipped without a word.]`
        : null,
    };
  }
  const output = result.output.trim();
  if (check.wake === "output") {
    return {
      failed: false,
      context:
        output === ""
          ? null
          : `[This task's check, \`${check.command}\` on ${placeOf(check)}, was run first and printed what follows. It is why you were started.]\n\n${fenced(clip(output, MAX_CHECK_OUTPUT_CHARS))}`,
    };
  }
  const seen = {
    hash: await digest(output),
    output: clip(output, MAX_SEEN_CHARS),
  };
  // The first look is what later ones are held against, and is not a change itself.
  if (record.seen === undefined || record.seen.hash === seen.hash) {
    return { failed: false, context: null, seen };
  }
  return {
    failed: false,
    seen,
    context: `[This task's check, \`${check.command}\` on ${placeOf(check)}, was run first, and what it printed is not what it printed last time. That is why you were started. What changed:]\n\n${fenced(clip(changes(record.seen.output, seen.output), MAX_CHECK_OUTPUT_CHARS))}\n\n[What it printed this time:]\n\n${fenced(clip(output, MAX_CHECK_OUTPUT_CHARS))}`,
  };
}
