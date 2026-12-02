/**
 * Calls through the router, against a real platform running the hello backend, the Python
 * whoami backend, a backend that never stays up, and two frontend-only fixture apps.
 */
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { signJwt } from "../src/jwt.ts";
import {
  alive,
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  helloApp,
  type Person,
  raw,
  type Running,
  waitUntil,
  withTwo,
} from "./platform.ts";

let platform: Running;
let ada: Person;
let bea: Person;
let ws: string;
let helloPort: number;
let pythonPort: number;
let key: { key: KeyObject; kid: string };
const tokens: Record<string, string> = {};

const apps = () =>
  appsDir(helloApp, ...["whoami-py", "other", "peer", "down"].map((name) => fixture("apps", name)));

beforeAll(async () => {
  ({ platform, ada, bea, workspace: ws } = await withTwo({ apps: apps() }));
  helloPort = Number((await platform.waitFor(/\[hello\] ready on 127\.0\.0\.1:(\d+)/))[1]);
  pythonPort = Number((await platform.waitFor(/\[whoami-py\] ready on 127\.0\.0\.1:(\d+)/))[1]);
  const stored = JSON.parse(readFileSync(join(platform.dataDir, "signing-key.json"), "utf8"));
  key = { key: createPrivateKey({ key: stored.jwk, format: "jwk" }), kid: stored.kid };
  for (const app of ["hello", "other", "peer"]) {
    tokens[`ada:${app}`] = await ada.frameToken(app);
    tokens[`bea:${app}`] = await bea.frameToken(app);
  }
});
afterAll(cleanUp);

const call = (
  token: string | undefined,
  api: string,
  op: string,
  body: unknown = {},
  workspace = ws,
) => frameCall(platform.url, token, `/api/w/${workspace}/${api}/${op}`, body);

const expectRefused = (
  answer: { status: number; body: any },
  status: number,
  name: string,
  from = "platform",
) => {
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  expect(answer.body.error.name).toBe(name);
  expect(answer.body.error.from).toBe(from);
  expect(typeof answer.body.error.message).toBe("string");
};

const stats = async () => (await call(tokens["ada:hello"], "app.bb.hello", "internal.stats")).body;

describe("refusal 1: a backend refuses what did not come through the platform", () => {
  const now = () => Math.floor(Date.now() / 1000);
  const callerToken = (claims: Record<string, unknown>, signer = key) =>
    signJwt(
      {
        iss: platform.url,
        sub: "mem_x",
        name: "X",
        email: "x@example.com",
        role: "owner",
        ws,
        app: "hello",
        via: "browser",
        jti: "j",
        iat: now(),
        exp: now() + 60,
        ...claims,
      },
      signer.key,
      signer.kid,
    );
  const otherKey = () => ({ key: generateKeyPairSync("ed25519").privateKey, kid: key.kid });

  for (const [app, api, port] of [
    ["hello", "app.bb.hello", () => helloPort],
    ["whoami-py", "test.bb.whoamipy", () => pythonPort],
  ] as const) {
    test(`${app}: no token, another key, wrong aud, wrong op, expired`, async () => {
      const direct = (token?: string) =>
        raw(
          port(),
          "POST",
          "/bb/op/whoami",
          {
            "content-type": "application/json",
            host: `127.0.0.1:${port()}`,
            ...(token === undefined ? {} : { "bb-caller": token }),
          },
          "{}",
        );
      const good = { aud: app, op: `${api}/whoami` };
      expect((await direct(callerToken(good))).status).toBe(200);
      for (const token of [
        undefined,
        "not-a-token",
        callerToken(good, otherKey()),
        callerToken({ ...good, aud: "other" }),
        callerToken({ ...good, op: `${api}/greet` }),
        callerToken({ ...good, exp: now() - 5 }),
        callerToken({ ...good, alg: "none" })
          .split(".")
          .slice(0, 2)
          .join(".") + ".",
      ]) {
        const answer = await direct(token);
        expect(answer.status, String(token)).toBe(401);
        expect(answer.body.error.name).toBe("Unauthenticated");
      }
    });
  }
});

