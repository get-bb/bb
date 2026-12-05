import { describe, expect, it } from "vitest";
import {
  type ChatEvent,
  type ChatMessage,
  type ChatState,
  diffChat,
  EMPTY_CHAT,
  encodeSse,
  jsonEqual,
  readSse,
  reduceChat,
} from "../src/index.ts";

const user = (id: string, text: string): ChatMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
  status: "done",
});

const assistant = (
  id: string,
  parts: ChatMessage["parts"],
  status: ChatMessage["status"] = "done",
): ChatMessage => ({ id, role: "assistant", parts, status });

/** A run as the server sees it, commit by commit. */
const run: ChatState[] = [
  EMPTY_CHAT,
  { ...EMPTY_CHAT, busy: true, messages: [user("1", "list files")] },
  {
    ...EMPTY_CHAT,
    busy: true,
    messages: [
      user("1", "list files"),
      assistant("live:1", [{ type: "thinking", text: "I" }], "streaming"),
    ],
  },
  {
    ...EMPTY_CHAT,
    busy: true,
    messages: [
      user("1", "list files"),
      assistant(
        "live:1",
        [
          { type: "thinking", text: "I should look" },
          { type: "text", text: "Let me" },
        ],
        "streaming",
      ),
    ],
  },
  {
    ...EMPTY_CHAT,
    busy: true,
    messages: [
      user("1", "list files"),
      assistant(
        "live:1",
        [
          { type: "thinking", text: "I should look" },
          { type: "text", text: "Let me check." },
          {
            type: "tool",
            toolCallId: "t1",
            name: "bash",
            args: { command: "ls" },
            status: "pending",
          },
        ],
        "streaming",
      ),
    ],
  },
  {
    ...EMPTY_CHAT,
    busy: true,
    usage: { inputTokens: 10, outputTokens: 5, cost: 0.001 },
    messages: [
      user("1", "list files"),
      assistant("2", [
        { type: "thinking", text: "I should look" },
        { type: "text", text: "Let me check." },
        {
          type: "tool",
          toolCallId: "t1",
          name: "bash",
          args: { command: "ls" },
          status: "running",
        },
      ]),
    ],
  },
  {
    ...EMPTY_CHAT,
    busy: true,
    queued: [
      {
        id: "9",
        mode: "steer",
        text: "also hidden ones",
        createdAt: 0,
        position: 0,
      },
    ],
    usage: { inputTokens: 10, outputTokens: 5, cost: 0.001 },
    messages: [
      user("1", "list files"),
      assistant("2", [
        { type: "thinking", text: "I should look" },
        { type: "text", text: "Let me check." },
        {
          type: "tool",
          toolCallId: "t1",
          name: "bash",
          args: { command: "ls" },
          status: "running",
          output: "a.txt\n",
        },
      ]),
    ],
  },
  {
    ...EMPTY_CHAT,
    busy: true,
    usage: { inputTokens: 10, outputTokens: 5, cost: 0.001 },
    messages: [
      user("1", "list files"),
      assistant("2", [
        { type: "thinking", text: "I should look" },
        { type: "text", text: "Let me check." },
        {
          type: "tool",
          toolCallId: "t1",
          name: "bash",
          args: { command: "ls" },
          status: "done",
          output: "a.txt\nb.txt\n",
          details: { exitCode: 0 },
        },
      ]),
      user("4", "also hidden ones"),
      assistant("live:4", [{ type: "text", text: "Sure" }], "streaming"),
    ],
  },
  {
    ...EMPTY_CHAT,
    busy: false,
    usage: { inputTokens: 30, outputTokens: 9, cost: 0.002 },
    messages: [
      user("1", "list files"),
      assistant("2", [
        { type: "thinking", text: "I should look" },
        { type: "text", text: "Let me check." },
        {
          type: "tool",
          toolCallId: "t1",
          name: "bash",
          args: { command: "ls" },
          status: "done",
          output: "a.txt\nb.txt\n",
          details: { exitCode: 0 },
        },
      ]),
      user("4", "also hidden ones"),
      assistant("5", [{ type: "text", text: "Sure, there are none." }]),
    ],
  },
];

