import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { createConnection, type AddressInfo, type Socket } from "node:net";
import { buildHostDaemonWebSocketProtocols } from "@bb/host-daemon-contract";
import { createDeferredPromise } from "@bb/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createApp } from "../../src/server.js";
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

function upgradeRequest(
  port: number,
  target: string,
  extraHeaders: string[] = [],
): string {
  return [
    `GET ${target} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    "Sec-WebSocket-Version: 13",
    ...extraHeaders,
    "",
    "",
  ].join("\r\n");
}

function daemonUpgradeRequest(port: number): string {
  return upgradeRequest(port, "/internal/ws?sessionId=test", [
    `Sec-WebSocket-Protocol: ${buildHostDaemonWebSocketProtocols().join(", ")}`,
    "Authorization: Bearer test-token",
  ]);
}

async function expectWebSocketOpens(port: number): Promise<void> {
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
}

describe("WebSocket upgrade requests", () => {
  it("survives a TCP reset while an async upgrade is still authenticating", async () => {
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

    await expectWebSocketOpens(port);
  });

  it("answers an upgrade with an unparseable request target instead of crashing", async () => {
    const { port } = await startRawServer();
    const client = createConnection({ host: "127.0.0.1", port });
    cleanups.push(async () => {
      client.destroy();
    });
    await once(client, "connect");
    client.setEncoding("utf8");
    let response = "";
    client.on("data", (chunk: string) => {
      response += chunk;
    });
    client.write(upgradeRequest(port, "//["));
    await once(client, "close");

    expect(response).toMatch(/^HTTP\/1\.1 \d{3} /u);
    expect(response).not.toMatch(/^HTTP\/1\.1 101 /u);
    await expectWebSocketOpens(port);
  });
});