describe("refusal 2: permissions are checked before the backend sees the call", () => {
  test("a member calling greet is refused, and hello never receives it", async () => {
    const before = (await stats()).calls.greet;
    const refused = await call(tokens["bea:hello"], "app.bb.hello", "greet", { greeting: "Hi" });
    expectRefused(refused, 403, "Forbidden");
    expect(refused.body.error.message).toBe('You need "Change the greeting" for this.');
    expect((await stats()).calls.greet).toBe(before);
    const allowed = await call(tokens["ada:hello"], "app.bb.hello", "greet", { greeting: "Hi" });
    expect(allowed.status).toBe(200);
    expect((await stats()).calls.greet).toBe(before + 1);
  });
});

describe("refusal 3: an app calls only what it uses, and private operations only its own", () => {
  test("an app that does not use app.bb.hello cannot call whoami", async () => {
    expectRefused(await call(tokens["ada:other"], "app.bb.hello", "whoami"), 403, "Forbidden");
  });
  test("an app that uses it can call whoami, but not internal.stats", async () => {
    const whoami = await call(tokens["bea:peer"], "app.bb.hello", "whoami");
    expect(whoami.body).toEqual({ name: "Bea", role: "member" });
    expectRefused(
      await call(tokens["ada:peer"], "app.bb.hello", "internal.stats"),
      403,
      "Forbidden",
    );
    expect((await call(tokens["ada:hello"], "app.bb.hello", "internal.stats")).status).toBe(200);
  });
});

describe("the seven checks, in order", () => {
  test("1. Unauthenticated: no token, a bad one, one from another key, an expired one", async () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = JSON.parse(
      Buffer.from(tokens["ada:hello"]!.split(".")[1]!, "base64url").toString(),
    );
    const forged = signJwt(claims, generateKeyPairSync("ed25519").privateKey, key.kid);
    const expired = signJwt({ ...claims, exp: now - 1 }, key.key, key.kid);
    const notForTheRouter = signJwt({ ...claims, aud: "hello" }, key.key, key.kid);
    for (const token of [undefined, "nonsense", forged, expired, notForTheRouter]) {
      // It is the first check: a wrong workspace and operation do not change the answer.
      expectRefused(
        await call(token, "app.bb.nope", "nope", {}, "ws_nope"),
        401,
        "Unauthenticated",
      );
    }
  });

  test("1. Unauthenticated: a token whose sign-in has ended", async () => {
    const second = await bea.another("bea@example.com");
    const token = await second.frameToken("hello");
    expect((await call(token, "app.bb.hello", "whoami")).status).toBe(200);
    expect((await second.call("POST", "/shell/auth/sign-out", {})).status).toBe(200);
    expectRefused(await call(token, "app.bb.hello", "whoami"), 401, "Unauthenticated");
  });

  test("2. UnknownWorkspace", async () => {
    expectRefused(
      await call(tokens["ada:hello"], "app.bb.hello", "whoami", {}, "ws_nope"),
      404,
      "UnknownWorkspace",
    );
  });

  test("3. UnknownOperation", async () => {
    for (const [api, op] of [
      ["app.bb.nope", "whoami"],
      ["app.bb.hello", "nope"],
      ["app.bb.hello", "constructor"],
      ["app.bb.hello", "__proto__"],
    ]) {
      expectRefused(await call(tokens["ada:other"], api!, op!), 404, "UnknownOperation");
    }
  });

  test("4. Forbidden: the calling app may not use the API", async () => {
    expectRefused(
      await call(tokens["ada:other"], "app.bb.hello", "whoami", "not json"),
      403,
      "Forbidden",
    );
  });

  test("5. Forbidden: the member lacks the permission", async () => {
    expectRefused(
      await call(tokens["bea:hello"], "app.bb.hello", "greet", "not json"),
      403,
      "Forbidden",
    );
  });

  test("6. InvalidInput, naming the first field that does not fit", async () => {
    const greet = (body: unknown) => call(tokens["ada:hello"], "app.bb.hello", "greet", body);
    const cases: Array<[unknown, string]> = [
      ["not json", "The body must be JSON."],
      [{}, "`greeting` is required."],
      [{ greeting: 5 }, "`greeting` must be a string."],
      [{ greeting: "x".repeat(81) }, "`greeting` must be at most 80 characters."],
      [[], "The input must be an object."],
    ];
    for (const [body, message] of cases) {
      const answer = await greet(body);
      expectRefused(answer, 400, "InvalidInput");
      expect(answer.body.error.message).toBe(message);
    }
    // Unknown fields are allowed.
    expect((await greet({ greeting: "Hey", extra: true })).status).toBe(200);
  });

  test("7. BackendUnavailable", async () => {
    expectRefused(
      await call(tokens["ada:peer"], "test.bb.down", "ping"),
      502,
      "BackendUnavailable",
    );
  });

  test("then the answer is passed back: a result, a declared error, a failure", async () => {
    const whoami = await call(tokens["ada:peer"], "test.bb.whoamipy", "whoami");
    expect(whoami.status).toBe(200);
    expect(whoami.body).toMatchObject({ name: "Ada", role: "owner" });
    const rude = await call(tokens["ada:hello"], "app.bb.hello", "greet", { greeting: "Shut up" });
    expectRefused(rude, 422, "TooRude", "app");
    expect(rude.body.error.message).toBe("That greeting is too rude.");
    expectRefused(
      await call(tokens["ada:peer"], "test.bb.whoamipy", "broken"),
      502,
      "BackendFailed",
    );
  });
});

