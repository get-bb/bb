import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createSecretBox } from "../secrets.js";
import { fuzz } from "../testing/fuzz.js";
import type { Random } from "../testing/fuzz.js";
import { ANONYMOUS, createTestRig, modernRequest } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import { SLUG_PATTERN } from "../connections.js";
import { MAX_REQUEST_BYTES } from "./gateway.js";
import type { View } from "./gateway.js";
import {
  EXPOSED_NAME_MAX_LENGTH,
  exposedId,
  exposedName,
  exposedUri,
  parseExposedId,
  parseExposedUri,
  slugOfExposedName,
} from "./names.js";
import { HEADER_MISMATCH, decodeParamHeader } from "./param-headers.js";
import { createRequestStateCodec, requestDigest } from "./request-state.js";
import type { GatewayState } from "./request-state.js";

const replySchema = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  result: z.unknown().optional(),
  error: z
    .looseObject({ code: z.number().int(), message: z.string() })
    .optional(),
  method: z.string().optional(),
});

const METHODS = [
  "initialize",
  "ping",
  "server/discover",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/read",
  "resources/templates/list",
  "prompts/list",
  "prompts/get",
  "completion/complete",
  "logging/setLevel",
  "tasks/get",
  "tasks/cancel",
  "notifications/initialized",
  "notifications/cancelled",
  "notifications/roots/list_changed",
];

const VIEWS: View[] = [
  { kind: "aggregate" },
  { kind: "connection", slug: "fake" },
  { kind: "connection", slug: "old" },
  { kind: "connection", slug: "missing" },
];

function nested(depth: number): string {
  return "[".repeat(depth) + "]".repeat(depth);
}

const TOOLS: Record<string, string[]> = {
  aggregate: [
    "fake__echo",
    "old__echo",
    "fake__slow_count",
    "fake__region_lookup",
  ],
  fake: ["echo", "slow_count", "region_lookup", "ask_color"],
  old: ["echo", "slow_count", "ask_color"],
  missing: ["echo"],
};

const URIS = ["fake+", "ui://fake.", "skill://fake/", "old+", ""];

function paramsFor(
  random: Random,
  method: string,
  view: View,
): Record<string, unknown> {
  const key = view.kind === "aggregate" ? "aggregate" : view.slug;
  if (method === "tools/call") {
    const name = random.bool(0.85)
      ? random.pick(TOOLS[key] ?? ["echo"])
      : random.string(12);
    const args = name.endsWith("slow_count")
      ? { steps: random.int(1, 3), delayMs: random.int(0, 5) }
      : name.endsWith("region_lookup")
        ? { region: random.string(8) }
        : { text: random.string() };
    return { name, arguments: random.bool(0.85) ? args : random.json(2) };
  }
  if (method === "resources/read") {
    return { uri: random.pick(URIS) + random.string(12) };
  }
  if (method === "prompts/get")
    return { name: random.string(10), arguments: {} };
  if (method === "tasks/get" || method === "tasks/cancel") {
    return { taskId: random.pick(["fake.", "old.", ""]) + random.string(20) };
  }
  if (method === "completion/complete") {
    return {
      ref: { type: "ref/prompt", name: random.string(6) },
      argument: { name: "a", value: random.string(4) },
    };
  }
  if (method === "logging/setLevel")
    return { level: random.pick(["debug", "info", "loud"]) };
  return random.bool(0.8) ? {} : (random.json(2) as Record<string, unknown>);
}

interface Built {
  request: Request;
  view: View;
  id: unknown;
}

const MUTATIONS = [
  "content-type",
  "accept",
  "version-header",
  "method-header",
  "name-header",
  "session",
  "truncate",
  "batch",
  "nested",
  "bytes",
  "random-body",
  "id",
  "jsonrpc",
  "verb",
  "param-header",
  "meta",
  "params",
  "empty",
] as const;

