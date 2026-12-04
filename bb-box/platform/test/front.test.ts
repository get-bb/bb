/**
 * The front door (src/live/front.ts) at its edges: nothing a request holds stops the platform,
 * every Node event that carries a request goes through it, what one sign-in may hold open, and
 * what passes through a raw route (docs/protocol/3-live.md). Against a real platform running
 * hello and the echo fixture.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect } from "node:net";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { catalogOf } from "@bb-box/app-kit";
import { openSandbox, sizeOf, takeEvents } from "../src/live/front.ts";
import { isOpen, openEvents } from "./events.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  helloApp,
  type Person,
  portBase,
  raw,
  type Running,
  withTwo,
} from "./platform.ts";
import { echoApi } from "./fixtures/apps/echo/api.ts";

let platform: Running;
let ada: Person;
let bea: Person;
let ws: string;
const tokens: Record<string, string> = {};
let helloAppToken: string;

/** The BB_APP_TOKEN a backend process was started with. */
const appTokenOf = (pid: number) =>
  readFileSync(`/proc/${pid}/environ`, "utf8")
    .split("\0")
    .find((entry) => entry.startsWith("BB_APP_TOKEN="))!
    .slice("BB_APP_TOKEN=".length);

beforeAll(async () => {
  ({
    platform,
    ada,
    bea,
    workspace: ws,
  } = await withTwo({
    apps: appsDir(helloApp, fixture("apps", "echo")),
  }));
  await platform.waitFor(/\[hello\] ready/);
  await platform.waitFor(/\[echo\] ready/);
  for (const app of ["hello", "echo"]) {
    tokens[`ada:${app}`] = await ada.frameToken(app);
    tokens[`bea:${app}`] = await bea.frameToken(app);
  }
  const stats = await frameCall(
    platform.url,
    tokens["ada:hello"],
    `/api/w/${ws}/app.bb.hello/internal.stats`,
  );
  helloAppToken = appTokenOf(stats.body.pid);
});
afterAll(cleanUp);

const rawPath = (app: string, rest: string) => `/api/w/${ws}/raw/${app}${rest}`;
const stillUp = async () => {
  const answer = await frameCall(
    platform.url,
    tokens["ada:hello"],
    `/api/w/${ws}/app.bb.hello/whoami`,
  );
  expect(answer.status).toBe(200);
};

/** Sends `text` on a new TCP connection and gives back everything until it closes. */
const exchange = (text: string | Buffer, waitMs = 3000) =>
  new Promise<string>((resolve) => {
    const socket = connect(platform.port, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk) => (received += chunk.toString("latin1")));
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(received));
    socket.on("connect", () => socket.write(text));
    setTimeout(() => {
      socket.destroy();
      resolve(received);
    }, waitMs).unref();
  });

