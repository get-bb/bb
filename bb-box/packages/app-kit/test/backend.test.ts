/** `serve` verifies the caller token before any handler runs (docs/protocol/2-calls.md). */
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { publishTimeoutMs } from "../src/backend.ts";
import {
  AppError,
  appToken,
  defineApi,
  followRemovals,
  mutation,
  publish,
  query,
  s,
  serve,
  topic,
} from "../src/index.ts";

// As the platform starts a backend: the token is in the environment before app-kit loads.
vi.hoisted(() => {
  process.env["BB_APP_TOKEN"] = "the-app-token";
});

const api = defineApi({
  name: "test.bb.kit",
  permissions: { read: { title: "Read", grantedTo: "member" } },
  raw: { "/private": { permission: "read" } },
  topics: {
    thread: topic({
      permission: "read",
      keyed: true,
      keys: "ask",
      events: { n: s.object({}) },
    }),
  },
  operations: {
    whoami: query({
      permission: "read",
      input: s.object({}),
      output: s.object({ name: s.string() }),
    }),
    fail: mutation({
      permission: "read",
      input: s.object({ declared: s.boolean() }),
      output: s.object({}),
      errors: ["Nope"],
    }),
  },
});

// Two ports of the tests' sixty (see platform/test/platform.ts).
const portBase = Number(process.env["BB_BOX_TEST_PORT"] ?? 20900);
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
let jwks: Server;
let backend: Server;
let base: string;
let handled = 0;
/** The platform's side of the last `/bb/members/removed` asked, and whether it was given up. */
let removals: { given: boolean } | undefined;

const token = (
  claims: Record<string, unknown>,
  key: KeyObject = privateKey,
) => {
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = `${encode({ alg: "EdDSA", kid: "k1" })}.${encode({ aud: "kit", op: "test.bb.kit/whoami", sub: "mem_1", name: "Ada", role: "owner", exp: now + 60, ...claims })}`;
  return `${head}.${sign(null, Buffer.from(head), key).toString("base64url")}`;
};

const part = (value: unknown) =>
  Buffer.from(
    typeof value === "string" ? value : JSON.stringify(value),
  ).toString("base64url");
/** A token signed with the right key over a payload written by hand. */
const signedRaw = (payload: string) => {
  const head = `${part({ alg: "EdDSA", kid: "k1" })}.${part(payload)}`;
  return `${head}.${sign(null, Buffer.from(head), privateKey).toString("base64url")}`;
};

const call = (op: string, caller: string | undefined, body: unknown = {}) =>
  fetch(`${base}/bb/op/${op}`, {
    method: "POST",
    headers: caller === undefined ? {} : { "bb-caller": caller },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  jwks = createServer((request, response) => {
    // Also the platform for `publish`: it takes the request and never answers.
    if (request.url === "/bb/publish") return;
    // And for removals: nothing has been removed, and it waits.
    if (request.url?.startsWith("/bb/members/removed")) {
      const asked = { given: false };
      removals = asked;
      request.on("close", () => void (asked.given = true));
      return;
    }
    response.end(
      JSON.stringify({
        keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }],
      }),
    );
  });
  await new Promise<void>((resolve) =>
    jwks.listen(portBase + 55, "127.0.0.1", resolve),
  );
  backend = serve(
    api,
    {
      whoami: (_, caller) => {
        handled++;
        return { name: caller.name };
      },
      fail: ({ declared }) => {
        throw declared
          ? new AppError("Nope", "Not this time.")
          : new Error("boom");
      },
    },
    {
      port: portBase + 56,
      app: "kit",
      raw: {
        "/private": {
          http: (_request, response) => void response.end("private"),
        },
      },
      maySubscribe: { thread: (key, caller) => key === `th_${caller.name}` },
      open: {
        "/public": {
          http: (_request, response, caller, path) =>
            void response.end(JSON.stringify({ caller, path })),
        },
        // Each way an app's own check or socket code can fail.
        "/sockets": {
          http: (_request, response) => void response.end("sockets"),
          allow: (request) => {
            if (request.headers["x-fail"] === "throw")
              throw new Error("allow threw");
            if (request.headers["x-fail"] === "reject")
              return Promise.reject(new Error("no"));
            return true;
          },
          websocket: async (socket, _caller, path) => {
            if (path === "/throw") throw new Error("websocket threw");
            if (path === "/reject") {
              await new Promise((resolve) => setImmediate(resolve));
              throw new Error("websocket rejected");
            }
            socket.send("hello");
          },
        },
      },
      jwksUrl: `http://127.0.0.1:${(jwks.address() as AddressInfo).port}/`,
    },
  );
  await new Promise((resolve) => backend.once("listening", resolve));
  base = `http://127.0.0.1:${portBase + 56}`;
});
afterAll(() => {
  backend.close();
  jwks.close();
});

