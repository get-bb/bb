import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  CUT_OFF_TEXT,
  type ImageLimits,
  keepPicturesSmall,
  picturesLeftOut,
  type SentMessage,
  shouldStart,
} from "../src/thread/limits.ts";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

const limits: ImageLimits = {
  highBytes: 100,
  lowBytes: 40,
  highCount: 6,
  lowCount: 3,
};

describe("which pictures a request leaves out", () => {
  it("leaves none out under the high mark", () => {
    expect(picturesLeftOut([30, 30, 30], limits)).toBe(0);
    expect(picturesLeftOut([], limits)).toBe(0);
  });

  it("past the high mark, leaves out the oldest until what is left is under the low mark", () => {
    // 30+30+30+30 = 120 > 100: down to 30 (the newest), which is under 40.
    expect(picturesLeftOut([30, 30, 30, 30], limits)).toBe(3);
  });

  it("only ever leaves out more as pictures come in, and changes only when one crosses the mark", () => {
    const sizes = [30, 30, 30, 30, 20, 20, 20, 20, 20, 30, 30];
    let before = 0;
    const changes: number[] = [];
    for (let length = 1; length <= sizes.length; length++) {
      const now = picturesLeftOut(sizes.slice(0, length), limits);
      expect(now).toBeGreaterThanOrEqual(before);
      if (now !== before) changes.push(length);
      before = now;
    }
    // Steps, not one change per picture: the cache is spent at those requests and kept between.
    expect(changes.length).toBeLessThan(sizes.length / 2);
  });

  it("never leaves out the newest picture, however large", () => {
    expect(picturesLeftOut([500], limits)).toBe(0);
    expect(picturesLeftOut([10, 500], limits)).toBe(1);
  });

  it("keeps to a number of pictures as well as a size", () => {
    expect(picturesLeftOut([1, 1, 1, 1, 1, 1], limits)).toBe(0);
    // Seven is past six: down to three.
    expect(picturesLeftOut([1, 1, 1, 1, 1, 1, 1], limits)).toBe(4);
  });
});

const image = (size: number, mimeType = "image/png") => ({
  type: "image" as const,
  data: "A".repeat(size),
  mimeType,
});
const read = (id: string, size: number): SentMessage[] => [
  {
    role: "assistant",
    content: [
      { type: "toolCall", id, name: "read", arguments: { path: `/${id}.png` } },
    ],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "m",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 0,
  } as SentMessage,
  {
    role: "toolResult",
    toolCallId: id,
    toolName: "read",
    content: [{ type: "text", text: `Read ${id}` }, image(size)],
    isError: false,
    timestamp: 0,
  } as SentMessage,
];

describe("a request's messages with pictures left out", () => {
  it("are the same array when nothing is left out", () => {
    const messages = [...read("a", 30), ...read("b", 30)];
    expect(keepPicturesSmall(messages, limits)).toBe(messages);
  });

  it("say where a picture was, and keep everything else as it was", () => {
    const messages: SentMessage[] = [
      {
        role: "user",
        content: [{ type: "text", text: "look" }, image(60, "image/jpeg")],
        timestamp: 0,
      },
      ...read("a", 30),
      ...read("b", 30),
    ];
    const kept = keepPicturesSmall(messages, limits);
    expect(kept).not.toBe(messages);
    expect(kept).toHaveLength(messages.length);
    const first = kept[0] as { content: { type: string; text?: string }[] };
    expect(first.content[0]).toEqual({ type: "text", text: "look" });
    expect(first.content[1]?.type).toBe("text");
    expect(first.content[1]?.text).toContain("image/jpeg");
    expect(first.content[1]?.text).toContain("left out");
    // 60+30+30 = 120: the first two go, the newest stays.
    const blocks = kept.flatMap((message) =>
      Array.isArray(message.content)
        ? (message.content as { type: string }[])
        : [],
    );
    expect(blocks.filter((block) => block.type === "image")).toHaveLength(1);
    // The calls and the words of each result are untouched.
    expect(kept[1]).toBe(messages[1]);
    expect((kept[2] as { content: unknown[] }).content[0]).toEqual({
      type: "text",
      text: "Read a",
    });
    expect(kept.at(-1)).toBe(messages.at(-1));
    // What came in is not changed.
    expect(
      (messages[0] as { content: { type: string }[] }).content[1]?.type,
    ).toBe("image");
  });

  it("start the same from one request to the next until the mark is crossed again", () => {
    let messages: SentMessage[] = [];
    const sent: string[] = [];
    for (let index = 0; index < 12; index++) {
      messages = [...messages, ...read(`r${index}`, 20)];
      sent.push(JSON.stringify(keepPicturesSmall(messages, limits)));
    }
    // Each request either starts with the whole of the one before it, less its last message
    // (which a new picture follows), or it is one where more was left out.
    let breaks = 0;
    for (let index = 1; index < sent.length; index++) {
      const before = sent[index - 1]!.slice(0, -1);
      if (!sent[index]!.startsWith(before)) breaks++;
    }
    expect(breaks).toBeGreaterThan(0);
    expect(breaks).toBeLessThan(4);
  });
});

