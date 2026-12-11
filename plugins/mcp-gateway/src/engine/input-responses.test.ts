import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ANONYMOUS, createTestRig, modernRequest } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { FakeServerMode } from "../testing/fake-server.js";

let rig: TestRig | undefined;

afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const ANSWER = { action: "accept", content: { color: "red" } };
const LINK_DONE = { action: "accept" };
const SAMPLED = {
  role: "assistant",
  model: "test-model",
  content: { type: "text", text: "hi" },
};

const callSchema = z.looseObject({
  params: z.looseObject({ inputResponses: z.unknown().optional() }),
});

function forwarded(): unknown[] {
  return (rig?.servers.fake?.received ?? [])
    .filter((request) => request.rpcMethod === "tools/call")
    .map((request) => callSchema.parse(request.body).params.inputResponses);
}

async function call(
  server: FakeServerMode,
  inputResponses: Record<string, unknown>,
  capabilities: { elicitation?: boolean | "url"; sampling?: boolean } = {},
) {
  rig = createTestRig({ servers: { fake: server } });
  return modernRequest(rig.gateway, {
    view: { kind: "connection", slug: "fake" },
    principal: ANONYMOUS,
    method: "tools/call",
    params: { name: "echo", arguments: { text: "hello" }, inputResponses },
    elicitation: capabilities.elicitation ?? true,
    ...(capabilities.sampling === true
      ? { capabilities: { sampling: {} } }
      : {}),
  });
}

describe("input responses sent without a request state", () => {
  it("passes on the answers this client could have been asked for", async () => {
    const reply = await call("modern", { color: ANSWER, extra: ANSWER });
    expect(reply.status).toBe(200);
    expect(forwarded()).toEqual([{ color: ANSWER, extra: ANSWER }]);
  });

  it("passes on a link answer only to a client that can open links", async () => {
    await call("modern", { link: LINK_DONE, color: ANSWER });
    expect(forwarded()).toEqual([{ color: ANSWER }]);
    await rig?.close();
    await call("modern", { link: LINK_DONE }, { elicitation: "url" });
    expect(forwarded()).toEqual([{ link: LINK_DONE }]);
  });

  it("passes on a sampling answer only when the client declared sampling", async () => {
    await call("modern", { sample: SAMPLED });
    expect(forwarded()).toEqual([undefined]);
    await rig?.close();
    await call("modern", { sample: SAMPLED }, { sampling: true });
    expect(forwarded()).toEqual([{ sample: SAMPLED }]);
  });

  it("drops them when the client declared nothing it could be asked", async () => {
    const reply = await call(
      "modern",
      { color: ANSWER, sample: SAMPLED },
      { elicitation: false },
    );
    expect(reply.status).toBe(200);
    expect(forwarded()).toEqual([undefined]);
    expect(rig?.events).toContainEqual({
      event: "input-responses-dropped",
      detail: { connection: "fake", dropped: 2 },
    });
  });

  it("drops them for a legacy server", async () => {
    const reply = await call("legacy", { color: ANSWER });
    expect(reply.status).toBe(200);
    expect(forwarded()).toEqual([undefined]);
  });

  it("drops them when bb would ask on a card, and still shows the card", async () => {
    const asked: string[] = [];
    rig = createTestRig({
      servers: { fake: "modern" },
      gateway: {
        askUser: ({ threadId, params }) => {
          asked.push(`${threadId}: ${params.message}`);
          return Promise.resolve({
            action: "accept",
            content: { color: "indigo" },
          });
        },
      },
    });
    const reply = await modernRequest(rig.gateway, {
      view: { kind: "connection", slug: "fake" },
      principal: { ...ANONYMOUS, tokenId: "t1", threadId: "thr_1" },
      method: "tools/call",
      params: {
        name: "ask_color",
        arguments: {},
        inputResponses: { color: ANSWER },
      },
    });
    expect(JSON.stringify(reply.result)).toContain("colour(modern): indigo");
    expect(asked).toEqual(["thr_1: What is your favourite colour?"]);
    expect(forwarded()[0]).toBeUndefined();
  });
});