/** An upgrade request's text, with what a browser sends unless `headers` says otherwise. */
const upgradeText = (
  path: string,
  headers: Record<string, string | undefined> = {},
  method = "GET",
  body = "",
) => {
  const all: Record<string, string | undefined> = {
    host: `127.0.0.1:${platform.port}`,
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-key": randomBytes(16).toString("base64"),
    "sec-websocket-version": "13",
    "sec-websocket-protocol": `bb.v1, bb.token.${tokens["ada:echo"]}`,
    ...headers,
  };
  const lines = Object.entries(all)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}: ${value}`);
  return `${method} ${path} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n${body}`;
};
const statusOf = (answer: string) => answer.split("\r\n")[0];
const headersOf = (answer: string) =>
  answer
    .split("\r\n\r\n")[0]!
    .split("\r\n")
    .slice(1)
    .map((line) => line.toLowerCase());

test("an open route's limit is said exactly", () => {
  expect(sizeOf(1024 * 1024)).toBe("1 MB");
  expect(sizeOf(26214400)).toBe("25 MB");
  expect(sizeOf(1536 * 1024)).toBe("1536 KB");
  expect(sizeOf(1000)).toBe("1000 bytes");
  expect(sizeOf(1)).toBe("1 byte");
});

describe("nothing a request holds stops the platform", () => {
  test("a handler that throws, now or later, ends its own request with a 500", async () => {
    const quiet = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const server: Server = createServer((_, response) =>
      response.end("passed on"),
    );
    // Node emits upgrade only to a server that listens for it, as Effect's does.
    server.on("upgrade", (_, socket) => socket.destroy());
    takeEvents(server, {
      request: (_event, request, _response, safe) => {
        if (request.url === "/now") throw new Error("thrown at once");
        if (request.url !== "/later") return false;
        request.on(
          "data",
          safe(() => {
            throw new Error("thrown from a callback");
          }),
        );
        return true;
      },
      upgrade: () => {
        throw new Error("thrown from an upgrade");
      },
    });
    await new Promise<void>((resolve) =>
      server.listen(portBase + 54, "127.0.0.1", resolve),
    );
    try {
      const port = portBase + 54;
      const now = await raw(port, "GET", "/now");
      expect(now.status).toBe(500);
      expect(now.body.error.name).toBe("Failed");
      const later = await raw(port, "POST", "/later", {}, "a body");
      expect(later.status).toBe(500);
      const upgrade = await new Promise<string>((resolve) => {
        const socket = connect(port, "127.0.0.1");
        let text = "";
        socket.on("data", (chunk) => (text += chunk));
        socket.on("close", () => resolve(text));
        socket.on("error", () => undefined);
        socket.write(
          "GET /x HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n",
        );
      });
      expect(upgrade).toBe("");
      expect((await raw(port, "GET", "/other")).body).toEqual({
        text: "passed on",
      });
      expect(quiet).toHaveBeenCalledTimes(3);
    } finally {
      quiet.mockRestore();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("a request to an open route that fails inside the platform gets an open route's 500", async () => {
    const quiet = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const server: Server = createServer((_, response) =>
      response.end("passed on"),
    );
    takeEvents(server, {
      request: () => {
        throw new Error("thrown at once");
      },
      upgrade: () => undefined,
    });
    await new Promise<void>((resolve) =>
      server.listen(portBase + 54, "127.0.0.1", resolve),
    );
    try {
      const at = `http://127.0.0.1:${portBase + 54}`;
      const failed = await fetch(`${at}/open/door/pictures/x`);
      expect(failed.status).toBe(500);
      expect(failed.headers.get("content-security-policy")).toBe(openSandbox);
      expect(failed.headers.get("x-content-type-options")).toBe("nosniff");
      expect(failed.headers.get("access-control-allow-origin")).toBeNull();
      // Anywhere else, the API's.
      const other = await fetch(`${at}/api/w/x/raw/y`);
      expect(other.status).toBe(500);
      expect(other.headers.get("access-control-allow-origin")).toBe("*");
    } finally {
      quiet.mockRestore();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("publish: a topic that is not a string, and other hostile items", async () => {
    const publish = (body: string, type = "application/json") =>
      raw(
        platform.port,
        "POST",
        "/bb/publish",
        { authorization: `Bearer ${helloAppToken}`, "content-type": type },
        body,
      );
    const hostile = await publish(
      '{"topic":{"toString":1},"event":{"type":"x"}}',
    );
    expect(hostile.status).toBe(400);
    expect(hostile.body.error).toMatchObject({
      name: "InvalidInput",
      message: "An item's topic must be a string.",
    });
    await stillUp();
    for (const body of [
      '{"topic":["counter"],"event":{"type":"x"}}',
      '{"topic":"__proto__","event":{"type":"x"}}',
      '{"topic":"toString","event":{"type":"x"}}',
      "[]",
      "null",
      '{"topic":"counter","event":{"type":{"toString":1}}}',
      '{"topic":"counter","key":{"toString":1},"event":{"type":"x"}}',
    ]) {
      expect((await publish(body)).status, body).toBeGreaterThanOrEqual(400);
    }
    expect(
      (await publish('{"topic":{"toString":1}}\n', "application/x-ndjson"))
        .status,
    ).toBe(400);
    await stillUp();
  });

  test("events, raw and upgrades: hostile requests are refused and the platform stays up", async () => {
    const answers = await Promise.all([
      exchange(
        `POST /api/w/${ws}/events HTTP/1.1\r\nHost: 127.0.0.1:${platform.port}\r\n` +
          `Authorization: Bearer ${tokens["ada:hello"]}\r\nTransfer-Encoding: chunked\r\n\r\n` +
          "5\r\nhello\r\n0\r\n\r\n",
        1000,
      ),
      exchange(
        `GET ${rawPath("echo", "/echo/request")} HTTP/1.1\r\nHost: 127.0.0.1:${platform.port}\r\n` +
          `Authorization: Bearer ${tokens["ada:echo"]}\r\nConnection: close, host, authorization, constructor\r\n\r\n`,
      ),
      exchange(
        upgradeText(rawPath("echo", "/echo"), {
          "sec-websocket-protocol": "bb.v1, bb.token.",
        }),
      ),
      exchange(
        upgradeText(rawPath("echo", "/echo"), {
          "sec-websocket-key": "=".repeat(24),
        }),
      ),
      exchange(upgradeText(`/api/w/${ws}/events`)),
      exchange(upgradeText("/shell/me")),
    ]);
    expect(statusOf(answers[0]!)).toMatch(/^HTTP\/1\.1 400/);
    expect(statusOf(answers[1]!)).toMatch(/^HTTP\/1\.1 200/);
    expect(statusOf(answers[2]!)).toMatch(/^HTTP\/1\.1 401/);
    expect(statusOf(answers[3]!)).toMatch(/^HTTP\/1\.1 400/);
    expect(statusOf(answers[4]!)).toMatch(/^HTTP\/1\.1 404/);
    expect(statusOf(answers[5]!)).toMatch(/^HTTP\/1\.1 404/);
    await stillUp();
  });
});