function build(random: Random): Built {
  const view = random.bool(0.9)
    ? random.pick(VIEWS.slice(0, 3))
    : random.pick(VIEWS);
  const modern = random.bool(0.65);
  const method = modern
    ? random.pick(METHODS.filter((name) => name !== "initialize"))
    : random.bool(0.7)
      ? "initialize"
      : random.pick(METHODS);
  let params: Record<string, unknown> =
    method === "initialize"
      ? {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "fuzz", version: "1" },
        }
      : paramsFor(random, method, view);
  if (modern) {
    params = {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "fuzz", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": random.bool()
          ? {}
          : { elicitation: { form: {} } },
      },
    };
  }
  let id: unknown = random.pick<unknown>([
    1,
    7,
    "req-" + String(random.int(0, 99)),
  ]);
  const entry: Record<string, unknown> = { jsonrpc: "2.0", method, params };
  if (!method.startsWith("notifications/")) entry.id = id;
  else id = undefined;
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  if (modern) {
    headers.set("mcp-protocol-version", "2026-07-28");
    headers.set("mcp-method", method);
    const named = params.name ?? params.uri ?? params.taskId;
    if (typeof named === "string") {
      try {
        headers.set("mcp-name", named);
      } catch {
        headers.set(
          "mcp-name",
          "=?base64?" + Buffer.from(named).toString("base64") + "?=",
        );
      }
    }
  }
  const tools = params.name;
  if (modern && typeof tools === "string" && tools.endsWith("region_lookup")) {
    const region = (params.arguments as Record<string, unknown> | undefined)
      ?.region;
    if (typeof region === "string")
      headers.set(
        "mcp-param-region",
        "=?base64?" + Buffer.from(region).toString("base64") + "?=",
      );
  }
  let verb = "POST";
  let body: BodyInit | null = null;
  let text: string | null = null;
  let replyId: unknown = "from-entry";
  const set = (name: string, value: string): void => {
    try {
      headers.set(name, value);
    } catch {
      headers.set(name, "x");
    }
  };
  for (let count = random.pick([0, 0, 1, 1, 2, 3]); count > 0; count -= 1) {
    switch (random.pick(MUTATIONS)) {
      case "content-type":
        if (random.bool(0.3)) headers.delete("content-type");
        else
          set(
            "content-type",
            random.pick([
              "text/plain",
              "application/json; charset=utf-8",
              "application/jsonx",
              random.string(10),
            ]),
          );
        break;
      case "accept":
        if (random.bool(0.3)) headers.delete("accept");
        else
          set(
            "accept",
            random.pick([
              "application/json",
              "text/event-stream",
              "*/*",
              random.string(8),
            ]),
          );
        break;
      case "version-header":
        if (random.bool(0.3)) headers.delete("mcp-protocol-version");
        else
          set(
            "mcp-protocol-version",
            random.pick([
              "2025-11-25",
              "2025-06-18",
              "2026-07-28 ",
              random.string(10),
            ]),
          );
        break;
      case "method-header":
        if (random.bool(0.3)) headers.delete("mcp-method");
        else
          set(
            "mcp-method",
            random.pick([random.pick(METHODS), random.string(10)]),
          );
        break;
      case "name-header":
        if (random.bool(0.3)) headers.delete("mcp-name");
        else set("mcp-name", random.string(10));
        break;
      case "session":
        set("mcp-session-id", random.string(36));
        break;
      case "truncate":
        text = JSON.stringify(entry);
        text = text.slice(0, random.int(0, text.length - 1));
        replyId = undefined;
        break;
      case "batch":
        text = JSON.stringify([entry, { ...entry, id: 99 }]);
        break;
      case "nested":
        text =
          '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"fake__echo","arguments":{"text":"x","deep":' +
          nested(random.pick([100, 1_000, 20_000])) +
          "}}}";
        replyId = 3;
        break;
      case "bytes":
        body = new Uint8Array([0x7b, 0xff, 0xfe, 0x22, 0x7d]);
        replyId = undefined;
        break;
      case "random-body":
        text = random.bool()
          ? JSON.stringify(random.json(3))
          : random.string(40);
        replyId = undefined;
        break;
      case "id":
        id = random.pick<unknown>([
          null,
          {},
          [],
          1.5,
          -1,
          0,
          "",
          2 ** 60,
          true,
        ]);
        entry.id = id;
        break;
      case "jsonrpc":
        entry.jsonrpc = random.json(0);
        break;
      case "verb":
        verb = random.pick(["GET", "DELETE", "PUT", "PATCH"]);
        break;
      case "param-header":
        set("mcp-param-region", random.string(12));
        break;
      case "meta":
        params._meta = random.json(2);
        break;
      case "params":
        entry.params = random.json(2);
        break;
      case "empty":
        text = "";
        replyId = undefined;
        break;
    }
  }
  if (body === null) body = text ?? JSON.stringify(entry);
  return {
    request: new Request("http://gateway.test/mcp", {
      method: verb,
      headers,
      body: verb === "GET" ? null : body,
    }),
    view,
    id: replyId === "from-entry" ? id : replyId,
  };
}