describe("diffChat and reduceChat", () => {
  it("reproduce every step of a run, without snapshots", () => {
    let client = run[0]!;
    for (let step = 1; step < run.length; step++) {
      const events = diffChat(run[step - 1]!, run[step]!);
      expect(events.some((event) => event.type === "snapshot")).toBe(false);
      client = events.reduce(reduceChat, client);
      expect(client).toEqual(run[step]);
    }
  });

  it("reproduce any jump between steps, as a slow client sees them", () => {
    for (let from = 0; from < run.length; from++) {
      for (let to = 0; to < run.length; to++) {
        const result = diffChat(run[from]!, run[to]!).reduce(
          reduceChat,
          run[from]!,
        );
        expect(result).toEqual(run[to]);
      }
    }
  });

  it("streams text as deltas and tool output as appends", () => {
    expect(diffChat(run[2]!, run[3]!)).toEqual([
      { type: "delta", messageId: "live:1", index: 0, text: " should look" },
      {
        type: "part",
        messageId: "live:1",
        index: 1,
        part: { type: "text", text: "Let me" },
      },
    ]);
    expect(diffChat(run[5]!, run[6]!)).toEqual([
      { type: "tool", toolCallId: "t1", output: { append: "a.txt\n" } },
      {
        type: "queued",
        queued: [
          {
            id: "9",
            mode: "steer",
            createdAt: 0,
            position: 0,
            text: "also hidden ones",
          },
        ],
      },
    ]);
  });

  it("replaces a live message with its final entry", () => {
    const events = diffChat(run[4]!, run[5]!);
    expect(events[0]).toMatchObject({
      type: "message",
      replaces: "live:1",
      message: { id: "2" },
    });
  });

  it("carries a stop to a reply that had ended and to the call that was running", () => {
    const call = {
      type: "tool" as const,
      toolCallId: "t1",
      name: "bash",
      args: { command: "sleep 600" },
    };
    const reply = (more: Partial<ChatMessage>): ChatMessage => ({
      ...assistant("2", [{ ...call, status: "running", output: "so far" }]),
      createdAt: 11,
      endedAt: 16,
      ...more,
    });
    const going: ChatState = {
      ...EMPTY_CHAT,
      busy: true,
      messages: [user("1", "wait"), reply({})],
    };
    // The call is ended first, then the run, then the stop is written: each is a step.
    const ended: ChatState = {
      ...going,
      messages: [
        user("1", "wait"),
        reply({
          parts: [
            {
              ...call,
              status: "error",
              output: "so far",
              endedAt: 40,
              aborted: true,
            },
          ],
        }),
      ],
    };
    const rested: ChatState = { ...ended, busy: false };
    const stopped: ChatState = {
      ...rested,
      messages: [
        user("1", "wait"),
        { ...rested.messages[1]!, status: "aborted", endedAt: 41 },
      ],
    };
    const steps = [going, ended, rested, stopped];
    for (let step = 1; step < steps.length; step++) {
      const events = diffChat(steps[step - 1]!, steps[step]!);
      expect(events.some((event) => event.type === "snapshot")).toBe(false);
      expect(events.reduce(reduceChat, steps[step - 1]!)).toEqual(steps[step]);
    }
    // The call's own mark travels with it, not only its status.
    expect(diffChat(going, ended)).toEqual([
      {
        type: "part",
        messageId: "2",
        index: 0,
        part: ended.messages[1]!.parts[0],
      },
    ]);
    expect(diffChat(rested, stopped)).toEqual([
      { type: "message", message: stopped.messages[1] },
    ]);
    expect(diffChat(going, stopped).reduce(reduceChat, going)).toEqual(stopped);
  });

  it("sends a snapshot when messages disappear", () => {
    const after: ChatState = {
      ...run[8]!,
      messages: run[8]!.messages.slice(3),
    };
    expect(diffChat(run[8]!, after)).toEqual([
      { type: "snapshot", state: after },
    ]);
  });

  it("does not mutate the state it reduces", () => {
    const before = structuredClone(run[6]!);
    diffChat(run[6]!, run[7]!).reduce(reduceChat, run[6]!);
    expect(run[6]).toEqual(before);
  });

  it("ignores an event for a message it does not have", () => {
    const event: ChatEvent = {
      type: "delta",
      messageId: "missing",
      index: 0,
      text: "x",
    };
    expect(reduceChat(run[1]!, event)).toBe(run[1]);
  });
});

describe("server-sent events", () => {
  it("round-trips values across arbitrary chunk boundaries", async () => {
    const values = [{ a: 1 }, { text: "line\nbreak — ünïcode" }, [1, 2, 3]];
    const bytes = Uint8Array.from(
      values.flatMap((value) => [...encodeSse(value)]),
    );
    for (const size of [1, 3, 7, bytes.length]) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(": keep-alive\n\n"));
          for (let offset = 0; offset < bytes.length; offset += size) {
            controller.enqueue(bytes.slice(offset, offset + size));
          }
          controller.close();
        },
      });
      const received: unknown[] = [];
      for await (const value of readSse(body)) received.push(value);
      expect(received).toEqual(values);
    }
  });

  const chunked = (text: string, size: number) => {
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += size) {
          controller.enqueue(bytes.slice(offset, offset + size));
        }
        controller.close();
      },
    });
  };

  it("finds CRLF and mixed event ends split across chunks", async () => {
    const text =
      'data: {"a":1}\r\n\r\n: comment\r\n\r\ndata: [1,\r\ndata: 2]\n\r\n' +
      'data: "x"\r\n\ndata: "no end"';
    for (const size of [1, 2, 3, 4, 5, 64]) {
      const received: unknown[] = [];
      for await (const value of readSse(chunked(text, size)))
        received.push(value);
      expect(received).toEqual([{ a: 1 }, [1, 2], "x"]);
    }
  });

  it("reads a large event in many chunks, and two streams side by side", async () => {
    const big = { text: "word ".repeat(50_000) };
    const text = `data: ${JSON.stringify(big)}\n\ndata: 1\n\ndata: 2\n\n`;
    const left = readSse(chunked(text, 1000));
    const right = readSse(chunked(text, 777));
    const received: unknown[][] = [[], []];
    for (;;) {
      const [a, b] = await Promise.all([left.next(), right.next()]);
      if (!a.done) received[0]!.push(a.value);
      if (!b.done) received[1]!.push(b.value);
      if (a.done && b.done) break;
    }
    expect(received).toEqual([
      [big, 1, 2],
      [big, 1, 2],
    ]);
  });
});

