import http from "node:http";
import https from "node:https";
import { once } from "node:events";
import net, { type AddressInfo } from "node:net";
import tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  createPluginRouteAllowlist,
  signedMachineProxyTarget,
  startMachineAuthProxy,
  type MachineAuthProxy,
} from "./machine-auth-proxy.js";

const proxies: MachineAuthProxy[] = [];
const servers: Array<http.Server | net.Server> = [];

async function listen(server: http.Server | net.Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

async function closeServer(server: http.Server | net.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

const TLS_PSK = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const TLS_PSK_OPTIONS = {
  ciphers: "PSK-AES128-GCM-SHA256",
  maxVersion: "TLSv1.2",
} as const;
const originalHttpsAgentOptions = { ...https.globalAgent.options };

function trustTlsPskUpstream(): void {
  Object.assign(https.globalAgent.options, {
    ...TLS_PSK_OPTIONS,
    pskCallback: () => ({ psk: TLS_PSK, identity: "test" }),
    checkServerIdentity: () => undefined,
  });
}

async function listenWithStalledTlsHandshakes(stalled: number): Promise<{
  port: number;
  connections: () => number;
  connected: (count: number) => Promise<void>;
  bodies: string[];
  destroy: () => void;
}> {
  const sockets = new Set<net.Socket>();
  const bodies: string[] = [];
  const app = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      bodies.push(body);
      response.end(`answered ${body}`);
    });
  });
  const tlsServer = tls.createServer({
    ...TLS_PSK_OPTIONS,
    pskCallback: () => TLS_PSK,
  });
  tlsServer.on("secureConnection", (socket) => app.emit("connection", socket));
  let connections = 0;
  const front = net.createServer((socket) => {
    connections += 1;
    front.emit("counted");
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    if (connections <= stalled) socket.resume();
    else tlsServer.emit("connection", socket);
  });
  const port = await listen(front);
  return {
    port,
    connections: () => connections,
    connected: async (count) => {
      while (connections < count) await once(front, "counted");
    },
    bodies,
    destroy: () => {
      for (const socket of sockets) socket.destroy();
    },
  };
}

