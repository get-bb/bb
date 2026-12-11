import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { FakeServer } from "../testing/fake-server.js";
import { TASKS_EXTENSION_ID } from "../testing/fake-tasks.js";
import { fuzz } from "../testing/fuzz.js";
import type { Random } from "../testing/fuzz.js";
import {
  ANONYMOUS,
  createTestRig,
  firstText,
  modernRequest,
} from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";

let rig: TestRig | undefined;

afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const ERAS = ["modern", "legacy"] as const;

function serverOf(current: TestRig): FakeServer {
  const server = current.servers.fake;
  if (server === undefined) throw new Error("no fake server");
  return server;
}

function reframe(server: FakeServer, random: Random): void {
  const real = server.fetch;
  server.fetch = async (resource, init) => {
    const response = await real(resource, init);
    const type = response.headers.get("content-type") ?? "";
    if (response.body === null || !type.includes("text/event-stream")) {
      return response;
    }
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let afterCarriage = false;
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          let text = "";
          for (const char of decoder.decode(chunk, { stream: true })) {
            if (char === "\r") throw new Error("the fixture sent a CR");
            if (char === "\n") {
              const ending = afterCarriage
                ? random.pick(["\r", "\r\n"])
                : random.pick(["\n", "\r", "\r\n"]);
              afterCarriage = ending === "\r";
              text += ending;
            } else {
              afterCarriage = false;
              text += char;
            }
          }
          const bytes = encoder.encode(text);
          let from = 0;
          while (from < bytes.length) {
            const size = random.int(1, Math.max(1, bytes.length - from));
            controller.enqueue(bytes.slice(from, from + size));
            from += size;
          }
        },
      }),
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

const messageSchema = z.object({
  method: z.literal("notifications/message"),
  params: z.looseObject({ level: z.string(), data: z.unknown() }),
});

describe("a server that frames its event streams with any line ending, split anywhere", () => {
  it("still answers calls and relays the log messages a client asked for", async () => {
    await fuzz("reframed calls and logs", 12, async (random) => {
      const era = random.pick(ERAS);
      rig = createTestRig({ servers: { fake: era }, logging: ["fake"] });
      reframe(serverOf(rig), random);
      const echoed = await modernRequest(rig.gateway, {
        view: { kind: "aggregate" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "fake__echo", arguments: { text: "hi" } },
      });
      expect(echoed.result).toMatchObject({
        content: [{ type: "text", text: `echo(${era}): hi` }],
      });
      const logged = await modernRequest(rig.gateway, {
        view: { kind: "connection", slug: "fake" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "log_steps", arguments: {} },
        logLevel: "warning",
      });
      expect(logged.error).toBeUndefined();
      expect(
        logged.messages.map((message) => messageSchema.parse(message).params),
      ).toMatchObject([{ level: "warning", data: "step at warning" }]);
      await rig.close();
      rig = undefined;
    });
  });

  it("still routes the server's questions to the client that called", async () => {
    await fuzz("reframed questions", 8, async (random) => {
      const era = random.pick(ERAS);
      rig = createTestRig({ servers: { fake: era } });
      reframe(serverOf(rig), random);
      const client = await rig.connect({
        era: random.pick(ERAS),
        view: { kind: "aggregate" },
        answer: () => ({ action: "accept", content: { color: "teal" } }),
      });
      const result = await client.callTool({
        name: "fake__ask_color",
        arguments: {},
      });
      expect(
        firstText(
          z
            .object({
              content: z.array(
                z.looseObject({
                  type: z.string(),
                  text: z.string().optional(),
                }),
              ),
            })
            .parse(result),
        ),
      ).toBe(`colour(${era}): teal`);
      await rig.close();
      rig = undefined;
    });
  });

  it("still hands out bb's own task handle", async () => {
    await fuzz("reframed tasks", 8, async (random) => {
      rig = createTestRig({ servers: { fake: "modern" }, tasks: ["fake"] });
      reframe(serverOf(rig), random);
      const created = await modernRequest(rig.gateway, {
        view: { kind: "aggregate" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "fake__long_job", arguments: { delayMs: 5 } },
        extensions: { [TASKS_EXTENSION_ID]: {} },
      });
      const handle = z.object({ taskId: z.string() }).parse(created.result);
      const upstream = [...serverOf(rig).tasks.tasks.keys()];
      expect(upstream).toHaveLength(1);
      expect(handle.taskId.endsWith("." + String(upstream[0]))).toBe(true);
      expect(handle.taskId).not.toBe("fake." + String(upstream[0]));
      await rig.close();
      rig = undefined;
    });
  });
});

