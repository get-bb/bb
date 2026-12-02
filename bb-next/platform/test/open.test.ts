/**
 * Open routes (docs/protocol/3-live.md, "Open routes"): what reaches a backend from a caller that
 * is not a member, what comes back, and the limits; against a real platform running the door
 * fixture, whose backend uses one each way.
 */
import { request as httpRequest } from "node:http";
import { afterAll, beforeAll, expect, test } from "vitest";
import WebSocket from "ws";
import { openBurst, openSandbox } from "../src/live/front.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
  type Running,
  withTwo,
} from "./platform.ts";

let platform: Running;
let ada: Person;
let ws: string;
let links: Record<string, string>;

beforeAll(async () => {
  ({ platform, ada, workspace: ws } = await withTwo({ apps: appsDir(fixture("apps", "door")) }));
  await platform.waitFor(/\[door\] ready/);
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
  ]) {
    expect(headerList(response), name).not.toContain(name);
  }
  expect(response.headers.get("x-kept")).toBe("kept");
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

test("a remote address has a burst of requests, then waits; another address does not", async () => {
  const from = (address: string) => ({ headers: { "x-forwarded-for": `10.0.0.9, ${address}` } });
  const statuses: number[] = [];
  for (let batch = 0; batch < (openBurst + 60) / 20; batch++) {
    const answers = await Promise.all(
      Array.from({ length: 20 }, () => fetch(links["picture"]!, from("203.0.113.7"))),
    );
    for (const answer of answers) {
      statuses.push(answer.status);
      await answer.body?.cancel();
    }
  }
  expect(statuses.filter((status) => status === 200).length).toBeGreaterThanOrEqual(openBurst);
  const refused = statuses.filter((status) => status === 429).length;
  expect(refused).toBeGreaterThan(0);
  const more = await fetch(links["picture"]!, from("203.0.113.7"));
  expect(more.status).toBe(429);
  expect(more.headers.get("retry-after")).toBe("1");
  expect((await more.json()).error.name).toBe("TooManyRequests");
  expect((await fetch(links["picture"]!, from("203.0.113.8"))).status).toBe(200);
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
    { authorization: "Bearer computer-secret", cookie: "bb-next.session_token=stolen" },
    ["daemon.v1"],
  );
  const hello = JSON.parse(await opened(socket));
  expect(hello).toEqual({ caller: null, path: "/connect", cookie: null, hello: true });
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
  sockets[0]!.close();
  await new Promise((resolve) => sockets[0]!.once("close", resolve));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const again = daemon({ authorization: "Bearer computer-secret" }, [], "198.51.100.2");
  await opened(again);
  for (const socket of [...sockets, again]) socket.close();
});
