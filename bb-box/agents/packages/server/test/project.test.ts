import type { ChatMessage, ToolPart } from "@bb-box/agents-protocol";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import {
  activeEntries,
  projectChat,
  projectPast,
} from "../src/thread/project.ts";

let next = 1;
const entry = (
  kind: string,
  model?: unknown[],
  extra: object = {},
): EntryRecord =>
  ({
    id: next++,
    conversationId: "c",
    kind,
    model,
    ...extra,
  }) as unknown as EntryRecord;

const user = (text: string, timestamp: number) =>
  entry("pi.user", [
    { role: "user", content: [{ type: "text", text }], timestamp },
  ]);

const asking = (timestamp: number, calls: { id: string; name: string }[]) =>
  entry("pi.assistant", [
    {
      role: "assistant",
      content: calls.map((call) => ({
        type: "toolCall",
        ...call,
        arguments: {},
      })),
      provider: "test",
      model: "m",
      stopReason: "toolUse",
      timestamp,
      durationMs: 1_000,
    },
  ]);

const compaction = (timestamp?: number) =>
  entry("pi.compaction", [
    {
      role: "user",
      content: [{ type: "text", text: "<summary>…</summary>" }],
      ...(timestamp === undefined ? {} : { timestamp }),
    },
  ]);

const view = (entries: EntryRecord[], live?: object): ConversationView =>
  ({
    conversation: {},
    entries,
    docs: live === undefined ? {} : { "pi.live": live },
  }) as unknown as ConversationView;

const toolOf = (messages: ChatMessage[], id: string): ToolPart =>
  messages
    .flatMap((message) => message.parts)
    .find(
      (part): part is ToolPart =>
        part.type === "tool" && part.toolCallId === id,
    )!;

describe("a running tool call", () => {
  const entries = () => [
    user("Run it", 1_000),
    asking(2_000, [
      { id: "a", name: "bash" },
      { id: "b", name: "bash" },
    ]),
  ];
  const live = {
    run: { taskId: 1, inputs: [] },
    tools: [
      { callId: "a", name: "bash", status: "running", taskId: 11 },
      { callId: "b", name: "bash", status: "pending" },
    ],
  };

  it("says when it started, from the time its task began", () => {
    const state = projectChat(
      view(entries(), live),
      undefined,
      new Map([["a", 3_500]]),
    );
    const running = toolOf(state.messages, "a");
    expect(running.status).toBe("running");
    expect(running.startedAt).toBe(3_500);
    expect(running.endedAt).toBeUndefined();
    // One that has not started yet has no start.
    const waiting = toolOf(state.messages, "b");
    expect(waiting.status).toBe("pending");
    expect(waiting.startedAt).toBeUndefined();
  });

  it("is shown without a start when none is known", () => {
    const state = projectChat(view(entries(), live));
    expect(toolOf(state.messages, "a").status).toBe("running");
    expect(toolOf(state.messages, "a").startedAt).toBeUndefined();
  });
});

describe("the time of the compaction notice", () => {
  it("is the compaction's own when it begins the transcript", () => {
    const messages = projectPast([
      compaction(50_000),
      user("Older, kept", 40_000),
    ]);
    expect(messages[0]!.parts[0]).toMatchObject({
      type: "notice",
      kind: "compaction",
    });
    expect(messages[0]!.createdAt).toBe(50_000);
  });

  it("is the next entry's when the compaction has none", () => {
    const messages = projectPast([
      compaction(),
      user("Kept", 40_000),
      user("Later", 60_000),
    ]);
    expect(messages[0]!.createdAt).toBe(40_000);
    expect(messages.map((message) => message.createdAt)).toEqual([
      40_000, 40_000, 60_000,
    ]);
  });

  it("is never the start of the epoch while anything has a time", () => {
    const messages = projectChat(
      view([compaction(), user("Kept", 40_000)]),
    ).messages;
    expect(messages[0]!.createdAt).toBe(40_000);
  });

  it("still follows the one before it for an entry with no time later on", () => {
    const messages = projectPast([user("First", 10_000), compaction()]);
    expect(messages[1]!.createdAt).toBe(10_000);
  });
});

describe("the active transcript of a view's window", () => {
  it("is every entry while there is no head marker", () => {
    const entries = [user("a", 1), user("b", 2)];
    expect(activeEntries(entries)).toBe(entries);
  });

  it("starts at the newest head marker, then what it keeps and what came after it", () => {
    const old = user("old", 1);
    const kept = user("kept", 2);
    const first = entry("pi.compaction", [], { head: kept.id });
    const between = user("between", 3);
    const later = user("later", 4);
    const second = entry("pi.compaction", [], { head: between.id });
    const last = user("last", 5);
    // In entry order, as a window holds them: each marker in its place.
    expect(
      activeEntries([old, kept, first, between, later, second, last]),
    ).toEqual([second, between, later, last]);
    expect(activeEntries([old, kept, first, between])).toEqual([
      first,
      kept,
      between,
    ]);
  });

  it("is the marker and what follows after a fresh start", () => {
    const before = user("before", 1);
    const reset = entry("pi.reset", [], {});
    const fresh = { ...reset, head: reset.id } as EntryRecord;
    const after = user("after", 2);
    expect(activeEntries([before, fresh, after])).toEqual([fresh, after]);
  });
});
