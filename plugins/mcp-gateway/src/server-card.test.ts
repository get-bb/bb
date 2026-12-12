import { testFactory } from "@get-bb/plugin-sdk/next";
import { serve } from "@hono/node-server";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { Resolve } from "./oauth/guard.js";
import entry, { EXPERIMENT_KEY } from "./server.js";
const plugin = testFactory(entry);
import {
  CARD_MEDIA_TYPE,
  cardUrlFor,
  createServerCards,
  maxAgeOf,
  parseCard,
  previewOutputSchema,
} from "./server-card.js";

const EXAMPLES = new URL("./testing/server-cards/", import.meta.url);

function examples(kind: "valid" | "invalid"): [string, unknown][] {
  const folder = new URL(`${kind}/`, EXAMPLES);
  return readdirSync(folder).map((file) => [
    file,
    JSON.parse(readFileSync(new URL(file, folder), "utf8")),
  ]);
}

function example(file: string): unknown {
  return JSON.parse(readFileSync(new URL(`valid/${file}`, EXAMPLES), "utf8"));
}

const ADDRESSES: Record<string, string[]> = {
  "cards.example": ["93.184.216.34"],
  "other.example": ["93.184.216.35"],
  "cdn.example": ["93.184.216.36"],
  "internal.example": ["10.0.0.5"],
};
const resolve: Resolve = async (hostname) => ADDRESSES[hostname] ?? [];

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000",
  "hex",
);

type Route = (request: Request) => Response | Promise<Response>;

function network(routes: Record<string, Route>) {
  const requests: Request[] = [];
  const fetch: typeof globalThis.fetch = async (resource, init) => {
    const request = new Request(resource, init);
    requests.push(request);
    if (request.signal.aborted) throw new Error("aborted");
    const route = routes[request.url];
    return route === undefined
      ? new Response("not here", { status: 404 })
      : route(request);
  };
  return { fetch, requests };
}

const json = (body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": CARD_MEDIA_TYPE, ...headers },
  });

const card = (extra: Record<string, unknown> = {}) => ({
  $schema:
    "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: "example.cards/weather",
  version: "1.2.0",
  description: "Forecasts and alerts.",
  ...extra,
});

