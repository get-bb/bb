/**
 * Publishing, through the platform (docs/protocol/3-live.md). Events on one topic address leave in
 * the order they were asked for, one request at a time, so a reader sees a message before the
 * pieces added to it. Every event is published after the store holds what it says, which is what
 * lets a reader subscribe first and then read a page with no gap.
 *
 * Publishing is best effort: an event that cannot be published is logged and dropped, and a
 * reader that missed it finds the change with a query.
 */
import { publish } from "@bb-next/app-kit";
import { agentsApi } from "./api.ts";
import type { Message } from "./store.ts";

/** The platform refuses an item over 64 KB; this leaves room for the envelope. */
const MAX_EVENT_BYTES = 60_000;

export interface Live {
  /** A message is new, or changed as a whole. */
  readonly message: (message: Message) => void;
  /** `text` was added to the end of message `id`, now at `rev`. */
  readonly text: (thread: string, id: string, rev: number, text: string) => void;
  /** A thread is new, or its header changed. */
  readonly changed: (thread: string) => void;
}

/** A message event that fits: a text too long for one event is shortened, and marked `cut`. */
export const messageEvent = (message: Message) => {
  const event = { type: "message" as const, message };
  const size = Buffer.byteLength(JSON.stringify(event));
  if (size <= MAX_EVENT_BYTES) return event;
  const room = MAX_EVENT_BYTES - (size - Buffer.byteLength(JSON.stringify(message.text)));
  let text = message.text;
  // JSON escaping makes the byte count uneven, so cut a tenth at a time and measure again.
  while (Buffer.byteLength(JSON.stringify(text)) > room) {
    const chars = Array.from(text);
    text = chars.slice(0, Math.floor(chars.length * 0.9)).join("");
  }
  return { ...event, message: { ...message, text }, cut: true };
};

export const makeLive = (): Live => {
  const queues = new Map<string, Promise<void>>();
  const send = (address: string, deliver: () => Promise<unknown>) => {
    const next = (queues.get(address) ?? Promise.resolve()).then(deliver).then(
      () => undefined,
      (error: unknown) => console.error(`Could not publish on ${address}:`, error),
    );
    queues.set(address, next);
    void next.then(() => {
      if (queues.get(address) === next) queues.delete(address);
    });
  };
  return {
    message: (message) =>
      send(`thread/${message.thread}`, () =>
        publish(agentsApi, "thread", message.thread, messageEvent(message)),
      ),
    text: (thread, id, rev, text) =>
      send(`thread/${thread}`, () =>
        publish(agentsApi, "thread", thread, { type: "text", id, rev, text }),
      ),
    changed: (thread) =>
      send("threads", () => publish(agentsApi, "threads", undefined, { type: "changed", thread })),
  };
};
