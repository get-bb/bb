// The messages a thread's view has heard of, in the order it heard them: what its composer reads
// to tell that a send was heard (the person's latest message changed) and whether the thread has
// anything said in it yet (DESIGN.md, "Translating a thread").
import type { ThreadState } from "@bb-box/agents-protocol";
import { userMessageIdOf, type ThreadRuns } from "./runs.ts";

export type HeardMessage = {
  readonly id: string;
  /** A person's message, not a reply's words. */
  readonly user: boolean;
  /** When it was said (a queued one: when it was asked for). */
  readonly at: number;
};

/**
 * The thread's messages as its view says them, in the order they come in the thread: the queued
 * ones not said yet, the person's messages and each text of a reply (`<reply>:<part>`), then the
 * steers the run at work has yet to take in.
 */
export function heardMessagesOf(
  state: Pick<ThreadState, "messages">,
  runs: ThreadRuns,
  options: { createdAt: number; idOf: (messageId: string) => string },
): HeardMessage[] {
  const out: HeardMessage[] = [];
  const { times } = runs;
  for (const run of runs.runs) {
    if (run.queued !== undefined && !runs.said.has(run.queued.id))
      out.push({ id: run.queued.id, user: true, at: run.requestedAt });
  }
  state.messages.forEach((message, index) => {
    if (message.role === "user") {
      out.push({ id: userMessageIdOf(message), user: true, at: times[index]! });
      return;
    }
    if (message.role !== "assistant") return;
    const key = options.idOf(message.id);
    message.parts.forEach((part, partIndex) => {
      if (part.type === "text")
        out.push({ id: `${key}:${partIndex}`, user: false, at: times[index]! });
    });
  });
  const lastTime = times[times.length - 1] ?? options.createdAt;
  for (const queued of runs.pendingSteers)
    out.push({ id: queued.id, user: true, at: queued.createdAt || lastTime });
  return out;
}

/**
 * `next` in the order heard: those of `previous` still there where they were, then the new ones
 * in the order they come. Where one went (the thread was compacted, a queued message was taken
 * back), the thread's own order. `previous` itself where nothing changed.
 */
export function keepHeardOrder(
  previous: readonly HeardMessage[] | undefined,
  next: readonly HeardMessage[],
): readonly HeardMessage[] {
  if (previous === undefined || previous.length === 0) return next;
  const after = new Map<string, HeardMessage>();
  for (const one of next) after.set(one.id, one);
  if (previous.some((one) => !after.has(one.id))) return next;
  let changed = previous.length !== next.length;
  const out = previous.map((old) => {
    const now = after.get(old.id)!;
    if (old.user === now.user && old.at === now.at) return old;
    changed = true;
    return now;
  });
  if (next.length > previous.length) {
    const had = new Set(previous.map((one) => one.id));
    for (const one of next) if (!had.has(one.id)) out.push(one);
  }
  return changed ? out : previous;
}

/** The person's latest message, as heard. */
export const latestUserMessageOf = (
  heard: readonly HeardMessage[],
): HeardMessage | null => heard.findLast((one) => one.user) ?? null;
