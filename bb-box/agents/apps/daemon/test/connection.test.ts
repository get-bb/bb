import { createServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { LIVENESS } from "@bb-box/agents-computers/liveness";
import {
  CONNECT_PATH,
  PING_FRAME,
  PONG_FRAME,
  SUPERSEDED_CLOSE_CODE,
} from "@bb-box/agents-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { keepConnected } from "../src/connection.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: () => boolean, withinMs = 4_000): Promise<void> {
  const by = Date.now() + withinMs;
  while (!what()) {
    if (Date.now() > by) throw new Error("It did not happen in time");
    await sleep(10);
  }
}

/** Everything a test opened, closed after it. */
const opened: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of opened.splice(0).reverse()) await close();
});

/**
 * A server as the daemon sees one: it takes the daemon's socket, answers its pings, and says at
 * the front door whether it has the daemon's connection. Each of the three can be changed, to be
 * a server that has gone wrong in one way.
 */
async function server() {
  const state = {
    /** Sockets taken, oldest first, and whether each has closed. */
    sockets: [] as { socket: WebSocket; closed: boolean; hello?: unknown }[],
    /** Whether pings are answered. */
    answering: true,
    /** What the front door says: an answer to the question, or a status that is none. */
    door: "has it" as "has it" | "does not have it" | number,
    /** How many times the front door was asked. */
    asked: 0,
    /** What an upgrade is answered with, when not with a socket. */
    refuseWith: undefined as number | undefined,
  };
  const sockets = new WebSocketServer({ noServer: true });
  const http: Server = createServer((request, response) => {
    if (
      request.url !== CONNECT_PATH ||
      request.headers.authorization !== "Bearer the-token"
    ) {
      response.writeHead(404).end();
      return;
    }
    state.asked++;
    if (typeof state.door === "number") {
      response.writeHead(state.door).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ online: state.door === "has it" }));
  });
  http.on("upgrade", (request: IncomingMessage, raw: Socket, head: Buffer) => {
    if (state.refuseWith !== undefined) {
      raw.end(
        `HTTP/1.1 ${state.refuseWith} Refused\r\nconnection: close\r\n\r\n`,
      );
      return;
    }
    sockets.handleUpgrade(request, raw, head, (socket) => {
      const taken: (typeof state.sockets)[number] = { socket, closed: false };
      state.sockets.push(taken);
      socket.on("close", () => (taken.closed = true));
      socket.on("message", (data) => {
        const text = data.toString();
        if (text === PING_FRAME) {
          if (state.answering) socket.send(PONG_FRAME);
          return;
        }
        taken.hello = JSON.parse(text);
      });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  opened.push(() => {
    for (const { socket } of state.sockets) socket.terminate();
    http.closeAllConnections();
    http.close();
  });
  const { port } = http.address() as { port: number };
  return { state, address: `http://127.0.0.1:${port}` };
}

/** The daemon's connection to a server, with waits short enough to test. */
function daemon(address: string, timings: Partial<typeof LIVENESS> = {}) {
  const stop = new AbortController();
  const lines: string[] = [];
  let opens = 0;
  const ended = keepConnected({
    server: address,
    token: "the-token",
    name: "test-box",
    hello: () => ({ t: "hello", version: "test" }),
    onSocket: () => {},
    onOpen: () => opens++,
    onFrame: () => {},
    log: (line) => lines.push(line),
    timings: {
      pingEveryMs: 60,
      answerWithinMs: 60,
      askEveryMs: 80,
      askWithinMs: 500,
      ...timings,
    },
    backoffMs: 20,
    signal: stop.signal,
  });
  opened.push(async () => {
    stop.abort();
    await ended;
  });
  return { lines, opens: () => opens, ended, stop: () => stop.abort() };
}

describe("the daemon's connection", () => {
  it("stays on a server that answers, and says who it is", async () => {
    const { state, address } = await server();
    const it = daemon(address);
    await until(() => state.sockets[0]?.hello !== undefined);
    expect(state.sockets[0]!.hello).toEqual({ t: "hello", version: "test" });
    // Long enough for several pings and several looks at the front door.
    await sleep(400);
    expect(state.asked).toBeGreaterThan(1);
    expect(state.sockets).toHaveLength(1);
    expect(it.opens()).toBe(1);
    expect(it.lines).toEqual([`Connected to ${address} as "test-box".`]);
  });

  it("dials again when its server goes silent without closing", async () => {
    const { state, address } = await server();
    const it = daemon(address);
    await until(() => it.opens() === 1);
    // The server stops: no answer to a ping, nothing read, nothing closed. To the daemon's
    // socket nothing has happened.
    state.answering = false;
    state.sockets[0]!.socket.pause();
    const stoppedAt = Date.now();
    await until(() => it.opens() === 2);
    // One ping interval, one wait for the answer, one wait before dialling: with the waits
    // above, well inside a second.
    expect(Date.now() - stoppedAt).toBeLessThan(1_000);
    expect(state.sockets).toHaveLength(2);
    expect(it.lines).toContain(
      `${address} stopped answering. Ending this connection to dial again.`,
    );
    expect(
      it.lines.filter((line) => line.startsWith("Connected")),
    ).toHaveLength(2);
  });

  it("is back within a minute of a silent server, with the waits it really has", () => {
    const firstBackoff = 1_000;
    expect(
      LIVENESS.pingEveryMs + LIVENESS.answerWithinMs + firstBackoff,
    ).toBeLessThan(60_000);
  });

  it("dials again when the address leads to a server that does not have its connection", async () => {
    const { state, address } = await server();
    const it = daemon(address);
    await until(() => it.opens() === 1);
    await sleep(200);
    expect(it.opens()).toBe(1);
    // What holds the socket goes on answering pings by rote, as the deployment develop.sh
    // moved away from did. The server at the address has never heard of the connection.
    state.door = "does not have it";
    await until(() => it.opens() === 2);
    expect(it.lines).toContain(
      `${address} does not have this connection. Ending it to dial again.`,
    );
  });

  it("takes a front door that does not answer the question as no evidence", async () => {
    const { state, address } = await server();
    const it = daemon(address);
    await until(() => it.opens() === 1);
    // A server too old to know the question, one being moved, one restarting, none at all.
    for (const status of [426, 503, 401, 500]) {
      state.door = status;
      const before = state.asked;
      await until(() => state.asked >= before + 2);
    }
    expect(it.opens()).toBe(1);
    expect(state.sockets).toHaveLength(1);
  });

  it("dials again when its server closes the connection as it shuts down", async () => {
    const { state, address } = await server();
    const it = daemon(address);
    await until(() => it.opens() === 1);
    state.sockets[0]!.socket.close(1001, "Server is shutting down");
    await until(() => it.opens() === 2);
    expect(it.lines).toContain("Disconnected. Reconnecting in 0s.");
  });

  it("does not wait for a server that takes the connection and never answers the upgrade", async () => {
    const taken: Socket[] = [];
    const tcp = createTcpServer((socket) => taken.push(socket));
    await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
    opened.push(() => {
      for (const socket of taken) socket.destroy();
      tcp.close();
    });
    const { port } = tcp.address() as { port: number };
    const it = daemon(`http://127.0.0.1:${port}`, { openWithinMs: 100 });
    await until(() => taken.length >= 3);
    expect(it.opens()).toBe(0);
    expect(
      it.lines.filter((line) => line.startsWith("Disconnected")).length,
    ).toBeGreaterThan(1);
  });

  it("keeps trying a server that refuses it, and stops for one that replaced it", async () => {
    const { state, address } = await server();
    state.refuseWith = 401;
    const it = daemon(address);
    await until(() => it.lines.length >= 3);
    expect(it.lines[0]).toMatch(
      /^The server refused this computer's token \(1 in a row\)/,
    );
    expect(it.lines[2]).toMatch(/\(3 in a row\)/);
    state.refuseWith = undefined;
    await until(() => it.opens() === 1);
    state.sockets[0]!.socket.close(
      SUPERSEDED_CLOSE_CODE,
      "Replaced by a newer connection",
    );
    expect(await it.ended).toBe("superseded");
  });
});
