/**
 * Open routes (docs/protocol/3-live.md, "Open routes"): what reaches a backend from a caller that
 * is not a member, what comes back, and the limits; against a real platform running the door
 * fixture, whose backend uses one each way.
 */
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import WebSocket from "ws";
import { maxOpenPerAddress, openBurst, openSandbox } from "../src/live/front.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
  type Running,
  startPlatform,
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
    apps: appsDir(fixture("apps", "door")),
    env: { BB_NEXT_TRUST_PROXY: "1" },
  }));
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
  expect(maxOpenPerAddress).toBe(50);
  sockets[0]!.close();
  await new Promise((resolve) => sockets[0]!.once("close", resolve));
  await new Promise((resolve) => setTimeout(resolve, 100));
  const again = daemon({ authorization: "Bearer computer-secret" }, [], "198.51.100.2");
  await opened(again);
  for (const socket of [...sockets, again]) socket.close();
});

test("a platform token is never passed on: not as Authorization, not as a subprotocol", async () => {
  const frameToken = await ada.frameToken("door");
  const response = await fetch(links["echo"]!, {
    headers: { authorization: `Bearer ${frameToken}` },
  });
  expect((await response.json()).headers.authorization).toBeUndefined();
  const socket = daemon({ authorization: "Bearer computer-secret" }, [
    "daemon.v1",
    `bb.token.${frameToken}`,
  ]);
  expect(JSON.parse(await opened(socket)).protocols).toBe("daemon.v1");
  socket.close();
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
        setTimeout(() => {
          clearInterval(more);
          resolve("still uploading");
          request.destroy();
        }, 3000);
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
}, 40_000);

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
}, 40_000);

test("without BB_NEXT_TRUST_PROXY, X-Forwarded-For chooses nothing: the connection's address counts", async () => {
  const direct = await startPlatform({ apps: appsDir(fixture("apps", "door")) });
  try {
    await direct.waitFor(/\[door\] ready/);
    const install = `${direct.url}/open/door/computers/install.sh`;
    const statuses: number[] = [];
    for (let batch = 0; batch < (openBurst + 40) / 20; batch++) {
      const answers = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          fetch(install, { headers: { "x-forwarded-for": `203.0.113.${batch * 20 + i}` } }),
        ),
      );
      for (const answer of answers) {
        statuses.push(answer.status);
        await answer.body?.cancel();
      }
    }
    // Every request came from this machine, whatever it said: one allowance for all of them.
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
  } finally {
    await direct.stop();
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
