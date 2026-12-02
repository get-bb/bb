/**
 * Publishing, through the platform (docs/protocol/3-live.md). Every event is published after the
 * store holds what it says, which is what lets a reader subscribe first and then read a page with
 * no gap. Events on one topic address leave one request at a time, each with a deadline, so a
 * reader sees a message before the pieces added to it.
 *
 * What may be lost and what may not:
 *
 * - A `text` piece may be dropped: when its publish fails, or when the address has fallen behind.
 *   The next event for that message is then the whole message, so a reader never needs the
 *   missing piece. A piece whose event would be too big goes out as the whole message too.
 * - A whole `message` is read from the store when it is sent, so the newest state wins. One in a
 *   final state (`done`, `failed`), and `changed`, are retried with a growing delay until they are
 *   published; the store's `unpublished` mark is cleared then, and what is still marked at start
 *   is published again (`recover`).
 */
import { agentsApi } from "./api.ts";
import { makeSleeper } from "./sleep.ts";
import type { Message, Store } from "./store.ts";

/** The platform refuses an item over 64 KB; this leaves room for the envelope. */
const MAX_EVENT_BYTES = 60_000;

export interface Live {
  /** Message `id` is new, or changed as a whole: it goes out as the store has it then. */
  readonly message: (thread: string, id: string) => void;
  /** `text` was added to the end of message `id` (at `seq`), now at `rev`. */
  readonly text: (thread: string, id: string, seq: number, rev: number, text: string) => void;
  /** A thread is new, or its header changed. */
  readonly changed: (thread: string) => void;
  /** Publishes what was stored but not published before this start. */
  readonly recover: () => void;
  /** Stops retrying; what is still marked in the store goes out at the next start. */
  readonly close: () => void;
}

/** One publish to the platform; rejects when the platform does not take it. */
export type Publish = (
  topic: "thread" | "threads",
  key: string | undefined,
  event: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<void>;

export interface LiveOptions {
  readonly store: Pick<
    Store,
    | "message"
    | "messagePublished"
    | "threadPublished"
    | "unpublishedMessages"
    | "unpublishedThreads"
  >;
  readonly publish?: Publish;
  /** How long one publish may take. */
  readonly deadlineMs?: number;
  /** The first delay before publishing a final state or `changed` again; it doubles up to `maxRetryMs`. */
  readonly retryMs?: number;
  readonly maxRetryMs?: number;
  /** Events waiting on one address past which pieces are dropped. */
  readonly maxQueued?: number;
}

/** `POST /bb/publish` with the app token, as app-kit's `publish`, but with a signal for the deadline. */
const platformPublish: Publish = async (topic, key, event, signal) => {
  const response = await fetch(`${process.env["BB_PLATFORM_URL"]}/bb/publish`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env["BB_APP_TOKEN"]}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ topic, ...(key === undefined ? {} : { key }), event }),
    signal,
  });
  const body = (await response.json().catch(() => ({}))) as {
    position?: string;
    error?: { message?: string };
  };
  if (!response.ok || body.position === undefined) {
    throw new Error(
      `Publishing on ${agentsApi.name}/${topic} failed: ${body.error?.message ?? response.status}`,
    );
  }
};

const bytes = (event: unknown) => Buffer.byteLength(JSON.stringify(event));

/** A message event that fits: a text too long for one event is shortened, and marked `cut`. */
export const messageEvent = (message: Message) => {
  const event = { type: "message" as const, message };
  const size = bytes(event);
  if (size <= MAX_EVENT_BYTES) return event;
  const room = MAX_EVENT_BYTES - (size - bytes(message.text));
  let text = message.text;
  // JSON escaping makes the byte count uneven, so cut a tenth at a time and measure again.
  while (bytes(text) > room) {
    const chars = Array.from(text);
    text = chars.slice(0, Math.floor(chars.length * 0.9)).join("");
  }
  return { ...event, message: { ...message, text }, cut: true };
};

const final = (message: Message) => message.state !== "writing";

type Item =
  | { readonly kind: "message"; readonly id: string }
  | {
      readonly kind: "text";
      readonly id: string;
      readonly seq: number;
      readonly rev: number;
      readonly text: string;
    };

