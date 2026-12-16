import { Http, type SocketPeer } from "@get-bb/plugin/http";
import { installServiceReader } from "../../helpers/service-reader.js";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { setExperiments, setRequireSignIn, upsertHost } from "@bb/db";
import WebSocket, { type ClientOptions, type RawData } from "ws";
import {
  createTestAppHarness,
  createTestDaemonHostKey,
  startTestServer,
  localAuthorization,
  type RunningTestServer,
  type TestAppHarness,
} from "../../helpers/test-app.js";
import { createMockHubSocket } from "../../helpers/mock-hub-socket.js";

const BASE = "http://127.0.0.1:3334";
const EVIL_ORIGIN = "https://evil.example";

const WIRE_SOURCE = `
  import { defineRpcContract, experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
  import { z } from "zod";
  const rpcContract = defineRpcContract({
    echo: {
      input: z.object({ x: z.number().optional(), kept: z.boolean().optional() }),
      output: z.object({ echoed: z.unknown() }),
    },
    refuse: {
      input: z.enum(["forbidden", "not_found", "conflict", "invalid"]),
      output: z.null(),
      invalidates: () => ["private"],
    },
    boom: { input: z.record(z.string(), z.unknown()), output: z.null() },
    publish: {
      input: z.object({ channel: z.string(), payload: z.unknown() }),
      output: z.literal("published"),
    },
    publishBad: { input: z.record(z.string(), z.unknown()), output: z.null() },
    invalidOutput: { input: z.null(), output: z.string() },
    bigintResult: { input: z.null(), output: z.any() },
    cyclicResult: { input: z.null(), output: z.any() },
    nonFiniteResult: { input: z.null(), output: z.any() },
    validated: { input: z.object({ value: z.string().min(1) }), output: z.string() },
    tagged: {
      input: z.object({ id: z.string() }),
      output: z.record(z.string(), z.number()),
      tags: (input: any) => ["item:" + input.id],
      keyTags: (key: string) => ["row:" + key],
      invalidates: (input: any) => ["item:" + input.id],
    },
  });
  export default function plugin(bb: any) {
    bb.http.route("GET", "/caller", (c: any) => c.json(bb.http.experimental_caller(c)), { auth: "none" });
    bb.http.route("GET", "/hello", (c: any) => c.json({ message: "hello v1" }));
    bb.http.route("POST", "/echo", async (c: any) =>
      c.json({ echoed: await c.req.json() }));
    bb.http.route("DELETE", "/echo", (c: any) => c.json({ deleted: true }));
    bb.http.route("POST", "/socket", async (c: any) =>
      c.json({ http: await c.req.json() }));
    bb.http.route("GET", "/guarded", (c: any) => c.json({ guarded: true }), {
      auth: "token",
    });
    bb.http.route("GET", "/open", (c: any) => c.json({ open: true }), {
      auth: "none",
    });
    bb.http.route("GET", "/scoped", (c: any) => c.json({ scoped: true }), {
      auth: "local",
      experimental_oauthScope: "bb",
    });
    bb.http.route("GET", "/boom", () => {
      throw new Error("route boom");
    });
    bb.http.route("GET", "/foreign", () => {
      const real = new Response(JSON.stringify({ foreign: true }), {
        status: 201,
        statusText: "Created",
        headers: { "content-type": "application/json", "x-foreign": "yes" },
      });
      return {
        status: real.status,
        statusText: real.statusText,
        headers: real.headers,
        body: real.body,
        arrayBuffer: () => real.arrayBuffer(),
        clone: () => real.clone(),
      };
    });
    bb.http.route("GET", "/foreign-stream", () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode("first;"));
          await globalThis.__releaseSecondChunk;
          controller.enqueue(encoder.encode("second"));
          controller.close();
        },
      });
      const real = new Response(stream, { status: 200 });
      return {
        status: real.status,
        statusText: real.statusText,
        headers: real.headers,
        body: real.body,
        arrayBuffer: () => real.arrayBuffer(),
        clone: () => real.clone(),
      };
    });
    bb.http.route("GET", "/not-a-response", () => ({ status: 200 }));
    bb.http.experimental_websocket("/socket", (context: any) => ({
      onOpen(socket: any) {
        socket.send(JSON.stringify({
          marker: context.headers.get("x-test-marker"),
          path: context.url.pathname,
        }));
      },
      onMessage(socket: any, data: any) {
        socket.send(data);
      },
    }));
    bb.http.experimental_websocket("/guarded-socket", () => ({
      onOpen(socket: any) {
        socket.send("guarded");
      },
    }), { auth: "token" });
    bb.http.experimental_websocket("/open-socket", () => ({
      onOpen(socket: any) {
        socket.send("open");
      },
    }), { auth: "none" });
    bb.http.experimental_websocket("/boom-socket", () => {
      throw new Error("socket factory boom");
    }, { auth: "none" });
    bb.http.experimental_websocket("/event-boom", () => ({
      onMessage(socket: any, data: any) {
        if (data === "boom") throw new Error("socket message boom");
        socket.send(data);
      },
    }), { auth: "none" });
    bb.rpc.register(rpcContract, {
      refuse: async (code: any) => {
        throw new experimental_PluginRpcRefusal({ code, message: "Cannot change this item", issues: [{ path: ["id"], message: "Unavailable" }] });
      },
      echo: async (input: any) => ({ echoed: input }),
      tagged: async () => ({ a: 1 }),
      boom: async () => {
        throw new Error("rpc boom");
      },
      publish: async (input: any) => {
        bb.realtime.publish(input.channel, input.payload);
        return "published";
      },
      publishBad: async () => {
        bb.realtime.publish("bad", { n: BigInt(1) });
      },
      invalidOutput: () => 42,
      bigintResult: () => BigInt(1),
      cyclicResult: () => {
        const value: any = {};
        value.self = value;
        return value;
      },
      nonFiniteResult: () => ({ value: Number.NaN }),
      validated: (input: any) => {
        globalThis.__validatedRpcCalls = (globalThis.__validatedRpcCalls ?? 0) + 1;
        return input.value;
      },
    });
  }
`;

