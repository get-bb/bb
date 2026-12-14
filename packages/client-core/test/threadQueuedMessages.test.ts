import { describe, expect, it } from "vitest";
import {
  formatQueuedMessagePreview,
  queuedInputToDraft,
} from "../src/prompt/threadQueuedMessages.js";

describe("threadQueuedMessages", () => {
  it("omits agent-only side-chat reply references from queued previews", () => {
    expect(
      formatQueuedMessagePreview([
        {
          type: "text",
          text: "Replying to this earlier message in the conversation:\n\nEarlier agent reply",
          mentions: [],
          visibility: "agent-only",
        },
        { type: "text", text: "What should I do next?", mentions: [] },
      ]),
    ).toBe("What should I do next?");
  });

  it("labels a row with nothing visible as the start of an unstarted thread", () => {
    const hiddenSeed = [
      {
        type: "text" as const,
        text: "Hidden seed",
        mentions: [],
        visibility: "agent-only" as const,
      },
    ];
    expect(formatQueuedMessagePreview([], { startsThread: true })).toBe(
      "Start thread",
    );
    expect(formatQueuedMessagePreview(hiddenSeed, { startsThread: true })).toBe(
      "Start thread",
    );
    expect(formatQueuedMessagePreview([])).toBe("(empty message)");
    expect(
      formatQueuedMessagePreview(
        [{ type: "text", text: "First message", mentions: [] }],
        { startsThread: true },
      ),
    ).toBe("First message");
  });

  it("keeps full and exact-width previews intact", () => {
    const text = "调".repeat(70);
    expect(
      formatQueuedMessagePreview([{ type: "text", text, mentions: [] }]),
    ).toBe(text);
    expect(
      formatQueuedMessagePreview(
        [{ type: "text", text: text + "!", mentions: [] }],
        { truncate: false },
      ),
    ).toBe(text + "!");
  });

  it("truncates queued-message previews by display width", () => {
    expect(
      formatQueuedMessagePreview([
        { type: "text", text: "调".repeat(100), mentions: [] },
      ]),
    ).toBe(`${"调".repeat(68)}...`);
    expect(
      formatQueuedMessagePreview([
        { type: "text", text: "👨‍👩‍👧".repeat(100), mentions: [] },
      ]),
    ).toBe(`${"👨‍👩‍👧".repeat(68)}...`);
  });

  it("omits agent-only queued-message content when restoring a draft", () => {
    const draft = queuedInputToDraft([
      {
        type: "text",
        text: "Replying to this earlier message in the conversation:\n\nEarlier agent reply",
        mentions: [],
        visibility: "agent-only",
      },
      {
        type: "localFile",
        path: "/tmp/hidden.md",
        name: "hidden.md",
        visibility: "agent-only",
      },
      { type: "text", text: "What should I do next?", mentions: [] },
      {
        type: "localFile",
        path: "/tmp/visible.md",
        name: "visible.md",
        sizeBytes: 12,
      },
    ]);

    expect(draft).toEqual({
      text: "What should I do next?",
      mentions: [],
      attachments: [
        {
          type: "localFile",
          path: "/tmp/visible.md",
          name: "visible.md",
          sizeBytes: 12,
        },
      ],
    });
  });
});
