import { serve } from "@hono/node-server";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { Principal } from "../tokens.js";
import { createTestRig, firstText } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import { TOKEN_REVOKED_CODE } from "./gateway.js";
import type { Gateway, View } from "./gateway.js";
import { exposedUri } from "./names.js";

let rig: TestRig | null = null;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await rig?.close();
  rig = null;
});

const REVOKED = "The call was cancelled because its gateway token was revoked.";
const TEST_TOKEN_HEADER = "x-test-token";

async function overHttp(gateway: Gateway): Promise<string> {
  const server = serve({
    fetch: (request) =>
      gateway.handle(
        request,
        AGGREGATE,
        token(request.headers.get(TEST_TOKEN_HEADER) ?? "nobody"),
      ),
    port: 0,
    hostname: "127.0.0.1",
  });
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        if ("closeAllConnections" in server) server.closeAllConnections();
      }),
  );
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/mcp`;
}

async function httpClient(
  url: string,
  era: "modern" | "legacy",
  tokenId: string,
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const client = new Client(
    { name: `outside-${era}`, version: "1.0.0" },
    {
      versionNegotiation: {
        mode: era === "modern" ? { pin: "2026-07-28" } : "legacy",
      },
    },
  );
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { [TEST_TOKEN_HEADER]: tokenId } },
  });
  await client.connect(transport);
  cleanups.push(() => client.close().catch(() => undefined));
  return { client, transport };
}

const ERAS = ["modern", "legacy"] as const;
const AGGREGATE: View = { kind: "aggregate" };
const GREETING = "fixture://greeting";

const token = (tokenId: string): Principal => ({
  tokenId,
  threadId: null,
  projectId: null,
  hostId: null,
});

describe("ending a revoked token's work", () => {
  it.each(ERAS)(
    "answers its call in flight with the revocation over HTTP, ends its session, and leaves other tokens alone (%s client)",
    async (era) => {
      rig = createTestRig({ servers: { fake: "legacy" } });
      const url = await overHttp(rig.gateway);
      const revoked = await httpClient(url, era, "cli-1");
      const kept = await httpClient(url, era, "cli-2");
      const ended = revoked.client
        .callTool({
          name: "fake__slow_count",
          arguments: { steps: 200, delayMs: 20 },
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      const finished = kept.client.callTool({
        name: "fake__slow_count",
        arguments: { steps: 5, delayMs: 20 },
      });
      await expect.poll(() => rig?.servers.fake?.started.length).toBe(2);

      expect(await rig.gateway.endToken("cli-1")).toBeGreaterThan(0);
      expect(await ended).toMatchObject({
        code: TOKEN_REVOKED_CODE,
        message: expect.stringContaining(REVOKED),
      });
      expect(firstText(await finished)).toBe("counted to 5");
      await expect
        .poll(() => rig?.servers.fake?.cancelled)
        .toEqual(["slow_count"]);
      if (era === "legacy") {
        const sessionId = revoked.transport.sessionId;
        if (sessionId === undefined) throw new Error("no legacy session");
        const stale = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-session-id": sessionId,
            [TEST_TOKEN_HEADER]: "cli-1",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 9,
            method: "tools/list",
            params: {},
          }),
        });
        expect(stale.status).toBe(404);
      }
      expect(await rig.gateway.endToken("cli-1")).toBe(0);
      expect(rig.events).toContainEqual({
        event: "token-ended",
        detail: expect.objectContaining({ tokenId: "cli-1" }),
      });
    },
  );

  it("closes its open event streams", async () => {
    rig = createTestRig({
      servers: { fake: "modern" },
      subscriptions: ["fake"],
    });
    const listen = (tokenId: string) =>
      rig?.gateway.handle(
        new Request("http://gateway.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "subscriptions/listen",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "subscriptions/listen",
            params: {
              notifications: {
                resourceSubscriptions: [exposedUri("fake", GREETING)],
              },
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {
                  name: "raw",
                  version: "1.0.0",
                },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        }),
        AGGREGATE,
        token(tokenId),
      );
    const revoked = await listen("cli-1");
    const kept = await listen("cli-2");
    const revokedBody = revoked?.body?.getReader();
    const keptBody = kept?.body?.getReader();
    if (revokedBody === undefined || keptBody === undefined) {
      throw new Error("no event stream");
    }
    expect(revoked?.headers.get("content-type")).toMatch(/event-stream/u);

    expect(await rig.gateway.endToken("cli-1")).toBe(1);
    for (;;) {
      const chunk = await revokedBody.read();
      if (chunk.done) break;
    }
    const pending = keptBody.read();
    const settled = await Promise.race([
      pending.then(() => "read"),
      new Promise((resolve) => setTimeout(() => resolve("open"), 100)),
    ]);
    if (settled === "read") {
      expect((await pending).done).toBe(false);
    }
    await keptBody.cancel();
  });
});