function postThroughProxy(
  proxy: MachineAuthProxy,
  body: string,
): Promise<{ status: number | undefined; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${proxy.serverUrl}/api/v1/threads`,
      { method: "POST", agent: false },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, text }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

afterEach(async () => {
  vi.useRealTimers();
  for (const key of Object.keys(https.globalAgent.options)) {
    if (!(key in originalHttpsAgentOptions))
      delete (https.globalAgent.options as Record<string, unknown>)[key];
  }
  Object.assign(https.globalAgent.options, originalHttpsAgentOptions);
  https.globalAgent.destroy();
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
  await Promise.all(servers.splice(0).map(closeServer));
});

describe("startMachineAuthProxy", () => {
  it.each(["before headers", "during response", "during upload"])(
    "closes upstream when the client disconnects %s",
    async (phase) => {
      let upstreamResponse: http.ServerResponse | undefined;
      let upstreamSocket: net.Socket | undefined;
      let resolveReady: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve;
      });
      const upstream = http.createServer((request, response) => {
        upstreamResponse = response;
        upstreamSocket = request.socket;
        if (phase === "during response") {
          response.writeHead(200, { "content-length": 4 * 1024 * 1024 });
          response.write(Buffer.alloc(128 * 1024));
        } else if (phase === "during upload") {
          request.once("data", resolveReady);
        } else resolveReady();
      });
      const port = await listen(upstream);
      const proxy = await startMachineAuthProxy({
        target: () => ({
          url: `http://127.0.0.1:${port}`,
          headers: { "x-bb-connect-machine": "test-machine" },
        }),
      });
      proxies.push(proxy);
      const client = http.request(`${proxy.serverUrl}/models`, {
        method: phase === "during upload" ? "POST" : "GET",
        headers: phase === "during upload" ? { "content-length": 100_000 } : {},
      });
      client.on("error", () => undefined);
      client.on("response", (response) => response.once("data", resolveReady));
      if (phase === "during upload") client.write(Buffer.alloc(1024));
      else client.end();
      try {
        await ready;
        client.destroy();
        await expect
          .poll(() => upstreamSocket?.destroyed, { timeout: 1000 })
          .toBe(true);
        expect(() => upstreamResponse?.end("late response")).not.toThrow();
      } finally {
        client.destroy();
        upstreamResponse?.destroy();
        upstream.closeAllConnections();
      }
    },
  );

  it("preserves completed HTTP keepalive connections", async () => {
    let connections = 0;
    const upstream = http.createServer((_request, response) =>
      response.end("complete"),
    );
    upstream.on("connection", () => {
      connections += 1;
    });
    const port = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${port}`,
        headers: { "x-bb-connect-machine": "test-machine" },
      }),
    });
    proxies.push(proxy);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      for (let index = 0; index < 2; index += 1) {
        const body = await new Promise<string>((resolve, reject) => {
          http
            .get(`${proxy.serverUrl}/models`, { agent }, (response) => {
              let text = "";
              response.setEncoding("utf8");
              response.on("data", (chunk) => {
                text += chunk;
              });
              response.on("end", () => resolve(text));
              response.on("error", reject);
            })
            .on("error", reject);
        });
        expect(body).toBe("complete");
      }
      expect(connections).toBe(1);
    } finally {
      agent.destroy();
      upstream.closeAllConnections();
    }
  });

  it("follows the active route on each request with only that route's headers", async () => {
    const seen: Array<{ upstream: string; machine: string | undefined }> = [];
    const createUpstream = (name: string) =>
      http.createServer((request, response) => {
        const machine = request.headers["x-bb-connect-machine"];
        seen.push({
          upstream: name,
          machine: Array.isArray(machine) ? machine[0] : machine,
        });
        response.end(name);
      });
    const lanPort = await listen(createUpstream("lan"));
    const relayPort = await listen(createUpstream("relay"));
    let active = {
      url: `http://127.0.0.1:${lanPort}`,
      headers: {},
    };
    const proxy = await startMachineAuthProxy({ target: () => active });
    proxies.push(proxy);

    const first = await fetch(`${proxy.serverUrl}/api/v1/threads`);
    expect(await first.text()).toBe("lan");
    active = {
      url: `http://127.0.0.1:${relayPort}`,
      headers: { "x-bb-connect-machine": "bbcm_machine" },
    };
    const second = await fetch(`${proxy.serverUrl}/api/v1/threads`);
    expect(await second.text()).toBe("relay");

    expect(seen).toEqual([
      { upstream: "lan", machine: undefined },
      { upstream: "relay", machine: "bbcm_machine" },
    ]);
  });

  it.each(["upstream", "client"])(
    "contains a %s connection reset after a WebSocket upgrade",
    async (resetSide) => {
      const upstream = net.createServer((socket) => {
        socket.once("data", () => {
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
          );
          socket.once("data", () => socket.resetAndDestroy());
        });
      });
      const upstreamConnected = once(upstream, "connection");
      const upstreamPort = await listen(upstream);
      const proxy = await startMachineAuthProxy({
        target: () => ({
          url: `http://127.0.0.1:${upstreamPort}`,
          headers: { "x-bb-connect-machine": "bbcm_machine" },
        }),
      });
      proxies.push(proxy);
      const proxyUrl = new URL(proxy.serverUrl);
      const client = net.connect(Number(proxyUrl.port), proxyUrl.hostname);
      try {
        await once(client, "connect");
        client.write(
          `GET /ws HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
        );
        await once(client, "data");
        const [upstreamSocket] = await upstreamConnected;
        const upstreamClosed = once(upstreamSocket, "close");
        const closed = once(client, "close");
        if (resetSide === "upstream") {
          client.write("trigger reset");
        } else {
          client.resetAndDestroy();
        }
        await Promise.all([closed, upstreamClosed]);
        expect(client.destroyed).toBe(true);
      } finally {
        client.destroy();
      }
    },
  );

  it.each(["resets", "closes"])(
    "fails the caller's response when the upstream connection %s mid-body",
    async (drop) => {
      let dropUpstream = () => {};
      const upstream = http.createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write("data: first\n\n");
        dropUpstream = () => {
          if (drop === "resets") response.socket?.resetAndDestroy();
          else response.socket?.destroy();
        };
      });
      const upstreamPort = await listen(upstream);
      const proxy = await startMachineAuthProxy({
        target: () => ({
          url: `http://127.0.0.1:${upstreamPort}`,
          headers: {},
        }),
      });
      proxies.push(proxy);

      const response = await new Promise<http.IncomingMessage>(
        (resolve, reject) => {
          http.get(`${proxy.serverUrl}/stream`, resolve).on("error", reject);
        },
      );
      const closed = new Promise<void>((resolve) =>
        response.on("close", resolve),
      );
      response.on("error", () => {});
      response.once("data", () => dropUpstream());
      response.resume();
      await closed;

      expect(response.complete).toBe(false);
    },
  );

  it("forwards HTTP requests to the configured origin with authentication and caller headers", async () => {
    const upstream = http.createServer((request, response) => {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/api/v1/threads?state=open");
      expect(request.headers["x-bb-connect-machine"]).toBe("bbcm_machine");
      expect(request.headers["x-request-id"]).toBe("request-1");
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        expect(body).toBe("payload");
        response.writeHead(201, { "x-upstream": "yes" }).end("created");
      });
    });
    const upstreamPort = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${upstreamPort}`,
        headers: { "x-bb-connect-machine": "bbcm_machine" },
      }),
    });
    proxies.push(proxy);

    const response = await fetch(
      `${proxy.serverUrl}/api/v1/threads?state=open`,
      {
        method: "POST",
        headers: {
          "x-bb-connect-machine": "caller-must-not-override",
          "x-request-id": "request-1",
        },
        body: "payload",
      },
    );

    expect(response.status).toBe(201);
    expect(response.headers.get("x-upstream")).toBe("yes");
    await expect(response.text()).resolves.toBe("created");
  });

  it("streams multipart attachment bytes while adding the machine credential", async () => {
    const binary = new Uint8Array([0, 255, 1, 128, 42]);
    let resolveReceived: (() => void) | undefined;
    let rejectReceived: ((error: unknown) => void) | undefined;
    const received = new Promise<void>((resolve, reject) => {
      resolveReceived = resolve;
      rejectReceived = reject;
    });
    const upstream = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        void (async () => {
          expect(request.headers["x-bb-connect-machine"]).toBe(
            "bbcm_attachment_machine",
          );
          const contentType = request.headers["content-type"];
          expect(contentType).toMatch(/^multipart\/form-data; boundary=/u);
          const form = await new Response(Buffer.concat(chunks), {
            headers: { "content-type": contentType ?? "" },
          }).formData();
          const file = form.get("file");
          expect(file).toBeInstanceOf(File);
          if (!(file instanceof File)) {
            throw new Error("Expected proxied multipart file");
          }
          expect(file.name).toBe("payload.bin");
          expect(file.type).toBe("application/x-bb-test");
          expect(new Uint8Array(await file.arrayBuffer())).toEqual(binary);
          response.writeHead(201).end();
          resolveReceived?.();
        })().catch((error: unknown) => {
          response.writeHead(500).end();
          rejectReceived?.(error);
        });
      });
    });
    const upstreamPort = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${upstreamPort}`,
        headers: { "x-bb-connect-machine": "bbcm_attachment_machine" },
      }),
    });
    proxies.push(proxy);
    const form = new FormData();
    form.set(
      "file",
      new Blob([binary], { type: "application/x-bb-test" }),
      "payload.bin",
    );

    const response = await fetch(
      `${proxy.serverUrl}/api/v1/projects/proj_remote/attachments`,
      { body: form, method: "POST" },
    );

    await received;
    expect(response.status).toBe(201);
  });

  it("passes WebSocket upgrades through with machine authentication", async () => {
    const upstream = http.createServer();
    const websocketServer = new WebSocketServer({ noServer: true });
    upstream.on("upgrade", (request, socket, head) => {
      expect(request.headers["x-bb-connect-machine"]).toBe("bbcm_machine");
      websocketServer.handleUpgrade(request, socket, head, (websocket) => {
        websocketServer.emit("connection", websocket, request);
      });
    });
    websocketServer.on("connection", (socket) => {
      socket.on("message", (message: RawData) =>
        socket.send(message, () => socket.terminate()),
      );
    });
    const upstreamPort = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${upstreamPort}`,
        headers: { "x-bb-connect-machine": "bbcm_machine" },
      }),
    });
    proxies.push(proxy);

    const response = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(
        `${proxy.serverUrl.replace("http:", "ws:")}/ws/threads/thread-1/terminals/terminal-1`,
      );
      socket.once("open", () => socket.send("ping"));
      socket.once("message", (message: RawData) => {
        resolve(String(message));
        socket.terminate();
      });
      socket.once("error", reject);
    });

    expect(response).toBe("ping");
    websocketServer.close();
  });

  it("rejects absolute request targets and CONNECT without reaching upstream", async () => {
    let upstreamRequests = 0;
    const upstream = http.createServer((_request, response) => {
      upstreamRequests += 1;
      response.end();
    });
    const upstreamPort = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${upstreamPort}`,
        headers: { "x-bb-connect-machine": "bbcm_machine" },
      }),
    });
    proxies.push(proxy);
    const proxyUrl = new URL(proxy.serverUrl);

    const absoluteStatus = await new Promise<number | undefined>(
      (resolve, reject) => {
        const request = http.request(
          {
            host: proxyUrl.hostname,
            port: proxyUrl.port,
            path: "http://attacker.test/api/v1",
          },
          (response) => resolve(response.statusCode),
        );
        request.once("error", reject);
        request.end();
      },
    );
    const connectResponse = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(
        Number(proxyUrl.port),
        proxyUrl.hostname,
        () => {
          socket.write(
            "CONNECT attacker.test:443 HTTP/1.1\r\nHost: attacker.test:443\r\n\r\n",
          );
        },
      );
      socket.setEncoding("utf8");
      socket.once("data", (chunk) => resolve(String(chunk)));
      socket.once("error", reject);
    });

    expect(absoluteStatus).toBe(400);
    expect(connectResponse).toContain("405 Method Not Allowed");
    expect(upstreamRequests).toBe(0);
  });

  it("rejects browser-originated requests without reaching upstream", async () => {
    let upstreamRequests = 0;
    const upstream = http.createServer((_request, response) => {
      upstreamRequests += 1;
      response.end();
    });
    const upstreamPort = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${upstreamPort}`,
        headers: { "x-bb-connect-machine": "bbcm_machine" },
      }),
    });
    proxies.push(proxy);

    const browserHeaders: Array<Record<string, string>> = [
      { origin: "http://127.0.0.1:3009", "content-type": "text/plain" },
      { "sec-fetch-site": "cross-site" },
    ];
    for (const headers of browserHeaders) {
      const response = await fetch(`${proxy.serverUrl}/api/v1/threads`, {
        method: "POST",
        headers,
        body: "{}",
      });
      expect(response.status).toBe(403);
    }
    expect(upstreamRequests).toBe(0);

    const allowed = await fetch(`${proxy.serverUrl}/api/v1/threads`, {
      method: "POST",
      body: "{}",
    });
    expect(allowed.status).toBe(200);
    expect(upstreamRequests).toBe(1);
  });

  it("rejects a browser WebSocket handshake without reaching upstream", async () => {
    let upstreamUpgrades = 0;
    const upstream = http.createServer((_request, response) => response.end());
    upstream.on("upgrade", (_request, socket) => {
      upstreamUpgrades += 1;
      socket.destroy();
    });
    const upstreamPort = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${upstreamPort}`,
        headers: { "x-bb-connect-machine": "bbcm_machine" },
      }),
    });
    proxies.push(proxy);
    const proxyUrl = new URL(proxy.serverUrl);

    const handshake = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(
        Number(proxyUrl.port),
        proxyUrl.hostname,
        () => {
          socket.write(
            `GET /ws HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from("0123456789abcdef").toString("base64")}\r\nSec-WebSocket-Version: 13\r\nOrigin: http://127.0.0.1:3009\r\n\r\n`,
          );
        },
      );
      socket.setEncoding("utf8");
      socket.once("data", (chunk) => resolve(String(chunk)));
      socket.once("error", reject);
    });

    expect(handshake).toContain("403 Forbidden");
    expect(upstreamUpgrades).toBe(0);
  });

  it("rejects a rebound public Host without reaching upstream", async () => {
    let upstreamRequests = 0;
    const upstream = http.createServer((_request, response) => {
      upstreamRequests += 1;
      response.end();
    });
    const upstreamPort = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${upstreamPort}`,
        headers: { "x-bb-connect-machine": "bbcm_machine" },
      }),
    });
    proxies.push(proxy);
    const proxyUrl = new URL(proxy.serverUrl);

    async function statusForHost(host: string): Promise<number | undefined> {
      return await new Promise<number | undefined>((resolve, reject) => {
        const request = http.request(
          {
            host: proxyUrl.hostname,
            port: proxyUrl.port,
            path: "/api/v1/threads",
            headers: { host },
          },
          (response) => resolve(response.statusCode),
        );
        request.once("error", reject);
        request.end();
      });
    }

    expect(await statusForHost(`rebind.example:${proxyUrl.port}`)).toBe(403);
    expect(await statusForHost("127.0.0.1:1")).toBe(403);
    expect(upstreamRequests).toBe(0);

    for (const host of [
      `127.0.0.1:${proxyUrl.port}`,
      `localhost:${proxyUrl.port}`,
      `[::1]:${proxyUrl.port}`,
    ]) {
      expect(await statusForHost(host)).toBe(200);
    }
    expect(upstreamRequests).toBe(3);
  });

  it("retries on a new connection when the upstream TLS handshake never finishes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    trustTlsPskUpstream();
    const upstream = await listenWithStalledTlsHandshakes(1);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `https://127.0.0.1:${upstream.port}`,
        headers: {},
      }),
    });
    proxies.push(proxy);
    try {
      const response = postThroughProxy(proxy, "payload");
      await upstream.connected(1);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(upstream.connections()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);

      await expect(response).resolves.toEqual({
        status: 200,
        text: "answered payload",
      });
      expect(upstream.connections()).toBe(2);
      expect(upstream.bodies).toEqual(["payload"]);
    } finally {
      upstream.destroy();
    }
  });

  it("answers 504 after three upstream TLS handshakes never finish", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    trustTlsPskUpstream();
    const upstream = await listenWithStalledTlsHandshakes(Infinity);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `https://127.0.0.1:${upstream.port}`,
        headers: {},
      }),
    });
    proxies.push(proxy);
    try {
      const response = postThroughProxy(proxy, "payload");
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        await upstream.connected(attempt);
        await vi.advanceTimersByTimeAsync(10_000);
      }

      await expect(response).resolves.toEqual({ status: 504, text: "" });
      expect(upstream.connections()).toBe(3);
      expect(upstream.bodies).toEqual([]);
    } finally {
      upstream.destroy();
    }
  });

  it("rejects loudly when its loopback port cannot be bound", async () => {
    const occupied = net.createServer();
    const port = await listen(occupied);

    await expect(
      startMachineAuthProxy({
        target: () => ({
          url: "http://server.test",
          headers: { "x-bb-connect-machine": "bbcm_machine" },
        }),
        port,
      }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
  });
});