async function readWithin(
  response: Response,
  ms: number,
): Promise<{ text: string; complete: boolean }> {
  if (response.body === null) return { text: "", complete: true };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + ms;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) {
      await reader.cancel().catch(() => undefined);
      return { text, complete: false };
    }
    const next = await Promise.race([
      reader.read(),
      new Promise<"late">((resolve) => setTimeout(() => resolve("late"), left)),
    ]);
    if (next === "late") {
      await reader.cancel().catch(() => undefined);
      return { text, complete: false };
    }
    if (next.done) return { text: text + decoder.decode(), complete: true };
    text += decoder.decode(next.value, { stream: true });
  }
}

function messagesOf(response: Response, text: string): unknown[] {
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) {
    return text
      .split(/\r\n|\r|\n/u)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line !== "")
      .map((line): unknown => JSON.parse(line));
  }
  const parsed: unknown = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

describe("requests from a client, fuzzed", () => {
  let rig: TestRig;

  beforeAll(() => {
    rig = createTestRig({ servers: { fake: "modern", old: "legacy" } });
  });

  afterAll(async () => {
    await rig.close();
  });

  it("always answer with well-formed JSON-RPC, in time, and leave the gateway working", async () => {
    await fuzz("downstream requests", 200, async (random) => {
      const { request, view, id } = build(random);
      const started = Date.now();
      const response = await Promise.race([
        rig.gateway.handle(request, view, ANONYMOUS),
        new Promise<"hung">((resolve) =>
          setTimeout(() => resolve("hung"), 5_000),
        ),
      ]);
      if (response === "hung")
        throw new Error("the gateway did not answer in 5 s");
      expect(response.status).toBeGreaterThanOrEqual(200);
      expect(response.status).toBeLessThan(600);
      const { text, complete } = await readWithin(response, 2_000);
      const type = response.headers.get("content-type") ?? "";
      if (text.trim() === "") {
        if (complete)
          expect([200, 202, 204, 400, 404, 405, 406, 415]).toContain(
            response.status,
          );
        return;
      }
      expect(
        type.includes("application/json") || type.includes("text/event-stream"),
        `${response.status} ${type}: ${text.slice(0, 200)}`,
      ).toBe(true);
      const messages = messagesOf(response, text);
      for (const raw of messages) {
        const reply = replySchema.parse(raw);
        if (reply.method !== undefined) continue;
        expect(
          reply.result !== undefined || reply.error !== undefined,
          JSON.stringify(raw).slice(0, 300),
        ).toBe(true);
        if (
          reply.id !== null &&
          reply.id !== undefined &&
          (typeof id === "string" || typeof id === "number") &&
          messages.length === 1
        ) {
          expect(reply.id).toBe(id);
        }
      }
      expect(Date.now() - started).toBeLessThan(8_000);
    });
    const after = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: ANONYMOUS,
      method: "tools/call",
      params: { name: "fake__echo", arguments: { text: "still here" } },
    });
    expect(after.result).toMatchObject({
      content: [{ type: "text", text: "echo(modern): still here" }],
    });
  }, 60_000);
});

