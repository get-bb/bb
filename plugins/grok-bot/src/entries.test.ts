import { expect, it } from "vitest";
import { readEntry } from "./entries";

const row = (extra: object) => ({ id: "row", timestampMs: 5, ...extra });
const widget = (extra: object = {}, entry: object = {}) =>
  readEntry(
    row({
      kind: "send-message",
      message: {
        type: "widget",
        widget: {
          prompt: "Which one?",
          options: [{ label: "Tea", value: "t" }, { label: "Coffee" }],
          ...extra,
        },
      },
      ...entry,
    }),
  );

it("reads both sides of a conversation", () => {
  expect(
    readEntry(
      row({
        kind: "message",
        role: "user",
        content: "Hi",
        isStreaming: false,
        clientNonce: "n1",
        reactions: [
          { by: "bot", emoji: "👍" },
          { by: "bot", emoji: "not emoji" },
        ],
      }),
    ),
  ).toMatchObject({
    mine: true,
    text: "Hi",
    at: 5,
    nonce: "n1",
    reactions: ["👍"],
    attachments: null,
  });
  expect(
    readEntry(
      row({
        kind: "send-message",
        message: { type: "text", content: "Hello" },
      }),
    ),
  ).toMatchObject({ mine: false, text: "Hello" });
});

it("waits for unfinished rows and leaves out internal ones", () => {
  const streaming = { role: "assistant", content: "Hel", isStreaming: true };
  expect(readEntry(row({ kind: "message", ...streaming }))).toBe("wait");
  for (const hidden of [
    { kind: "tool-call", name: "shell", status: "done" },
    { kind: "event", event: { type: "mcp-call" } },
    { kind: "message", role: "user", content: "x", fromAgent: { id: "a" } },
    { kind: "message", role: "user", content: "x", suppressed: "quiet-wake" },
    { kind: "something-new" },
  ])
    expect(readEntry(row(hidden))).toBeNull();
  expect(readEntry("nonsense")).toBeNull();
});

it("keeps signed URLs and folders out of file names", () => {
  const url = "https://files.example/private/a.png?signature=secret";
  const message = readEntry(
    row({ kind: "send-message", message: { type: "attachment", url } }),
  );
  if (!message || message === "wait") throw new Error("Expected a message");
  expect(message.attachments?.files).toEqual([
    { id: "0", name: "a.png", preview: true },
  ]);
  expect(message.paths).toEqual([url]);
  expect(JSON.stringify(message.attachments) + message.text).not.toContain(
    "secret",
  );
});

it("offers plain choices and shows how they were answered", () => {
  expect(widget()).toMatchObject({
    values: ["t", "Coffee"],
    attachments: { picker: { answer: null, open: true } },
  });
  expect(widget({}, { respondedValue: "t" })).toMatchObject({
    attachments: { picker: { answer: "Tea", open: false } },
  });
  expect(widget({}, { widgetDismissed: true })).toMatchObject({
    attachments: { picker: { answer: null, open: false } },
  });
});

it("never offers purchases, bookings or cards as choices", () => {
  for (const extra of [
    { order: { orderId: "1" } },
    { flightChange: {} },
    { flightCancel: {} },
    { mcp: {} },
    { multiSelect: true },
  ])
    expect(widget(extra)).toMatchObject({
      attachments: null,
      values: [],
      text: expect.stringContaining("Answer this request in Grok Bot"),
    });
  expect(
    readEntry(
      row({
        kind: "send-message",
        message: { type: "virtual-card-approval", approval: {} },
      }),
    ),
  ).toMatchObject({ text: "_Open this virtual card approval in Grok Bot._" });
});

it("offers plain approvals with the whole request, and leaves the rest to Grok Bot", () => {
  const ask = (change: object) =>
    readEntry(
      row({
        kind: "send-message",
        message: {
          type: "auto-review-approval",
          approval: {
            requestId: "r1",
            surface: "mcp",
            summary: "List threads",
            summaryCopy: { kind: "mcp", params: {} },
            reason: "The user requires approving every call to this tool.",
            status: "pending",
            command: "Use Bb tool read with {…[9 chars omitted]…}",
            fullRequest: "Bb read {}",
            toolSetting: { serverId: "1", serverName: "Bb", toolName: "read" },
            ...change,
          },
        },
      }),
    );
  expect(ask({})).toMatchObject({
    text: "Approval needed: List threads",
    values: ["r1"],
    attachments: {
      approval: {
        source: "Bb · read",
        request: "Bb read {}",
        status: "pending",
      },
    },
  });
  expect(ask({ status: "something-new" })).toMatchObject({
    attachments: { approval: { status: null } },
  });
  for (const change of [
    { summaryCopy: { kind: "uber_courier_checkout" } },
    { summaryCopy: { kind: "mcp_elicitation" } },
    { fullRequest: null, command: null },
    { fullRequest: "x".repeat(60_000) },
  ])
    expect(ask(change)).toMatchObject({
      attachments: null,
      values: [],
      text: expect.stringContaining("Answer this approval in Grok Bot"),
    });
});
