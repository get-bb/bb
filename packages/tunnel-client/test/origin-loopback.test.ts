import { EventEmitter, once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket as NodeWebSocket } from "ws";
import { decodeFrame, encodeFrame, type Frame } from "@bb/tunnel-contract";
import { TunnelSession } from "../src/session.js";

class FakeTunnel extends EventEmitter {
  readonly readyState = 1;
  readonly frames: Frame[] = [];
  readonly terminate = vi.fn();

  send(data: Uint8Array): void {
    this.frames.push(decodeFrame(data));
  }
}

const NO_IPV6_LOOPBACK = "This machine has no ::1 address";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface LoopbackOrigin {
  port: number;
  headers: IncomingHttpHeaders[];
}

async function listen(
  host: "127.0.0.1" | "::1",
  port = 0,
): Promise<LoopbackOrigin | null> {
  const headers: IncomingHttpHeaders[] = [];
  const server: Server = createServer((request, response) => {
    headers.push(request.headers);
    response.end(host);
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("error", () => {});
  sockets.on("connection", (socket, request) => {
    headers.push(request.headers);
    socket.send(host);
  });
  server.listen(port, host);
  try {
    await once(server, "listening");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT") return null;
    throw error;
  }
  cleanups.push(async () => {
    for (const client of sockets.clients) client.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { port: (server.address() as AddressInfo).port, headers };
}

function openSession(port: number) {
  const tunnel = new FakeTunnel();
  const warnings: string[] = [];
  const session = new TunnelSession({
    tunnel: tunnel as unknown as NodeWebSocket,
    log: { warn: (message) => warnings.push(message) },
    resolveOrigin: () => ({
      kind: "ok",
      resolved: {
        origin: `http://127.0.0.1:${port}`,
        publicOrigin: "https://share.example",
        host: `127.0.0.1:${port}`,
      },
    }),
  });
  session.start();
  cleanups.push(async () => session.dispose());
  const open = async (
    streamId: number,
    type: "open-http" | "open-ws",
    target: string | undefined,
  ): Promise<string> => {
    const stream = { streamId, target, path: "/", headers: [] };
    tunnel.emit(
      "message",
      Buffer.from(
        encodeFrame(
          type === "open-http"
            ? { ...stream, type, method: "GET", hasBody: false }
            : { ...stream, type, protocols: [] },
        ),
      ),
      true,
    );
    return vi.waitFor(() => {
      for (const frame of tunnel.frames) {
        if (!("streamId" in frame) || frame.streamId !== streamId) continue;
        if (frame.type === "close-stream") return `closed: ${frame.reason}`;
        if (frame.type === "body-chunk" || frame.type === "ws-data")
          return Buffer.from(frame.data).toString();
      }
      throw new Error("no answer yet");
    });
  };
  return { open, warnings };
}

describe("shared port loopback addresses", () => {
  it.for(["open-http", "open-ws"] as const)(
    "reaches a server that listens only on ::1 (%s)",
    async (type, { skip }) => {
      const server = await listen("::1");
      if (server === null) return skip(NO_IPV6_LOOPBACK);
      const { open, warnings } = openSession(server.port);

      expect(await open(1, type, "shared")).toBe("::1");
      expect(server.headers[0]?.host).toBe(`127.0.0.1:${server.port}`);
      expect(warnings).toEqual([]);
    },
  );

  it("prefers 127.0.0.1 when both addresses have a server", async () => {
    const ipv4 = await listen("127.0.0.1");
    if (ipv4 === null) throw new Error("127.0.0.1 is not available");
    await listen("::1", ipv4.port);
    const { open } = openSession(ipv4.port);

    expect(await open(1, "open-http", "shared")).toBe("127.0.0.1");
    expect(await open(2, "open-ws", "shared")).toBe("127.0.0.1");
  });

  it("never sends a request for bb itself to ::1", async ({ skip }) => {
    const server = await listen("::1");
    if (server === null) return skip(NO_IPV6_LOOPBACK);
    const { open } = openSession(server.port);

    expect(await open(1, "open-http", undefined)).toContain(
      `ECONNREFUSED 127.0.0.1:${server.port}`,
    );
    expect(server.headers).toEqual([]);
  });
});
