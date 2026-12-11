import { afterEach, describe, expect, it } from "vitest";
import type { Principal } from "../tokens.js";
import { createTestRig, firstText } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { View } from "./gateway.js";
import { exposedUri } from "./names.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const AGGREGATE: View = { kind: "aggregate" };
const GREETING = "fixture://greeting";

const token = (tokenId: string): Principal => ({
  tokenId,
  threadId: null,
  projectId: null,
  hostId: null,
});

const outcome = (
  call: Promise<Parameters<typeof firstText>[0]>,
): Promise<string> =>
  call.then(
    (result) => `result: ${firstText(result)}`,
    (error: unknown) => `failed: ${String(error)}`,
  );

describe("ending a revoked token's work", () => {
  it.each(ERAS)(
    "ends its calls and sessions and leaves other tokens alone (%s client)",
    async (era) => {
      rig = createTestRig({ servers: { fake: "legacy" } });
      const sessionIds: string[] = [];
      const handle = rig.gateway.handle.bind(rig.gateway);
      rig.gateway.handle = async (request, view, principal) => {
        const response = await handle(request, view, principal);
        const id = response.headers.get("mcp-session-id");
        if (principal.tokenId === "cli-1" && id !== null) sessionIds.push(id);
        return response;
      };
      const revoked = await rig.connect({
        era,
        view: AGGREGATE,
        principal: token("cli-1"),
      });
      const kept = await rig.connect({
        era,
        view: AGGREGATE,
        principal: token("cli-2"),
      });
      const ended = outcome(
        revoked.callTool({
          name: "fake__slow_count",
          arguments: { steps: 200, delayMs: 20 },
        }),
      );
      const finished = outcome(
        kept.callTool({
          name: "fake__slow_count",
          arguments: { steps: 5, delayMs: 20 },
        }),
      );
      await expect.poll(() => rig?.servers.fake?.started.length).toBe(2);

      expect(await rig.gateway.endToken("cli-1")).toBeGreaterThan(0);
      await revoked.close();
      expect(await ended).toMatch(/revoked|failed/u);
      expect(await finished).toBe("result: counted to 5");
      await expect
        .poll(() => rig?.servers.fake?.cancelled)
        .toEqual(["slow_count"]);
      if (era === "legacy") {
        const [sessionId] = sessionIds;
        if (sessionId === undefined) throw new Error("no legacy session");
        const stale = await handle(
          new Request("http://gateway.test/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-session-id": sessionId,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 9,
              method: "tools/list",
              params: {},
            }),
          }),
          AGGREGATE,
          token("cli-1"),
        );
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
