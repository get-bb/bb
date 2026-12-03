/**
 * Open routes (docs/protocol/3-live.md, "Open routes"): what reaches a backend from a caller that
 * is not a member, what comes back, and the limits; against a real platform running the door
 * fixture, whose backend uses one each way.
 */
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import WebSocket from "ws";
import { openBurst, openRefillPerSecond, openSandbox } from "../src/live/front.ts";
import { defaultOpenPerAddress } from "../src/settings.ts";
import { signJwt } from "../src/jwt.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
  raw,
  type Running,
  startPlatform,
  waitUntil,
  withTwo,
} from "./platform.ts";

let platform: Running;
let ada: Person;
let ws: string;
let links: Record<string, string>;

beforeAll(async () => {
  // As behind `tailscale serve`: the caller's address is the last of X-Forwarded-For.
  ({
    platform,
    ada,
    workspace: ws,
  } = await withTwo({
    apps: appsDir(fixture("apps", "door"), fixture("apps", "plain")),
    env: { BB_BOX_TRUST_PROXY: "1" },
  }));
  await platform.waitFor(/\[door\] ready/);
  await platform.waitFor(/\[plain\] ready/);
  links = (
    await frameCall(platform.url, await ada.frameToken("door"), `/api/w/${ws}/test.bb.door/links`)
  ).body;
});
afterAll(cleanUp);

const headerList = (response: Response) => [...response.headers.keys()];

test("a backend is told the public address and its open routes' base", () => {
  expect(links["publicUrl"]).toBe(platform.url);
  expect(links["openUrl"]).toBe(`${platform.url}/open/door`);
  expect(links["picture"]).toMatch(new RegExp(`^${platform.url}/open/door/pictures/dot.svg\\?`));
});