describe("every event that carries a request goes through the front door", () => {
  /** A request with `Expect: 100-continue` whose body is sent only once `100` has come. */
  const expecting = (
    path: string,
    headers: Record<string, string>,
    body: string,
  ) =>
    new Promise<{ status: number; body: any; continued: boolean }>(
      (resolve, reject) => {
        let continued = false;
        const request = httpRequest({
          host: "127.0.0.1",
          port: platform.port,
          method: "POST",
          path,
          headers: {
            host: `127.0.0.1:${platform.port}`,
            expect: "100-continue",
            "content-length": String(Buffer.byteLength(body)),
            ...headers,
          },
        });
        request.on("continue", () => {
          continued = true;
          request.end(body);
        });
        request.on("response", (response) => {
          let text = "";
          response.on("data", (chunk) => (text += chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode!,
              body: JSON.parse(text || "{}"),
              continued,
            }),
          );
        });
        request.on("error", reject);
        request.flushHeaders();
      },
    );

  test("Expect: 100-continue on a raw route, a publish and an ordinary call", async () => {
    const rawPost = await expecting(
      rawPath("echo", "/echo/request"),
      {
        authorization: `Bearer ${tokens["ada:echo"]}`,
        "content-type": "text/plain",
      },
      "four",
    );
    expect(rawPost).toMatchObject({ status: 200, continued: true });
    expect(rawPost.body).toMatchObject({ method: "POST", body: "four" });
    expect(rawPost.body.headers["expect"]).toBeUndefined();

    const refused = await expecting(
      rawPath("echo", "/echo/request"),
      { authorization: "Bearer nonsense" },
      "four",
    );
    expect(refused).toMatchObject({ status: 401, continued: false });

    const published = await expecting(
      "/bb/publish",
      {
        authorization: `Bearer ${helloAppToken}`,
        "content-type": "application/json",
      },
      JSON.stringify({ topic: "counter", event: { type: "count", value: -1 } }),
    );
    expect(published).toMatchObject({ status: 200, continued: true });

    const call = await expecting(
      `/api/w/${ws}/app.bb.hello/whoami`,
      {
        authorization: `Bearer ${tokens["ada:hello"]}`,
        "content-type": "application/json",
      },
      "{}",
    );
    expect(call).toMatchObject({ status: 200, body: { name: "Ada" } });
  });

  test("CONNECT is closed unanswered, a malformed request is 400, an upgrade elsewhere 404", async () => {
    expect(
      await exchange(
        `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n`,
        1000,
      ),
    ).toBe("");
    expect(statusOf(await exchange("NOT HTTP AT ALL\r\n\r\n"))).toMatch(
      /^HTTP\/1\.1 400/,
    );
    const elsewhere = await exchange(
      upgradeText("/shell/me", {
        cookie: ada.cookieHeader(),
        origin: platform.url,
      }),
    );
    expect(statusOf(elsewhere)).toBe("HTTP/1.1 404 UnknownOperation");
  });
});

