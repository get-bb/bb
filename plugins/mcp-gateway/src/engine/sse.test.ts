import { describe, expect, it } from "vitest";
import { fuzz } from "../testing/fuzz.js";
import type { Random } from "../testing/fuzz.js";
import {
  EventTooLargeError,
  createEventSplitter,
  eventData,
  normalizedEvents,
} from "./sse.js";
import type { StreamEvent } from "./sse.js";

function reference(text: string): { events: StreamEvent[]; rest: string } {
  const held = text.endsWith("\r") ? "\r" : "";
  const body = held === "" ? text : text.slice(0, -1);
  const events: StreamEvent[] = [];
  const lines = /([^\r\n]*)(\r\n|\r|\n)/guy;
  let start = 0;
  let lastBreak = -1;
  let at = 0;
  for (;;) {
    lines.lastIndex = at;
    const line = lines.exec(body);
    if (line === null) break;
    const [whole, content = "", ending = ""] = line;
    const breakAt = at + content.length;
    if (content === "") {
      const cut = lastBreak === -1 ? breakAt : lastBreak;
      events.push({
        text: body.slice(start, cut),
        end: body.slice(cut, at + whole.length),
      });
      start = at + whole.length;
      lastBreak = -1;
    } else {
      lastBreak = breakAt;
    }
    at += content.length + ending.length;
  }
  return { events, rest: body.slice(start) + held };
}

function stream(random: Random): string {
  let text = "";
  for (let index = random.int(0, 8); index > 0; index -= 1) {
    const lines = random.int(0, 4);
    for (let line = 0; line < lines; line += 1) {
      text += random.pick([
        "data: " + JSON.stringify(random.json(2)),
        "event: message",
        ": keepalive",
        "id: " + random.string(6),
        "data:" + random.string(10, "ab\r\n"),
        random.string(12, "a:\r\n "),
      ]);
      text += random.pick(["\n", "\r\n", "\r"]);
    }
    text += random.pick(["\n", "\r\n", "\r", ""]);
  }
  return text;
}

describe("the server-sent event splitter", () => {
  it("splits CR, LF and CRLF framed events however the bytes arrive", async () => {
    await fuzz("sse framing", 400, (random) => {
      const text = stream(random);
      const expected = reference(text);
      const splitter = createEventSplitter("Fuzz");
      const events = random
        .split(text, random.int(1, 12))
        .flatMap((piece) => splitter.push(piece));
      expect(events).toEqual(expected.events);
      expect(splitter.rest()).toBe(expected.rest);
      expect(
        events.map((event) => event.text + event.end).join("") +
          splitter.rest(),
      ).toBe(text);
    });
  });

  it("reads the data of an event framed by any line ending", () => {
    expect(eventData('event: message\rdata: {"a":\rdata: 1}')).toBe(
      '{"a":\n1}',
    );
    expect(eventData("id: 1\r\ndata:x\r\n: note")).toBe("x");
  });

  it("refuses an event that grows past its cap, with a clean error", () => {
    const splitter = createEventSplitter("Big server", 1024);
    expect(splitter.push("data: " + "x".repeat(1000) + "\n\n")).toHaveLength(1);
    splitter.push("data: " + "x".repeat(1000));
    expect(() => splitter.push("y".repeat(100))).toThrow(EventTooLargeError);
    expect(() => createEventSplitter("Big server", 4).push("data: 12")).toThrow(
      "Big server sent an event larger than 8 MB",
    );
  });

  it("reads a huge event in small chunks in linear time", () => {
    const splitter = createEventSplitter("Fuzz");
    const chunk = "x".repeat(4096);
    const started = performance.now();
    splitter.push("data: ");
    for (let index = 0; index < 2000; index += 1) splitter.push(chunk);
    const events = splitter.push("\n\n");
    expect(events[0]?.text.length).toBe(6 + 4096 * 2000);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("hands on every line ending as LF as soon as it arrives, and ends a cut-off event", async () => {
    await fuzz("sse normalizing", 200, async (random) => {
      const text = stream(random) + random.pick(["", "data: \u00e9\u{1F600}"]);
      const bytes = new TextEncoder().encode(text);
      const pieces: Uint8Array[] = [];
      let from = 0;
      while (from < bytes.length) {
        const size = random.int(1, 9);
        pieces.push(bytes.slice(from, from + size));
        from += size;
      }
      const decoder = new TextDecoder();
      let seen = "";
      const sink = new WritableStream<Uint8Array>({
        write(chunk) {
          seen += decoder.decode(chunk, { stream: true });
        },
      });
      const transform = normalizedEvents("Fuzz");
      const piped = transform.readable.pipeTo(sink);
      const writer = transform.writable.getWriter();
      for (const piece of pieces) await writer.write(piece);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const beforeEnd = seen;
      await writer.close();
      await piped;
      const decoded = new TextDecoder().decode(bytes);
      const lines = decoded.replace(/\r\n?/gu, "\n");
      const rest = reference(lines).rest;
      expect(beforeEnd).toBe(lines);
      expect(seen).toBe(lines + (rest === "" ? "" : "\n\n"));
    });
  });
});