test("calls that arrive together before the keys are fetched all verify", async () => {
  const answers = await Promise.all(
    [1, 2, 3].map(() => call("whoami", token({}))),
  );
  expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
  expect(await answers[0]!.json()).toEqual({ name: "Ada" });
});

test("a call without a good caller token is refused before the handler runs", async () => {
  const before = handled;
  const otherKey = generateKeyPairSync("ed25519").privateKey;
  for (const caller of [
    undefined,
    "x.y.z",
    token({}, otherKey),
    token({ aud: "other" }),
    token({ op: "test.bb.kit/fail" }),
    token({ exp: Math.floor(Date.now() / 1000) - 1 }),
    // An expiry that never comes, a header and claims that are not objects.
    signedRaw(`{"aud":"kit","op":"test.bb.kit/whoami","exp":1e999}`),
    `${part("null")}.${part({ aud: "kit", op: "test.bb.kit/whoami", exp: 9e9 })}.x`,
    signedRaw("null"),
  ]) {
    const answer = await call("whoami", caller);
    expect(answer.status).toBe(401);
    expect((await answer.json()).error.name).toBe("Unauthenticated");
  }
  expect(handled).toBe(before);
});

test("a declared error is 422, anything else 500, an unknown operation 404", async () => {
  const declared = await call("fail", token({ op: "test.bb.kit/fail" }), {
    declared: true,
  });
  expect(declared.status).toBe(422);
  expect(await declared.json()).toEqual({
    error: { name: "Nope", message: "Not this time." },
  });
  const thrown = await call("fail", token({ op: "test.bb.kit/fail" }), {
    declared: false,
  });
  expect(thrown.status).toBe(500);
  expect((await call("nope", token({ op: "test.bb.kit/nope" }))).status).toBe(
    404,
  );
  expect((await fetch(`${base}/bb/health`)).status).toBe(200);
});

test("a publish the platform does not answer rejects after its time limit", async () => {
  const api = defineApi({
    name: "test.bb.kit",
    permissions: { read: { title: "Read", grantedTo: "member" } },
    operations: {},
    topics: {
      counter: topic({
        permission: "read",
        keyed: false,
        events: { n: s.object({}) },
      }),
    },
  });
  process.env["BB_PLATFORM_URL"] = `http://127.0.0.1:${portBase + 55}`;
  const started = Date.now();
  await expect(
    publish(api, "counter", undefined, { type: "n" }, { timeoutMs: 300 }),
  ).rejects.toThrow(
    "Publishing on test.bb.kit/counter failed: no answer within 0.3 s",
  );
  expect(Date.now() - started).toBeLessThan(2000);
  expect(publishTimeoutMs).toBe(10_000);
});

test("the app token is taken out of the environment as app-kit loads", () => {
  expect(process.env["BB_APP_TOKEN"]).toBeUndefined();
  expect(appToken()).toBe("the-app-token");
  // So a process the backend starts, with its environment, does not have it.
  const seen = execFileSync(
    process.execPath,
    ["-e", "process.stdout.write(process.env.BB_APP_TOKEN ?? 'none')"],
    { encoding: "utf8" },
  );
  expect(seen).toBe("none");
});

test("the server sets no request timeout of its own: the platform holds the deadlines", () => {
  // Node's default would cut an upload at 5 minutes, under the platform's 10.
  expect(backend.requestTimeout).toBe(0);
});

test("an open route is not verified, and its handler is told there is no caller", async () => {
  const open = await fetch(`${base}/bb/open/public/pictures/1`);
  expect(open.status).toBe(200);
  expect(await open.json()).toEqual({ caller: null, path: "/pictures/1" });
  // A caller token sent along changes nothing: the handler still has no caller.
  const withToken = await fetch(`${base}/bb/open/public`, {
    headers: { "bb-caller": token({}) },
  });
  expect(await withToken.json()).toEqual({ caller: null, path: "" });
  // A raw route is verified as before; an open prefix is not one of its paths.
  expect((await fetch(`${base}/bb/raw/private`)).status).toBe(401);
  expect((await fetch(`${base}/bb/open/private`)).status).toBe(404);
  expect((await fetch(`${base}/bb/raw/public`)).status).toBe(404);
});

