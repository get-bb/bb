/**
 * Publishing, through the platform (docs/protocol/3-live.md). Every event is published after the
 * store holds what it says, which is what lets a reader subscribe first and then read a page with
 * no gap. Events on one topic address leave one request at a time, each with a deadline, so a
 * reader sees a message before the pieces added to it.
 *
 * What may be lost and what may not:
 *
 * - A `text` piece may be dropped: when its publish fails, or when the address cannot be sent to
 *   now. The next event for that message is then the whole message, so a reader never needs the
 *   missing piece. A piece whose event would be too big goes out as the whole message too.
 * - A whole `message` is read from the store when it is sent, so the newest state wins. A message
 *   in a final state (`done`, `failed`), and a thread's header, are marked `unpublished` in the
 *   store until their event is published: the store is the backlog. Whatever fails, a publish or
 *   the store itself, is tried again later from those marks, with a growing delay, and what is
 *   still marked at the next start is published then (`recover`).
 *
 * What is held in memory is bounded: at most `maxDraining` thread addresses are sent to at once,
 * each with at most `maxQueued` events waiting. An address that is behind (a publish failed), or
 * that waits for its turn, holds no events: only a wake-up, and its marks are read from the store,
 * a page at a time, when it is sent to again.
 */
import { appToken } from "@bb-next/app-kit";
import { agentsApi } from "./api.ts";
import { makeSleeper } from "./sleep.ts";
import type { Message, Store } from "./store.ts";

/** The platform refuses an item over 64 KB; this leaves room for the envelope. */
const MAX_EVENT_BYTES = 60_000;
/** Marks read from the store at once. */
const PAGE = 100;

export interface Live {
  /** Message `id` is new, or changed as a whole: it goes out as the store has it then. */
  readonly message: (thread: string, id: string) => void;
  /** `text` was added to the end of message `id` (at `seq`), now at `rev`. */
  readonly text: (thread: string, id: string, seq: number, rev: number, text: string) => void;
  /** A thread is new, or its header changed. */
  readonly changed: (thread: string) => void;
  /**
   * Publishes what was stored but not published before this start, a page of threads at a time;
   * resolves once every such thread has had its turn begin.
   */
  readonly recover: () => Promise<void>;
  /**
   * Stops: aborts the publishes in flight and waits for every drain to end. What is still marked
   * in the store goes out at the next start. The store may be closed once this resolves.
   */
  readonly close: () => Promise<void>;
  /** What is held in memory: events waiting, addresses being sent to, and wake-ups. */
  readonly held: () => { events: number; draining: number; waiting: number };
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
    | "outgoing"
    | "messagePublished"
    | "threadPublished"
    | "threadsUnpublished"
    | "unpublishedMessages"
    | "unpublishedThreads"
  >;
  readonly publish?: Publish;
  /** How long one publish may take. */
  readonly deadlineMs?: number;
  /** The first delay before trying again after a failure; it doubles up to `maxRetryMs`. */
  readonly retryMs?: number;
  readonly maxRetryMs?: number;
  /** Events waiting on one address past which they are dropped (and read from the store). */
  readonly maxQueued?: number;
  /** Thread addresses sent to at once. */
  readonly maxDraining?: number;
}