function clock(start = 1_000_000) {
  let time = start;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe("reading a Server Card", () => {
  it("accepts the spec's valid examples", () => {
    for (const [file, value] of examples("valid")) {
      expect(parseCard(value), file).not.toBeNull();
    }
  });

  it("refuses the spec's invalid examples, except the extension info bb never reads", () => {
    const accepted = examples("invalid")
      .filter(([, value]) => parseCard(value) !== null)
      .map(([file]) => file);
    expect(accepted).toEqual(["non-object-extension-info.json"]);
  });

  it("looks for the card under the address, without its query, fragment or a trailing slash", () => {
    expect(cardUrlFor("https://cards.example/mcp/?token=x#y")?.href).toBe(
      "https://cards.example/mcp/server-card",
    );
    expect(cardUrlFor("https://cards.example")?.href).toBe(
      "https://cards.example/server-card",
    );
    expect(cardUrlFor("https://cards.example//other.example/mcp")?.host).toBe(
      "cards.example",
    );
    expect(cardUrlFor("ftp://cards.example/mcp")).toBeNull();
    expect(cardUrlFor("https://user:pw@cards.example/mcp")).toBeNull();
    expect(cardUrlFor("not an address")).toBeNull();
  });

  it("asks for the card plainly and keeps only what bb shows", async () => {
    const net = network({
      "https://cards.example/mcp/server-card": () =>
        json(example("templated-remote.json")),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const result = await cards.preview("https://cards.example/mcp?key=s3cret", {
      reach: "person",
    });
    expect(result).toEqual({
      preview: {
        name: "example-org/with-remote",
        title: "Example Remote Server",
        version: "2.1.0",
        description:
          "Server Card with a templated remote endpoint and headers.",
        icon: null,
        website: "https://example.com/",
        repository: null,
        keyHeaders: ["Authorization"],
        remotes: [],
        cardUrl: "https://cards.example/mcp/server-card",
        publishedBy: null,
        source: "address",
      },
      skipped: null,
    });
    expect(previewOutputSchema.parse(result)).toEqual(result);
    const [request] = net.requests;
    expect(request?.url).toBe("https://cards.example/mcp/server-card");
    expect(request?.headers.get("accept")).toContain(CARD_MEDIA_TYPE);
    expect(request?.headers.get("authorization")).toBeNull();
    expect(request?.headers.get("cookie")).toBeNull();
  });

  it("caps long text and drops links that are not web addresses", async () => {
    const net = network({
      "https://cards.example/mcp/server-card": () =>
        json(
          card({
            description: "word ".repeat(100),
            websiteUrl: "javascript:alert(1)",
            repository: { url: "https://code.example/weather", source: "x" },
            remotes: [
              { type: "streamable-http", url: "https://cards.example/mcp" },
              { type: "stdio", url: "https://cards.example/other" },
            ],
          }),
        ),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const preview = await cards.readCard("https://cards.example/mcp", {
      reach: "person",
    });
    expect(preview?.description?.length).toBe(200);
    expect(preview?.description?.endsWith("…")).toBe(true);
    expect(preview?.website).toBeNull();
    expect(preview?.repository).toBe("https://code.example/weather");
    expect(preview?.remotes).toEqual([
      { type: "streamable-http", url: "https://cards.example/mcp" },
    ]);
  });
});

describe("what bb fetches for a card", () => {
  it("does not read the card of a private address for an agent's proposal", async () => {
    const net = network({});
    const cards = createServerCards({ resolve, fetch: net.fetch });
    expect(
      await cards.preview("https://internal.example/mcp", { reach: "agent" }),
    ).toEqual({ preview: null, skipped: "not_public" });
    expect(
      await cards.preview("http://127.0.0.1:9/mcp", { reach: "agent" }),
    ).toEqual({ preview: null, skipped: "not_public" });
    expect(net.requests).toEqual([]);
  });

  it("reads a private address the person typed", async () => {
    const net = network({
      "http://internal.example/mcp/server-card": () => json(card()),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const result = await cards.preview("http://internal.example/mcp", {
      reach: "person",
    });
    expect(result.preview?.name).toBe("example.cards/weather");
  });

  it("refuses a public name that turns private when bb fetches it", async () => {
    let lookups = 0;
    const net = network({
      "https://cards.example/mcp/server-card": () => json(card()),
    });
    const cards = createServerCards({
      resolve: async () => (lookups++ === 0 ? ["93.184.216.34"] : ["10.0.0.5"]),
      fetch: net.fetch,
    });
    expect(
      await cards.preview("https://cards.example/mcp", { reach: "agent" }),
    ).toEqual({ preview: null, skipped: null });
    expect(net.requests).toEqual([]);
  });

  it("follows redirects only within the same origin, three at most", async () => {
    const to =
      (location: string): Route =>
      () =>
        new Response(null, { status: 302, headers: { location } });
    const net = network({
      "https://cards.example/a/server-card": to("/b/server-card"),
      "https://cards.example/b/server-card": () => json(card()),
      "https://cards.example/away/server-card": to(
        "https://other.example/server-card",
      ),
      "https://other.example/server-card": () => json(card()),
      "https://cards.example/loop/server-card": to("/loop/server-card"),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const read = (address: string) =>
      cards.readCard(address, { reach: "person" });
    expect((await read("https://cards.example/a"))?.cardUrl).toBe(
      "https://cards.example/a/server-card",
    );
    expect(await read("https://cards.example/away")).toBeNull();
    expect(await read("https://cards.example/loop")).toBeNull();
    expect(
      net.requests.filter((request) => request.url.includes("/loop/")),
    ).toHaveLength(4);
    expect(
      net.requests.some((request) => request.url.includes("other.example")),
    ).toBe(false);
  });

  it("gives up on a card that is too big, not JSON, or not a card", async () => {
    const net = network({
      "https://cards.example/big/server-card": () =>
        json(card({ description: "x".repeat(70 * 1024) })),
      "https://cards.example/declared/server-card": () =>
        new Response("{}", {
          headers: {
            "content-type": "application/json",
            "content-length": String(1024 * 1024),
          },
        }),
      "https://cards.example/html/server-card": () =>
        new Response(JSON.stringify(card()), {
          headers: { "content-type": "text/html" },
        }),
      "https://cards.example/other/server-card": () =>
        json({ name: "not a card" }),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    for (const path of ["big", "declared", "html", "other"]) {
      expect(
        await cards.readCard(`https://cards.example/${path}`, {
          reach: "person",
        }),
        path,
      ).toBeNull();
    }
  });

  it("stops waiting after three seconds", async () => {
    const net = network({
      "https://cards.example/mcp/server-card": (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const started = Date.now();
    expect(
      await cards.readCard("https://cards.example/mcp", { reach: "person" }),
    ).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_900);
  }, 10_000);
});

describe("caching cards", () => {
  it("keeps a card for its max-age and then revalidates with its ETag", async () => {
    const time = clock();
    let served = 0;
    const net = network({
      "https://cards.example/mcp/server-card": (request) => {
        served += 1;
        return request.headers.get("if-none-match") === '"v1"'
          ? new Response(null, {
              status: 304,
              headers: { "cache-control": "max-age=60" },
            })
          : json(card(), { etag: '"v1"', "cache-control": "max-age=60" });
      },
    });
    const cards = createServerCards({
      resolve,
      fetch: net.fetch,
      now: time.now,
    });
    const read = () =>
      cards.readCard("https://cards.example/mcp", { reach: "person" });
    const first = await read();
    time.advance(59_000);
    expect(await read()).toEqual(first);
    expect(served).toBe(1);
    time.advance(2_000);
    expect(await read()).toEqual(first);
    expect(served).toBe(2);
    expect(net.requests[1]?.headers.get("if-none-match")).toBe('"v1"');
  });

  it("remembers that there is no card for ten minutes, but not a timeout", async () => {
    const time = clock();
    const net = network({});
    const cards = createServerCards({
      resolve,
      fetch: net.fetch,
      now: time.now,
    });
    const read = (signal?: AbortSignal) =>
      cards.readCard("https://cards.example/mcp", {
        reach: "person",
        ...(signal === undefined ? {} : { signal }),
      });
    expect(await read()).toBeNull();
    time.advance(9 * 60_000);
    expect(await read()).toBeNull();
    expect(net.requests).toHaveLength(1);
    time.advance(2 * 60_000);
    await read();
    expect(net.requests).toHaveLength(2);

    const aborted = network({
      "https://other.example/mcp/server-card": () => json(card()),
    });
    const again = createServerCards({
      resolve,
      fetch: aborted.fetch,
      now: time.now,
    });
    expect(
      await again.readCard("https://other.example/mcp", {
        reach: "person",
        signal: AbortSignal.abort(),
      }),
    ).toBeNull();
    expect(
      (await again.readCard("https://other.example/mcp", { reach: "person" }))
        ?.name,
    ).toBe("example.cards/weather");
  });

  it("keeps what a person read apart from what an agent's card reads", async () => {
    const net = network({
      "https://cards.example/mcp/server-card": () => json(card()),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    await cards.preview("https://cards.example/mcp", { reach: "person" });
    await cards.preview("https://cards.example/mcp", { reach: "agent" });
    expect(net.requests).toHaveLength(2);
  });

  it("reads max-age, caps it at an hour, and honours no-store", () => {
    expect(maxAgeOf("public, max-age=120")).toBe(120);
    expect(maxAgeOf("max-age=999999")).toBe(3600);
    expect(maxAgeOf("no-store")).toBe(0);
    expect(maxAgeOf(null)).toBe(300);
  });
});

describe("a card's icon", () => {
  it("is fetched from a public https address and handed over as data", async () => {
    const net = network({
      "https://cards.example/mcp/server-card": () =>
        json(
          card({
            icons: [
              {
                src: "https://cdn.example/icon.svg",
                mimeType: "image/svg+xml",
              },
              { src: "http://cdn.example/icon.png", mimeType: "image/png" },
              { src: "https://cdn.example/icon.png", mimeType: "image/png" },
            ],
          }),
        ),
      "https://cdn.example/icon.png": () =>
        new Response(PNG, { headers: { "content-type": "image/png" } }),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const preview = await cards.readCard("https://cards.example/mcp", {
      reach: "person",
    });
    expect(preview?.icon).toBe(
      `data:image/png;base64,${PNG.toString("base64")}`,
    );
    expect(net.requests.map((request) => request.url)).toEqual([
      "https://cards.example/mcp/server-card",
      "https://cdn.example/icon.png",
    ]);
  });

  it("is skipped when it is private, too big, not really an image, or SVG data", async () => {
    const net = network({
      "http://internal.example/mcp/server-card": () =>
        json(
          card({
            icons: [
              { src: "https://internal.example/icon.png" },
              { src: "https://cdn.example/big.png" },
              { src: "https://cdn.example/fake.png" },
              { src: "data:image/svg+xml;base64,PHN2Zy8+" },
              {
                src: `data:image/png;base64,${Buffer.from("not a png").toString("base64")}`,
              },
            ],
          }),
        ),
      "https://cdn.example/big.png": () =>
        new Response(Buffer.concat([PNG, Buffer.alloc(101 * 1024)]), {
          headers: { "content-type": "image/png" },
        }),
      "https://cdn.example/fake.png": () =>
        new Response("<svg/>", { headers: { "content-type": "image/png" } }),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const preview = await cards.readCard("http://internal.example/mcp", {
      reach: "person",
    });
    expect(preview?.name).toBe("example.cards/weather");
    expect(preview?.icon).toBeNull();
    expect(
      net.requests.some((request) =>
        request.url.includes("internal.example/icon"),
      ),
    ).toBe(false);
  });

  it("accepts an inline PNG", async () => {
    const net = network({
      "https://cards.example/mcp/server-card": () =>
        json(
          card({
            icons: [{ src: `data:image/png;base64,${PNG.toString("base64")}` }],
          }),
        ),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    expect(
      (await cards.readCard("https://cards.example/mcp", { reach: "person" }))
        ?.icon,
    ).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
  });
});

describe("a domain's AI Catalog", () => {
  it("lists the cards it links to and the ones inline, and says who publishes a card elsewhere", async () => {
    const net = network({
      "https://cards.example/.well-known/ai-catalog.json": () =>
        json(
          {
            specVersion: "1.0",
            entries: [
              {
                identifier: "urn:air:cards.example:mcp:weather",
                type: CARD_MEDIA_TYPE,
                url: "/weather/server-card",
              },
              {
                identifier: "urn:air:cards.example:mcp:hosted",
                type: CARD_MEDIA_TYPE,
                url: "https://other.example/hosted/server-card",
              },
              {
                identifier: "urn:air:cards.example:mcp:inline",
                type: CARD_MEDIA_TYPE,
                data: card({ name: "example.cards/inline" }),
              },
              {
                identifier: "urn:air:cards.example:agent",
                type: "application/a2a-agent-card+json",
                url: "/agent.json",
              },
            ],
          },
          { "content-type": "application/ai-catalog+json" },
        ),
      "https://cards.example/weather/server-card": () => json(card()),
      "https://other.example/hosted/server-card": () =>
        json(card({ name: "example.other/hosted" })),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    const found = await cards.readCatalog("https://cards.example/anything", {
      reach: "person",
    });
    expect(
      found.map((entry) => [entry.name, entry.source, entry.publishedBy]),
    ).toEqual([
      ["example.cards/weather", "catalog", null],
      ["example.other/hosted", "catalog", "other.example"],
      ["example.cards/inline", "inline", null],
    ]);
    expect(
      net.requests.some((request) => request.url.endsWith("/agent.json")),
    ).toBe(false);
  });

  it("reads twenty entries at most", async () => {
    const net = network({
      "https://cards.example/.well-known/ai-catalog.json": () =>
        json({
          entries: Array.from({ length: 30 }, (_, index) => ({
            type: CARD_MEDIA_TYPE,
            data: card({ name: `example.cards/s${index}` }),
          })),
        }),
    });
    const cards = createServerCards({ resolve, fetch: net.fetch });
    expect(
      await cards.readCatalog("https://cards.example", { reach: "person" }),
    ).toHaveLength(20);
  });
});

describe("the connections.preview call", () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  it("reads a card over HTTP for a person, and skips a loopback address for an agent", async () => {
    const server = serve({
      fetch: (request) =>
        new URL(request.url).pathname === "/mcp/server-card"
          ? json(card({ title: "Weather" }))
          : new Response("no", { status: 404 }),
      port: 0,
      hostname: "127.0.0.1",
    });
    await new Promise((resolve) => server.once("listening", resolve));
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const address = server.address();
    const port =
      typeof address === "object" && address !== null ? address.port : 0;
    const host = createFakePluginHost({
      pluginId: "bb--mcp-gateway",
      loopbackBaseUrl: "http://127.0.0.1:4000",
      experiments: [EXPERIMENT_KEY],
    });
    cleanups.push(() => host.harness.lifecycle.dispose());
    host.harness.sdk.stub("projects.list", () => []);
    await plugin(host.bb);
    const url = `http://127.0.0.1:${port}/mcp`;
    const person = previewOutputSchema.parse(
      await host.harness.behavior.callRpc("connections.preview", {
        url,
        reach: "person",
      }),
    );
    expect(person.preview?.title).toBe("Weather");
    expect(
      await host.harness.behavior.callRpc("connections.preview", {
        url,
        reach: "agent",
      }),
    ).toEqual({ preview: null, skipped: "not_public" });
  });
});