async function writePlugin(
  dir: string,
  options: { name: string; serverSource: string },
): Promise<string> {
  const rootDir = join(dir, options.name);
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: options.name,
      version: "0.1.0",
      bb: {
        name: "Wire fixture",
        description: "Plugin wire fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), options.serverSource);
  return rootDir;
}

let wireFixture: TestAppHarness;
let wireRoot: string;

beforeAll(async () => {
  wireFixture = await createTestAppHarness({ devAppPort: 5173 });
  wireRoot = await writePlugin(join(wireFixture.config.dataDir, "fixtures"), {
    name: "bb-plugin-wire",
    serverSource: WIRE_SOURCE,
  });
  const entry = await wireFixture.pluginService.installPath(wireRoot);
  expect(entry.status).toBe("running");
  await wireFixture.pluginService.stop();
});

afterAll(async () => {
  await wireFixture.cleanup();
});

async function installWireFixture(harness: TestAppHarness): Promise<string> {
  await writeFile(join(wireRoot, "server.ts"), WIRE_SOURCE);
  await mkdir(join(harness.config.dataDir, "plugins", "runtime"), {
    recursive: true,
  });
  await cp(
    join(wireFixture.config.dataDir, "plugins", "runtime", "server"),
    join(harness.config.dataDir, "plugins", "runtime", "server"),
    { recursive: true },
  );
  return wireRoot;
}

async function rpc(
  harness: TestAppHarness,
  method: string,
  input: unknown,
  init: { origin?: string; contentType?: string | null } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  const contentType =
    init.contentType === undefined ? "application/json" : init.contentType;
  if (contentType !== null) headers["content-type"] = contentType;
  if (init.origin !== undefined) headers.origin = init.origin;
  return await harness.app.request(
    `${BASE}/api/v1/plugins/wire/rpc/${method}`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(input),
    },
  );
}