describe("what one sign-in may hold open", () => {
  test("event connections: 20, then TooManyConnections; another sign-in is not counted", async () => {
    const held = [];
    for (let i = 0; i < 20; i++) {
      const opened = await openEvents(platform.port, ws, tokens["ada:hello"]);
      if (!isOpen(opened)) throw new Error(JSON.stringify(opened));
      held.push(opened);
    }
    const refused = await openEvents(platform.port, ws, tokens["ada:echo"]);
    expect(refused).toMatchObject({
      status: 429,
      body: { error: { name: "TooManyConnections" } },
    });
    const other = await openEvents(platform.port, ws, tokens["bea:hello"]);
    expect(isOpen(other)).toBe(true);
    if (isOpen(other)) other.close();
    held.pop()!.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const again = await openEvents(platform.port, ws, tokens["ada:hello"]);
    expect(isOpen(again)).toBe(true);
    for (const events of [...held, again]) if (isOpen(events)) events.close();
  });

  test("raw connections: 100, then TooManyConnections", async () => {
    const sockets: WebSocket[] = [];
    const open = () =>
      new Promise<WebSocket | number>((resolve) => {
        const socket = new WebSocket(
          `ws://127.0.0.1:${platform.port}${rawPath("echo", "/echo")}`,
          ["bb.v1", `bb.token.${tokens["bea:echo"]}`],
        );
        socket.on("open", () => resolve(socket));
        socket.on("unexpected-response", (_, response) =>
          resolve(response.statusCode!),
        );
        socket.on("error", () => undefined);
      });
    for (let i = 0; i < 100; i++) {
      const socket = await open();
      if (typeof socket === "number")
        throw new Error(`refused at ${i}: ${socket}`);
      sockets.push(socket);
    }
    expect(await open()).toBe(429);
    const ticks = await raw(
      platform.port,
      "GET",
      rawPath("echo", "/echo/request"),
      {
        authorization: `Bearer ${tokens["bea:echo"]}`,
      },
    );
    expect(ticks.status).toBe(429);
    sockets.pop()!.close();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const again = await open();
    expect(typeof again).not.toBe("number");
    for (const socket of [...sockets, again as WebSocket]) socket.close();
  });
});

