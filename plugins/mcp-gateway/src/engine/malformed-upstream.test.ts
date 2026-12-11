import { afterEach, describe, expect, it } from "vitest";
import { ANONYMOUS, createTestRig, modernRequest } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";

let rig: TestRig | undefined;

afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const MALFORMED: Record<string, (id: unknown) => Response> = {
  "two JSON documents in one application/json body": (id) =>
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progressToken: "p", progress: 1 },
      }) +
        "\n" +
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: { resultType: "complete", content: [] },
        }),
      { headers: { "content-type": "application/json" } },
    ),
  "a 2026-07-28 result without resultType": (id) =>
    Response.json({
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: "no type" }] },
    }),
  "a body that is not JSON": () =>
    new Response("not json", {
      headers: { "content-type": "application/json" },
    }),
  "an event stream that ends without the response": () =>
    new Response(
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"p","progress":1}}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ),
  "an event stream cut off by a broken connection": () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"p","progress":1}}\n\n',
            ),
          );
          controller.error(new Error("connection reset"));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    ),
};

describe("a modern server's malformed reply", () => {
  it.each(Object.keys(MALFORMED))(
    "becomes a JSON-RPC error for the client: %s",
    async (name) => {
      rig = createTestRig({
        servers: { fake: "modern" },
        gateway: { callTimeoutMs: 60_000 },
      });
      const fake = rig.servers.fake;
      if (fake === undefined) throw new Error("no fake server");
      const real = fake.fetch;
      const reply = MALFORMED[name];
      fake.fetch = async (resource, init) => {
        const request = new Request(resource, init);
        const body: unknown = await request
          .clone()
          .json()
          .catch(() => null);
        if (
          reply !== undefined &&
          typeof body === "object" &&
          body !== null &&
          "method" in body &&
          body.method === "tools/call" &&
          "id" in body
        ) {
          return reply(body.id);
        }
        return real(request);
      };
      for (const view of [
        { kind: "connection", slug: "fake" },
        { kind: "aggregate" },
      ] as const) {
        const answer = await modernRequest(rig.gateway, {
          view,
          principal: ANONYMOUS,
          method: "tools/call",
          params: {
            name: view.kind === "aggregate" ? "fake__echo" : "echo",
            arguments: { text: "hello" },
          },
        });
        const failed =
          answer.error !== undefined ||
          (answer.result as { isError?: boolean } | undefined)?.isError ===
            true;
        expect(failed, JSON.stringify(answer)).toBe(true);
      }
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