describe("around the router", () => {
  test("answers allow any origin, are never cached, and preflights pass", async () => {
    const answer = await call(undefined, "app.bb.hello", "whoami");
    expect(answer.response.headers.get("access-control-allow-origin")).toBe("*");
    expect(answer.response.headers.get("cache-control")).toBe("no-store");
    const preflight = await raw(platform.port, "OPTIONS", `/api/w/${ws}/app.bb.hello/whoami`, {
      origin: "null",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization, content-type",
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("*");
    expect(preflight.headers["access-control-allow-headers"]).toMatch(/authorization/);
    // A cookie is no use under /api.
    const withCookie = await frameCall(
      platform.url,
      undefined,
      `/api/w/${ws}/app.bb.hello/whoami`,
      {},
      {
        cookie: ada.cookieHeader(),
      },
    );
    expect(withCookie.status).toBe(401);
  });

  test("the catalog and the public keys", async () => {
    const get = (path: string, token?: string) =>
      fetch(platform.url + path, {
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      });
    const catalog = await get(`/api/w/${ws}/catalog/app.bb.hello`, tokens["bea:peer"]);
    expect(catalog.status).toBe(200);
    expect(JSON.parse(readFileSync(join(helloApp, "api.json"), "utf8"))).toEqual(
      await catalog.json(),
    );
    expect((await get(`/api/w/${ws}/catalog/app.bb.hello`)).status).toBe(401);
    expect((await get(`/api/w/${ws}/catalog/app.bb.nope`, tokens["bea:peer"])).status).toBe(404);
    const jwks = await (await get("/.well-known/jwks.json")).json();
    expect(jwks.keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA", kid: key.kid });
    expect(jwks.keys[0].d).toBeUndefined();
  });

  test("a frame token says which APIs and operations the app may use", async () => {
    const peer = await ada.call("POST", "/shell/token", { app: "peer" });
    expect(peer.body.workspaces[0].id).toBe(ws);
    expect(peer.body.workspaces[0].apis["app.bb.hello"].operations).toEqual([
      "whoami",
      "greeting",
      "greet",
    ]);
    const hello = await ada.call("POST", "/shell/token", { app: "hello" });
    expect(hello.body.workspaces[0].apis["app.bb.hello"].operations).toContain("internal.stats");
    expect((await ada.call("POST", "/shell/token", { app: "whoami-py" })).status).toBe(404);
    expect((await ada.call("POST", "/shell/token", { app: "nope" })).status).toBe(404);
    expect(
      (await ada.call("GET", "/shell/apps")).body.apps.map((a: { id: string }) => a.id),
    ).toEqual(["hello", "other", "peer"]);
  });

  test("an app's files: sandboxed HTML, any origin, index.html for routes, frames only", async () => {
    const file = (path: string, dest = "iframe") =>
      raw(platform.port, "GET", path, { "sec-fetch-dest": dest });
    const page = await file("/apps/hello/");
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toBe(
      "sandbox allow-scripts allow-forms allow-popups allow-downloads",
    );
    expect(page.headers["access-control-allow-origin"]).toBe("*");
    const route = await file("/apps/hello/sandbox");
    expect(route.body.text).toContain('<main id="page">');
    expect(route.headers["content-security-policy"]).toMatch(/^sandbox/);
    const script = /src="(\/apps\/hello\/assets\/[^"]+\.js)"/.exec(page.body.text)![1]!;
    const js = await file(script, "script");
    expect(js.headers["content-type"]).toMatch(/javascript/);
    expect(js.headers["access-control-allow-origin"]).toBe("*");
    expect(js.headers["content-security-policy"]).toBeUndefined();
    const outside = await file("/apps/hello/sandbox?x=1", "document");
    expect(outside.status).toBe(302);
    expect(outside.headers["location"]).toBe("/a/hello/sandbox?x=1");
    expect((await file("/apps/nope/")).status).toBe(404);
    expect((await file("/apps/hello/%2e%2e/app.json")).status).toBe(400);
    expect((await file("/apps/hello/..%2fapp.json")).status).toBe(404);
  });
});

describe("backends", () => {
  test("a backend that exits is started again", async () => {
    const first = (await stats()).pid as number;
    process.kill(first, "SIGKILL");
    await waitUntil(async () => {
      const answer = await call(tokens["ada:hello"], "app.bb.hello", "internal.stats");
      return answer.status === 200 && answer.body.pid !== first;
    });
    expect(platform.output()).toMatch(/\[hello\] exited/);
  });

  test("a backend that keeps failing is started again, more slowly each time", async () => {
    await platform.waitFor(/\[down\] exited \(code 3\); starting it again in 1s/);
    await platform.waitFor(/\[down\] exited \(code 3\); starting it again in 2s/);
    await platform.waitFor(/\[down\] exited \(code 3\); starting it again in 4s/);
  });
});

describe("removal", () => {
  test("a removed member's frame tokens stop working at once", async () => {
    const token = tokens["bea:peer"]!;
    expect((await call(token, "app.bb.hello", "whoami")).status).toBe(200);
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id;
    expect((await ada.call("DELETE", `/shell/members/${beaId}`)).status).toBe(200);
    expectRefused(await call(token, "app.bb.hello", "whoami"), 401, "Unauthenticated");
  });
});

describe("stopping the platform", () => {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(`with ${signal} leaves no child process behind`, async () => {
      const { platform: other, ada: owner } = await withTwo({ apps: apps() });
      await other.waitFor(/\[hello\] ready/);
      await other.waitFor(/\[whoami-py\] ready/);
      const token = await owner.frameToken("hello");
      const peer = await owner.frameToken("peer");
      const otherWs = (await owner.call("GET", "/shell/me")).body.workspace.id;
      const helloPid = (
        await frameCall(other.url, token, `/api/w/${otherWs}/app.bb.hello/internal.stats`)
      ).body.pid;
      const pythonPid = (
        await frameCall(other.url, peer, `/api/w/${otherWs}/test.bb.whoamipy/whoami`)
      ).body.pid;
      const supervisors = childrenOf(other.child.pid!);
      expect(supervisors.length).toBeGreaterThanOrEqual(2);
      const pids = [helloPid, pythonPid, ...supervisors];
      expect(pids.every(alive)).toBe(true);
      await other.stop(signal);
      await waitUntil(() => !pids.some(alive), 8000);
    });
  }
});

const childrenOf = (pid: number) =>
  readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number);