describe("jsonEqual", () => {
  it("compares JSON-shaped values, counting an undefined key as absent", () => {
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(jsonEqual({ a: 1 }, { a: 1, b: null })).toBe(false);
    expect(jsonEqual({ a: [1, { b: "x" }] }, { a: [1, { b: "x" }] })).toBe(
      true,
    );
    expect(jsonEqual({ a: [1, { b: "x" }] }, { a: [1, { b: "y" }] })).toBe(
      false,
    );
    expect(jsonEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual({}, [])).toBe(false);
    expect(jsonEqual({ 0: 1 }, [1])).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
    expect(jsonEqual("a", "a")).toBe(true);
    expect(jsonEqual({ a: 1 }, { b: 1 })).toBe(false);
  });
});

describe("diffChat on identity-shared chats", () => {
  // What diffChat did before it skipped the identical leading messages: the whole list, by id.
  const reference = (before: ChatState, after: ChatState): ChatEvent[] => {
    const snapshot: ChatEvent[] = [{ type: "snapshot", state: after }];
    const afterIds = new Set(after.messages.map((message) => message.id));
    const removed = before.messages.filter(
      (message) => !afterIds.has(message.id),
    );
    if (
      removed.length > 1 ||
      (removed[0] !== undefined && !removed[0].id.startsWith("live:"))
    )
      return snapshot;
    const kept = before.messages.filter((message) => afterIds.has(message.id));
    const events: ChatEvent[] = [];
    for (const [index, message] of kept.entries()) {
      const counterpart = after.messages[index];
      if (counterpart?.id !== message.id) return snapshot;
      events.push(
        ...diffChat(
          { ...before, messages: [message] },
          { ...before, messages: [counterpart] },
        ),
      );
    }
    const added = after.messages.slice(kept.length);
    if (removed[0] !== undefined && added.length === 0) return snapshot;
    for (const [index, message] of added.entries()) {
      events.push(
        index === 0 && removed[0] !== undefined
          ? { type: "message", message, replaces: removed[0].id }
          : { type: "message", message },
      );
    }
    if (before.busy !== after.busy)
      events.push({ type: "busy", busy: after.busy });
    return events;
  };

  it("counts a message with an id the identical run has as kept", () => {
    const live = assistant(
      "live:1",
      [{ type: "text", text: "a" }],
      "streaming",
    );
    const before: ChatState = { ...EMPTY_CHAT, messages: [live, { ...live }] };
    const after: ChatState = {
      ...EMPTY_CHAT,
      messages: [live, user("2", "b")],
    };
    expect(diffChat(before, after)).toEqual(reference(before, after));
    expect(diffChat(before, after)).toEqual([
      { type: "snapshot", state: after },
    ]);
  });

  it("says what the whole-list diff says, for random changes", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let round = 0; round < 2000; round++) {
      const count = random(8);
      const messages: ChatMessage[] = Array.from(
        { length: count },
        (_, index) =>
          index === count - 1 && random(2) === 0
            ? assistant(
                `live:${index}`,
                [{ type: "text", text: `live ${index}` }],
                "streaming",
              )
            : index % 2 === 0
              ? user(`m${index}`, `said ${index}`)
              : assistant(`m${index}`, [
                  { type: "text", text: `answered ${index}` },
                ]),
      );
      const before: ChatState = { ...EMPTY_CHAT, messages };
      const next = [...messages];
      for (let change = random(4); change > 0; change--) {
        const at = random(next.length + 1);
        switch (random(5)) {
          case 0: // a token
            if (next[at] !== undefined) {
              const text = (next[at].parts[0] as { text: string }).text;
              next[at] = {
                ...next[at],
                parts: [{ type: "text", text: `${text}!` }],
              };
            }
            break;
          case 1: // appended
            next.push(user(`new${round}-${change}`, "more"));
            break;
          case 2: // gone
            next.splice(at, 1);
            break;
          case 3: // replaced by its entry
            if (next[at] !== undefined)
              next[at] = { ...next[at], id: `entry${round}-${change}` };
            break;
          case 4: // a copy that is equal but not the same object
            if (next[at] !== undefined) next[at] = structuredClone(next[at]);
            break;
        }
      }
      const after: ChatState = { ...EMPTY_CHAT, messages: next };
      expect(diffChat(before, after)).toEqual(reference(before, after));
    }
  });
});
