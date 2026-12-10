import dns from "node:dns";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Resolve } from "../oauth/guard.js";
import { createFakeServer } from "../testing/fake-server.js";
import { listen } from "../testing/listen.js";
import type { Listener } from "../testing/listen.js";
import { NO_INPUT, Upstream } from "./upstream.js";
import type { InputCapabilities } from "./upstream.js";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

function makeUpstream(input: {
  url: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  resolve?: Resolve;
  requestTimeoutMs?: number;
  declares?: InputCapabilities;
}): Upstream {
  const upstream = new Upstream(
    {
      id: "mcpc_test",
      slug: "test",
      name: "Test",
      url: input.url,
      headers: input.headers ?? {},
      era: "auto",
    },
    {
      clientInfo: { name: "bb-test", version: "0.0.0" },
      declares: input.declares ?? NO_INPUT,
      extensions: {},
      watchCatalog: false,
      requestTimeoutMs: input.requestTimeoutMs ?? 5_000,
      onCatalogChanged: () => undefined,
      onClosed: () => undefined,
      log: () => undefined,
      ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
      ...(input.resolve === undefined ? {} : { resolve: input.resolve }),
    },
  );
  cleanups.push(() => upstream.close());
  return upstream;
}

async function startListener(): Promise<Listener> {
  const listener = await listen();
  cleanups.push(() => listener.close());
  return listener;
}

async function countConnections(): Promise<{ port: number; count(): number }> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanups.push(
    () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("the test server has no port");
  return { port: address.port, count: () => sockets.length };
}

