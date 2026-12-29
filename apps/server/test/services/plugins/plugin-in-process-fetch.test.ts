import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setExperiments, setRequireSignIn } from "@bb/db";
import type { FetchImplementation } from "@bb/sdk";
import {
  defineRpcContract,
  experimental_PluginRpcRefusal,
} from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { BbPluginApi } from "../../../src/services/plugins/plugin-api.js";
import { createInProcessFetch } from "../../../src/services/plugins/plugin-in-process-fetch.js";
import { countEventLoopTurns } from "../../helpers/event-loop-turns.js";
import { seedHostSession } from "../../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../../helpers/test-app.js";

const contract = defineRpcContract({
  echo: { input: z.string(), output: z.string() },
  refuse: { input: z.null(), output: z.null() },
  fail: { input: z.null(), output: z.null() },
  wait: { input: z.null(), output: z.null() },
  who: { input: z.null(), output: z.unknown() },
  bounce: { input: z.number(), output: z.number() },
});

let server: RunningTestServer;
let caller: BbPluginApi;
let callee: BbPluginApi;
let inProcess: FetchImplementation;
const network = vi.fn<FetchImplementation>();

async function install(name: string): Promise<BbPluginApi> {
  const root = join(server.config.dataDir, `fixture-${name}`);
  await mkdir(root);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: `bb-plugin-${name}`,
      version: "0.1.0",
      bb: {
        name,
        description: "In-process request fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(root, "server.ts"),
    "export default function plugin() {}",
  );
  const entry = await server.pluginService.installPath(root);
  expect(entry.status).toBe("running");
  const api = server.pluginService.getApi(name);
  if (api === undefined) throw new Error(`${name} is not running`);
  return api;
}

function call(
  method: keyof typeof contract,
  input: string | number | null = null,
  signal?: AbortSignal,
): Promise<unknown> {
  return caller.sdk.plugins.callRpc({
    pluginId: "callee",
    method,
    input,
    outputSchema: z.unknown(),
    signal,
  });
}

beforeEach(async () => {
  server = await startTestServer();
  inProcess = createInProcessFetch({
    baseUrl: server.baseUrl,
    handle: server.app.fetch,
    isListening: () => true,
  });
  server.pluginService.bindSdk({ baseUrl: server.baseUrl, fetch: inProcess });
  caller = await install("caller");
  callee = await install("callee");
  const realFetch = globalThis.fetch;
  network.mockReset().mockImplementation((...args) => realFetch(...args));
  vi.stubGlobal("fetch", network);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await server.close();
});

function registerCallee(
  handlers: {
    wait?: (signal: AbortSignal) => Promise<null>;
    who?: (caller: unknown) => unknown;
    bounce?: (count: number) => Promise<number>;
  } = {},
): void {
  callee.rpc.register(contract, {
    echo: (input) => input,
    refuse: () => {
      throw new experimental_PluginRpcRefusal({
        code: "conflict",
        message: "Not now",
      });
    },
    fail: () => {
      throw new Error("handler broke");
    },
    wait: async (_input, context) =>
      handlers.wait?.(context.experimental_signal) ?? null,
    who: (_input, context) =>
      handlers.who?.(context.experimental_caller) ?? null,
    bounce: async (input) => handlers.bounce?.(input) ?? input,
  });
}