describe("plugin wire surfaces (http/rpc dispatcher + realtime)", () => {
  let harness: TestAppHarness;
  let rootDir: string;

  beforeEach(async () => {
    harness = await createTestAppHarness({ devAppPort: 5173 });
    setExperiments(harness.deps.db, { serverRoutes: true });
    setRequireSignIn(harness.deps.db, true);
    rootDir = await installWireFixture(harness);
    const entry = await harness.pluginService.installPath(rootDir);
    expect(entry.status).toBe("running");
  });

  afterEach(async () => {
    await harness.pluginService.stop();
    await harness.cleanup();
  });

  it("serves scoped Fetch handlers alongside V1 with host caller identity and cancels a retired response", async () => {
    const id = "web-fixture";
    let lifetime: AbortSignal | undefined;
    let cancelled = 0;
    let late: AbortSignal | undefined;
    let lateCancellations = 0;
    let echoCalls = 0;
    try {
      const { client } = await installServiceReader(
        harness,
        id,
        Http,
        async (http) => {
          http.route("GET", "/caller", ({ caller }) => Response.json(caller), {
            auth: "none",
          });
          http.route("post", "/echo", async ({ request }) => {
            echoCalls++;
            return Response.json({ echoed: await request.json() });
          });
          http.route("GET", "/late-stream", async ({ signal }) => {
            late = signal;
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            );
            return new Response(
              new ReadableStream({
                cancel() {
                  lateCancellations++;
                },
              }),
            );
          });
          http.route("GET", "/stream", ({ signal }) => {
            lifetime = signal;
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new Uint8Array([8, 9]));
                },
                cancel() {
                  cancelled++;
                },
              }),
              { status: 201, headers: { "x-fixture": "stream" } },
            );
          });
          http.route("GET", "/scoped", () => Response.json({ scoped: true }), {
            oauthScope: "bb",
          });
          expect(() =>
            http.route("GET", "/caller", () => new Response()),
          ).toThrow("already registered");
          expect(() =>
            http.route("GET", "/bad", () => new Response(), {
              auth: "token",
              oauthScope: "bb",
            }),
          ).toThrow("needs auth");
          expect(() =>
            http.route("GET", "/extra", () => new Response(), {
              ...{ unknown: "yes" },
              auth: "local",
            }),
          ).toThrow();
        },
        "register",
      );
      const path = (owner: string, part: string) =>
        BASE + "/api/v1/plugins/" + owner + "/http/" + part;
      expect(() => client.route("GET", "/late", () => new Response())).toThrow(
        "during activation",
      );
      expect(client).not.toHaveProperty("caller");
      const read = async (owner: string, part: string) =>
        (await harness.app.request(path(owner, part))).json();
      const caller = await read(id, "caller");
      expect(caller).toEqual(await read("wire", "caller"));
      expect(caller).toMatchObject({ kind: "owner" });
      expect(await read(id, "scoped")).toEqual(await read("wire", "scoped"));
      const post = (owner: string) =>
        harness.app.request(path(owner, "echo"), {
          method: "POST",
          body: JSON.stringify({ value: 12 }),
          headers: { "content-type": "application/json" },
        });
      expect(await (await post(id)).json()).toEqual(
        await (await post("wire")).json(),
      );
      expect(echoCalls).toBe(1);
      const controller = new AbortController();
      const pending = harness.app.request(path(id, "late-stream"), {
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(late).toBeDefined());
      controller.abort();
      expect((await pending).status).toBe(503);
      expect(late?.aborted).toBe(true);
      expect(lateCancellations).toBe(1);
      expect(
        harness.pluginService.list().find((p) => p.id === id)?.handlerStats
          .errorCount,
      ).toBe(0);
      const res = await harness.app.request(path(id, "stream"));
      expect(res.status).toBe(201);
      expect(res.headers.get("x-fixture")).toBe("stream");
      const body = res.body!.getReader();
      expect((await body.read()).value).toEqual(new Uint8Array([8, 9]));
      const ended = expect(body.read()).rejects.toThrow();
      await harness.pluginService.setEnabled(id, false);
      await ended;
      expect(lifetime?.aborted).toBe(true);
      expect(cancelled).toBe(1);
      expect(() => client.websocket("/late", () => ({}))).toThrow();
      expect((await post(id)).ok).toBe(false);
      expect(echoCalls).toBe(1);
      expect(await read("wire", "caller")).toEqual(caller);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("serves a registered route for local requests (no origin, and app origins)", async () => {
    const bare = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
    );
    expect(bare.status).toBe(200);
    expect(await bare.json()).toEqual({ message: "hello v1" });

    const sameOrigin = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
      { headers: { origin: BASE } },
    );
    expect(sameOrigin.status).toBe(200);

    const appOrigin = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
      { headers: { origin: "https://bb.example.test" } },
    );
    expect(appOrigin.status).toBe(200);
  });

  it("reports only the authenticated caller and maps a Connect machine to its bb host", async () => {
    const caller = async (headers: Record<string, string>) => {
      const response = await harness.app.fetch(
        new Request(`${BASE}/api/v1/plugins/wire/http/caller`, { headers }),
        { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
      );
      expect(response.status).toBe(200);
      return response.json();
    };
    const gate = {
      "x-bb-gate-auth": "machine",
      "x-bb-gate-machine-id": "cloud-machine",
    };
    const trusted = {
      ...gate,
      "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
    };
    expect(await caller(gate)).toEqual({ kind: "other" });
    expect(
      await caller({
        ...gate,
        authorization: await localAuthorization(harness.config.dataDir),
      }),
    ).toEqual({ kind: "owner", serverHostId: null });
    await writeFile(
      join(harness.config.dataDir, "host-id"),
      "server-local-host\n",
    );
    expect(
      await caller({
        authorization: await localAuthorization(harness.config.dataDir),
      }),
    ).toEqual({ kind: "owner", serverHostId: "server-local-host" });
    expect(
      await caller({
        ...gate,
        authorization: `Bearer ${createTestDaemonHostKey({ hostId: "direct-host" })}`,
      }),
    ).toEqual({ kind: "machine", hostId: "direct-host" });
    expect(await caller(trusted)).toEqual({ kind: "machine", hostId: null });
    for (const id of ["first-host", "second-host"]) {
      upsertHost(harness.deps.db, harness.deps.hub, {
        id,
        name: id,
        connectMachineId: "cloud-machine",
      });
      expect(await caller(trusted)).toEqual({
        kind: "machine",
        hostId: id === "first-host" ? id : null,
      });
    }
  });

  it("local auth rejects foreign origins but accepts signed-in LAN and configured proxy serving", async () => {
    const authorization = await localAuthorization(harness.config.dataDir);
    const anonymousLan = await harness.app.fetch(
      new Request("http://100.64.158.8:3334/api/v1/plugins/wire/http/hello", {
        headers: { origin: "http://100.64.158.8:3334" },
      }),
      { incoming: { socket: { remoteAddress: "100.64.158.8" } } },
    );
    expect(anonymousLan.status).toBe(401);

    const foreignOrigin = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
      { headers: { origin: EVIL_ORIGIN } },
    );
    expect(foreignOrigin.status).toBe(403);
    expect(await foreignOrigin.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("not a local BB app origin"),
    });

    const copiedPort = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
      { headers: { origin: "http://evil.example:3334" } },
    );
    expect(copiedPort.status).toBe(403);

    const sameOriginLan = await harness.app.request(
      "http://100.64.158.8:3334/api/v1/plugins/wire/http/hello",
      { headers: { authorization, origin: "http://100.64.158.8:3334" } },
    );
    expect(sameOriginLan.status).toBe(200);

    const sameOriginReverseProxy = await harness.app.request(
      "https://bb.example.test/api/v1/plugins/wire/http/hello",
      { headers: { authorization, origin: "https://bb.example.test" } },
    );
    expect(sameOriginReverseProxy.status).toBe(200);

    const directDev = await harness.app.request(
      "http://100.64.158.8:3334/api/v1/plugins/wire/http/hello",
      { headers: { authorization, origin: "http://100.64.158.8:5173" } },
    );
    expect(directDev.status).toBe(200);

    const proxiedDev = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
      {
        headers: {
          authorization,
          origin: "http://100.64.158.8:5173",
          "x-forwarded-host": "100.64.158.8:5173",
        },
      },
    );
    expect(proxiedDev.status).toBe(200);
  });

  it("local auth requires application/json on non-GET requests", async () => {
    const noContentType = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/echo`,
      { method: "POST", body: JSON.stringify({ a: 1 }) },
    );
    expect(noContentType.status).toBe(415);

    const json = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/echo`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ a: 1 }),
      },
    );
    expect(json.status).toBe(200);
    expect(await json.json()).toEqual({ echoed: { a: 1 } });
  });

  it("local auth lets a DELETE through without a content type, as it carries no body", async () => {
    const bodyless = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/echo`,
      { method: "DELETE" },
    );
    expect(bodyless.status).toBe(200);
    expect(await bodyless.json()).toEqual({ deleted: true });

    const notJson = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/echo`,
      {
        method: "DELETE",
        headers: { "content-type": "text/plain" },
        body: "x",
      },
    );
    expect(notJson.status).toBe(415);

    const hostile = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/echo`,
      { method: "DELETE", headers: { origin: EVIL_ORIGIN } },
    );
    expect(hostile.status).toBe(403);
  });

  it("guards plugin install while preserving missing-Origin JSON clients", async () => {
    const install = vi
      .spyOn(harness.pluginService, "install")
      .mockRejectedValue(new Error("install sentinel"));
    const body = JSON.stringify({ source: "npm:attacker-plugin@1.0.0" });

    const hostile = await harness.app.request(
      `${BASE}/api/v1/plugins/install`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: EVIL_ORIGIN,
        },
        body,
      },
    );
    expect(hostile.status).toBe(403);
    expect(install).not.toHaveBeenCalled();

    const simpleRequest = await harness.app.request(
      `${BASE}/api/v1/plugins/install`,
      {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body,
      },
    );
    expect(simpleRequest.status).toBe(415);
    expect(install).not.toHaveBeenCalled();

    const nodeClient = await harness.app.request(
      `${BASE}/api/v1/plugins/install`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      },
    );
    expect(nodeClient.status).toBe(422);
    expect(await nodeClient.json()).toEqual({
      ok: false,
      error: "install sentinel",
    });
    expect(install).toHaveBeenCalledOnce();
  });

  it("token auth: 401 without the token, works with header or query, rotate invalidates", async () => {
    const unauthorized = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/guarded`,
    );
    expect(unauthorized.status).toBe(401);

    const issued = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/token`,
      { method: "POST" },
    );
    expect(issued.status).toBe(200);
    const { token } = (await issued.json()) as { token: string };
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const malformed = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/token`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      },
    );
    expect(malformed.status).toBe(400);

    const viaHeader = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/guarded`,
      { headers: { "x-bb-plugin-token": token, origin: EVIL_ORIGIN } },
    );
    expect(viaHeader.status).toBe(200);
    expect(await viaHeader.json()).toEqual({ guarded: true });

    const viaQuery = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/guarded?token=${token}`,
    );
    expect(viaQuery.status).toBe(200);

    const rotated = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/token`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rotate: true }),
      },
    );
    const { token: nextToken } = (await rotated.json()) as { token: string };
    expect(nextToken).not.toBe(token);

    const staleToken = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/guarded`,
      { headers: { "x-bb-plugin-token": token } },
    );
    expect(staleToken.status).toBe(401);

    const freshToken = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/guarded`,
      { headers: { "x-bb-plugin-token": nextToken } },
    );
    expect(freshToken.status).toBe(200);

    const unknownPlugin = await harness.app.request(
      `${BASE}/api/v1/plugins/ghost/token`,
      { method: "POST" },
    );
    expect(unknownPlugin.status).toBe(404);
  });

  it('auth "none" passes foreign origins through', async () => {
    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/open`,
      { headers: { origin: EVIL_ORIGIN } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ open: true });
  });

  it("admits gate OAuth clients only on routes that ask for their scope", async () => {
    const tunnelled = (path: string, scope: string) =>
      harness.app.request(`${BASE}/api/v1/plugins/wire/http/${path}`, {
        headers: {
          "x-bb-tunnel-marker": harness.deps.access.tunnelMarker,
          "x-bb-gate-auth": "oauth",
          "x-bb-gate-oauth-scope": scope,
        },
      });
    const granted = await tunnelled("scoped", "openid bb");
    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({ scoped: true });
    expect((await tunnelled("scoped", "openid")).status).toBe(403);
    expect((await tunnelled("hello", "bb")).status).toBe(401);

    const forged = await harness.app.fetch(
      new Request(`http://100.64.158.8:3334/api/v1/plugins/wire/http/scoped`, {
        headers: {
          "x-bb-gate-auth": "oauth",
          "x-bb-gate-oauth-scope": "bb",
        },
      }),
      { incoming: { socket: { remoteAddress: "100.64.158.8" } } },
    );
    expect(forged.status).toBe(401);

    const signedIn = await harness.app.request(
      "http://100.64.158.8:3334/api/v1/plugins/wire/http/scoped",
      {
        headers: {
          authorization: await localAuthorization(harness.config.dataDir),
        },
      },
    );
    expect(signedIn.status).toBe(200);
  });

  it("maps unknown route → 404, unknown plugin → 404, disabled plugin → 503", async () => {
    const unknownRoute = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/nope`,
    );
    expect(unknownRoute.status).toBe(404);

    const unknownPlugin = await harness.app.request(
      `${BASE}/api/v1/plugins/ghost/http/hello`,
    );
    expect(unknownPlugin.status).toBe(404);
    expect(await unknownPlugin.json()).toMatchObject({
      error: 'unknown plugin "ghost"',
    });

    await harness.pluginService.setEnabled("wire", false);
    const notRunning = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
    );
    expect(notRunning.status).toBe(503);
    expect(await notRunning.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("not running"),
    });
  });

  it("maps a throwing route handler to a 500 and counts it in handlerStats", async () => {
    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/boom`,
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("route boom"),
    });
    const entry = harness.pluginService.list().find((p) => p.id === "wire");
    expect(entry?.handlerStats.errorCount).toBe(1);
    expect(entry?.statusDetail).toContain("http GET /boom failed");
  });

  it("adopts a structurally valid Response from another realm (#1661)", async () => {
    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/foreign`,
    );
    expect(response).toBeInstanceOf(Response);
    expect(response.status).toBe(201);
    expect(response.headers.get("x-foreign")).toBe("yes");
    expect(await response.json()).toEqual({ foreign: true });
    const entry = harness.pluginService.list().find((p) => p.id === "wire");
    expect(entry?.handlerStats.errorCount).toBe(0);
  });

  it("streams a foreign response body instead of buffering it", async () => {
    let release!: () => void;
    (globalThis as any).__releaseSecondChunk = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const response = await harness.app.request(
        `${BASE}/api/v1/plugins/wire/http/foreign-stream`,
      );
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      const first = await reader.read();
      expect(decoder.decode(first.value)).toBe("first;");
      release();
      let rest = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        rest += decoder.decode(chunk.value, { stream: true });
      }
      expect(rest).toBe("second");
    } finally {
      release();
      delete (globalThis as any).__releaseSecondChunk;
    }
  });

  it("rejects a non-Response return with a pointed 500 at the invoke boundary", async () => {
    const response = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/not-a-response`,
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining(
        "http route handler must return a Response",
      ),
    });
  });

  it("successful reload atomically replaces the complete route and rpc tables", async () => {
    await writeFile(
      join(rootDir, "server.ts"),
      `
        export default function plugin(bb: any) {
          bb.http.route("GET", "/hello", (c: any) => c.json({ message: "hello v2" }));
        }
      `,
    );
    await harness.pluginService.reload("wire");

    const swapped = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
    );
    expect(await swapped.json()).toEqual({ message: "hello v2" });

    const staleRpc = await rpc(harness, "echo", { x: 1 });
    expect(staleRpc.status).toBe(404);
  });

  it("failed reload keeps the complete previous route and rpc tables", async () => {
    const previousApi = harness.pluginService.getApi("wire");
    await writeFile(
      join(rootDir, "server.ts"),
      `
        export default function plugin(bb: any) {
          const schema = { "~standard": { version: 1, vendor: "test", validate: (value: any) => ({ value }) } };
          bb.http.route("GET", "/candidate", (c: any) => c.json({ candidate: true }));
          bb.rpc.register({ candidate: { input: schema, output: schema } }, { candidate: () => ({ candidate: true }) });
          throw new Error("candidate failed");
        }
      `,
    );

    await harness.pluginService.reload("wire");

    expect(harness.pluginService.getApi("wire")).toBe(previousApi);
    const oldRoute = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/hello`,
    );
    expect(await oldRoute.json()).toEqual({ message: "hello v1" });
    const oldRpc = await rpc(harness, "echo", { kept: true });
    expect(await oldRpc.json()).toEqual({
      ok: true,
      result: { echoed: { kept: true } },
    });
    const candidateRoute = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/http/candidate`,
    );
    expect(candidateRoute.status).toBe(404);
    const candidateRpc = await rpc(harness, "candidate", {});
    expect(candidateRpc.status).toBe(404);
    expect(
      harness.pluginService.list().find((plugin) => plugin.id === "wire"),
    ).toMatchObject({
      status: "running",
      statusDetail: expect.stringContaining("reload failed: candidate failed"),
    });
  });

  it("rpc: happy path, handler error → 500 envelope, unknown method → 404", async () => {
    const ok = await rpc(harness, "echo", { x: 1 });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      ok: true,
      result: { echoed: { x: 1 } },
    });

    const boom = await rpc(harness, "boom", {});
    expect(boom.status).toBe(500);
    expect(await boom.json()).toEqual({
      ok: false,
      error: { code: "handler_error", message: "rpc boom" },
    });

    expect(
      harness.pluginService.list().find((p) => p.id === "wire"),
    ).toMatchObject({
      handlerStats: { errorCount: 1 },
      statusDetail: "rpc boom failed: rpc boom",
    });
    const missing = await rpc(harness, "missing", {});
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      ok: false,
      error: {
        code: "unknown_method",
        message: 'plugin "wire" has no rpc method "missing"',
      },
    });
  });

  it("rpc: a built plugin still declaring the retired invalidates returns only ok and result and still broadcasts its tags", async () => {
    const changed = vi.spyOn(harness.hub, "notifyPluginChanged");
    const response = await rpc(harness, "tagged", { id: "x" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, result: { a: 1 } });
    expect(changed).toHaveBeenCalledWith("wire", ["item:x"]);
  });

  it.each([
    ["forbidden", 403],
    ["not_found", 404],
    ["conflict", 409],
    ["invalid", 422],
  ])(
    "rpc refusal %s returns %s without crash accounting or invalidation",
    async (code, status) => {
      const changed = vi.spyOn(harness.hub, "notifyPluginChanged");
      const before = harness.pluginService.list().find((p) => p.id === "wire");
      const response = await rpc(harness, "refuse", code);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        ok: false,
        error: {
          code,
          message: "Cannot change this item",
          issues: [{ path: ["id"], message: "Unavailable" }],
        },
      });
      const after = harness.pluginService.list().find((p) => p.id === "wire");
      expect(after?.handlerStats.count).toBe(
        (before?.handlerStats.count ?? 0) + 1,
      );
      expect(after?.handlerStats.errorCount).toBe(
        before?.handlerStats.errorCount,
      );
      expect(after?.statusDetail).toBe(before?.statusDetail);
      expect(changed).not.toHaveBeenCalled();
      changed.mockRestore();
    },
  );

  it("rpc rejects invalid input before invocation and rejects invalid output", async () => {
    delete (globalThis as Record<string, unknown>).__validatedRpcCalls;
    const invalidInput = await rpc(harness, "validated", { value: "" });
    expect(invalidInput.status).toBe(400);
    expect(await invalidInput.json()).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "rpc input validation failed",
        issues: [{ path: ["value"] }],
      },
    });
    expect(
      (globalThis as Record<string, unknown>).__validatedRpcCalls,
    ).toBeUndefined();

    const invalidOutput = await rpc(harness, "invalidOutput", null);
    expect(invalidOutput.status).toBe(500);
    expect(await invalidOutput.json()).toMatchObject({
      ok: false,
      error: {
        code: "invalid_output",
        message: "rpc output validation failed",
        issues: expect.any(Array),
      },
    });
  });

  it.each(["bigintResult", "cyclicResult", "nonFiniteResult"])(
    "rpc rejects %s as a non-JSON result",
    async (method) => {
      const response = await rpc(harness, method, null);
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { code: "non_json_result" },
      });
    },
  );

  it("rpc enforces local semantics: JSON-only body, origin check, parseable input", async () => {
    const foreign = await rpc(
      harness,
      "echo",
      { x: 1 },
      { origin: EVIL_ORIGIN },
    );
    expect(foreign.status).toBe(403);

    const notJson = await rpc(harness, "echo", { x: 1 }, { contentType: null });
    expect(notJson.status).toBe(415);

    const badBody = await harness.app.request(
      `${BASE}/api/v1/plugins/wire/rpc/echo`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "not json",
      },
    );
    expect(badBody.status).toBe(400);
    expect(await badBody.json()).toMatchObject({
      ok: false,
      error: { code: "invalid_json" },
    });
  });

  it.each([
    {
      name: "unknown plugin",
      request: () => ({ pluginId: "ghost", headers: {} }),
      status: 404,
      code: "plugin_not_found",
      message: 'unknown plugin "ghost"',
    },
    {
      name: "plugin not running",
      before: (harness: TestAppHarness) =>
        harness.pluginService.setEnabled("wire", false),
      request: () => ({ pluginId: "wire", headers: {} }),
      status: 503,
      code: "plugin_not_running",
      message: 'plugin "wire" is not running (status: disabled)',
    },
    {
      name: "bad caller token",
      request: () => ({
        pluginId: "wire",
        headers: { "x-bb-plugin-caller": "not-a-caller-token" },
      }),
      status: 403,
      code: "invalid_caller",
      message:
        "the x-bb-plugin-caller token isn't a running plugin's caller token",
    },
    {
      name: "non-JSON body",
      request: () => ({
        pluginId: "wire",
        headers: { "content-type": "text/plain" },
      }),
      status: 415,
      code: "unsupported_media_type",
      message: "content-type must be application/json",
    },
  ])(
    "rpc: $name fails with a structured { code, message } error",
    async ({ before, request, status, code, message }) => {
      await before?.(harness);
      const { pluginId, headers } = request();
      const response = await harness.app.request(
        `${BASE}/api/v1/plugins/${pluginId}/rpc/echo`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: "{}",
        },
      );
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        ok: false,
        error: { code, message },
      });
    },
  );

  it("bb.realtime.publish broadcasts a plugin-signal WS frame to connected clients", async () => {
    const systemSocket = createMockHubSocket();
    const threadSocket = createMockHubSocket();
    harness.hub.subscribe(systemSocket, { kind: "system" });
    harness.hub.subscribe(threadSocket, {
      kind: "thread-detail",
      threadId: "thr_x",
    });

    const response = await rpc(harness, "publish", {
      channel: "issues-updated",
      payload: { count: 42 },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      result: "published",
    });

    for (const socket of [systemSocket, threadSocket]) {
      expect(socket.messages).toHaveLength(1);
      expect(JSON.parse(socket.messages[0])).toEqual({
        type: "plugin-signal",
        pluginId: "wire",
        channel: "issues-updated",
        payload: { count: 42 },
      });
    }
  });

  it("bb.realtime.publish rejects payloads that do not survive JSON", async () => {
    const response = await rpc(harness, "publishBad", {});
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: {
        code: "handler_error",
        message: expect.stringContaining("not JSON-serializable"),
      },
    });
  });

  it("rpc resolves the handler after the body arrives, so a reload during the body read never runs a stale handler", async () => {
    const genDir = await writePlugin(join(harness.config.dataDir, "fixtures"), {
      name: "bb-plugin-gen",
      serverSource: `
        import { defineRpcContract } from "@get-bb/plugin-sdk";
        import { z } from "zod";
        const rpcContract = defineRpcContract({ gen: { input: z.record(z.string(), z.unknown()), output: z.object({ gen: z.number() }) } });
        export default function plugin(bb: any) {
          const g = globalThis as any;
          g.__wireGen = (g.__wireGen ?? 0) + 1;
          const gen = g.__wireGen;
          bb.rpc.register(rpcContract, { gen: async () => ({ gen }) });
        }
      `,
    });
    const installed = await harness.pluginService.installPath(genDir);
    expect(installed.status).toBe("running");
    const firstGen = (globalThis as Record<string, unknown>)
      .__wireGen as number;

    let releaseBody!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      releaseBody = resolveGate;
    });
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        await gate;
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    });
    const responsePromise = harness.app.request(
      `${BASE}/api/v1/plugins/gen/rpc/gen`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        duplex: "half",
      } as RequestInit,
    );
    await new Promise((resolveTick) => setTimeout(resolveTick, 25));
    await harness.pluginService.reload("gen");
    releaseBody();
    const response = await responsePromise;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      result: { gen: firstGen + 1 },
    });
  });
});