test("may a caller subscribe to a key: verified like a call, answered 200 or 403", async () => {
  const ask = (caller: string | undefined, key: string) =>
    fetch(`${base}/bb/subscribe/thread`, {
      method: "POST",
      headers: caller === undefined ? {} : { "bb-caller": caller },
      body: JSON.stringify({ key }),
    });
  const asThread = token({ op: "subscribe:test.bb.kit/thread" });
  expect((await ask(asThread, "th_Ada")).status).toBe(200);
  expect((await ask(asThread, "th_Bea")).status).toBe(403);
  expect((await ask(undefined, "th_Ada")).status).toBe(401);
  expect((await ask(token({}), "th_Ada")).status).toBe(401);
  // A topic that asks needs an answer in serve.
  expect(() =>
    serve(api, {} as never, {
      port: portBase + 57,
      app: "kit",
      jwksUrl: "http://127.0.0.1:1/",
    }),
  ).toThrow("topic thread asks about keys, so serve needs maySubscribe.thread");
});

test("stopping following removals gives up the request waiting on the platform", async () => {
  process.env["BB_PLATFORM_URL"] = `http://127.0.0.1:${portBase + 55}`;
  const stop = followRemovals({ onRemoved: () => undefined });
  await vi.waitFor(() => expect(removals).toBeDefined());
  stop();
  await vi.waitFor(() => expect(removals!.given).toBe(true), { timeout: 2000 });
});

test("following says nothing once the platform has said it is stopping, until it answers again", async () => {
  // The platform's side: each ask of `/bb/members/removed` is answered by the next of these.
  const answers: Array<"stopping" | "cut" | "page"> = [
    "stopping",
    "cut",
    "page",
    "cut",
  ];
  const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
  /** How many failures had been said when each ask came. */
  const saidAtAsk: number[] = [];
  const platform = createServer((request, response) => {
    saidAtAsk.push(said.mock.calls.length);
    const answer = answers.shift();
    if (answer === "cut" || answer === undefined) request.socket.destroy();
    else if (answer === "page") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ removed: [], cursor: "0" }));
    } else {
      response.writeHead(503, {
        "content-type": "application/json",
        connection: "close",
      });
      response.end(
        JSON.stringify({
          error: {
            name: "Unavailable",
            message: "The platform is stopping.",
            from: "platform",
          },
        }),
      );
    }
  });
  await new Promise<void>((resolve) =>
    platform.listen(portBase + 58, "127.0.0.1", resolve),
  );
  process.env["BB_PLATFORM_URL"] = `http://127.0.0.1:${portBase + 58}`;
  const stop = followRemovals({ onRemoved: () => undefined });
  try {
    // Stopping, then cut: neither is said. It answered (the page), so a connection cut after
    // it is said, as it always was.
    await vi.waitFor(() => expect(said).toHaveBeenCalledTimes(1), {
      timeout: 8000,
    });
    expect(saidAtAsk).toEqual([0, 0, 0, 0]);
    expect(String(said.mock.calls[0]![0])).toMatch(
      /^Following removed members: fetch failed/,
    );
  } finally {
    stop();
    said.mockRestore();
    platform.closeAllConnections();
    await new Promise((resolve) => platform.close(resolve));
  }
}, 15_000);

test("an open socket whose app check or handler fails is refused, and the backend carries on", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const open = (path: string, fail?: string) =>
      new Promise<string>((resolve) => {
        const socket = new WebSocket(
          `${base.replace("http", "ws")}/bb/open/sockets${path}`,
          fail === undefined ? {} : { headers: { "x-fail": fail } },
        );
        socket.once("message", (data) => {
          resolve(`message ${String(data)}`);
          socket.close();
        });
        socket.once("unexpected-response", (_request, response) =>
          resolve(`refused ${response.statusCode}`),
        );
        socket.once("close", (code) => resolve(`closed ${code}`));
        socket.once("error", () => resolve("error"));
      });
    expect(await open("/x", "throw")).toBe("refused 500");
    expect(await open("/x", "reject")).toBe("refused 500");
    expect(await open("/throw")).toBe("closed 1011");
    expect(await open("/reject")).toBe("closed 1011");
    expect(await open("/x")).toBe("message hello");
    expect((await fetch(`${base}/bb/open/sockets`)).status).toBe(200);
  } finally {
    quiet.mockRestore();
  }
});
