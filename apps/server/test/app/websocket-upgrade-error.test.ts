import { EventEmitter, once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createConnection, type AddressInfo, type Socket } from "node:net";
import { PassThrough } from "node:stream";
import type { createNodeWebSocket } from "@hono/node-ws";
import { buildHostDaemonWebSocketProtocols } from "@bb/host-daemon-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createApp } from "../../src/server.js";
import { guardWebSocketUpgrade } from "../../src/ws/upgrade-error-guard.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function startRawServer(): Promise<{
  harness: TestAppHarness;
  port: number;
  server: Server;
  sockets: Socket[];
}> {
  const harness = await createTestAppHarness();
  const { closeWebSockets, injectWebSocket, pluginService } = createApp(
    harness.deps,
  );
  const sockets: Socket[] = [];
  const server = createServer((_request, response) => {
    response.statusCode = 404;
    response.end();
  });
  server.on("connection", (socket) => {
    sockets.push(socket);
  });
  injectWebSocket(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  harness.config.serverPort = address.port;
  cleanups.push(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    server.closeAllConnections();
    await closeWebSockets();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await pluginService.stop();
    await harness.cleanup();
  });
  return { harness, port: address.port, server, sockets };
}

function daemonUpgradeRequest(port: number): string {
  return [
    "GET /internal/ws?token=secret-token&sessionId=test HTTP/1.1",
    `Host: 127.0.0.1:${port}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    "Sec-WebSocket-Version: 13",
    `Sec-WebSocket-Protocol: ${buildHostDaemonWebSocketProtocols().join(", ")}`,
    "Authorization: Bearer test-token",
    "",
    "",
  ].join("\r\n");
}

describe("WebSocket upgrade socket error guard", () => {
  it("contains ECONNRESET on the raw upgrade socket during async upgrade handling without logging query tokens", async () => {
    const { harness, port, sockets } = await startRawServer();
    const debugSpy = vi.spyOn(harness.deps.logger, "debug");
    const enteredAuth = createDeferredPromise<void>();
    const releaseAuth = createDeferredPromise<null>();
    vi.spyOn(
      harness.deps.machineAuth,
      "verifyDaemonHostKey",
    ).mockImplementation(() => {
      enteredAuth.resolve();
      return releaseAuth.promise;
    });

    const client = createConnection({ host: "127.0.0.1", port });
    client.on("error", () => {});
    cleanups.push(async () => {
      client.destroy();
    });
    await once(client, "connect");
    client.write(daemonUpgradeRequest(port));

    await enteredAuth.promise;
    const serverSocket = sockets[0];
    expect(serverSocket).toBeDefined();
    if (serverSocket === undefined) return;

    expect(serverSocket.listenerCount("error")).toBeGreaterThan(0);
    const reset = Object.assign(new Error("read ECONNRESET"), {
      code: "ECONNRESET",
    });
    expect(() => serverSocket.emit("error", reset)).not.toThrow();
    expect(serverSocket.destroyed).toBe(true);
    const upgradeLogCall = debugSpy.mock.calls.find(
      (call) =>
        call[1] ===
        "WebSocket upgrade socket errored before handshake completed",
    );
    expect(upgradeLogCall?.[0]).toEqual({ err: reset, path: "/internal/ws" });
    expect(JSON.stringify(upgradeLogCall)).not.toContain("secret-token");

    releaseAuth.resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 25));
    client.destroy();

    const healthy = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          if (healthy.readyState === WebSocket.CLOSED) {
            resolve();
            return;
          }
          healthy.once("close", () => resolve());
          healthy.terminate();
        }),
    );
    await once(healthy, "open");
    const upgradedSocket = sockets[1];
    expect(upgradedSocket?.listenerCount("error")).toBe(1);
  });

  it("survives an OS-level TCP reset while an async WebSocket upgrade is pending", async () => {
    const { harness, port, sockets } = await startRawServer();
    const enteredAuth = createDeferredPromise<void>();
    const releaseAuth = createDeferredPromise<null>();
    vi.spyOn(
      harness.deps.machineAuth,
      "verifyDaemonHostKey",
    ).mockImplementation(() => {
      enteredAuth.resolve();
      return releaseAuth.promise;
    });

    const client = createConnection({ host: "127.0.0.1", port });
    client.on("error", () => {});
    cleanups.push(async () => {
      client.destroy();
    });
    await once(client, "connect");
    client.write(daemonUpgradeRequest(port));

    await enteredAuth.promise;
    const serverSocket = sockets[0];
    expect(serverSocket).toBeDefined();
    if (serverSocket === undefined) return;
    const closed = new Promise<void>((resolve) => {
      serverSocket.once("close", () => resolve());
    });
    client.resetAndDestroy();
    await closed;
    releaseAuth.resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 25));

    const healthy = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          if (healthy.readyState === WebSocket.CLOSED) {
            resolve();
            return;
          }
          healthy.once("close", () => resolve());
          healthy.terminate();
        }),
    );
    await once(healthy, "open");
    expect(healthy.readyState).toBe(WebSocket.OPEN);
  });

  it("removes both error and close pre-upgrade listeners once handshake completes", () => {
    const wss = new EventEmitter();
    const debug = vi.fn();
    const guarded = guardWebSocketUpgrade({
      injectWebSocket: () => {},
      logger: { debug },
      wss: wss as unknown as ReturnType<typeof createNodeWebSocket>["wss"],
    });
    const server = createServer();
    guarded(server);

    const request = {
      url: "/api/v1/plugins/ws?token=secret-token",
    } as IncomingMessage;
    const socket = new PassThrough();
    server.emit("upgrade", request, socket, Buffer.alloc(0));
    expect(socket.listenerCount("error")).toBe(1);
    expect(socket.listenerCount("close")).toBe(1);

    wss.emit("connection", {}, request);
    expect(socket.listenerCount("error")).toBe(0);
    expect(socket.listenerCount("close")).toBe(0);
    socket.destroy();
  });
});
