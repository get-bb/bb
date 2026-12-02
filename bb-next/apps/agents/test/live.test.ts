/** An event the platform would refuse (over 64 KB) is cut to fit, and says so. */
import { expect, test } from "vitest";
import { messageEvent } from "../src/live.ts";
import type { Message } from "../src/store.ts";

const message = (text: string): Message => ({
  id: "m-1",
  thread: "t-1",
  seq: 1,
  author: { kind: "member", id: "u-1", name: "Ada" },
  text,
  state: "done",
  rev: 1,
  createdAt: new Date(0).toISOString(),
});

test("a message event that fits is sent whole", () => {
  expect(messageEvent(message("hello"))).toEqual({ type: "message", message: message("hello") });
});

test("a message too long for one event is cut to fit and marked cut", () => {
  // 20,000 characters of four bytes each, the longest a member may send: 80 KB.
  const long = "🙂".repeat(20_000);
  const event = messageEvent(message(long));
  expect(Buffer.byteLength(JSON.stringify(event))).toBeLessThanOrEqual(60_000);
  expect(event).toMatchObject({ type: "message", cut: true, message: { id: "m-1", rev: 1 } });
  expect(long.startsWith(event.message.text)).toBe(true);
  expect(event.message.text.length).toBeGreaterThan(20_000);
});