describe("a request larger than 8 MB", () => {
  it.each([
    { label: "declared", declared: true },
    { label: "streamed without a length", declared: false },
  ])(
    "is refused with a JSON-RPC error before it reaches a server ($label)",
    async ({ declared }) => {
      const rig = createTestRig({ servers: { fake: "modern" } });
      try {
        const before = rig.servers.fake?.received.length ?? 0;
        const text = JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "echo",
            arguments: { text: "x".repeat(MAX_REQUEST_BYTES) },
            _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          },
        });
        const bytes = new TextEncoder().encode(text);
        const body = declared
          ? bytes
          : new ReadableStream<Uint8Array>({
              start(controller) {
                for (let at = 0; at < bytes.length; at += 65_536)
                  controller.enqueue(bytes.slice(at, at + 65_536));
                controller.close();
              },
            });
        const response = await rig.gateway.handle(
          new Request("http://gateway.test/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": "tools/call",
              "mcp-name": "echo",
            },
            body,
            ...(declared ? {} : { duplex: "half" }),
          } as RequestInit),
          { kind: "connection", slug: "fake" },
          ANONYMOUS,
        );
        expect(response.status).toBe(413);
        expect(await response.json()).toMatchObject({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "The request is larger than 8 MB" },
        });
        expect(rig.servers.fake?.received.length ?? 0).toBe(before);
        const fine = await modernRequest(rig.gateway, {
          view: { kind: "connection", slug: "fake" },
          principal: ANONYMOUS,
          method: "tools/call",
          params: { name: "echo", arguments: { text: "y".repeat(1_000_000) } },
        });
        expect(fine.error).toBeUndefined();
      } finally {
        await rig.close();
      }
    },
  );
});

function headerSafe(value: string): string | null {
  try {
    return new Headers({ probe: value }).get("probe");
  } catch {
    return null;
  }
}

function base64Header(value: string): string {
  return "=?base64?" + Buffer.from(value, "utf8").toString("base64") + "?=";
}

describe("Mcp-Param headers, fuzzed", () => {
  it("decode any value without throwing, and round-trip the Base64 form", async () => {
    await fuzz("param header decoding", 300, (random) => {
      const value = new TextDecoder().decode(
        new TextEncoder().encode(random.string(30)),
      );
      expect(decodeParamHeader(base64Header(value))).toBe(value);
      const junk =
        random.pick(["=?base64?", "", "=?BASE64?"]) +
        random.string(20) +
        random.pick(["?=", "", "="]);
      const decoded = decodeParamHeader(junk);
      expect(decoded === undefined || typeof decoded === "string").toBe(true);
    });
  });

  it("let a call through only when the header matches its argument", async () => {
    const rig = createTestRig({ servers: { fake: "modern" } });
    try {
      await fuzz("param header calls", 40, async (random) => {
        const region = random.bool(0.3) ? "eu-west-1" : random.string(12);
        const form = random.int(0, 4);
        const sent: Record<string, string> = {};
        if (form === 0) {
          const safe = headerSafe(region);
          if (safe !== null) sent["mcp-param-region"] = safe;
        } else if (form === 1) {
          sent["mcp-param-region"] = base64Header(region);
        } else if (form === 2) {
          sent["mcp-param-region"] = headerSafe(random.string(12)) ?? "other";
        } else if (form === 3) {
          sent["mcp-param-region"] =
            headerSafe("=?base64?" + random.string(9) + "?=") ?? "=?base64?*?=";
        }
        const header = sent["mcp-param-region"];
        const matches =
          header !== undefined && decodeParamHeader(header) === region;
        const before = (rig.servers.fake?.received ?? []).filter(
          (entry) => entry.rpcMethod === "tools/call",
        ).length;
        const reply = await modernRequest(rig.gateway, {
          view: { kind: "connection", slug: "fake" },
          principal: ANONYMOUS,
          method: "tools/call",
          params: { name: "region_lookup", arguments: { region } },
          headers: sent,
        });
        const after = (rig.servers.fake?.received ?? []).filter(
          (entry) => entry.rpcMethod === "tools/call",
        ).length;
        if (matches) {
          expect(reply.error, JSON.stringify(reply.error)).toBeUndefined();
          expect(after).toBe(before + 1);
        } else {
          expect(reply.error?.code).toBe(HEADER_MISMATCH);
          expect(after).toBe(before);
        }
      });
    } finally {
      await rig.close();
    }
  });
});