function hugeReply(
  id: unknown,
  endless: boolean,
  closed: { done: boolean },
): Response {
  const encoder = new TextEncoder();
  const piece = encoder.encode("x".repeat(64 * 1024));
  let sent = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'event: message\ndata: {"jsonrpc":"2.0","id":' +
              JSON.stringify(id) +
              ',"result":{"content":[{"type":"text","text":"',
          ),
        );
      },
      pull(controller) {
        if (!endless && sent >= 9 * 1024 * 1024) {
          controller.enqueue(encoder.encode('"}]}}\n\n'));
          controller.close();
          closed.done = true;
          return;
        }
        sent += piece.length;
        controller.enqueue(piece);
      },
      cancel() {
        closed.done = true;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

describe("a server that sends one huge event", () => {
  it.each(
    ERAS.flatMap((era) => [
      { era, endless: false },
      { era, endless: true },
    ]),
  )(
    "ends a $era call with a clean error and stops reading (endless: $endless)",
    async ({ era, endless }) => {
      rig = createTestRig({
        servers: { fake: era },
        gateway: { callTimeoutMs: 20_000 },
      });
      const server = serverOf(rig);
      const real = server.fetch;
      const closed = { done: false };
      server.fetch = async (resource, init) => {
        const request = new Request(resource, init);
        const body: unknown = await request
          .clone()
          .json()
          .catch(() => null);
        const call = z
          .object({ id: z.unknown(), method: z.literal("tools/call") })
          .safeParse(body);
        return call.success
          ? hugeReply(call.data.id, endless, closed)
          : real(request);
      };
      const started = performance.now();
      const answer = await modernRequest(rig.gateway, {
        view: { kind: "connection", slug: "fake" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "echo", arguments: { text: "hi" } },
      });
      expect(performance.now() - started).toBeLessThan(10_000);
      const text =
        answer.error?.message ??
        firstText(
          z
            .object({
              content: z.array(
                z.looseObject({
                  type: z.string(),
                  text: z.string().optional(),
                }),
              ),
            })
            .parse(answer.result),
        );
      expect(text).toContain("fake server sent an event larger than 8 MB");
      expect(closed.done).toBe(true);
      const again = await modernRequest(rig.gateway, {
        view: { kind: "connection", slug: "fake" },
        principal: ANONYMOUS,
        method: "tools/list",
        params: {},
      });
      expect(again.error).toBeUndefined();
    },
  );
});

describe("a call a client withdraws from a 2025-11-25 server", () => {
  it("lets go of the server's reply stream once bb tells the server", async () => {
    rig = createTestRig({ servers: { fake: "legacy" } });
    const server = serverOf(rig);
    const real = server.fetch;
    const replies: { released: boolean }[] = [];
    server.fetch = async (resource, init) => {
      const request = new Request(resource, init);
      const method = z.object({ method: z.string() }).safeParse(
        await request
          .clone()
          .json()
          .catch(() => null),
      );
      const response = await real(request);
      if (
        !method.success ||
        method.data.method !== "tools/call" ||
        response.body === null
      ) {
        return response;
      }
      const reply = { released: false };
      replies.push(reply);
      const reader = response.body.getReader();
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            const next = await reader.read();
            if (next.done) {
              reply.released = true;
              controller.close();
            } else controller.enqueue(next.value);
          },
          async cancel(reason) {
            reply.released = true;
            await reader.cancel(reason);
          },
        }),
        { status: response.status, headers: response.headers },
      );
    };
    const controller = new AbortController();
    const call = rig.gateway
      .handle(
        new Request("http://gateway.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "fake__slow_count",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "fake__slow_count",
              arguments: { steps: 5, delayMs: 40 },
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                  name: "t",
                  version: "1",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
          signal: controller.signal,
        }),
        { kind: "aggregate" },
        ANONYMOUS,
      )
      .then((response) => response.text())
      .catch(() => "");
    await expect.poll(() => server.started).toContain("slow_count");
    controller.abort();
    await call;
    await expect.poll(() => server.cancelled).toContain("slow_count");
    expect(replies).toHaveLength(1);
    await expect
      .poll(() => replies[0]?.released, { timeout: 2_000 })
      .toBe(true);
  });
});

describe("a server that answers with JSON larger than 8 MB", () => {
  it.each(
    ERAS.flatMap((era) => [
      { era, declared: true },
      { era, declared: false },
    ]),
  )(
    "ends a $era call with a clean error (length declared: $declared)",
    async ({ era, declared }) => {
      rig = createTestRig({ servers: { fake: era } });
      const server = serverOf(rig);
      const real = server.fetch;
      server.fetch = async (resource, init) => {
        const request = new Request(resource, init);
        const call = z
          .object({ id: z.unknown(), method: z.literal("tools/call") })
          .safeParse(
            await request
              .clone()
              .json()
              .catch(() => null),
          );
        if (!call.success) return real(request);
        const bytes = new TextEncoder().encode(
          JSON.stringify({
            jsonrpc: "2.0",
            id: call.data.id,
            result: {
              content: [{ type: "text", text: "x".repeat(9 * 1024 * 1024) }],
            },
          }),
        );
        return new Response(
          declared
            ? bytes
            : new ReadableStream<Uint8Array>({
                start(controller) {
                  for (let at = 0; at < bytes.length; at += 65_536)
                    controller.enqueue(bytes.slice(at, at + 65_536));
                  controller.close();
                },
              }),
          {
            headers: {
              "content-type": "application/json",
              ...(declared ? { "content-length": String(bytes.length) } : {}),
            },
          },
        );
      };
      const answer = await modernRequest(rig.gateway, {
        view: { kind: "connection", slug: "fake" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "echo", arguments: { text: "hi" } },
      });
      const text =
        answer.error?.message ??
        firstText(
          z
            .object({
              content: z.array(
                z.looseObject({
                  type: z.string(),
                  text: z.string().optional(),
                }),
              ),
            })
            .parse(answer.result),
        );
      expect(text).toContain("fake server sent a reply larger than 8 MB");
      server.fetch = real;
      const again = await modernRequest(rig.gateway, {
        view: { kind: "connection", slug: "fake" },
        principal: ANONYMOUS,
        method: "tools/call",
        params: { name: "echo", arguments: { text: "after" } },
      });
      expect(again.result).toMatchObject({
        content: [{ type: "text", text: `echo(${era}): after` }],
      });
    },
  );
});