test("no cookie and no caller reach the backend; Authorization does", async () => {
  const cookie = [...ada.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  const response = await fetch(links["echo"]!, {
    method: "POST",
    headers: { cookie, authorization: "Bearer the-app's-own", "bb-caller": "forged" },
    body: "hello",
  });
  expect(response.status).toBe(200);
  const seen = await response.json();
  expect(seen.caller).toBeNull();
  expect(seen.headers.cookie).toBeUndefined();
  expect(seen.headers["bb-caller"]).toBeUndefined();
  expect(seen.headers.authorization).toBe("Bearer the-app's-own");
  expect(seen.bytes).toBe(5);
});

test("an answer is sandboxed, not sniffed, not cached, and keeps no header that reaches the whole address", async () => {
  const response = await fetch(links["echo"]!);
  for (const name of [
    "set-cookie",
    "clear-site-data",
    "strict-transport-security",
    "alt-svc",
    "nel",
    "report-to",
    "access-control-allow-origin",
    "service-worker-allowed",
    "link",
    "refresh",
    "x-accel-redirect",
    "x-accel-expires",
    "x-accel-buffering",
    "x-kept",
    "x-request-id",
  ]) {
    expect(headerList(response), name).not.toContain(name);
  }
  expect(response.headers.get("x-robots-tag")).toBe("noindex");
  expect(response.headers.get("etag")).toBe('"e1"');
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("no-store");
  // The backend's own policy stays, and the sandbox is added beside it.
  expect(response.headers.get("content-security-policy")).toBe(`img-src 'none', ${openSandbox}`);
  // A refusal of the backend's is an answer like any.
  const unsigned = await fetch(links["unsigned"]!);
  expect(unsigned.status).toBe(403);
  expect(unsigned.headers.get("content-security-policy")).toBe(openSandbox);
});

test("an answer with no type is not taken for one", async () => {
  const response = await fetch(links["untyped"]!);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
});

test("the platform's own refusals here are sandboxed, and nothing else of the app is reached", async () => {
  for (const path of [
    "/open/door/secret",
    "/open/door",
    "/open/nobody/pictures/dot.svg",
    "/open/door/bb/op/links",
  ]) {
    const response = await fetch(`${platform.url}${path}`);
    expect(response.status, path).toBe(404);
    expect((await response.json()).error.name, path).toBe("UnknownOperation");
    expect(response.headers.get("content-security-policy"), path).toBe(openSandbox);
    expect(response.headers.get("access-control-allow-origin"), path).toBeNull();
  }
  const otherHost = await new Promise<number>((resolve) => {
    httpRequest(links["picture"]!, { headers: { host: "elsewhere.example" } }, (response) => {
      response.resume();
      resolve(response.statusCode!);
    }).end();
  });
  expect(otherHost).toBe(403);
  // A member's ordinary call is checked as before: the open route gives no way around it.
  expect((await frameCall(platform.url, undefined, `/api/w/${ws}/test.bb.door/links`)).status).toBe(
    401,
  );
});

test("a signed link works; an unsigned one is the app's to refuse", async () => {
  const picture = await fetch(links["picture"]!);
  expect(picture.status).toBe(200);
  expect(picture.headers.get("content-type")).toBe("image/svg+xml");
  expect(await picture.text()).toContain("<circle");
  expect((await fetch(links["unsigned"]!)).status).toBe(403);
});

test("a body over 1 MB is refused, whether it says so or not", async () => {
  const said = await fetch(links["echo"]!, {
    method: "POST",
    body: Buffer.alloc(1024 * 1024 + 1),
  });
  expect(said.status).toBe(400);
  expect((await said.json()).error.name).toBe("InvalidInput");
  // Chunked: cut off once it passes 1 MB.
  const chunked = await new Promise<string>((resolve) => {
    const request = httpRequest(links["echo"]!, { method: "POST" }, (response) => {
      response.resume();
      response.on("end", () => resolve(`answered ${response.statusCode}`));
      response.on("error", () => resolve("cut"));
    });
    request.on("error", () => resolve("cut"));
    for (let i = 0; i < 20; i++) request.write(Buffer.alloc(64 * 1024));
    request.end();
  });
  expect(chunked).toBe("cut");
  // Within the limit is fine.
  const fine = await fetch(links["echo"]!, { method: "POST", body: Buffer.alloc(900 * 1024) });
  expect((await fine.json()).bytes).toBe(900 * 1024);
});

test("an open route the manifest gives a larger body takes it, up to what it says", async () => {
  const uploads = `${links["openUrl"]}/uploads`;
  const body = Buffer.alloc(20 * 1024 * 1024, 7);
  const sent = await fetch(uploads, {
    method: "POST",
    headers: { "x-forwarded-for": "198.51.100.60" },
    body,
  });
  expect(sent.status).toBe(200);
  expect(await sent.json()).toEqual({ bytes: body.length });
  // Over what it says: refused when it says so, cut when it does not.
  const said = await fetch(uploads, {
    method: "POST",
    headers: { "x-forwarded-for": "198.51.100.60" },
    body: Buffer.alloc(25 * 1024 * 1024 + 1),
  });
  expect(said.status).toBe(400);
  expect((await said.json()).error).toMatchObject({
    name: "InvalidInput",
    message: "The body of a request to this open route may be at most 25 MB.",
  });
  const chunked = await new Promise<string>((resolve) => {
    const request = httpRequest(
      uploads,
      { method: "POST", headers: { "x-forwarded-for": "198.51.100.60" } },
      (response) => {
        response.resume();
        response.on("end", () => resolve(`answered ${response.statusCode}`));
        response.on("error", () => resolve("cut"));
      },
    );
    request.on("error", () => resolve("cut"));
    for (let i = 0; i < 26; i++) request.write(Buffer.alloc(1024 * 1024));
    request.end();
  });
  expect(chunked).toBe("cut");
  // The backend had at most the limit of it.
  const last = await (await fetch(`${uploads}/last`)).json();
  expect(last.bytes).toBeGreaterThan(0);
  expect(last.bytes).toBeLessThanOrEqual(25 * 1024 * 1024);
  // Another route of the same app keeps the 1 MB.
  expect(
    (await fetch(links["echo"]!, { method: "POST", body: Buffer.alloc(1024 * 1024 + 1) })).status,
  ).toBe(400);
});

test("a large body reaches the backend as it comes, not once it is all here, and holds its place meanwhile", async () => {
  const few = await startPlatform({
    apps: appsDir(fixture("apps", "door")),
    env: { BB_BOX_OPEN_PER_ADDRESS: "2" },
  });
  try {
    await few.waitFor(/\[door\] ready on/);
    const url = `${few.url}/open/door/uploads/first`;
    /** Sends 3 MB of a declared 10 MB and stops, holding the request open. */
    const begin = () =>
      new Promise<{ status: number; said: string; close: () => void }>((resolve, reject) => {
        const request = httpRequest(url, {
          method: "POST",
          headers: { "content-length": String(10 * 1024 * 1024) },
        });
        request.on("response", (response) => {
          response.setEncoding("utf8");
          response.once("data", (said: string) =>
            resolve({ status: response.statusCode!, said, close: () => request.destroy() }),
          );
        });
        request.on("error", reject);
        request.write(Buffer.alloc(3 * 1024 * 1024));
      });
    // The backend has the first 2 MB, and says so, with the rest not sent: nothing waited for
    // the whole body.
    const first = await begin();
    expect(first.status).toBe(200);
    expect(first.said).toMatch(/^first \d+\n$/);
    const second = await begin();
    expect(second.said).toMatch(/^first /);
    // Two uploads still coming hold both places this address has: a preflight counts as any
    // request, and its refusal is readable.
    const third = await fetch(url, { method: "POST", body: "x" });
    expect(third.status).toBe(429);
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: { origin: "null", "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(429);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("retry-after")).toBe("1");
    first.close();
    second.close();
  } finally {
    await few.stop();
  }
});

test.concurrent("a large body may take longer than 30 s, as long as it keeps coming", async () => {
  const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = httpRequest(`${links["openUrl"]}/uploads`, {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.61", "content-length": String(8 * 1024) },
    });
    request.on("response", (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode!, body }));
    });
    request.on("error", reject);
    // 1 KB every 5 s: 35 s in all, past the 30 s a body has on any other route.
    let sent = 0;
    const more = setInterval(() => {
      request.write(Buffer.alloc(1024));
      if (++sent === 8) {
        clearInterval(more);
        request.end();
      }
    }, 5000);
  });
  expect(answer).toEqual({ status: 200, body: JSON.stringify({ bytes: 8 * 1024 }) });
}, 60_000);

