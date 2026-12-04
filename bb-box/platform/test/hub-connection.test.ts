/**
 * The hub on a real HTTP connection (src/live/hub.ts): a replay is written in one go, so what a
 * reader can take depends on a real socket, which hub.test.ts's response does not have.
 */
import { Effect } from "effect";
import { once } from "node:events";
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { type EventConnection, Hub, type HubShape } from "../src/live/hub.ts";

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

const withHub = (body: (hub: HubShape) => Promise<void>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hub = yield* Hub;
      yield* Effect.promise(() => body(hub));
    }).pipe(Effect.provide(Hub.layer), Effect.scoped),
  );

/** A reader on a real connection: every event it has taken, and whether the connection ended. */
const reader = async (hub: HubShape) => {
  let connection: EventConnection | undefined;
  const server = createServer((_request, response) => {
    connection = hub.open(
      response,
      { memberId: "m", sessionId: "s", appId: "a" },
      {},
    );
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const events: Array<Record<string, unknown>> = [];
  const state = { ended: false };
  let buffered = "";
  const response: IncomingMessage = await new Promise((resolve, reject) => {
    request({ port, host: "127.0.0.1", method: "POST" }, resolve)
      .on("error", reject)
      .end();
  });
  response.setEncoding("utf8");
  response.on("data", (chunk: string) => {
    buffered += chunk;
    let end: number;
    while ((end = buffered.indexOf("\n\n")) >= 0) {
      const frame = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      if (frame.startsWith("data: ")) events.push(JSON.parse(frame.slice(6)));
    }
  });
  response.on("close", () => (state.ended = true));
  response.on("error", () => (state.ended = true));
  while (events.length === 0)
    await new Promise((resolve) => setTimeout(resolve, 5));
  return { connection: connection!, events, state };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

test("a replay bigger than a connection may hold unsent is PositionGone, and nothing is written", () =>
  withHub(async (hub) => {
    const from = hub.publish("api/big", { type: "m", n: 0 });
    const text = "x".repeat(40_000);
    for (let n = 1; n <= 50; n++)
      hub.publish("api/big", { type: "m", n, text });
    expect(hub.held().bytes).toBeLessThan(4 * 1024 * 1024); // all of it is kept

    const { connection, events, state } = await reader(hub);
    expect(events).toEqual([{ type: "open", connection: connection.id }]);
    expect(hub.subscribe(connection, "api/big", from)).toBe("PositionGone");
    await settle();
    // Nothing was written and the connection is open: the frame reads again, then subscribes.
    expect(events).toHaveLength(1);
    expect(state.ended).toBe(false);
    const fresh = hub.subscribe(connection, "api/big");
    expect(fresh).toEqual({ position: expect.any(String) });
    hub.publish("api/big", { type: "m", n: 51 });
    await settle();
    expect(
      events.map((event) => (event["event"] as { n?: number } | undefined)?.n),
    ).toEqual([undefined, 51]);
  }));

test("a replay that fits is delivered whole on a real connection, and the connection stays", () =>
  withHub(async (hub) => {
    const from = hub.publish("api/fits", { type: "m", n: 0 });
    const text = "x".repeat(40_000);
    for (let n = 1; n <= 10; n++)
      hub.publish("api/fits", { type: "m", n, text });

    const { connection, events, state } = await reader(hub);
    expect(hub.subscribe(connection, "api/fits", from)).toEqual({
      position: expect.any(String),
    });
    for (let waited = 0; events.length < 11 && waited < 5000; waited += 20) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(
      events.slice(1).map((event) => (event["event"] as { n: number }).n),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(state.ended).toBe(false);
  }));
