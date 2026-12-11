import Database from "better-sqlite3";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Resolve } from "./oauth/guard.js";
import {
  OFFICIAL_REGISTRY,
  REGISTRY_MIGRATIONS,
  createRegistry,
  entryOf,
  publisherOf,
  registerRegistryTool,
} from "./registry.js";
import plugin, { EXPERIMENT_KEY } from "./server.js";
import { createServerCards } from "./server-card.js";

const PAGE = z
  .object({ servers: z.array(z.unknown()), metadata: z.unknown() })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("./testing/registry/servers.json", import.meta.url),
        "utf8",
      ),
    ),
  );

function record(name: string): unknown {
  const found = PAGE.servers.find(
    (entry) =>
      z.object({ server: z.object({ name: z.string() }) }).parse(entry).server
        .name === name,
  );
  if (found === undefined) throw new Error(name);
  return found;
}

const ADDRESSES: Record<string, string[]> = {
  "registry.modelcontextprotocol.io": ["93.184.216.34"],
  "registry.example.com": ["93.184.216.35"],
  "0200project.com": ["93.184.216.36"],
};
const resolve: Resolve = async (hostname) => ADDRESSES[hostname] ?? [];

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000",
  "hex",
);

type Route = (url: URL) => Response | Promise<Response>;

function network(routes: Record<string, Route>) {
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (resource, init) => {
    const request = new Request(resource, init);
    requests.push(request);
    const url = new URL(request.url);
    const route = routes[url.origin + url.pathname];
    return route === undefined
      ? new Response("not here", { status: 404 })
      : route(url);
  };
  return { fetch, requests };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function setup(routes: Record<string, Route>) {
  const db = new Database(":memory:");
  for (const statement of REGISTRY_MIGRATIONS) db.exec(statement);
  const net = network(routes);
  let time = 1_000_000;
  const cards = createServerCards({ resolve, fetch: net.fetch });
  const registry = createRegistry(db, cards, {
    resolve,
    fetch: net.fetch,
    now: () => time,
  });
  return {
    registry,
    requests: net.requests,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

const LIST = `${OFFICIAL_REGISTRY}/v0.1/servers`;

describe("registry entries", () => {
  it("lists remote servers, counts package-only ones and drops deleted ones", () => {
    const kinds = PAGE.servers.map((entry) => {
      const parsed = entryOf(entry, true);
      return parsed.kind === "entry" ? parsed.entry.name : parsed.kind;
    });
    expect(kinds).toEqual([
      "ac.compare/air-conditioners",
      "ac.mizan/registry",
      "academy.apexai/apex-ai-academy",
      "ae.easyvoice/tts",
      "ai.autorfp/mcp",
      "package_only",
      "ai.agentgates/mcp",
      "io.github.0200project/base-transaction-decoder",
      "skip",
    ]);
  });

  it("names a required key's header and an optional one, never a value", () => {
    const required = entryOf(record("ae.easyvoice/tts"), true);
    const optional = entryOf(record("academy.apexai/apex-ai-academy"), true);
    expect(required).toMatchObject({
      entry: { keyHeaders: ["Authorization"], optionalKeyHeaders: [] },
    });
    expect(optional).toMatchObject({
      entry: { keyHeaders: [], optionalKeyHeaders: ["Authorization"] },
    });
    expect(JSON.stringify(required)).not.toContain("Bearer <");
  });

  it("keeps an address's placeholders with the publisher's hints", () => {
    expect(entryOf(record("ai.autorfp/mcp"), true)).toMatchObject({
      entry: {
        address: "https://{api_host}/mcp",
        placeholders: [
          {
            name: "api_host",
            description: "AutoRFP.ai API host for your data-residency region.",
            choices: [
              "api.autorfp.ai",
              "api.eu.autorfp.ai",
              "api.us.autorfp.ai",
            ],
          },
        ],
      },
    });
  });

  it("marks a deprecated entry with the publisher's message", () => {
    expect(entryOf(record("ai.agentgates/mcp"), true)).toMatchObject({
      entry: {
        status: "deprecated",
        statusMessage: expect.stringContaining("ai.agentgates/compute"),
      },
    });
  });

  it("names the namespace the official registry checked, and none for another registry", () => {
    expect(publisherOf("ac.compare/air-conditioners")).toBe("compare.ac");
    expect(publisherOf("io.github.0200project/base-transaction-decoder")).toBe(
      "the GitHub account 0200project",
    );
    expect(entryOf(record("ac.compare/air-conditioners"), false)).toMatchObject(
      { entry: { publisher: null } },
    );
  });

  it("skips remotes bb would not open", () => {
    const withRemote = (remote: unknown) =>
      entryOf(
        {
          server: {
            name: "com.example/odd",
            remotes: [remote],
            packages: [{ registryType: "npm", identifier: "odd" }],
          },
        },
        true,
      ).kind;
    expect(
      withRemote({ type: "streamable-http", url: "javascript:alert(1)" }),
    ).toBe("package_only");
    expect(
      withRemote({
        type: "streamable-http",
        url: "https://user:pw@example.com/mcp",
      }),
    ).toBe("package_only");
    expect(withRemote({ type: "stdio", url: "https://example.com/mcp" })).toBe(
      "package_only",
    );
  });
});

describe("browsing a registry", () => {
  it("asks for the latest versions, a page at a time, and keeps a page for five minutes", async () => {
    const { registry, requests, advance } = setup({
      [LIST]: () => json(PAGE),
    });
    const page = await registry.search({ query: "", cursor: null });
    expect(page).toMatchObject({
      host: "registry.modelcontextprotocol.io",
      official: true,
      packageOnly: 1,
      nextCursor: "ai.agentgates/mcp:1.0.0",
    });
    expect(page.entries).toHaveLength(7);
    const first = new URL(requests[0]?.url ?? "");
    expect(Object.fromEntries(first.searchParams)).toEqual({
      limit: "30",
      version: "latest",
    });
    expect(requests[0]?.headers.get("cookie")).toBeNull();
    expect(requests[0]?.headers.get("authorization")).toBeNull();

    await registry.search({ query: "", cursor: null });
    expect(requests).toHaveLength(1);
    advance(5 * 60 * 1000);
    await registry.search({ query: "", cursor: null });
    expect(requests).toHaveLength(2);

    await registry.search({
      query: " weather ",
      cursor: "ai.agentgates/mcp:1.0.0",
    });
    expect(
      Object.fromEntries(new URL(requests[2]?.url ?? "").searchParams),
    ).toEqual({
      limit: "30",
      version: "latest",
      search: "weather",
      cursor: "ai.agentgates/mcp:1.0.0",
    });
  });

  it("needs three characters to search", async () => {
    const { registry, requests } = setup({ [LIST]: () => json(PAGE) });
    await expect(
      registry.search({ query: "ab", cursor: null }),
    ).rejects.toThrow("at least three characters");
    expect(requests).toHaveLength(0);
  });

  it("says what went wrong when the registry fails or can't be reached", async () => {
    const refused = setup({
      [LIST]: () => json({ title: "Unprocessable Entity" }, 422),
    });
    await expect(
      refused.registry.search({ query: "abc", cursor: null }),
    ).rejects.toThrow("registry.modelcontextprotocol.io answered 422.");

    const html = setup({
      [LIST]: () =>
        new Response("<html></html>", {
          headers: { "content-type": "text/html" },
        }),
    });
    await expect(
      html.registry.search({ query: "", cursor: null }),
    ).rejects.toThrow("did not answer with JSON");

    const offline = setup({
      [LIST]: () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(
      offline.registry.search({ query: "", cursor: null }),
    ).rejects.toThrow("Can't reach registry.modelcontextprotocol.io.");

    const odd = setup({ [LIST]: () => json({ items: [] }) });
    await expect(
      odd.registry.search({ query: "", cursor: null }),
    ).rejects.toThrow("did not answer like an MCP registry");
  });

  it("opens one entry with its icon, and none for an unknown name", async () => {
    const name = "io.github.0200project/base-transaction-decoder";
    const { registry, requests } = setup({
      [`${LIST}/${encodeURIComponent(name)}/versions/latest`]: () =>
        json(record(name)),
      "https://0200project.com/assets/logo-512.png": () =>
        new Response(PNG, { headers: { "content-type": "image/png" } }),
    });
    const opened = await registry.entry(name);
    expect(opened.entry).toMatchObject({
      name,
      publisher: "the GitHub account 0200project",
    });
    expect(opened.icon).toMatch(/^data:image\/png;base64,/u);
    expect(requests[0]?.url).toBe(
      `${LIST}/io.github.0200project%2Fbase-transaction-decoder/versions/latest`,
    );
    expect(await registry.entry("com.example/missing")).toMatchObject({
      entry: null,
      icon: null,
    });
  });

  it("uses another registry over https only, and never calls it checked", async () => {
    const other = "https://registry.example.com/mcp";
    const { registry, requests } = setup({
      [`${other}/v0.1/servers`]: () => json(PAGE),
    });
    expect(registry.settings()).toEqual({
      address: OFFICIAL_REGISTRY,
      host: "registry.modelcontextprotocol.io",
      official: true,
      agentsCanSearch: false,
    });
    expect(() =>
      registry.setSettings({ address: "http://registry.example.com" }),
    ).toThrow("must use https");
    expect(() =>
      registry.setSettings({ address: "https://registry.example.com/?q=1" }),
    ).toThrow("no query");
    expect(registry.setSettings({ address: `${other}/` })).toMatchObject({
      address: other,
      official: false,
    });
    const page = await registry.search({ query: "", cursor: null });
    expect(requests[0]?.url.startsWith(other)).toBe(true);
    expect(page.official).toBe(false);
    expect(page.entries.every((entry) => entry.publisher === null)).toBe(true);
    expect(registry.setSettings({ address: null })).toMatchObject({
      address: OFFICIAL_REGISTRY,
      official: true,
    });
  });
});

describe("the registry search tool for agents", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  function withTool() {
    const host = createFakePluginHost({ pluginId: "bb--mcp-gateway" });
    cleanups.push(() => host.harness.lifecycle.dispose());
    const net = setup({ [LIST]: () => json(PAGE) });
    registerRegistryTool(host.bb, net.registry);
    return { ...net, call: host.harness.behavior.callAgentTool };
  }

  it("refuses until the person lets agents search", async () => {
    const { call, requests } = withTool();
    expect(
      String(await call("bb_mcp_search_registry", { query: "weather" })),
    ).toContain("has not let agents search");
    expect(requests).toHaveLength(0);
  });

  it("takes only a name to search for", async () => {
    const { call, registry } = withTool();
    registry.setSettings({ agentsCanSearch: true });
    for (const query of ["ab", "my secret notes", "a?b=c", "x".repeat(65)]) {
      await expect(call("bb_mcp_search_registry", { query })).rejects.toThrow(
        "arguments are invalid",
      );
    }
  });

  it("labels results as the publishers' descriptions", async () => {
    const { call, registry, requests } = withTool();
    registry.setSettings({ agentsCanSearch: true });
    const result = z
      .object({
        registry: z.string(),
        label: z.string(),
        servers: z.array(z.object({ name: z.string() }).passthrough()),
        more: z.boolean(),
      })
      .parse(
        JSON.parse(
          String(await call("bb_mcp_search_registry", { query: "io.github" })),
        ),
      );
    expect(new URL(requests[0]?.url ?? "").searchParams.get("search")).toBe(
      "io.github",
    );
    expect(result.label).toBe(
      "Listed in registry.modelcontextprotocol.io. These are the publishers' own descriptions; bb has not checked these servers.",
    );
    expect(result.servers).toHaveLength(7);
    expect(
      result.servers.find((server) => server.name === "ai.autorfp/mcp"),
    ).toMatchObject({
      fillIn: ["api_host"],
    });
    expect(JSON.stringify(result)).not.toContain("checked that");
  });
});

describe("registry settings through the plugin", () => {
  it("are off for agents by default and refuse an http address", async () => {
    const host = createFakePluginHost({
      pluginId: "bb--mcp-gateway",
      loopbackBaseUrl: "http://127.0.0.1:4000",
      experiments: [EXPERIMENT_KEY],
    });
    try {
      host.harness.sdk.stub("projects.list", () => []);
      plugin(host.bb);
      expect(
        await host.harness.behavior.callRpc("registry.settings", null),
      ).toEqual({
        address: OFFICIAL_REGISTRY,
        host: "registry.modelcontextprotocol.io",
        official: true,
        agentsCanSearch: false,
      });
      await expect(
        host.harness.behavior.callRpc("registry.setSettings", {
          address: "http://registry.example.com",
        }),
      ).rejects.toMatchObject({ code: "invalid" });
      await expect(
        host.harness.behavior.callRpc("registry.catalog", {
          domain: "not a domain",
        }),
      ).rejects.toMatchObject({ code: "invalid" });
    } finally {
      await host.harness.lifecycle.dispose();
    }
  });
});
