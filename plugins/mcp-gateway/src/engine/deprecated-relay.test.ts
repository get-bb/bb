import { ProtocolErrorCode } from "@modelcontextprotocol/client";
import type { CreateMessageRequest } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Principal } from "../tokens.js";
import { createTestRig, firstText, modernRequest } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { View } from "./gateway.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const VIEWS: [string, View, string][] = [
  ["aggregate view", { kind: "aggregate" }, "fake__"],
  ["connection view", { kind: "connection", slug: "fake" }, ""],
];

const nobody = (tokenId: string): Principal => ({
  tokenId,
  threadId: null,
  projectId: null,
  hostId: null,
});
const inThread = (tokenId: string, threadId: string): Principal => ({
  tokenId,
  threadId,
  projectId: null,
  hostId: null,
});

const HELLO = {
  role: "assistant" as const,
  model: "m-1",
  content: { type: "text" as const, text: "hello" },
};
const ROOTS = [{ uri: "file:///work", name: "work" }];

const inputRequestsSchema = z.record(
  z.string(),
  z.looseObject({ method: z.string(), params: z.unknown() }),
);

function initializeBodies(target: TestRig["servers"][string] | undefined) {
  return (target?.received ?? [])
    .filter((entry) => entry.rpcMethod === "initialize")
    .map((entry) => JSON.stringify(entry.body));
}

describe("sampling and roots, passed through only (deprecated)", () => {
  for (const client of ERAS) {
    for (const server of ERAS) {
      for (const [label, view, prefix] of VIEWS) {
        it(`passes a ${server} server's sampling and roots requests to a ${client} client that declared them (${label})`, async () => {
          rig = createTestRig({ servers: { fake: server }, relayTools: true });
          const sampled: CreateMessageRequest["params"][] = [];
          const caller = await rig.connect({
            era: client,
            view,
            principal: nobody("alice"),
            sampling: (params) => {
              sampled.push(params);
              return HELLO;
            },
            roots: ROOTS,
          });
          const model = await caller.callTool({
            name: `${prefix}ask_model`,
            arguments: {},
          });
          expect(firstText(model)).toBe(`model(${server}): m-1: hello`);
          expect(sampled).toMatchObject([
            { messages: [{ content: { text: "Say hello" } }], maxTokens: 10 },
          ]);
          const roots = await caller.callTool({
            name: `${prefix}list_roots`,
            arguments: {},
          });
          expect(firstText(roots)).toBe(`roots(${server}): file:///work`);
        });
      }
    }
  }

  it("gives a modern client a legacy server's sampling request as an input request, and the server the answer it sends back", async () => {
    rig = createTestRig({ servers: { fake: "legacy" }, relayTools: true });
    const first = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: nobody("alice"),
      method: "tools/call",
      params: { name: "fake__ask_model", arguments: {} },
      elicitation: false,
      capabilities: { sampling: {} },
    });
    expect(first.result?.resultType).toBe("input_required");
    const asked = Object.entries(
      inputRequestsSchema.parse(first.result?.inputRequests),
    );
    expect(asked).toHaveLength(1);
    const [key, request] = asked[0] ?? [];
    expect(request).toMatchObject({
      method: "sampling/createMessage",
      params: { messages: [{ content: { text: "Say hello" } }] },
    });
    const declared = initializeBodies(rig.servers.fake);
    expect(declared.some((body) => body.includes('"sampling"'))).toBe(true);
    expect(declared.some((body) => body.includes('"elicitation"'))).toBe(false);
    const second = await modernRequest(rig.gateway, {
      view: { kind: "aggregate" },
      principal: nobody("alice"),
      method: "tools/call",
      params: {
        name: "fake__ask_model",
        arguments: {},
        inputResponses: { [String(key)]: HELLO },
        requestState: first.result?.requestState,
      },
      elicitation: false,
      capabilities: { sampling: {} },
    });
    expect(second.result?.content).toEqual([
      { type: "text", text: "model(legacy): m-1: hello" },
    ]);
  });

  for (const [tool, capability] of [
    ["ask_model", "sampling"],
    ["list_roots", "roots"],
  ] as const) {
    it(`refuses a modern client that did not declare ${capability} with -32021 naming it, when a legacy server needs it`, async () => {
      rig = createTestRig({ servers: { fake: "legacy" }, relayTools: true });
      const reply = await modernRequest(rig.gateway, {
        view: { kind: "aggregate" },
        principal: nobody("alice"),
        method: "tools/call",
        params: { name: `fake__${tool}`, arguments: {} },
      });
      expect(reply.error?.code).toBe(
        ProtocolErrorCode.MissingRequiredClientCapability,
      );
      expect(reply.error?.data).toEqual({
        requiredCapabilities: { [capability]: {} },
      });
      expect(
        initializeBodies(rig.servers.fake).some((body) =>
          body.includes(`"${capability}"`),
        ),
      ).toBe(false);
    });
  }

  it("refuses a legacy client that did not declare sampling: a legacy server's own tool error, a modern server's own -32021", async () => {
    rig = createTestRig({
      servers: { legacy: "legacy", modern: "modern" },
      relayTools: true,
    });
    const caller = await rig.connect({
      era: "legacy",
      view: { kind: "aggregate" },
      principal: nobody("alice"),
      answer: () => ({ action: "decline" }),
    });
    const legacy = await caller.callTool({
      name: "legacy__ask_model",
      arguments: {},
    });
    expect(legacy.isError).toBe(true);
    await expect(
      caller.callTool({ name: "modern__ask_model", arguments: {} }),
    ).rejects.toMatchObject({
      code: ProtocolErrorCode.MissingRequiredClientCapability,
    });
  });

  for (const client of ERAS) {
    for (const server of ERAS) {
      it(`passes a ${server} server's sampling request from a thread's ${client} client to that client, never to a card`, async () => {
        const cards: unknown[] = [];
        rig = createTestRig({
          servers: { fake: server },
          relayTools: true,
          gateway: {
            askUser: ({ params }) => {
              cards.push(params);
              return Promise.resolve({ action: "cancel" });
            },
          },
        });
        const declared = await rig.connect({
          era: client,
          view: { kind: "aggregate" },
          principal: inThread("t1", "thr_1"),
          sampling: () => HELLO,
        });
        const passed = await declared.callTool({
          name: "fake__ask_model",
          arguments: {},
        });
        expect(firstText(passed)).toBe(`model(${server}): m-1: hello`);
        const silent = await rig.connect({
          era: client,
          view: { kind: "aggregate" },
          principal: inThread("t2", "thr_2"),
        });
        const refused = await silent
          .callTool({ name: "fake__ask_model", arguments: {} })
          .then(
            (result) => result.isError === true,
            () => true,
          );
        expect(refused).toBe(true);
        expect(cards).toEqual([]);
      });
    }
  }
});