/** `POST /bb/publish` with the app token, as app-kit's `publish`, but with a signal for the deadline. */
const platformPublish: Publish = async (topic, key, event, signal) => {
  const response = await fetch(`${process.env["BB_PLATFORM_URL"]}/bb/publish`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${appToken()}`,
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

/** What one step of a drain did: sent something, found nothing left, or must be tried again. */
type Step = "sent" | "idle" | "failed";

/** An address being sent to: its events in order, and whether its marks are to be read. */
interface Address {
  readonly items: Item[];
  fromStore: boolean;
  behind: boolean;
}

export const makeLive = (options: LiveOptions): Live => {
  const { store } = options;
  const publish = options.publish ?? platformPublish;
  const deadlineMs = options.deadlineMs ?? 5_000;
  const retryMs = options.retryMs ?? 250;
  const maxRetryMs = options.maxRetryMs ?? 30_000;
  const maxQueued = options.maxQueued ?? 100;
  const maxDraining = options.maxDraining ?? 16;
  let closed = false;
  /** The publishes on the wire, so `close` can abort them. */
  const inFlight = new Set<AbortController>();
  const { sleep, wakeAll } = makeSleeper();
  /** Every drain and the recovery pass, so `close` can wait for them. */
  const running = new Set<Promise<void>>();
  const track = (work: Promise<void>) => {
    running.add(work);
    void work.finally(() => running.delete(work));
  };
  /** Resolved whenever an address stops being sent to, or on close. */
  let freed: Array<() => void> = [];
  const free = () => {
    for (const resolve of freed.splice(0)) resolve();
  };

  /** One publish, cut off at the deadline or on close; false when the platform did not take it. */
  const attempt = async (
    topic: "thread" | "threads",
    key: string | undefined,
    event: Record<string, unknown>,
  ) => {
    if (closed) return false;
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`No answer in ${deadlineMs} ms.`)),
      deadlineMs,
    );
    inFlight.add(controller);
    try {
      await publish(topic, key, event, controller.signal);
      return true;
    } catch (error) {
      if (!closed) console.error(`Could not publish on ${topic}${key ? `/${key}` : ""}:`, error);
      return false;
    } finally {
      clearTimeout(timer);
      inFlight.delete(controller);
    }
  };

  /**
   * Runs `step` until it finds nothing left, or until closed. A step that fails or throws (the
   * store too: a read, or clearing a mark) is tried again after a growing delay, once `failed`
   * has put the address back on its marks.
   */
  const drainWith = async (what: string, step: () => Promise<Step>, failed: () => void) => {
    let delay = retryMs;
    while (!closed) {
      let result: Step;
      try {
        result = await step();
      } catch (error) {
        if (!closed) console.error(`Could not publish on ${what}:`, error);
        result = "failed";
      }
      if (result === "idle") return;
      if (result === "sent") {
        delay = retryMs;
        continue;
      }
      failed();
      if (closed) return;
      await sleep(delay);
      delay = Math.min(delay * 2, maxRetryMs);
    }
  };

  // Thread addresses. `sent` is the rev a reader has been sent of each message being written, so
  // a piece that does not follow it goes out as the whole message.
  const draining = new Map<string, Address>();
  /** Addresses waiting for their turn, whose marks are to be read then: wake-ups only. */
  const waiting = new Set<string>();
  const sent = new Map<string, number>();

  /** Publishes one whole message, as the store has it now. False when a final state did not go out. */
  const sendMessage = async (thread: string, id: string) => {
    const found = store.outgoing(id);
    if (found === undefined) return true;
    const { message } = found;
    if (final(message) && !found.unpublished) {
      // Already published.
      sent.delete(id);
      return true;
    }
    const known = sent.get(id);
    if (!final(message) && known !== undefined && message.rev <= known) return true;
    if (!(await attempt("thread", thread, messageEvent(message)))) return !final(message);
    if (final(message)) {
      sent.delete(id);
      store.messagePublished(id, message.rev);
    } else {
      sent.set(id, message.rev);
    }
    return true;
  };

  const step = async (thread: string, address: Address): Promise<Step> => {
    if (address.fromStore) {
      // Marks are cleared as they are published, so the first page is always what is left.
      const ids = store.unpublishedMessages(thread, PAGE);
      if (ids.length === 0) {
        address.fromStore = false;
        return "sent";
      }
      for (const id of ids) {
        if (closed) return "idle";
        if (!(await sendMessage(thread, id))) return "failed";
      }
      return "sent";
    }
    const item = address.items.shift();
    if (item === undefined) return "idle";
    if (item.kind === "text") {
      const known = sent.get(item.id);
      if (known !== undefined && item.rev <= known) return "sent";
      const event = { type: "text", id: item.id, seq: item.seq, rev: item.rev, text: item.text };
      if (known === item.rev - 1 && bytes(event) <= MAX_EVENT_BYTES) {
        // A piece that fails is dropped: the next event for its message is the whole message.
        if (await attempt("thread", thread, event)) sent.set(item.id, item.rev);
        return "sent";
      }
      // A piece is missing, or this one is too big: the whole message instead.
    }
    return (await sendMessage(thread, item.id)) ? "sent" : "failed";
  };

  const startDrain = (thread: string, items: Item[]) => {
    const address: Address = { items, fromStore: waiting.delete(thread), behind: false };
    draining.set(thread, address);
    const drain = async () => {
      try {
        await drainWith(
          `thread/${thread}`,
          async () => {
            const result = await step(thread, address);
            if (result === "sent") address.behind = false;
            return result;
          },
          () => {
            // What failed is marked in the store; so is everything this address drops meanwhile.
            address.behind = true;
            address.items.length = 0;
            address.fromStore = true;
          },
        );
      } finally {
        draining.delete(thread);
        if (!closed) {
          if (address.fromStore) waiting.add(thread);
          // Hand the turn to the addresses waiting for one.
          for (const next of waiting) {
            if (draining.size >= maxDraining) break;
            startDrain(next, []);
          }
        }
        free();
      }
    };
    track(drain());
  };

  const enqueue = (thread: string, item: Item) => {
    if (closed) return;
    const address = draining.get(thread);
    if (address !== undefined) {
      if (
        item.kind === "message" &&
        address.items.some((queued) => queued.kind === "message" && queued.id === item.id)
      )
        return;
      if (!address.behind && address.items.length < maxQueued) address.items.push(item);
      else if (item.kind === "message") address.fromStore = true;
    } else if (draining.size < maxDraining) {
      startDrain(thread, [item]);
    } else if (item.kind === "message") {
      // No turn now: only a wake-up. A final state is marked in the store; a message being
      // written goes out whole with its next piece.
      waiting.add(thread);
    }
  };

  // The `threads` address: which threads changed. Order does not matter, so they are a set; past
  // `maxQueued`, or behind, they are read from the store's marks instead.
  const changed = new Set<string>();
  let changedFromStore = false;
  let changedBehind = false;
  let changing = false;
  /** The thread whose `changed` is being published, and whether it changed again meanwhile. */
  let onWire: { thread: string; again: boolean } | undefined;

  const publishChanged = async (thread: string) => {
    onWire = { thread, again: false };
    const published = await attempt("threads", undefined, { type: "changed", thread });
    const again = onWire.again;
    onWire = undefined;
    if (!published) return false;
    // Changed again meanwhile: the mark stays until that one is published.
    if (!again) store.threadPublished(thread);
    return true;
  };

  const stepChanged = async (): Promise<Step> => {
    const next = changed.values().next();
    if (!next.done) {
      changed.delete(next.value);
      return (await publishChanged(next.value)) ? "sent" : "failed";
    }
    if (!changedFromStore) return "idle";
    const threads = store.unpublishedThreads(PAGE);
    if (threads.length === 0) {
      changedFromStore = false;
      return "sent";
    }
    for (const thread of threads) {
      if (closed) return "idle";
      if (!(await publishChanged(thread))) return "failed";
    }
    return "sent";
  };

  const drainChanged = () => {
    if (changing || closed) return;
    changing = true;
    const drain = async () => {
      try {
        await drainWith(
          "threads",
          async () => {
            const result = await stepChanged();
            if (result === "sent") changedBehind = false;
            return result;
          },
          () => {
            changedBehind = true;
            changed.clear();
            changedFromStore = true;
          },
        );
      } finally {
        changing = false;
        onWire = undefined;
      }
    };
    track(drain());
  };

  const markChanged = (thread: string) => {
    if (closed) return;
    if (onWire?.thread === thread) onWire.again = true;
    if (changedBehind || changed.size >= maxQueued) changedFromStore = true;
    else changed.add(thread);
    drainChanged();
  };

  /** Threads with marked messages, a page at a time, each given its turn as one frees up. */
  const recoverMessages = async () => {
    let delay = retryMs;
    for (let after = ""; !closed;) {
      let page: string[];
      try {
        page = store.threadsUnpublished(after, PAGE);
      } catch (error) {
        console.error("Could not read what is left to publish:", error);
        await sleep(delay);
        delay = Math.min(delay * 2, maxRetryMs);
        continue;
      }
      if (page.length === 0) return;
      for (const thread of page) {
        while (!closed && draining.size >= maxDraining) {
          await new Promise<void>((resolve) => freed.push(resolve));
        }
        if (closed) return;
        if (draining.has(thread)) draining.get(thread)!.fromStore = true;
        else {
          waiting.add(thread);
          startDrain(thread, []);
        }
      }
      after = page[page.length - 1]!;
    }
  };

  return {
    message: (thread, id) => enqueue(thread, { kind: "message", id }),
    text: (thread, id, seq, rev, text) => enqueue(thread, { kind: "text", id, seq, rev, text }),
    changed: markChanged,
    recover: async () => {
      if (closed) return;
      changedFromStore = true;
      drainChanged();
      const pass = recoverMessages();
      track(pass);
      await pass;
    },
    close: async () => {
      closed = true;
      for (const controller of inFlight) controller.abort(new Error("Publishing stopped."));
      wakeAll();
      free();
      while (running.size > 0) await Promise.allSettled(running);
      draining.clear();
      waiting.clear();
      changed.clear();
    },
    held: () => {
      let events = 0;
      for (const address of draining.values()) events += address.items.length;
      return { events: events + changed.size, draining: draining.size, waiting: waiting.size };
    },
  };
};