describe("a request started again without an answer", () => {
  it("is started up to the number of tries, and not after", () => {
    expect(shouldStart(1)).toBe(true);
    expect(shouldStart(3)).toBe(true);
    expect(shouldStart(4)).toBe(false);
    expect(shouldStart(1, 0)).toBe(false);
  });
});

describe("a run whose request keeps being cut off", () => {
  let bb: TestDeployment | undefined;
  afterEach(async () => {
    await bb?.close();
    bb = undefined;
  });

  it("is ended, says why, and leaves the thread at rest", async () => {
    // No try at all: the first start is one too many, as the fourth would be on a reset loop.
    bb = await createTestDeployment({
      dataDir: mkdtempSync(join(tmpdir(), "agents-limits-")),
      env: { AGENTS_REQUEST_TRIES: "0" },
    });
    await bb.person("sawyer");
    const thread = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "hello",
      },
    );
    const state = () =>
      bb!.api<ThreadState>(
        "sawyer",
        "GET",
        `/api/v1/threads/${thread.id}/state`,
      );
    const end = Date.now() + 15_000;
    let found = await state();
    while (
      found.busy ||
      !found.messages.some((message) => message.error === CUT_OFF_TEXT)
    ) {
      if (Date.now() > end)
        throw new Error(`Waited too long: ${JSON.stringify(found.messages)}`);
      await new Promise((done) => setTimeout(done, 20));
      found = await state();
    }
    expect(found.status).not.toBe("working");
    const reply = found.messages.findLast(
      (message) => message.role === "assistant",
    );
    expect(reply).toMatchObject({ status: "error", error: CUT_OFF_TEXT });
    // Nothing of the model's was asked for: the echo model would have said "You said".
    expect(JSON.stringify(found.messages)).not.toContain("You said");
  }, 30_000);

  it("is not what an ordinary run meets, even with one try", async () => {
    // Every request that comes to an answer is cleared, so one try is enough for any of them.
    bb = await createTestDeployment({
      dataDir: mkdtempSync(join(tmpdir(), "agents-limits-")),
      env: { AGENTS_REQUEST_TRIES: "1" },
    });
    await bb.person("sawyer");
    const thread = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      "/api/v1/threads",
      {
        text: "/tool quick-missing {}",
      },
    );
    const done = await bb.follow(
      "sawyer",
      thread.id,
      (state) => !state.busy && state.messages.length > 1,
    );
    expect(JSON.stringify(done.messages)).not.toContain(CUT_OFF_TEXT);
    // A second and a third request in the same thread are each started afresh.
    for (const text of ["one", "two", "three", "four"]) {
      await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
        text,
        requestId: crypto.randomUUID(),
      });
      const after = await bb.follow(
        "sawyer",
        thread.id,
        (state) =>
          !state.busy &&
          JSON.stringify(state.messages.at(-1)?.parts ?? []).includes(text),
      );
      expect(JSON.stringify(after.messages)).not.toContain(CUT_OFF_TEXT);
    }
  }, 30_000);
});