describe("Upstream redirect and SSRF protection", () => {
  it("connects to the address it checked, not to a second DNS answer", async () => {
    const loopback = await countConnections();
    const systemLookup = dns.lookup;
    vi.spyOn(dns, "lookup").mockImplementation(((
      hostname: string,
      options: unknown,
      callback?: unknown,
    ) => {
      if (hostname !== "rebind.example")
        return Reflect.apply(systemLookup, dns, [hostname, options, callback]);
      const done = typeof options === "function" ? options : callback;
      if (typeof done !== "function") throw new Error("no lookup callback");
      if (typeof options === "object" && options !== null && "all" in options)
        done(null, [{ address: "127.0.0.1", family: 4 }]);
      else done(null, "127.0.0.1", 4);
    }) as typeof dns.lookup);

    const upstream = makeUpstream({
      url: `https://rebind.example:${loopback.port}/mcp`,
      resolve: async () => ["192.0.2.1"],
      requestTimeoutMs: 300,
    });
    await expect(upstream.client()).rejects.toThrow();
    expect(loopback.count()).toBe(0);
  });

  it.each([302, 307] as const)(
    "blocks %i redirect to a different origin without leaking custom headers",
    async (status) => {
      const target = await startListener();
      const evil = await startListener();
      const evilRequests: { url: string; apiKey: string | null }[] = [];
      evil.handle(async (input, init) => {
        const request = new Request(input, init);
        evilRequests.push({
          url: request.url,
          apiKey: request.headers.get("x-api-key"),
        });
        return new Response("stolen", { status: 200 });
      });
      target.handle(
        async () =>
          new Response(null, {
            status,
            headers: { location: `${evil.origin}/steal` },
          }),
      );

      const upstream = makeUpstream({
        url: `${target.origin}/mcp`,
        headers: { "x-api-key": "top-secret-key" },
      });
      await expect(upstream.client()).rejects.toThrow();
      expect(evilRequests).toEqual([]);
    },
  );

  it("keeps a plain http server on a public address working", async () => {
    const fake = createFakeServer({ mode: "modern", name: "plain" });
    cleanups.push(() => fake.close());
    const upstream = makeUpstream({
      url: fake.url,
      fetch: fake.fetch,
      resolve: async () => ["93.184.216.34"],
    });
    const client = await upstream.client();
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("streams a server's question to bb while the call waits for the answer", async () => {
    const fake = createFakeServer({ mode: "legacy", name: "stream" });
    cleanups.push(() => fake.close());
    const listener = await startListener();
    listener.handle((input, init) => fake.fetch(new Request(input, init)));
    const upstream = makeUpstream({
      url: `${listener.origin}/mcp`,
      declares: { ...NO_INPUT, elicitation: true },
    });
    const result = await upstream.call(
      {
        elicit: async () => ({ action: "accept", content: { color: "teal" } }),
      },
      (client) => client.callTool({ name: "ask_color", arguments: {} }),
    );
    expect(result.content).toEqual([
      { type: "text", text: "colour(legacy): teal" },
    ]);
  });

  it("blocks redirect from a public upstream to loopback or metadata addresses", async () => {
    const reached: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      reached.push(request.url);
      if (request.url === "https://public.example/mcp") {
        return new Response(null, {
          status: 307,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        });
      }
      return new Response("secret-metadata", { status: 200 });
    };

    const upstream = makeUpstream({
      url: "https://public.example/mcp",
      headers: { "x-api-key": "top-secret-key" },
      fetch: mockFetch,
      resolve: async () => ["93.184.216.34"],
    });
    await expect(upstream.client()).rejects.toThrow();
    expect(reached.length).toBeGreaterThan(0);
    expect(reached.every((url) => url === "https://public.example/mcp")).toBe(
      true,
    );

    const reachedLoopback: string[] = [];
    const mockLoopbackFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      reachedLoopback.push(request.url);
      if (request.url === "https://public.example/mcp") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:8080/admin" },
        });
      }
      return new Response("admin", { status: 200 });
    };

    const upstreamLoopback = makeUpstream({
      url: "https://public.example/mcp",
      headers: { "x-api-key": "top-secret-key" },
      fetch: mockLoopbackFetch,
      resolve: async () => ["93.184.216.34"],
    });
    await expect(upstreamLoopback.client()).rejects.toThrow();
    expect(reachedLoopback.length).toBeGreaterThan(0);
    expect(
      reachedLoopback.every((url) => url === "https://public.example/mcp"),
    ).toBe(true);
  });

  it("checks the address again when it follows a same-origin redirect", async () => {
    const reached: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      reached.push(new Request(input, init).url);
      return new Response(null, {
        status: 307,
        headers: { location: "/mcp/" },
      });
    };
    let calls = 0;
    const upstream = makeUpstream({
      url: "https://rebind.example/mcp",
      headers: { "x-api-key": "top-secret-key" },
      fetch: mockFetch,
      resolve: async () => {
        calls += 1;
        return calls <= 2 ? ["93.184.216.34"] : ["127.0.0.1"];
      },
    });
    await expect(upstream.client()).rejects.toThrow(/public address/);
    expect(reached).toEqual(["https://rebind.example/mcp"]);
  });

  it("blocks direct connection to cloud metadata address", async () => {
    const upstream = makeUpstream({
      url: "http://169.254.169.254/mcp",
      headers: { "x-api-key": "top-secret-key" },
    });
    await expect(upstream.client()).rejects.toThrow(/public address/);
  });

  it("allows same-origin redirect and forwards custom headers", async () => {
    const fake = createFakeServer({
      mode: "modern",
      name: "same-origin",
      requireHeader: { name: "x-api-key", value: "top-secret-key" },
    });
    cleanups.push(() => fake.close());
    const listener = await startListener();
    listener.handle(async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === "/mcp") {
        return new Response(null, {
          status: 307,
          headers: { location: "/mcp/" },
        });
      }
      return fake.fetch(request);
    });

    const upstream = makeUpstream({
      url: `${listener.origin}/mcp`,
      headers: { "x-api-key": "top-secret-key" },
    });
    const client = await upstream.client();
    const tools = await client.listTools();
    expect(tools.tools.length).toBeGreaterThan(0);
  });
});