test.concurrent("a large body that stops coming is cut off after 30 s without a byte", async () => {
  const status = await new Promise<{ code: number; cors: unknown }>((resolve, reject) => {
    const request = httpRequest(`${links["openUrl"]}/uploads`, {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.62", "content-length": String(8 * 1024) },
    });
    request.on("response", (response) => {
      response.resume();
      resolve({
        code: response.statusCode!,
        cors: response.headers["access-control-allow-origin"],
      });
    });
    request.on("error", reject);
    request.write(Buffer.alloc(1024));
  });
  expect(status).toEqual({ code: 408, cors: "*" });
}, 60_000);

test("a route that says crossOrigin is read from any origin, never with credentials, and only on the platform's word", async () => {
  const uploads = `${links["openUrl"]}/uploads`;
  const exposed = "Content-Length, Content-Range, Content-Disposition, Retry-After";
  // The backend's answer: readable, the backend's own Access-Control-* gone.
  const file = await fetch(`${uploads}/file`, { headers: { origin: "null" } });
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("the file's bytes");
  expect(file.headers.get("access-control-allow-origin")).toBe("*");
  expect(file.headers.get("access-control-expose-headers")).toBe(exposed);
  expect(file.headers.get("access-control-allow-credentials")).toBeNull();
  expect(file.headers.get("content-disposition")).toBe('attachment; filename="notes.txt"');
  expect(file.headers.get("content-security-policy")).toBe(openSandbox);
  // A preflight is the platform's: the backend would have said "backend".
  const preflight = await fetch(uploads, {
    method: "OPTIONS",
    headers: {
      origin: "null",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  expect(preflight.status).toBe(204);
  expect(await preflight.text()).toBe("");
  expect(Object.fromEntries(preflight.headers)).toMatchObject({
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, POST",
    "access-control-allow-headers": "Content-Type, Range",
    "access-control-max-age": "7200",
  });
  expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
  // The platform's own refusals are readable too.
  const tooLarge = await fetch(uploads, {
    method: "POST",
    headers: { origin: "null" },
    body: Buffer.alloc(25 * 1024 * 1024 + 1),
  });
  expect(tooLarge.status).toBe(400);
  expect(tooLarge.headers.get("access-control-allow-origin")).toBe("*");
  expect(tooLarge.headers.get("access-control-allow-credentials")).toBeNull();
  // A route that does not say so is as it was: its preflight is the backend's, nothing is
  // readable, the platform's refusals included.
  const elsewhere = await fetch(links["echo"]!, {
    method: "OPTIONS",
    headers: { origin: "null", "access-control-request-method": "POST" },
  });
  expect(elsewhere.headers.get("access-control-allow-origin")).toBeNull();
  const refused = await fetch(links["echo"]!, {
    method: "POST",
    headers: { origin: "null" },
    body: Buffer.alloc(1024 * 1024 + 1),
  });
  expect(refused.status).toBe(400);
  expect(refused.headers.get("access-control-allow-origin")).toBeNull();
});

test("an undeclared route's OPTIONS reaches its backend, and none of the backend's Access-Control-* passes", async () => {
  const answer = await fetch(`${links["openUrl"]}/computers/cors`, {
    method: "OPTIONS",
    headers: { origin: "null", "access-control-request-method": "PUT" },
  });
  expect(answer.status).toBe(200);
  expect(await answer.text()).toBe("backend OPTIONS");
  expect(headerList(answer).filter((name) => name.startsWith("access-control-"))).toEqual([]);
});

test("HEAD and a 304 on a declared route carry its CORS headers, and only the platform's", async () => {
  const file = `${links["openUrl"]}/uploads/file`;
  const head = await fetch(file, { method: "HEAD", headers: { origin: "null" } });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expect(head.headers.get("access-control-allow-origin")).toBe("*");
  const unchanged = await fetch(file, { headers: { origin: "null", "if-none-match": '"f1"' } });
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get("access-control-allow-origin")).toBe("*");
  expect(unchanged.headers.get("access-control-allow-credentials")).toBeNull();
});

test("a declared route's preflight is the platform's with its backend down, and takes no body", async () => {
  const down = await startPlatform({
    apps: appsDir(fixture("apps", "door")),
    env: { DOOR_DOWN: "1" },
  });
  try {
    const url = `${down.url}/open/door/uploads`;
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: { origin: "null", "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    // So the page can then read why the request itself fails.
    const post = await fetch(url, { method: "POST", headers: { origin: "null" }, body: "x" });
    expect(post.status).toBe(502);
    expect(post.headers.get("access-control-allow-origin")).toBe("*");
    expect((await post.json()).error.name).toBe("BackendUnavailable");
    const withBody = await fetch(url, { method: "OPTIONS", body: "x" });
    expect(withBody.status).toBe(400);
    expect((await withBody.json()).error.name).toBe("InvalidInput");
    expect(withBody.headers.get("access-control-allow-origin")).toBe("*");
  } finally {
    await down.stop();
  }
});

test("a declared body's route gives its place back when the backend takes the body and never answers", async () => {
  const stuck = await startPlatform({
    apps: appsDir(fixture("apps", "door")),
    env: { BB_BOX_OPEN_PER_ADDRESS: "1", BB_BOX_LARGE_BODY_SECONDS: "3" },
  });
  try {
    await stuck.waitFor(/\[door\] ready on/);
    const started = Date.now();
    const answer = await fetch(`${stuck.url}/open/door/uploads/stuck`, {
      method: "POST",
      body: Buffer.alloc(1024),
    });
    expect(answer.status).toBe(502);
    expect((await answer.json()).error).toMatchObject({
      name: "BackendUnavailable",
      message: "The app's backend did not take the body and answer in time.",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(2900);
    // Its one place is free again.
    expect((await fetch(`${stuck.url}/open/door/uploads/last`)).status).toBe(200);
  } finally {
    await stuck.stop();
  }
});

test("an open request whose backend never answers gets the platform's refusal at 60 s, its place given back", async () => {
  // At its real length: 60 s, as a call's answer has.
  const silent = await startPlatform({
    apps: appsDir(fixture("apps", "door")),
    env: { BB_BOX_OPEN_PER_ADDRESS: "1" },
  });
  try {
    await silent.waitFor(/\[door\] ready on/);
    const started = Date.now();
    const answer = await fetch(`${silent.url}/open/door/computers/silent`, {
      method: "POST",
      body: "all of it",
    });
    expect(answer.status).toBe(502);
    expect((await answer.json()).error).toMatchObject({
      name: "BackendUnavailable",
      message: "The app's backend did not answer in time.",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(59_900);
    // Its one place is free again.
    const next = await fetch(`${silent.url}/open/door/computers/install.sh`);
    expect(next.status).toBe(200);
  } finally {
    await silent.stop();
  }
}, 120_000);

test("a remote address has a burst of requests, then waits; another address does not", async () => {
  // The burst refills as time passes (limits.test.ts runs that on a clock of its own): here what
  // is let through is bounded by how long the requests took, however long that was.
  const from = (address: string) => ({ headers: { "x-forwarded-for": `10.0.0.9, ${address}` } });
  const statuses: number[] = [];
  const began = performance.now();
  for (let batch = 0; batch < (openBurst + 100) / 20; batch++) {
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => fetch(links["picture"]!, from("203.0.113.7"))),
    );
    for (const answer of answers) {
      statuses.push(answer.status);
      if (answer.status === 429) {
        expect(answer.headers.get("retry-after")).toBe("1");
        expect((await answer.json()).error.name).toBe("TooManyRequests");
      } else await answer.body?.cancel();
    }
  }
  const seconds = (performance.now() - began) / 1000;
  // A new address has its whole burst...
  expect(statuses.slice(0, openBurst)).toEqual(Array(openBurst).fill(200));
  // ...and no more than that and what came back meanwhile.
  expect(statuses.filter((status) => status === 200).length).toBeLessThanOrEqual(
    openBurst + Math.ceil(openRefillPerSecond * seconds) + 1,
  );
  expect(statuses.every((status) => status === 200 || status === 429)).toBe(true);
  expect((await fetch(links["picture"]!, from("203.0.113.8"))).status).toBe(200);
});

/** A request the app answers and holds open: its status, and a way to close it. */
const holdOpen = (url: string, forwardedFor: string) =>
  new Promise<{ status: number; close: () => void }>((resolve, reject) => {
    const request = httpRequest(url, { headers: { "x-forwarded-for": forwardedFor } }, (response) =>
      resolve({ status: response.statusCode!, close: () => request.destroy() }),
    );
    request.on("error", reject);
    request.end();
  });

const daemon = (
  headers: Record<string, string>,
  protocols: string[] = [],
  address = "198.51.100.1",
) =>
  new WebSocket(`${links["openUrl"]!.replace("http", "ws")}/computers/connect`, protocols, {
    headers: { "x-forwarded-for": address, ...headers },
  });
const opened = (socket: WebSocket) =>
  new Promise<string>((resolve, reject) => {
    socket.once("message", (data) => resolve(String(data)));
    socket.once("unexpected-response", (_request, response) =>
      reject(new Error(`refused ${response.statusCode}`)),
    );
    socket.once("error", reject);
  });

test("a daemon's WebSocket: its own bearer token in, no cookie, any subprotocol", async () => {
  const socket = daemon(
    { authorization: "Bearer computer-secret", cookie: "bb-box.session_token=stolen" },
    ["daemon.v1"],
  );
  const hello = JSON.parse(await opened(socket));
  expect(hello).toEqual({
    caller: null,
    path: "/connect",
    cookie: null,
    protocols: "daemon.v1",
    hello: true,
  });
  expect(socket.protocol).toBe("daemon.v1");
  socket.send("ping");
  expect(String(await new Promise((resolve) => socket.once("message", resolve)))).toBe("ping");
  socket.close();
  await expect(opened(daemon({ authorization: "Bearer wrong" }))).rejects.toThrow("refused 401");
  await expect(opened(daemon({}))).rejects.toThrow("refused 401");
  const install = await fetch(`${links["openUrl"]}/computers/install.sh`);
  expect(await install.text()).toContain(`connect ${links["openUrl"]}/computers`);
});

test("a remote address may hold 50 open at once", async () => {
  const sockets = Array.from({ length: 50 }, () =>
    daemon({ authorization: "Bearer computer-secret" }, [], "198.51.100.2"),
  );
  await Promise.all(sockets.map(opened));
  await expect(
    opened(daemon({ authorization: "Bearer computer-secret" }, [], "198.51.100.2")),
  ).rejects.toThrow("refused 429");
  // Refused as every open answer is: sandboxed, and told when to come back.
  const refusal = await new Promise<Record<string, unknown>>((resolve) =>
    daemon({ authorization: "Bearer computer-secret" }, [], "198.51.100.2").once(
      "unexpected-response",
      (_request, response) => resolve(response.headers),
    ),
  );
  expect(refusal["retry-after"]).toBe("1");
  expect(refusal["content-security-policy"]).toBe(openSandbox);
  expect(refusal["x-content-type-options"]).toBe("nosniff");
  expect(defaultOpenPerAddress).toBe(50);
  sockets[0]!.close();
  // Its place comes back once the platform has seen it close.
  let again: WebSocket | undefined;
  await waitUntil(async () => {
    const tried = daemon({ authorization: "Bearer computer-secret" }, [], "198.51.100.2");
    if (
      await opened(tried).then(
        () => true,
        () => false,
      )
    )
      again = tried;
    return again !== undefined;
  });
  for (const socket of [...sockets, again!]) socket.close();
});

test("a refused upgrade gives its place back, though the caller never closes its side", async () => {
  const address = "198.51.100.77";
  const left: Array<ReturnType<typeof connect>> = [];
  /** An upgrade the app refuses (a wrong token), on a socket that never ends or closes. */
  const refusedOnce = () =>
    new Promise<string>((resolve, reject) => {
      const socket = connect({ port: platform.port, host: "127.0.0.1", allowHalfOpen: true });
      left.push(socket);
      let got = "";
      socket.on("data", (chunk) => {
        got += chunk;
        if (got.includes("\r\n\r\n")) resolve(got.split(" ")[1]!);
      });
      socket.on("error", reject);
      socket.write(
        "GET /open/door/computers/connect HTTP/1.1\r\n" +
          `Host: 127.0.0.1:${platform.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
          "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          `Authorization: Bearer wrong\r\nX-Forwarded-For: ${address}\r\n\r\n`,
      );
    });
  try {
    const statuses = await Promise.all(Array.from({ length: defaultOpenPerAddress }, refusedOnce));
    expect(statuses).toEqual(Array(defaultOpenPerAddress).fill("401"));
    // Each refused socket is closed by the platform, so the address has its places back.
    let accepted: WebSocket | undefined;
    await waitUntil(async () => {
      const tried = daemon({ authorization: "Bearer computer-secret" }, [], address);
      if (
        await opened(tried).then(
          () => true,
          () => false,
        )
      )
        accepted = tried;
      return accepted !== undefined;
    }, 20_000);
    accepted!.close();
  } finally {
    for (const socket of left) socket.destroy();
  }
});

/** The platform's tokens: a frame's, the same expired, and the door backend's own. */
const platformTokens = async () => {
  const frameToken = await ada.frameToken("door");
  const stored = JSON.parse(readFileSync(join(platform.dataDir, "signing-key.json"), "utf8"));
  const [, claims] = frameToken.split(".");
  const expired = signJwt(
    { ...JSON.parse(Buffer.from(claims!, "base64url").toString()), exp: 1 },
    createPrivateKey({ key: stored.jwk, format: "jwk" }),
    stored.kid,
  );
  const own = await (await fetch(`${links["openUrl"]}/computers/own-token`)).text();
  return { frameToken, expired, own };
};

test("a platform token is never passed on, however Authorization writes it", async () => {
  const seen = async (authorization: string) =>
    (await (await fetch(links["echo"]!, { headers: { authorization } })).json()).headers
      .authorization;
  for (const [what, token] of Object.entries(await platformTokens())) {
    for (const written of [
      `Bearer ${token}`,
      `bearer ${token}`,
      `BEARER ${token}`,
      `Bearer  ${token}`,
      `Bearer\t${token}`,
      `Bearer ${token}, more`,
      `Token token="${token}"`,
    ]) {
      expect(await seen(written), `${what}: ${JSON.stringify(written)}`).toBeUndefined();
    }
  }
  // An app's own token passes, however it is written.
  expect(await seen("bearer the-app's-own")).toBe("bearer the-app's-own");
});

test("a platform token is never passed on as a subprotocol, prefixed or bare", async () => {
  const { frameToken, expired, own } = await platformTokens();
  const socket = daemon({ authorization: "Bearer computer-secret" }, [
    "daemon.v1",
    `bb.token.${frameToken}`,
    frameToken,
    expired,
    own,
    "bb.token.anything",
  ]);
  expect(JSON.parse(await opened(socket)).protocols).toBe("daemon.v1");
  socket.close();
  // On a request that is not an upgrade, no WebSocket header goes on at all.
  const response = await fetch(links["echo"]!, {
    headers: { "sec-websocket-protocol": `bb.token.${frameToken}`, "sec-websocket-key": "x" },
  });
  const { headers } = await response.json();
  expect(headers["sec-websocket-protocol"]).toBeUndefined();
  expect(headers["sec-websocket-key"]).toBeUndefined();
});

test("a path with an escaped / or \\ is refused before any backend sees it", async () => {
  for (const path of ["/pictures/a%2Fb", "/pictures/a%2fb", "/pictures/a%5Cb", "/pictures/a%00b"]) {
    const response = await fetch(`${links["openUrl"]}${path}`);
    expect(response.status, path).toBe(400);
    expect((await response.json()).error.name, path).toBe("InvalidInput");
    expect(response.headers.get("content-security-policy"), path).toBe(openSandbox);
  }
});

test("an answer that ends before the upload has stops the upload", async () => {
  const closed = await new Promise<string>((resolve) => {
    const request = httpRequest(`${links["openUrl"]}/computers/early`, {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.40" },
    });
    let answer = "";
    request.on("response", (response) => {
      response.on("data", (chunk) => (answer += chunk));
      response.on("end", () => {
        // The answer is whole; the body is still coming.
        const more = setInterval(() => request.write(Buffer.alloc(1024)), 50);
        request.on("close", () => {
          clearInterval(more);
          resolve(`closed after ${answer}`);
        });
        // Not cut in 20 s means never: the next thing to end it is the 30 s for a body.
        setTimeout(() => {
          clearInterval(more);
          resolve("still uploading");
          request.destroy();
        }, 20_000);
      });
    });
    request.on("error", () => undefined);
    request.write(Buffer.alloc(1024));
  });
  expect(closed).toBe("closed after early");
});

test.concurrent("a body that stops coming is cut off at 30 s, dressed as every open answer", async () => {
  const answer = await new Promise<{ status: number; headers: Record<string, unknown> }>(
    (resolve, reject) => {
      // The echo reads the whole body before it answers.
      const request = httpRequest(links["echo"]!, {
        method: "POST",
        headers: { "x-forwarded-for": "198.51.100.41", "content-length": "10" },
      });
      request.on("response", (response) => {
        response.resume();
        resolve({ status: response.statusCode!, headers: response.headers });
      });
      request.on("error", reject);
      request.write("12345");
    },
  );
  expect(answer.status).toBe(408);
  expect(answer.headers["content-security-policy"]).toBe(openSandbox);
  expect(answer.headers["x-content-type-options"]).toBe("nosniff");
  expect(answer.headers["access-control-allow-origin"]).toBeUndefined();
});

test.concurrent("an answer already started when the body stops coming is cut off, not written over", async () => {
  // Every byte that arrives, as the socket has them: a second status line would be among them.
  const bytes = await new Promise<string>((resolve) => {
    const socket = connect(platform.port, "127.0.0.1");
    let text = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk) => (text += chunk));
    socket.on("close", () => resolve(text));
    socket.on("error", () => undefined);
    socket.write(
      `POST /open/door/computers/hold HTTP/1.1\r\nHost: 127.0.0.1:${platform.port}\r\n` +
        "X-Forwarded-For: 198.51.100.42\r\nContent-Length: 10\r\n\r\n12345",
    );
  });
  expect(bytes).toMatch(/^HTTP\/1\.1 200 /);
  expect(bytes).toContain("started");
  expect(bytes).not.toContain("408");
  expect(bytes).not.toContain("ended");
});

test("without BB_BOX_TRUST_PROXY, X-Forwarded-For chooses nothing: the connection's address counts", async () => {
  const direct = await startPlatform({ apps: appsDir(fixture("apps", "door")) });
  try {
    await direct.waitFor(/\[door\] ready/);
    // Each says it comes from somewhere else, and is held open by the app.
    const held = await Promise.all(
      Array.from({ length: defaultOpenPerAddress }, (_, i) =>
        holdOpen(`${direct.url}/open/door/computers/hold`, `203.0.113.${i}`),
      ),
    );
    try {
      expect(held.map(({ status }) => status)).toEqual(Array(defaultOpenPerAddress).fill(200));
      // Every request came from this machine, whatever it said: one allowance for all of them.
      const more = await holdOpen(`${direct.url}/open/door/computers/hold`, "203.0.113.99");
      more.close();
      expect(more.status).toBe(429);
    } finally {
      for (const one of held) one.close();
    }
  } finally {
    await direct.stop();
  }
});

test("BB_BOX_OPEN_PER_ADDRESS sets how many one address may hold open, loopback included", async () => {
  const few = await startPlatform({
    apps: appsDir(fixture("apps", "door")),
    env: { BB_BOX_OPEN_PER_ADDRESS: "3" },
  });
  try {
    await few.waitFor(/\[door\] ready/);
    // From this machine, with no proxy setting: every caller is loopback, and counts as one.
    const held = await Promise.all(
      Array.from({ length: 3 }, (_, i) =>
        holdOpen(`${few.url}/open/door/computers/hold`, `203.0.113.${i}`),
      ),
    );
    try {
      expect(held.map(({ status }) => status)).toEqual([200, 200, 200]);
      const more = await holdOpen(`${few.url}/open/door/computers/hold`, "203.0.113.99");
      more.close();
      expect(more.status).toBe(429);
    } finally {
      for (const one of held) one.close();
    }
  } finally {
    await few.stop();
  }
});

test("an app's sign-in challenge passes only as Bearer: never one a browser answers with its own dialog", async () => {
  const challenge = async (path: string) =>
    (await fetch(`${links["openUrl"]}/computers${path}`)).headers.get("www-authenticate");
  expect(await challenge("/bearer")).toBe(
    'Bearer realm="door", error="invalid_token", error_description="a, b"',
  );
  expect(await challenge("/basic")).toBeNull();
  expect(await challenge("/mixed")).toBeNull();
  expect(await challenge("/twice")).toBeNull();
  // Anything that is not a well-formed list of Bearer challenges is dropped too.
  expect(await challenge("/schemeless")).toBeNull();
  expect(await challenge("/trailing")).toBeNull();
});

/**
 * An upgrade sent as written, on a socket of its own: the answer's head, and with `message` the
 * first message after it if the WebSocket is taken (a text frame, unmasked, from the server).
 */
const rawUpgrade = (path: string, lines: string[], message = false) =>
  new Promise<{ head: string; message: string | undefined }>((resolve, reject) => {
    const socket = connect(platform.port, "127.0.0.1");
    let got = Buffer.alloc(0);
    const done = (result: { head: string; message: string | undefined }) => {
      socket.destroy();
      resolve(result);
    };
    socket.on("data", (chunk) => {
      got = Buffer.concat([got, chunk]);
      const end = got.indexOf("\r\n\r\n");
      if (end < 0) return;
      const head = got.subarray(0, end).toString();
      if (!message || !head.startsWith("HTTP/1.1 101")) return done({ head, message: undefined });
      const frame = got.subarray(end + 4);
      if (frame.length < 2) return;
      const short = frame[1]! & 127;
      const [length, start] = short === 126 ? [frame.readUInt16BE(2), 4] : [short, 2];
      if (frame.length < start + length) return;
      done({ head, message: frame.subarray(start, start + length).toString() });
    });
    socket.on("error", reject);
    socket.write(
      [
        `GET ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${platform.port}`,
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        ...lines,
        "",
        "",
      ].join("\r\n"),
    );
  });

test("what a Connection header names is for one hop: not passed on, either way", async () => {
  // The backend's policy, named as hop-by-hop: only the platform's own is sent.
  const policy = await fetch(`${platform.url}/open/plain/raw/csp`);
  expect(await policy.text()).toBe("csp");
  expect(policy.headers.get("content-security-policy")).toBe(openSandbox);
  // The backend's 101: an extension it names as hop-by-hop does not reach the caller.
  const accepted = await rawUpgrade("/open/plain/raw/ws", ["Connection: Upgrade"]);
  expect(accepted.head).toMatch(/^HTTP\/1\.1 101 /);
  expect(accepted.head.toLowerCase()).not.toContain("sec-websocket-extensions");
  // The caller's offer, named as hop-by-hop: not offered to the backend.
  const offered = await rawUpgrade(
    "/open/door/computers/connect",
    [
      "Connection: Upgrade, Sec-WebSocket-Protocol",
      "Sec-WebSocket-Protocol: daemon.v1",
      "Authorization: Bearer computer-secret",
      "X-Forwarded-For: 198.51.100.60",
    ],
    true,
  );
  expect(offered.head).toMatch(/^HTTP\/1\.1 101 /);
  expect(JSON.parse(offered.message!).protocols).toBeNull();
});

test("an expectation the platform cannot meet is refused as every open answer is", async () => {
  const answer = await raw(platform.port, "GET", "/open/door/pictures/dot.svg", {
    expect: "something-else",
  });
  expect(answer.status).toBe(417);
  expect(answer.headers["content-security-policy"]).toBe(openSandbox);
  expect(answer.body.error.name).toBe("ExpectationFailed");
});

test("what tailscale serve says about the person is not passed on", async () => {
  const response = await fetch(`${links["openUrl"]}/computers/headers`, {
    headers: {
      "tailscale-user-login": "ada@example.com",
      "tailscale-user-name": "Ada",
      "tailscale-user-profile-pic": "https://example.com/ada.png",
    },
  });
  const seen = await response.json();
  expect(Object.keys(seen).filter((name) => name.startsWith("tailscale-"))).toEqual([]);
});