describe("raw routes at the edges", () => {
  test("method, path, query, headers and body pass; the caller token never comes back", async () => {
    const answer = await raw(
      platform.port,
      "PUT",
      rawPath("echo", "/echo/request?x=1&y=two"),
      {
        authorization: `Bearer ${tokens["ada:echo"]}`,
        cookie: "secret=1",
        "x-custom": "kept",
        "content-type": "text/plain",
        "bb-caller": "forged",
        // Said only by the platform, and only to an open route.
        "bb-remote-address": "192.0.2.66",
      },
      "the body",
    );
    expect(answer.status).toBe(200);
    expect(answer.headers["x-echo"]).toBe("yes");
    expect(answer.headers["access-control-allow-origin"]).toBe("*");
    const seen = answer.body;
    expect(seen).toMatchObject({
      method: "PUT",
      path: "/bb/raw/echo/request",
      query: "?x=1&y=two",
      body: "the body",
      callerTokenArrived: true,
    });
    expect(seen.headers["x-custom"]).toBe("kept");
    expect(seen.headers["content-type"]).toBe("text/plain");
    expect(seen.headers["authorization"]).toBeUndefined();
    expect(seen.headers["cookie"]).toBeUndefined();
    expect(seen.headers["bb-remote-address"]).toBeUndefined();
    expect(seen.headers["host"]).not.toContain(String(platform.port));
    // What app-kit verified, with op raw:/echo, from the platform's token and not the forged one.
    expect(seen.caller).toMatchObject({
      name: "Ada",
      role: "owner",
      app: "echo",
      via: "browser",
    });
    expect(JSON.stringify(answer)).not.toMatch(/eyJ[\w-]+\.[\w-]+\.[\w-]+/);
  });

  test("the echo reads at most 64 KB of a body", async () => {
    const answer = await raw(
      platform.port,
      "POST",
      rawPath("echo", "/echo/request"),
      { authorization: `Bearer ${tokens["ada:echo"]}` },
      "x".repeat(65 * 1024),
    );
    expect(answer.status).toBe(413);
  });

  test("headers a Connection header names are hop-by-hop, both ways", async () => {
    const there = await raw(
      platform.port,
      "GET",
      rawPath("echo", "/echo/request"),
      {
        authorization: `Bearer ${tokens["ada:echo"]}`,
        connection: "keep-alive, x-secret",
        "x-secret": "not for the backend",
        "x-plain": "for the backend",
      },
    );
    expect(there.body.headers["x-plain"]).toBe("for the backend");
    expect(there.body.headers["x-secret"]).toBeUndefined();
    const back = await raw(platform.port, "GET", rawPath("echo", "/echo/hop"), {
      authorization: `Bearer ${tokens["ada:echo"]}`,
    });
    expect(back.status).toBe(200);
    expect(back.headers["x-kept"]).toBe("kept");
    expect(back.headers["x-hop"]).toBeUndefined();
    for (const name of [
      "set-cookie",
      "clear-site-data",
      "strict-transport-security",
      "alt-svc",
      "service-worker-allowed",
    ]) {
      expect(back.headers[name], name).toBeUndefined();
    }
  });

  test("an upgrade that is not a WebSocket handshake never reaches the backend", async () => {
    const path = rawPath("echo", "/echo");
    for (const [why, text] of [
      ["POST", upgradeText(path, {}, "POST")],
      ["version 8", upgradeText(path, { "sec-websocket-version": "8" })],
      ["no key", upgradeText(path, { "sec-websocket-key": undefined })],
      ["a body", upgradeText(path, { "content-length": "5" }, "GET", "hello")],
    ] as const) {
      const answer = await exchange(text);
      expect(statusOf(answer), why).toBe("HTTP/1.1 400 InvalidInput");
    }
  });

  test("only a backend's 101 with bb.v1 goes on, with its Sec-WebSocket-* headers alone", async () => {
    for (const [route, why] of [
      ["/none", "a backend with no WebSocket there answers 404"],
      ["/odd/refuse", "a backend that answers 200, with a cookie"],
      ["/odd/protocol", "a 101 with another subprotocol"],
    ]) {
      const answer = await exchange(upgradeText(rawPath("echo", route!)));
      expect(statusOf(answer), why).toBe("HTTP/1.1 502 BackendFailed");
      expect(answer, why).not.toMatch(/set-cookie|hello/i);
    }
    // A backend that answers 200 and keeps its connection open: the client is answered 502 and
    // its socket closed, so nothing written after reaches the backend.
    const keep = connect(platform.port, "127.0.0.1");
    let kept = "";
    let keepClosed = false;
    keep.on("data", (chunk) => (kept += chunk.toString("latin1")));
    keep.on("close", () => (keepClosed = true));
    keep.on("error", () => undefined);
    keep.write(upgradeText(rawPath("echo", "/odd/keep")));
    await vi.waitFor(() => expect(kept).toContain("\r\n\r\n"), {
      timeout: 3000,
    });
    expect(statusOf(kept)).toBe("HTTP/1.1 502 BackendFailed");
    if (!keep.destroyed)
      keep.write(
        "POST /bb/op/whatever HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n",
      );
    await vi.waitFor(() => expect(keepClosed).toBe(true), { timeout: 3000 });
    const after = await raw(
      platform.port,
      "GET",
      rawPath("echo", "/echo/after-refusal"),
      {
        authorization: `Bearer ${tokens["ada:echo"]}`,
      },
    );
    expect(after.body).toEqual({ bytes: 0 });
    // A backend that accepts, with a cookie: the 101 goes on without it, and bytes pass.
    const socket = connect(platform.port, "127.0.0.1");
    let received = "";
    socket.on("data", (chunk) => (received += chunk.toString("latin1")));
    socket.write(upgradeText(rawPath("echo", "/odd/cookie")));
    await vi.waitFor(() => expect(received).toContain("\r\n\r\n"), {
      timeout: 3000,
    });
    expect(statusOf(received)).toBe("HTTP/1.1 101 Switching Protocols");
    const headers = headersOf(received);
    expect(headers).toContain("sec-websocket-protocol: bb.v1");
    // Upgrade, Connection and Sec-WebSocket-* only.
    expect(
      headers.filter(
        (line) => !/^(upgrade|connection|sec-websocket-[a-z-]+):/.test(line),
      ),
    ).toEqual([]);
    socket.write("ping bytes");
    await vi.waitFor(() => expect(received).toContain("ping bytes"), {
      timeout: 3000,
    });
    socket.destroy();
  });

  test("a preflight for a raw route allows the method asked for", async () => {
    const preflight = await raw(
      platform.port,
      "OPTIONS",
      rawPath("echo", "/echo/request"),
      {
        origin: "null",
        "access-control-request-method": "PROPFIND",
        "access-control-request-headers": "authorization",
      },
    );
    expect(preflight.status).toBe(204);
    expect(String(preflight.headers["access-control-allow-methods"])).toContain(
      "PROPFIND",
    );
  });

  test("the event connection takes no body", async () => {
    const answer = await frameCall(
      platform.url,
      tokens["ada:hello"],
      `/api/w/${ws}/events`,
      "x",
    );
    expect(answer.status).toBe(400);
    expect(answer.body.error.name).toBe("InvalidInput");
  });

  test("the echo fixture's catalog is its api.ts", () => {
    const written = JSON.parse(
      readFileSync(fixture("apps", "echo", "api.json"), "utf8"),
    );
    expect(written).toEqual(JSON.parse(JSON.stringify(catalogOf(echoApi))));
  });
});