describe("sealed request state, fuzzed", () => {
  it("opens only for the same caller and request before it expires, and never throws", async () => {
    let clock = 1_000_000;
    const codec = createRequestStateCodec(
      createSecretBox(Buffer.alloc(32, 7)),
      () => clock,
    );
    const other = createRequestStateCodec(
      createSecretBox(Buffer.alloc(32, 8)),
      () => clock,
    );
    await fuzz("request state", 300, (random) => {
      const state: GatewayState = random.pick<GatewayState>([
        { kind: "relay", upstream: random.bool() ? null : random.string(40) },
        { kind: "park", id: random.string(12), boot: random.string(8) },
        { kind: "resend" },
      ]);
      const caller = random.string(12);
      const digest = requestDigest(random.pick(METHODS), random.json(3));
      const sealed = codec.seal({ caller, digest, ttlMs: 60_000, state });
      expect(codec.open({ sealed, caller, digest })).toEqual(state);
      const flipped = sealed.split("");
      const at = random.int(0, flipped.length - 1);
      flipped[at] = flipped[at] === "A" ? "B" : "A";
      const reopened = codec.open({ sealed: flipped.join(""), caller, digest });
      expect(
        reopened === null || JSON.stringify(reopened) === JSON.stringify(state),
      ).toBe(true);
      expect(
        codec.open({
          sealed: sealed.slice(0, random.int(0, sealed.length - 1)),
          caller,
          digest,
        }),
      ).toBeNull();
      expect(codec.open({ sealed, caller: caller + "x", digest })).toBeNull();
      expect(
        codec.open({
          sealed,
          caller,
          digest: requestDigest("tools/call", random.string(5)),
        }),
      ).toBeNull();
      expect(other.open({ sealed, caller, digest })).toBeNull();
      expect(
        codec.open({
          sealed: random.string(60, "ABCabc012-_.="),
          caller,
          digest,
        }),
      ).toBeNull();
      clock += 60_001;
      expect(codec.open({ sealed, caller, digest })).toBeNull();
    });
  });
});

function slug(random: Random): string {
  const part = (): string => random.string(6, "abcxyz0189").replace(/^$/u, "a");
  let value = random.pick(["a", "b", "z", "fake", "ui", "skill"]) + part();
  for (let index = random.int(0, 2); index > 0; index -= 1)
    value += "_" + part();
  return value.slice(0, 32).replace(/_$/u, "a");
}

describe("exposed names, URIs and ids, fuzzed", () => {
  it("map back to the same connection, and parse any text without throwing", async () => {
    await fuzz("names", 500, (random) => {
      const own = slug(random);
      if (!SLUG_PATTERN.test(own)) return;
      const name = random.string(80);
      const exposed = exposedName(own, name);
      expect(slugOfExposedName(exposed)).toBe(own);
      expect(
        exposed.length <= EXPOSED_NAME_MAX_LENGTH ||
          own.length + 2 + name.length === exposed.length,
      ).toBe(true);
      const uri =
        random.pick([
          "ui://",
          "UI://",
          "skill://",
          "file:///",
          "https://",
          "",
        ]) + random.string(30);
      const parsedUri = parseExposedUri(exposedUri(own, uri));
      expect(parsedUri).toEqual({ slug: own, uri });
      const id = random.string(20);
      expect(parseExposedId(exposedId(own, id))).toEqual({ slug: own, id });
      const anything = random.string(40);
      const found = parseExposedUri(anything);
      if (found !== null) expect(SLUG_PATTERN.test(found.slug)).toBe(true);
      slugOfExposedName(anything);
      parseExposedId(anything);
    });
  });
});