function requestThroughProxy(
  proxy: MachineAuthProxy,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number | undefined; text: string }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${proxy.serverUrl}${path}`,
      { method: "POST", agent: false, headers },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, text }),
        );
        response.on("error", reject);
      },
    );
    request.on("error", reject);
    request.end("{}");
  });
}

describe("createPluginRouteAllowlist", () => {
  it("admits plugin HTTP routes and allows exactly their paths", () => {
    const allowlist = createPluginRouteAllowlist();
    expect(
      allowlist.admit("/api/v1/plugins/bb--mcp-gateway/http/mcp?view=all"),
    ).toBe(true);
    expect(allowlist.allows("/api/v1/plugins/bb--mcp-gateway/http/mcp")).toBe(
      true,
    );
    expect(allowlist.allows("/api/v1/plugins/bb--mcp-gateway/http/mcp/x")).toBe(
      false,
    );
    expect(allowlist.allows("/api/v1/plugins/bb--mcp-gateway/http/other")).toBe(
      false,
    );
    expect(allowlist.allows("/api/v1/plugins/other/http/mcp")).toBe(false);
  });

  it.each([
    "/rpc",
    "/api/v1/threads",
    "/internal/plugins/x",
    "/api/v1/plugins/x/rpc/method",
    "/api/v1/plugins/x/http/",
    "/api/v1/plugins/x/http/../../threads",
    "/api/v1/plugins/x/http/%2E%2e/rpc",
    "/api/v1/plugins/x/http//mcp",
    "/api/v1/plugins//http/mcp",
  ])("refuses to admit %s", (serverPath) => {
    const allowlist = createPluginRouteAllowlist();
    expect(allowlist.admit(serverPath)).toBe(false);
    expect(allowlist.allows(serverPath)).toBe(false);
  });
});

describe("startMachineAuthProxy with a path allowlist", () => {
  async function scopedProxy(): Promise<{
    proxy: MachineAuthProxy;
    seen: Array<{
      path: string | undefined;
      authorization: string | undefined;
    }>;
  }> {
    const seen: Array<{
      path: string | undefined;
      authorization: string | undefined;
    }> = [];
    const upstream = http.createServer((request, response) => {
      seen.push({
        path: request.url,
        authorization: request.headers.authorization,
      });
      response.end("upstream");
    });
    const port = await listen(upstream);
    const allowlist = createPluginRouteAllowlist();
    allowlist.admit("/api/v1/plugins/gateway/http/mcp");
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${port}`,
        headers: { authorization: "Bearer host-key" },
      }),
      allowPath: allowlist.allows,
    });
    proxies.push(proxy);
    return { proxy, seen };
  }

  it("forwards an admitted route, query included, signed with the host key", async () => {
    const { proxy, seen } = await scopedProxy();
    await expect(
      requestThroughProxy(
        proxy,
        "/api/v1/plugins/gateway/http/mcp?connection=a",
      ),
    ).resolves.toEqual({ status: 200, text: "upstream" });
    expect(seen).toEqual([
      {
        path: "/api/v1/plugins/gateway/http/mcp?connection=a",
        authorization: "Bearer host-key",
      },
    ]);
  });

  it.each([
    "/rpc",
    "/api/v1/threads",
    "/internal/hosts",
    "/api/v1/plugins/other/http/mcp",
    "/api/v1/plugins/gateway/http/mcp/../../../threads",
    "/api/v1/plugins/gateway/http/oauth/callback",
  ])("answers 403 for %s without reaching upstream", async (path) => {
    const { proxy, seen } = await scopedProxy();
    await expect(requestThroughProxy(proxy, path)).resolves.toMatchObject({
      status: 403,
    });
    expect(seen).toEqual([]);
  });

  it("passes an event stream's headers on before its first event", async () => {
    const upstream = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
    });
    const port = await listen(upstream);
    const proxy = await startMachineAuthProxy({
      target: () => ({
        url: `http://127.0.0.1:${port}`,
        headers: { authorization: "Bearer host-key" },
      }),
    });
    proxies.push(proxy);
    const controller = new AbortController();
    try {
      const response = await fetch(`${proxy.serverUrl}/events`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");
    } finally {
      controller.abort();
      upstream.closeAllConnections();
    }
  });

  it("still rejects a browser request to an admitted route", async () => {
    const { proxy, seen } = await scopedProxy();
    await expect(
      requestThroughProxy(proxy, "/api/v1/plugins/gateway/http/mcp", {
        origin: "http://evil.test",
      }),
    ).resolves.toMatchObject({ status: 403 });
    expect(seen).toEqual([]);
  });

  it("rejects a WebSocket upgrade to a path it does not allow", async () => {
    const { proxy, seen } = await scopedProxy();
    const proxyUrl = new URL(proxy.serverUrl);
    const response = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(Number(proxyUrl.port), proxyUrl.hostname, () =>
        socket.write(
          `GET /ws HTTP/1.1\r\nHost: ${proxyUrl.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
        ),
      );
      socket.setEncoding("utf8");
      socket.once("data", (chunk) => resolve(String(chunk)));
      socket.once("error", reject);
    });
    expect(response).toContain("403 Forbidden");
    expect(seen).toEqual([]);
  });
});

describe("signedMachineProxyTarget", () => {
  const loopback = { url: "http://127.0.0.1:38886", headers: {} };

  it("leaves the route unsigned when agents can read the loopback server's local token", () => {
    expect(
      signedMachineProxyTarget({
        hostKey: "host-key",
        target: loopback,
        sharesServerDataDir: true,
      }),
    ).toEqual(loopback);
  });

  it("signs agents in with the host key when the daemon keeps its own data directory", () => {
    expect(
      signedMachineProxyTarget({
        hostKey: "host-key",
        target: loopback,
        sharesServerDataDir: false,
      }).headers,
    ).toEqual({ authorization: "Bearer host-key" });
  });

  it("signs agents' requests to a direct LAN or tailnet route with the host key", () => {
    expect(
      signedMachineProxyTarget({
        hostKey: "host-key",
        target: { url: "http://192.168.1.5:38886", headers: {} },
        sharesServerDataDir: true,
      }),
    ).toEqual({
      url: "http://192.168.1.5:38886",
      headers: { authorization: "Bearer host-key" },
    });
  });

  it("keeps the route's own credential alongside the host key", () => {
    expect(
      signedMachineProxyTarget({
        hostKey: "host-key",
        target: {
          url: "https://bee.getbb.app",
          headers: { "x-bb-connect-machine": "machine-credential" },
        },
        sharesServerDataDir: true,
      }).headers,
    ).toEqual({
      authorization: "Bearer host-key",
      "x-bb-connect-machine": "machine-credential",
    });
  });
});
