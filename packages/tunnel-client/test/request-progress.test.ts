import { EventEmitter, once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { expect, it, onTestFinished, vi } from "vitest";
import type { WebSocket } from "ws";
import { decodeFrame, encodeFrame, type Frame } from "@bb/tunnel-contract";
import { TunnelSession } from "../src/session.js";

const streamId = 42;

async function startUpload(method: string, handle: RequestListener) {
  const server = createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP");

  const replies: Frame[] = [];
  const tunnel = Object.assign(new EventEmitter(), {
    readyState: 1,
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
    headers: [],
    path: "/parts",
    hasBody: true,
  });
  return { session, send, replies };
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
