import { once } from "node:events";
import { Agent, request, Server } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { loadServerConfig } from "@bb/config/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeHttpListener,
  startHttpListener,
} from "../../src/start-server.js";

const COMMON_PROXY_IDLE_TIMEOUT_MS = 60_000;
const SHUTDOWN_DEADLINE_MS = 5_000;

const openServers: Server[] = [];
const openAgents: Agent[] = [];

async function listen(
  fetch: () => Response | Promise<Response> = () => new Response("ok"),
): Promise<Server> {
  const serverConfig = loadServerConfig({
    env: {
      BB_DATA_DIR: "/tmp/bb-server-keep-alive-test",
      BB_HOST_DAEMON_PORT: "49162",
      BB_SERVER_PORT: "49161",
      NODE_ENV: "development",
    },
  });
  const server = startHttpListener({
    fetch,
    serverConfig: { ...serverConfig, BB_SERVER_PORT: 0 },
  });
  if (!(server instanceof Server)) {
    throw new Error("Expected an HTTP/1.1 server");
  }
  openServers.push(server);
  if (!server.listening) {
    await once(server, "listening");
  }
  return server;
}

function keepAliveGet(
  server: Server,
): Promise<{ body: string; keepAlive: string | undefined }> {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected a TCP listener");
  }
  const agent = new Agent({ keepAlive: true });
  openAgents.push(agent);
  return new Promise((resolveResponse, rejectResponse) => {
    const req = request(
      { agent, host: "127.0.0.1", port: address.port },
      (response) => {
        const header = response.headers["keep-alive"];
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolveResponse({
            body,
            keepAlive: typeof header === "string" ? header : undefined,
          }),
        );
      },
    );
    req.on("error", rejectResponse);
    req.end();
  });
}

afterEach(async () => {
  for (const agent of openAgents.splice(0)) {
    agent.destroy();
  }
  for (const server of openServers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
  }
});

describe("server HTTP listener keep-alive", () => {
  it("keeps idle connections open longer than reverse proxies reuse them", async () => {
    const server = await listen();

    expect(server.keepAliveTimeout).toBeGreaterThan(
      COMMON_PROXY_IDLE_TIMEOUT_MS,
    );
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
    expect(server.requestTimeout).toBeGreaterThanOrEqual(server.headersTimeout);
  });

  it("advertises the longer idle timeout to keep-alive clients", async () => {
    const server = await listen();

    const { keepAlive } = await keepAliveGet(server);

    const advertisedSeconds = Number(keepAlive?.match(/^timeout=(\d+)$/)?.[1]);
    expect(advertisedSeconds * 1000).toBeGreaterThan(
      COMMON_PROXY_IDLE_TIMEOUT_MS,
    );
  });

  it("stops without waiting out the idle timeout of a request answered during shutdown", async () => {
    let markRequestStarted = () => {};
    const requestStarted = new Promise<void>((resolveStarted) => {
      markRequestStarted = resolveStarted;
    });
    const server = await listen(async () => {
      markRequestStarted();
      await delay(200);
      return new Response("ok");
    });
    const response = keepAliveGet(server);
    await requestStarted;

    const closed = await Promise.race([
      closeHttpListener(server).then(() => "closed"),
      delay(SHUTDOWN_DEADLINE_MS, "still open"),
    ]);

    expect(closed).toBe("closed");
    await expect(response).resolves.toMatchObject({ body: "ok" });
  });
});
