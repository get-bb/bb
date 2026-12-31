import { expect, it, vi } from "vitest";
import type { Api } from "./api";
import { createLive, describe, frames } from "./live";

function packet(value: object, flags = 0) {
  const body = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(5);
  head[0] = flags;
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}
const stream = (chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });

it("reads frames split anywhere and stops at the end marker", async () => {
  const bytes = Buffer.concat([
    packet({ rows: { agentId: "a" } }),
    packet({ heartbeat: {} }),
    packet({}, 2),
    packet({ rows: { agentId: "late" } }),
  ]);
  const chunks = [
    bytes.subarray(0, 3),
    bytes.subarray(3, 9),
    bytes.subarray(9),
  ];
  const seen = [];
  for await (const frame of frames(stream(chunks))) seen.push(frame);
  expect(seen).toEqual([{ rows: { agentId: "a" } }, {}]);
});

it("follows working and failed replies of linked bots only", async () => {
  const bot = {
    id: "a",
    name: "A",
    detail: null,
    shape: "blob" as const,
    color: null,
  };
  const binding = { bot, session: "", user: "u", team: null };
  let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
  const watch = vi.fn(
    async () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          feed = controller;
        },
      }),
  );
  const wake = vi.fn();
  const live = createLive({
    api: async () => ({ watch }) as unknown as Api,
    targets: () => [{ thread: "t", binding, cursor: "1:2" }],
    changed: () => {},
    wake,
  });
  live.tick();
  live.tick();
  await vi.waitFor(() => expect(feed).toBeDefined());
  expect(watch).toHaveBeenCalledTimes(1);
  const state = (isRunning: boolean) =>
    packet({
      agentState: {
        live: [
          {
            agentId: "a",
            isRunning,
            activity: {
              kind: "tool",
              tool: "SetStatus",
              detail: "is creating a game",
            },
          },
        ],
      },
    });
  feed?.enqueue(packet({ rows: { agentId: "stranger" } }));
  feed?.enqueue(state(true));
  await vi.waitFor(() =>
    expect(live.status("t")).toMatchObject({
      kind: "working",
      label: "Creating a game",
    }),
  );
  expect(wake).not.toHaveBeenCalled();
  live.replied("t");
  expect(live.status("t")).toMatchObject({ kind: "working" });
  feed?.enqueue(state(false));
  await vi.waitFor(() => expect(live.status("t")).toBeNull());
  expect(wake).toHaveBeenCalledWith("t");
  feed?.enqueue(packet({ turnFailed: { agentId: "a", summary: "No credit" } }));
  await vi.waitFor(() =>
    expect(live.status("t")).toEqual({ kind: "failed", message: "No credit" }),
  );
  live.delivered("t");
  expect(live.status("t")).toMatchObject({
    kind: "working",
    label: "Thinking",
  });
  live.stop();
  expect(live.status("t")).toBeNull();
});

it("shows only the status a bot wrote, never what a tool was given", () => {
  const label = (activity: object, isComposingMessage = false) =>
    describe({
      agentId: "a",
      isRunning: true,
      isComposingMessage,
      activity: { kind: "tool", tool: "", detail: "", ...activity },
    });
  expect(label({ tool: "SetStatus", detail: "is  checking mail" })).toBe(
    "Checking mail",
  );
  expect(label({ tool: "SetStatus", detail: "x".repeat(80) })).toHaveLength(60);
  expect(label({ tool: "Shell", detail: "curl -H secret" })).toBe("Working");
  expect(label({ kind: "thinking" })).toBe("Thinking");
  expect(label({ kind: "thinking" }, true)).toBe("Typing");
});