describe("plugin requests to their own server", () => {
  it("reach the handler and return without a socket or an event-loop turn", async () => {
    registerCallee({ who: (from) => from });

    const turns = await countEventLoopTurns(async () => {
      expect(await call("echo", "hello")).toBe("hello");
      expect(await call("who")).toEqual({ kind: "plugin", pluginId: "caller" });
    });

    expect(turns).toBeLessThanOrEqual(1);
    expect(network).not.toHaveBeenCalled();
  });

  it("answer exactly as over HTTP, refusals and errors included", async () => {
    registerCallee();
    const { host } = seedHostSession(server);
    const requests: Record<string, () => Promise<unknown>> = {
      value: () => call("echo", "x".repeat(5_000)),
      "invalid input": () => call("echo", 1),
      refusal: () => call("refuse"),
      "handler error": () => call("fail"),
      "unknown method": () =>
        caller.sdk.plugins.callRpc({
          pluginId: "callee",
          method: "missing",
          input: null,
          outputSchema: z.null(),
        }),
      "unknown plugin": () =>
        caller.sdk.plugins.callRpc({
          pluginId: "missing",
          method: "echo",
          input: null,
          outputSchema: z.null(),
        }),
      host: () => caller.sdk.hosts.get({ hostId: host.id }),
      "unknown host": () => caller.sdk.hosts.get({ hostId: "host_missing" }),
      "project list": () => caller.sdk.projects.list(),
    };
    const outcome = async (run: () => Promise<unknown>) =>
      run().then(
        (value) => ({ value }),
        ({ name, message, status, code, body }) => ({
          error: { name, message, status, code, body },
        }),
      );
    const collect = async () => {
      const outcomes: Record<string, unknown> = {};
      for (const [name, run] of Object.entries(requests))
        outcomes[name] = await outcome(run);
      return outcomes;
    };

    const direct = await collect();
    expect(network).not.toHaveBeenCalled();
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    await server.pluginService.reload("caller");
    caller = server.pluginService.getApi("caller")!;
    const overHttp = await collect();

    expect(network).toHaveBeenCalledTimes(Object.keys(requests).length);
    expect(direct).toEqual(overHttp);
    expect(direct).toMatchObject({
      refusal: { error: { status: 409, code: "conflict" } },
      "handler error": { error: { status: 500, code: "handler_error" } },
      "unknown host": { error: { status: 404 } },
    });
  });

  it("have a status text like an HTTP response", async () => {
    const response = await inProcess(`${server.baseUrl}/api/v1/missing`);

    expect(response.status).toBe(404);
    expect(response.statusText).toBe("Not Found");
  });

  it("are not trusted more than a request from the loopback address", async () => {
    setExperiments(server.db, { serverRoutes: true });
    setRequireSignIn(server.db, true);

    await expect(caller.sdk.hosts.list()).resolves.toEqual([]);
    const url = `${server.baseUrl}/api/v1/hosts`;
    const callers: Record<string, string>[] = [
      {},
      { "x-bb-plugin-caller": "revoked-token" },
    ];
    for (const headers of callers) {
      const direct = await inProcess(url, { headers });
      const overHttp = await network(url, { headers });
      expect(direct.status).toBe(401);
      expect(overHttp.status).toBe(401);
      expect(await direct.json()).toEqual(await overHttp.json());
    }
  });

  it("stop the handler when the caller aborts, and reject at once with its reason", async () => {
    let handlerSignal: AbortSignal | undefined;
    let finish: (() => void) | undefined;
    registerCallee({
      wait: (signal) => {
        handlerSignal = signal;
        return new Promise((resolve) => {
          finish = () => resolve(null);
        });
      },
    });
    const controller = new AbortController();
    const pending = call("wait", null, controller.signal);
    await vi.waitFor(() => expect(handlerSignal).toBeDefined());
    expect(handlerSignal?.aborted).toBe(false);

    const reason = new Error("caller left");
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(handlerSignal?.aborted).toBe(true);
    expect(handlerSignal?.reason).not.toBe(reason);
    finish?.();
    await expect(call("echo", "still up")).resolves.toBe("still up");
  });

  it("do not start a handler for a caller that has already left", async () => {
    let started = false;
    registerCallee({
      wait: async () => {
        started = true;
        return null;
      },
    });
    const controller = new AbortController();
    const pending = call("wait", null, controller.signal);
    controller.abort(new Error("caller left"));

    await expect(pending).rejects.toThrow("caller left");
    await expect(
      call("wait", null, AbortSignal.abort(new Error("gone"))),
    ).rejects.toThrow("gone");
    expect(started).toBe(false);
  });

  it("leave a finished request's signal alone when the caller aborts later", async () => {
    const seen: AbortSignal[] = [];
    const observed = createInProcessFetch({
      baseUrl: server.baseUrl,
      handle: (request, env) => {
        seen.push(request.signal);
        return server.app.fetch(request, env);
      },
      isListening: () => true,
    });
    const controller = new AbortController();
    await observed(`${server.baseUrl}/api/v1/hosts`, {
      signal: controller.signal,
    });

    controller.abort();

    expect(seen.map((signal) => signal.aborted)).toEqual([false]);
  });

  it("do not hand the caller's async context to the handler", async () => {
    const context = new AsyncLocalStorage<string>();
    const seen: unknown[] = [];
    registerCallee({ who: () => void seen.push(context.getStore()) });

    await context.run("caller only", async () => {
      await call("who");
      expect(context.getStore()).toBe("caller only");
    });

    expect(seen).toEqual([undefined]);
  });

  it("keep the event loop alive while two plugins call each other forever", async () => {
    let bounces = 0;
    const controller = new AbortController();
    registerCallee({
      bounce: async (count) => {
        bounces += 1;
        controller.signal.throwIfAborted();
        return z
          .number()
          .parse(await call("bounce", count + 1, controller.signal));
      },
    });
    const timer = setTimeout(
      () => controller.abort(new Error("out of time")),
      50,
    );

    await expect(call("bounce", 0, controller.signal)).rejects.toThrow(
      "out of time",
    );

    clearTimeout(timer);
    expect(bounces).toBeGreaterThan(1);
    const settled = bounces;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bounces).toBeLessThanOrEqual(settled + 1);
  });

  it("still use HTTP for uploads, files, other servers and a closed listener", async () => {
    network.mockReset().mockImplementation(async () => new Response("{}"));
    const api = `${server.baseUrl}/api/v1`;
    const form = new FormData();
    form.set("file", new Blob(["x"]), "x.txt");
    const viaNetwork: [string, RequestInit?][] = [
      [`${api}/projects/p/attachments`, { method: "POST", body: form }],
      [`${api}/projects/p/attachments/content?path=x`],
      [`${api}/projects/p/files/a.txt`],
      [`${api}/projects/p/hosts/h/files/a.txt`],
      [`${api}/environments/e/files/a.txt`],
      [`${api}/threads/t/export`],
      [`${api}/server/export`, { method: "POST", body: "{}" }],
      [`${api}/plugins/callee/http/stream`],
      [`${server.baseUrl}/health`],
      ["http://bb.example.com/api/v1/hosts"],
    ];
    for (const [url, init] of viaNetwork) await inProcess(url, init);
    expect(network.mock.calls).toEqual(
      viaNetwork.map(([url, init]) => [url, init]),
    );

    const closed = createInProcessFetch({
      baseUrl: server.baseUrl,
      handle: server.app.fetch,
      isListening: () => false,
    });
    await closed(`${api}/hosts`);
    expect(network).toHaveBeenCalledTimes(viaNetwork.length + 1);
  });

  it("answer 500 when the app itself throws, like the HTTP listener", async () => {
    const broken = createInProcessFetch({
      baseUrl: server.baseUrl,
      handle: () => {
        throw "not an Error";
      },
      isListening: () => true,
    });

    const response = await broken(`${server.baseUrl}/api/v1/hosts`);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
  });

  it("cancel an unexpected stream when the caller aborts", async () => {
    let cancelled = false;
    const streaming = createInProcessFetch({
      baseUrl: server.baseUrl,
      handle: () =>
        new Response(
          new ReadableStream({
            start: (body) => body.enqueue(new Uint8Array([1])),
            cancel() {
              cancelled = true;
            },
          }),
        ),
      isListening: () => true,
    });
    const controller = new AbortController();
    const response = await streaming(`${server.baseUrl}/api/v1/new-stream`, {
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1]));

    controller.abort();

    await expect(reader.read()).rejects.toThrow();
    expect(cancelled).toBe(true);
  });
});
