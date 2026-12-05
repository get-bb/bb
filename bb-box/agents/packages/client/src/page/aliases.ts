// What the page remembers of a thread for the life of its view, so that nothing it has drawn
// ever has to be taken back: the id each message was first drawn under, and the requests that
// have been answered.
import type {
  PendingRequest,
  QueuedInput,
  ThreadEvent,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import { threadRunsOf, type ThreadRuns } from "../runs.ts";

export type AnsweredRequest = {
  request: PendingRequest;
  /** When it stopped being pending; the caller's clock, else the request's own time. */
  at: number;
  decision?:
    | "accept"
    | "acceptForSession"
    | "acceptAlways"
    | "decline"
    | "cancel";
  answers?: Record<string, unknown>;
};

export type IdAliases = {
  /** Message id → the id the page draws it under (the one it was first seen under). */
  messages: Map<string, string>;
  /** The requests that were pending at the last event, by id. */
  pending: Map<string, PendingRequest>;
  /** Requests that were pending during this subscription and no longer are. */
  answered: Map<string, AnsweredRequest>;
  /** What a respond command said, kept until the request leaves the pending list. */
  responses: Map<string, Pick<AnsweredRequest, "decision" | "answers">>;
  /** Every queued input seen, by id: one that leaves the queue undelivered reads as cancelled. */
  queued: Map<string, QueuedInput>;
  /**
   * Which of those the client was shown as a queued message. A steer sent to a run at work is
   * not one: it is said in the timeline from the start, and has no queued run to take back.
   */
  shownQueued: Set<string>;
  /** The queue and whether a run is at work, as of the last event: what decides the above. */
  now: { queue: readonly QueuedInput[]; busy: boolean };
};

export function createIdAliases(): IdAliases {
  return {
    messages: new Map(),
    pending: new Map(),
    answered: new Map(),
    responses: new Map(),
    queued: new Map(),
    shownQueued: new Set(),
    now: { queue: [], busy: false },
  };
}

/** Forget everything remembered of a thread (the person may no longer read it). */
export function clearAliases(aliases: IdAliases): void {
  aliases.messages.clear();
  aliases.pending.clear();
  aliases.answered.clear();
  aliases.responses.clear();
  aliases.queued.clear();
  aliases.shownQueued.clear();
  aliases.now = { queue: [], busy: false };
}

/** The id the page draws a message under: the one it was first seen under. */
export function aliasOf(
  aliases: IdAliases | undefined,
  messageId: string,
): string {
  return aliases?.messages.get(messageId) ?? messageId;
}

/** Record what a person answered, so the resolved request can say it. */
export function noteRequestResponse(
  aliases: IdAliases,
  requestId: string,
  response: Pick<AnsweredRequest, "decision" | "answers">,
): void {
  aliases.responses.set(requestId, response);
}

function seePending(
  aliases: IdAliases,
  requests: readonly PendingRequest[],
  at: number | undefined,
) {
  const now = new Map(
    requests.map((request) => [request.id, request] as const),
  );
  for (const [id, request] of aliases.pending) {
    if (now.has(id)) continue;
    aliases.answered.set(id, {
      request,
      at: Math.max(at ?? request.createdAt, request.createdAt),
      ...aliases.responses.get(id),
    });
    aliases.responses.delete(id);
  }
  for (const id of now.keys()) aliases.answered.delete(id);
  aliases.pending = now;
}

function seeQueue(aliases: IdAliases, now: Partial<IdAliases["now"]>) {
  aliases.now = { ...aliases.now, ...now };
  for (const input of aliases.now.queue) {
    aliases.queued.set(input.id, input);
    if (input.mode !== "steer" || !aliases.now.busy)
      aliases.shownQueued.add(input.id);
  }
}

/**
 * Follow one event of Agents' thread stream. Call it with every event, before or after
 * reducing the state. `at` is the caller's clock, used only as the time a request was answered.
 */
export function applyThreadEvent(
  aliases: IdAliases,
  event: ThreadEvent,
  at?: number,
): void {
  switch (event.type) {
    case "snapshot":
      // A snapshot of the chat alone (a compaction) says nothing of the requests.
      if ("requests" in event.state)
        seePending(aliases, event.state.requests, at);
      seeQueue(aliases, { queue: event.state.queued, busy: event.state.busy });
      return;
    case "queued":
      seeQueue(aliases, { queue: event.queued });
      return;
    case "busy":
      seeQueue(aliases, { busy: event.busy });
      return;
    case "requests":
      seePending(aliases, event.requests, at);
      return;
    case "message": {
      const id = event.message.id;
      if (event.replaces !== undefined && event.replaces !== id) {
        // The final id takes over the ids its live message was sent under.
        aliases.messages.set(id, aliasOf(aliases, event.replaces));
        aliases.messages.delete(event.replaces);
        return;
      }
      if (aliases.messages.has(id)) return;
      // A live id can come round again (`live:1` after the actor restarts). If an earlier
      // message is still presented under it, this one gets a name of its own.
      let taken = 0;
      for (const alias of aliases.messages.values()) {
        if (alias === id || alias.startsWith(`${id}~`)) taken += 1;
      }
      if (taken > 0) aliases.messages.set(id, `${id}~${taken + 1}`);
      return;
    }
    default:
      return;
  }
}

/**
 * A thread's runs as `threadRunsOf` makes them, with the queued messages this page was shown
 * (its aliases) for the ones that left the queue undelivered.
 */
export function threadRunsOfAliases(
  state: ThreadState,
  summary: Pick<ThreadSummary, "createdAt">,
  aliases: IdAliases | undefined,
): ThreadRuns {
  return threadRunsOf(state, {
    createdAt: summary.createdAt,
    idOf: (id) => aliasOf(aliases, id),
    ...(aliases === undefined
      ? {}
      : {
          seen: { queued: aliases.queued.values(), shown: aliases.shownQueued },
        }),
  });
}