describe("publishing, in bytes", () => {
  const publish = (body: string | Buffer, type = "application/json") =>
    raw(
      platform.port,
      "POST",
      "/bb/publish",
      { authorization: `Bearer ${helloAppToken}`, "content-type": type },
      body as string,
    );

  test("64 KB is counted in bytes on the wire, not in characters", async () => {
    // 40,000 characters, 80,000 bytes.
    const item = JSON.stringify({
      topic: "counter",
      event: { type: "count", text: "é".repeat(40_000) },
    });
    expect((await publish(item)).status).toBe(400);
    expect((await publish(`${item}\n`, "application/x-ndjson")).status).toBe(
      400,
    );
    const small = JSON.stringify({
      topic: "counter",
      event: { type: "count", text: "é".repeat(30_000) },
    });
    expect((await publish(small)).status).toBe(200);
  });

  test("an item that is not UTF-8 is InvalidInput", async () => {
    const answer = await publish(Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
    expect(answer.status).toBe(400);
    expect(answer.body.error.name).toBe("InvalidInput");
  });

  test("a line refused while the body is still coming: the refusal arrives whole", async () => {
    const result = await new Promise<{
      status: number;
      text: string;
      error?: string;
    }>((resolve) => {
      const request = httpRequest({
        host: "127.0.0.1",
        port: platform.port,
        method: "POST",
        path: "/bb/publish",
        headers: {
          host: `127.0.0.1:${platform.port}`,
          authorization: `Bearer ${helloAppToken}`,
          "content-type": "application/x-ndjson",
        },
      });
      const good = `${JSON.stringify({ topic: "counter", event: { type: "count", value: 1 } })}\n`;
      request.write("not json\n");
      // The backend goes on writing for a while, as a busy one would.
      const timer = setInterval(() => request.write(good.repeat(200)), 5);
      request.on("response", (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => {
          clearInterval(timer);
          request.destroy();
          resolve({ status: response.statusCode!, text });
        });
        response.on("error", (error) => {
          clearInterval(timer);
          resolve({ status: response.statusCode!, text, error: error.message });
        });
      });
      request.on("error", (error) => {
        clearInterval(timer);
        resolve({ status: 0, text: "", error: error.message });
      });
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(400);
    expect(JSON.parse(result.text).error.name).toBe("InvalidInput");
  });
});
