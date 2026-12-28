import { EventEmitter, once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { expect, it, onTestFinished, vi } from "vitest";
import type { WebSocket } from "ws";
import { decodeFrame, encodeFrame, type Frame } from "@bb/tunnel-contract";
import { TunnelSession } from "../src/session.js";

const streamId = 42;

async function startUpload(
  method: string,
  handle: RequestListener,
  headers: [string, string][] = [],
) {
  const server = createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP");

  const replies: Frame[] = [];
  const tunnel = Object.assign(new EventEmitter(), {
    readyState: 1,
    isPaused: false,
    pause() {
      tunnel.isPaused = true;
    },
    resume() {
      tunnel.isPaused = false;
      tunnel.emit("resumed");
    },
    bufferedAmount: 0,
    send(bytes: Uint8Array) {
      replies.push(decodeFrame(bytes));
    },
  });
  const session = new TunnelSession({
    tunnel: tunnel as unknown as WebSocket,
    log: { warn: vi.fn() },
    resolveOrigin: () => ({
      kind: "ok",
      resolved: {
        origin: `http://127.0.0.1:${address.port}`,
        publicOrigin: "https://share.example",
      },
    }),
  });
  onTestFinished(async () => {
    session.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const send = (frame: Frame) =>
    tunnel.emit("message", encodeFrame(frame), true);
  session.start();
  send({
    type: "open-http",
    streamId,
    method,
    headers,
    path: "/parts",
    hasBody: true,
  });
  return { session, send, replies, tunnel };
}

it.each(["DELETE", "GET", "PATCH", "POST", "PUT"])(
  "forwards the first part of a %s before the sender releases the rest",
  async (method) => {
    let received = "";
    const { send, replies } = await startUpload(method, (req, res) => {
      req.setEncoding("utf8");
      req.on("data", (part: string) => {
        received += part;
      });
      req.on("end", () => res.end());
    });
    send({ type: "body-chunk", streamId, data: Buffer.from("alpha") });
    await vi.waitFor(() => expect(received).toBe("alpha"));
    send({ type: "body-chunk", streamId, data: Buffer.from("-omega") });
    send({ type: "body-end", streamId });
    await vi.waitFor(() =>
      expect(replies.at(-1)).toEqual({ type: "body-end", streamId }),
    );
    expect(received).toBe("alpha-omega");
  },
);

it("returns an early rejection without waiting for any body frames", async () => {
  const { send, replies, session } = await startUpload("POST", (_req, res) => {
    res.writeHead(413);
    res.end();
  });
  await vi.waitFor(() =>
    expect(replies.at(-1)).toEqual({ type: "body-end", streamId }),
  );
  expect(replies[0]).toMatchObject({ type: "resp-head", status: 413 });
  expect(session.snapshot(Date.now()).openHttpStreams).toBe(0);
  send({ type: "body-chunk", streamId, data: Buffer.from("late") });
  send({ type: "body-end", streamId });
  expect(replies).toHaveLength(2);
});

it.each(["close-stream", "dispose"])(
  "aborts the pending local request on %s",
  async (action) => {
    const opened = vi.fn();
    const closed = vi.fn();
    const { send, session, replies } = await startUpload("PUT", (req) => {
      opened();
      req.on("close", closed);
    });
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    if (action === "dispose") session.dispose();
    else send({ type: "close-stream", streamId, code: 1000, reason: "cancel" });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(replies).toEqual([]);
  },
);

it.each(["DELETE", "GET", "PATCH", "POST", "PUT"])(
  "preserves a known byte count when a %s origin requires Content-Length",
  async (method) => {
    let received = "";
    const { send, replies } = await startUpload(
      method,
      (req, res) => {
        if (
          req.headers["content-length"] !== "7" ||
          req.headers["transfer-encoding"] !== undefined
        ) {
          res.writeHead(411).end();
          return;
        }
        req.setEncoding("utf8");
        req.on("data", (s: string) => {
          received += s;
        });
        req.on("end", () => res.end());
      },
      [
        ["Content-Length", "7"],
        ["TRANSFER-Encoding", "chunked"],
      ],
    );
    send({ type: "body-chunk", streamId, data: Buffer.from("alpha") });
    await vi.waitFor(() => expect(received).toBe("alpha"));
    send({ type: "body-chunk", streamId, data: Buffer.from("é") });
    send({ type: "body-end", streamId });
    await vi.waitFor(() =>
      expect(replies.at(-1)).toEqual({ type: "body-end", streamId }),
    );
    expect(replies[0]).toMatchObject({ type: "resp-head", status: 200 });
    expect(received).toBe("alphaé");
  },
);

it.each(["short", "long", "extra frame"])(
  "rejects incorrect upload length (%s) before completing it at the origin",
  async (mode) => {
    const completed = vi.fn();
    const { send, replies, session } = await startUpload(
      "PUT",
      (req, res) => {
        req.resume();
        req.on("end", () => {
          completed();
          res.end();
        });
      },
      [["content-length", "4"]],
    );
    send({
      type: "body-chunk",
      streamId,
      data: Buffer.from(
        mode === "short" ? "abc" : mode === "long" ? "abcde" : "abcd",
      ),
    });
    if (mode === "extra frame")
      send({ type: "body-chunk", streamId, data: Buffer.from("e") });
    send({ type: "body-end", streamId });
    await vi.waitFor(() =>
      expect(session.snapshot(Date.now()).openHttpStreams).toBe(0),
    );
    expect(replies).toMatchObject([{ type: "close-stream", streamId }]);
    expect(completed).not.toHaveBeenCalled();
  },
);

it.each(["-1", "4.0", "9007199254740992", "4, 4"])(
  "rejects invalid declared length %s",
  async (length) => {
    const opened = vi.fn();
    const { send, replies } = await startUpload("POST", opened, [
      ["content-length", length],
    ]);
    send({ type: "body-end", streamId });
    await vi.waitFor(() =>
      expect(replies).toMatchObject([{ type: "close-stream", streamId }]),
    );
    expect(opened).not.toHaveBeenCalled();
  },
);

it("isolates a stalled upload and still serves another request", async () => {
  const { send, replies, session } = await startUpload("POST", (req, res) => {
    if (req.url === "/small") {
      req.resume();
      req.on("end", () => res.end());
    } else req.pause();
  });
  const data = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 34; i++) send({ type: "body-chunk", streamId, data });
  await vi.waitFor(() =>
    expect(replies[0]).toMatchObject({
      type: "close-stream",
      streamId,
      reason: expect.stringContaining("backlog"),
    }),
  );
  send({
    type: "open-http",
    streamId: 2,
    method: "POST",
    headers: [],
    path: "/small",
    hasBody: true,
  });
  send({ type: "body-chunk", streamId: 2, data: Buffer.from("ok") });
  send({ type: "body-end", streamId: 2 });
  await vi.waitFor(() =>
    expect(replies.at(-1)).toEqual({ type: "body-end", streamId: 2 }),
  );
  expect(session.snapshot(Date.now()).openHttpStreams).toBe(0);
});

it("bounds concurrent upload backlog and returns the budget after cancellation", async () => {
  const { send, replies } = await startUpload("PUT", (req, res) => {
    if (req.url === "/drain") {
      req.resume();
      req.on("end", () => res.end());
    } else req.pause();
  });
  const data = Buffer.alloc(1024 * 1024);
  for (const id of [1, 2, 3]) {
    send({
      type: "open-http",
      streamId: id,
      method: "PUT",
      headers: [],
      path: "/hold",
      hasBody: true,
    });
    for (let i = 0; i < 24; i++)
      send({ type: "body-chunk", streamId: id, data });
  }
  await vi.waitFor(() =>
    expect(replies).toMatchObject([
      {
        type: "close-stream",
        streamId: 3,
        reason: expect.stringContaining("backlog"),
      },
    ]),
  );
  for (const id of [1, 2, streamId])
    send({ type: "close-stream", streamId: id, code: 1000, reason: "cancel" });
  await new Promise<void>((resolve) => setImmediate(resolve));
  send({
    type: "open-http",
    streamId: 4,
    method: "PUT",
    headers: [],
    path: "/drain",
    hasBody: true,
  });
  for (let i = 0; i < 24; i++) send({ type: "body-chunk", streamId: 4, data });
  send({ type: "body-end", streamId: 4 });
  await vi.waitFor(() =>
    expect(replies.at(-1)).toEqual({ type: "body-end", streamId: 4 }),
  );
});

it("limits the pause on a shared tunnel even when the origin never drains", async () => {
  const { send, tunnel, replies } = await startUpload("POST", (req) =>
    req.pause(),
  );
  const data = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < 12; i++) send({ type: "body-chunk", streamId, data });
  expect(tunnel.isPaused).toBe(true);
  await vi.waitFor(() => expect(tunnel.isPaused).toBe(false));
  expect(replies).toEqual([]);
  send({ type: "close-stream", streamId, code: 1000, reason: "cancel" });
});
it("rejects duplicate length headers before opening the request", async () => {
  const opened = vi.fn();
  const { replies } = await startUpload("POST", opened, [
    ["content-length", "1"],
    ["Content-Length", "1"],
  ]);
  expect(replies).toMatchObject([{ type: "close-stream", streamId }]);
  expect(opened).not.toHaveBeenCalled();
});

it("streams more than the backlog limit when the receiver makes progress", async () => {
  let received = 0;
  const data = Buffer.alloc(1024 * 1024);
  const size = data.length * 40;
  const { tunnel, send, replies } = await startUpload(
    "PUT",
    (req, res) => {
      req.on("data", (chunk: Buffer) => {
        received += chunk.byteLength;
      });
      req.on("end", () => res.end());
    },
    [["content-length", String(size)]],
  );
  for (let i = 0; i < 40; i++) {
    if (tunnel.isPaused) await once(tunnel, "resumed");
    send({ type: "body-chunk", streamId, data });
  }
  send({ type: "body-end", streamId });
  await vi.waitFor(() =>
    expect(replies.at(-1)).toEqual({ type: "body-end", streamId }),
  );
  expect(received).toBe(size);
  expect(tunnel.isPaused).toBe(false);
});