function pluginWebSocketUrl(
  baseUrl: string,
  path: string,
  id = "wire",
): string {
  const url = new URL(`/api/v1/plugins/${id}/http${path}`, baseUrl);
  url.protocol = "ws:";
  return url.href;
}

function nextWebSocketMessage(
  socket: WebSocket,
): Promise<{ data: RawData; isBinary: boolean }> {
  return new Promise((resolve, reject) => {
    socket.once("message", (data, isBinary) => resolve({ data, isBinary }));
    socket.once("error", reject);
  });
}

function openPluginWebSocket(
  url: string,
  options: ClientOptions = {},
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options);
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

async function openPluginWebSocketWithFirstMessage(
  url: string,
  options: ClientOptions = {},
): Promise<{
  socket: WebSocket;
  firstMessage: Promise<{ data: RawData; isBinary: boolean }>;
}> {
  const socket = new WebSocket(url, options);
  const firstMessage = nextWebSocketMessage(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return { socket, firstMessage };
}

function rejectedPluginWebSocketStatus(
  url: string,
  options: ClientOptions = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options);
    socket.once("open", () => {
      socket.terminate();
      reject(new Error(`WebSocket unexpectedly opened at ${url}`));
    });
    socket.once("unexpected-response", (_request, response) => {
      const status = response.statusCode;
      response.resume();
      if (status === undefined) {
        reject(new Error("WebSocket rejection omitted an HTTP status"));
        return;
      }
      resolve(status);
    });
    socket.once("error", () => {});
  });
}

function webSocketBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

describe("plugin WebSocket routes", () => {
  let server: RunningTestServer;
  let rootDir: string;
  const sockets = new Set<WebSocket>();

  beforeEach(async () => {
    server = await startTestServer({ devAppPort: 5173 });
    setExperiments(server.db, { serverRoutes: true });
    setRequireSignIn(server.db, true);
    rootDir = await installWireFixture(server);
    const entry = await server.pluginService.installPath(rootDir);
    expect(entry.status).toBe("running");
  });

  afterEach(async () => {
    for (const socket of sockets) socket.terminate();
    sockets.clear();
    await server.pluginService.stop();
    await server.close();
  });

  it("holds a serving socket through draft failure and retires it only on handoff", async () => {
    const id = "socket-fixture";
    let version = "first";
    const connected: SocketPeer[] = [];
    const owners: AbortSignal[] = [];
    const closed: number[] = [];
    try {
      await installServiceReader(
        server,
        id,
        Http,
        async (http) => {
          const label = version;
          http.websocket("/events", ({ url, signal }) => {
            owners.push(signal);
            return {
              onOpen(socket) {
                connected.push(socket);
                socket.send(label + ":" + url.pathname);
              },
              onMessage(socket, data) {
                socket.send(data);
              },
              onClose(_socket, event) {
                closed.push(event.code);
              },
            };
          });
          http.route("GET", "/events", () => new Response(label));
          if (label === "bad") throw Error("rejected draft");
        },
        "register",
      );
      const path = "/api/v1/plugins/" + id + "/http/events";
      const connect = async (label: string) => {
        const { socket, firstMessage } =
          await openPluginWebSocketWithFirstMessage(
            pluginWebSocketUrl(server.baseUrl, "/events", id),
            { headers: { authorization: server.localAuthorization } },
          );
        sockets.add(socket);
        expect(String((await firstMessage).data)).toBe(label + ":" + path);
        const plain = await fetch(server.baseUrl + path, {
          headers: { authorization: server.localAuthorization },
        });
        expect(await plain.text()).toBe(label);
        return socket;
      };
      const first = await connect("first");
      version = "bad";
      expect(await server.pluginService.reload(id)).toMatchObject({
        ok: false,
        error: expect.stringContaining("rejected draft"),
      });
      expect(owners[0]?.aborted).toBe(false);
      const text = nextWebSocketMessage(first);
      first.send("after");
      expect(String((await text).data)).toBe("after");
      const ended = new Promise<number>((resolve) =>
        first.once("close", resolve),
      );
      version = "second";
      expect((await server.pluginService.reload(id)).ok).toBe(true);
      expect(await ended).toBe(1012);
      expect(owners[0]?.aborted).toBe(true);
      expect(() => connected[0]!.send("retired")).toThrow();
      expect(closed).toEqual([1012]);
      const second = await connect("second");
      const message = nextWebSocketMessage(second);
      second.send(new Uint8Array([2, 5]));
      const frame = await message;
      expect(frame.isBinary).toBe(true);
      expect(webSocketBytes(frame.data)).toEqual(new Uint8Array([2, 5]));
      await server.pluginService.setEnabled(id, false);
      expect(owners[1]?.aborted).toBe(true);
      expect(closed).toEqual([1012, 1012]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("upgrades an exact path and preserves the ordinary HTTP route on it", async () => {
    const plainGet = await fetch(
      `${server.baseUrl}/api/v1/plugins/wire/http/socket`,
    );
    expect(plainGet.status).toBe(404);
    const plainThrowingGet = await fetch(
      `${server.baseUrl}/api/v1/plugins/wire/http/boom-socket`,
    );
    expect(plainThrowingGet.status).toBe(404);

    const post = await fetch(
      `${server.baseUrl}/api/v1/plugins/wire/http/socket`,
      {
        method: "POST",
        headers: {
          authorization: server.localAuthorization,
          "content-type": "application/json",
        },
        body: JSON.stringify({ value: 42 }),
      },
    );
    expect(await post.json()).toEqual({ http: { value: 42 } });

    const connection = await openPluginWebSocketWithFirstMessage(
      pluginWebSocketUrl(server.baseUrl, "/socket"),
      {
        headers: {
          authorization: server.localAuthorization,
          "x-test-marker": "connected",
        },
      },
    );
    const { socket } = connection;
    sockets.add(socket);
    const opened = await connection.firstMessage;
    expect(JSON.parse(String(opened.data))).toEqual({
      marker: "connected",
      path: "/api/v1/plugins/wire/http/socket",
    });

    const text = nextWebSocketMessage(socket);
    socket.send("hello");
    await expect(text).resolves.toMatchObject({ isBinary: false });
    expect(String((await text).data)).toBe("hello");

    const binary = nextWebSocketMessage(socket);
    socket.send(new Uint8Array([1, 2, 3]));
    const binaryFrame = await binary;
    expect(binaryFrame.isBinary).toBe(true);
    expect(webSocketBytes(binaryFrame.data)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("applies local, token, and none auth modes to upgrade requests", async () => {
    await expect(
      rejectedPluginWebSocketStatus(
        pluginWebSocketUrl(server.baseUrl, "/socket"),
        {
          origin: EVIL_ORIGIN,
          headers: { authorization: server.localAuthorization },
        },
      ),
    ).resolves.toBe(403);
    await expect(
      rejectedPluginWebSocketStatus(
        pluginWebSocketUrl(server.baseUrl, "/socket"),
      ),
    ).resolves.toBe(401);

    const guardedUrl = pluginWebSocketUrl(server.baseUrl, "/guarded-socket");
    await expect(rejectedPluginWebSocketStatus(guardedUrl)).resolves.toBe(401);
    const token = await server.pluginService.httpToken("wire");
    expect(token).toBeDefined();
    const guardedConnection = await openPluginWebSocketWithFirstMessage(
      guardedUrl,
      {
        headers: { "x-bb-plugin-token": token ?? "" },
      },
    );
    const { socket: guarded } = guardedConnection;
    sockets.add(guarded);
    expect(String((await guardedConnection.firstMessage).data)).toBe("guarded");

    const queryConnection = await openPluginWebSocketWithFirstMessage(
      `${guardedUrl}?token=${encodeURIComponent(token ?? "")}`,
    );
    const { socket: queryAuthenticated } = queryConnection;
    sockets.add(queryAuthenticated);
    expect(String((await queryConnection.firstMessage).data)).toBe("guarded");

    const openConnection = await openPluginWebSocketWithFirstMessage(
      pluginWebSocketUrl(server.baseUrl, "/open-socket"),
      { origin: EVIL_ORIGIN },
    );
    const { socket: open } = openConnection;
    sockets.add(open);
    expect(String((await openConnection.firstMessage).data)).toBe("open");
  });

  it("isolates factory and message-handler failures", async () => {
    await expect(
      rejectedPluginWebSocketStatus(
        pluginWebSocketUrl(server.baseUrl, "/boom-socket"),
      ),
    ).resolves.toBe(500);

    const socket = await openPluginWebSocket(
      pluginWebSocketUrl(server.baseUrl, "/event-boom"),
    );
    sockets.add(socket);
    socket.send("boom");
    await vi.waitFor(() => {
      expect(
        server.pluginService.list().find((plugin) => plugin.id === "wire")
          ?.handlerStats.errorCount,
      ).toBe(2);
    });

    const healthy = nextWebSocketMessage(socket);
    socket.send("healthy");
    expect(String((await healthy).data)).toBe("healthy");
  });

  it("closes sockets from the replaced generation with code 1012", async () => {
    const connection = await openPluginWebSocketWithFirstMessage(
      pluginWebSocketUrl(server.baseUrl, "/socket"),
      { headers: { authorization: server.localAuthorization } },
    );
    const { socket } = connection;
    sockets.add(socket);
    await connection.firstMessage;
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.once("close", (code, reason) =>
        resolve({ code, reason: reason.toString() }),
      );
    });
    await writeFile(
      join(rootDir, "server.ts"),
      `export default function plugin() {}`,
    );

    await server.pluginService.reload("wire");

    await expect(closed).resolves.toEqual({
      code: 1012,
      reason: "Plugin reloaded or disabled",
    });
  });
});