export const makeLive = (options: LiveOptions): Live => {
  const { store } = options;
  const publish = options.publish ?? platformPublish;
  const deadlineMs = options.deadlineMs ?? 5_000;
  const retryMs = options.retryMs ?? 250;
  const maxRetryMs = options.maxRetryMs ?? 30_000;
  const maxQueued = options.maxQueued ?? 100;
  let closed = false;
  const { sleep, wakeAll } = makeSleeper();
  /** Tries until published, with a growing delay; false only when closed first. */
  const untilPublished = async (
    send: () => Promise<boolean>,
    waiting?: (waiting: boolean) => void,
  ) => {
    for (let delay = retryMs; !closed; delay = Math.min(delay * 2, maxRetryMs)) {
      if (await send()) {
        waiting?.(false);
        return true;
      }
      waiting?.(true);
      await sleep(delay);
    }
    return false;
  };
  const attempt = async (
    topic: "thread" | "threads",
    key: string | undefined,
    event: Record<string, unknown>,
  ) => {
    try {
      await publish(topic, key, event, AbortSignal.timeout(deadlineMs));
      return true;
    } catch (error) {
      if (!closed) console.error(`Could not publish on ${topic}${key ? `/${key}` : ""}:`, error);
      return false;
    }
  };

  // Each thread's address: a queue, sent in order. `sent` is the rev a reader has been sent of
  // each message being written, so a piece that does not follow it goes out as the whole message.
  const threads = new Map<string, { items: Item[]; busy: boolean; behind: boolean }>();
  const sent = new Map<string, number>();

  /** Publishes one whole message, as the store has it now. False when it must be tried again. */
  const sendMessage = async (thread: string, id: string) => {
    const message = store.message(id);
    if (message === undefined) return true;
    const known = sent.get(id);
    if (known !== undefined && message.rev <= known && !final(message)) return true;
    if (!(await attempt("thread", thread, messageEvent(message)))) return !final(message);
    if (final(message)) {
      sent.delete(id);
      // A newer state may have been stored meanwhile; it is queued and clears the mark itself.
      if (store.message(id)?.rev === message.rev) store.messagePublished(id);
    } else {
      sent.set(id, message.rev);
    }
    return true;
  };

  const drain = async (thread: string) => {
    const queue = threads.get(thread)!;
    queue.busy = true;
    while (queue.items.length > 0 && !closed) {
      const item = queue.items.shift()!;
      if (item.kind === "text") {
        const known = sent.get(item.id);
        if (known !== undefined && item.rev <= known) continue;
        const event = { type: "text", id: item.id, seq: item.seq, rev: item.rev, text: item.text };
        if (known === item.rev - 1 && bytes(event) <= MAX_EVENT_BYTES) {
          if (await attempt("thread", thread, event)) sent.set(item.id, item.rev);
          continue;
        }
        // A piece is missing, or this one is too big: the whole message instead.
      }
      const published = await untilPublished(
        () => sendMessage(thread, item.id),
        (waiting) => (queue.behind = waiting),
      );
      if (!published) break;
    }
    queue.busy = false;
    if (queue.items.length === 0) threads.delete(thread);
  };

  const enqueue = (thread: string, item: Item) => {
    if (closed) return;
    let queue = threads.get(thread);
    if (queue === undefined) {
      queue = { items: [], busy: false, behind: false };
      threads.set(thread, queue);
    }
    if (item.kind === "text" && (queue.behind || queue.items.length >= maxQueued)) return;
    if (
      item.kind === "message" &&
      queue.items.some((queued) => queued.kind === "message" && queued.id === item.id)
    )
      return;
    queue.items.push(item);
    if (!queue.busy) void drain(thread);
  };

  // The `threads` address: which threads changed. Order does not matter, so they are a set.
  const changed = new Set<string>();
  let changing = false;
  const drainChanged = async () => {
    changing = true;
    while (changed.size > 0 && !closed) {
      const thread = changed.values().next().value!;
      changed.delete(thread);
      const published = await untilPublished(() =>
        attempt("threads", undefined, { type: "changed", thread }),
      );
      // Changed again meanwhile: the mark stays until that one is published.
      if (published && !changed.has(thread)) store.threadPublished(thread);
    }
    changing = false;
  };
  const markChanged = (thread: string) => {
    if (closed) return;
    changed.add(thread);
    if (!changing) void drainChanged();
  };

  return {
    message: (thread, id) => enqueue(thread, { kind: "message", id }),
    text: (thread, id, seq, rev, text) => enqueue(thread, { kind: "text", id, seq, rev, text }),
    changed: markChanged,
    recover: () => {
      for (let after = ""; ;) {
        const page = store.unpublishedMessages(after, 500);
        if (page.length === 0) break;
        for (const { id, thread } of page) enqueue(thread, { kind: "message", id });
        after = page[page.length - 1]!.id;
      }
      for (let after = ""; ;) {
        const page = store.unpublishedThreads(after, 500);
        if (page.length === 0) break;
        for (const thread of page) markChanged(thread);
        after = page[page.length - 1]!;
      }
    },
    close: () => {
      closed = true;
      wakeAll();
    },
  };
};
