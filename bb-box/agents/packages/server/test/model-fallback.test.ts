// A reply on which Anthropic's API falls back to another model after output has started. The
// API keeps the partial, marks the boundary with a `fallback` block and continues on the same
// stream; pi-ai 1.2.0 failed such a reply ("unsupported mid-output model fallback"), which is
// what `patches/@earendil-works__pi-ai@1.3.0.patch` changes. The stream here is the wire shape
// the API documents, served by a `fetch` of the test's own: no request leaves the machine.
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { describe, expect, it } from "vitest";

type Wire = Record<string, unknown> & { type: string };
const served = (events: Wire[]) =>
  (async () =>
    new Response(
      events
        .map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join(""),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    )) as unknown as typeof fetch;

const start: Wire = {
  type: "message_start",
  message: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-fable-5",
    content: [],
    stop_reason: null,
    usage: { input_tokens: 10, output_tokens: 0 },
  },
};
const fallback = (index: number): Wire[] => [
  {
    type: "content_block_start",
    index,
    content_block: {
      type: "fallback",
      from: { model: "claude-fable-5" },
      to: { model: "claude-opus-4-8" },
    },
  },
  { type: "content_block_stop", index },
];
const text = (index: number, said: string): Wire[] => [
  {
    type: "content_block_start",
    index,
    content_block: { type: "text", text: "" },
  },
  {
    type: "content_block_delta",
    index,
    delta: { type: "text_delta", text: said },
  },
  { type: "content_block_stop", index },
];
const end = (reason: string): Wire[] => [
  {
    type: "message_delta",
    delta: { stop_reason: reason, stop_sequence: null },
    usage: { output_tokens: 12 },
  },
  { type: "message_stop" },
];

async function reply(events: Wire[]) {
  const models = createModels();
  models.setProvider(anthropicProvider());
  const model = models.getModel("anthropic", "claude-fable-5")!;
  const stream = models.streamSimple(
    model,
    { messages: [{ role: "user", content: "hello", timestamp: 0 }] },
    { apiKey: "test-key", fetch: served(events) } as never,
  );
  const seen: string[] = [];
  for await (const event of stream) seen.push(event.type);
  return { message: await stream.result(), seen };
}

describe("a model fallback after output has started", () => {
  it("continues the reply: thinking from before the boundary is dropped, what follows is the answer", async () => {
    const { message, seen } = await reply([
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "", signature: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "thinking_delta",
          thinking: "Looking at what the tool returned, I",
        },
      },
      ...fallback(1),
      ...text(2, "Here is the answer."),
      ...end("end_turn"),
    ]);
    expect(message.errorMessage).toBeUndefined();
    expect(message.stopReason).toBe("stop");
    expect(message.content).toEqual([
      { type: "text", text: "Here is the answer." },
    ]);
    expect(message.responseModel).toBe("claude-opus-4-8");
    expect(seen).not.toContain("error");
  });

  it("keeps text from before the boundary and drops a tool call from before it; a call after it is the reply's", async () => {
    const { message } = await reply([
      start,
      ...text(0, "I will look. "),
      {
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "tool_use",
          id: "toolu_before",
          name: "bash",
          input: {},
        },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"command":"ls' },
      },
      ...fallback(2),
      ...text(3, "Continuing."),
      {
        type: "content_block_start",
        index: 4,
        content_block: {
          type: "tool_use",
          id: "toolu_after",
          name: "bash",
          input: {},
        },
      },
      {
        type: "content_block_delta",
        index: 4,
        delta: { type: "input_json_delta", partial_json: '{"command":"pwd"}' },
      },
      { type: "content_block_stop", index: 4 },
      ...end("tool_use"),
    ]);
    expect(message.errorMessage).toBeUndefined();
    expect(message.stopReason).toBe("toolUse");
    expect(message.content).toMatchObject([
      { type: "text", text: "I will look. " },
      { type: "text", text: "Continuing." },
      {
        type: "toolCall",
        id: "toolu_after",
        name: "bash",
        arguments: { command: "pwd" },
      },
    ]);
    expect(message.content).toHaveLength(3);
    // Nothing of the stream's own bookkeeping is left on what is kept.
    expect(JSON.stringify(message.content)).not.toContain("partialJson");
    expect(message.content.every((block) => !("index" in block))).toBe(true);
  });

  it("is as before when the fallback comes first: nothing is dropped", async () => {
    const { message } = await reply([
      start,
      ...fallback(0),
      ...text(1, "From the start."),
      ...end("end_turn"),
    ]);
    expect(message.errorMessage).toBeUndefined();
    expect(message.content).toEqual([
      { type: "text", text: "From the start." },
    ]);
  });
});
