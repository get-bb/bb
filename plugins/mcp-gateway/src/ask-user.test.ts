import type {
  InteractionRequest,
  InteractionResult,
} from "@get-bb/plugin/server";
import { describe, expect, it } from "vitest";
import { fakeInteractions } from "./testing/fake-interactions.js";
import { createAskUser } from "./ask-user.js";

const connection = { id: "mcpc_1", slug: "docs", name: "Docs" };

function asking(result: InteractionResult) {
  const requests: InteractionRequest[] = [];
  const ask = createAskUser(
    fakeInteractions((request) => {
      requests.push(request);
      return Promise.resolve(result);
    }),
    { timeoutMs: 1_000 },
  );
  return { ask, requests };
}

const form = {
  mode: "form" as const,
  message: "Which region?",
  requestedSchema: {
    type: "object" as const,
    properties: { region: { type: "string" as const } },
    required: ["region"],
  },
};
const signal = new AbortController().signal;

describe("bb's card for a server's question", () => {
  it("shows a form under the connection's name and returns what was entered", async () => {
    const { ask, requests } = asking({
      outcome: "submitted",
      value: { action: "accept", content: { region: "eu" } },
    });
    const answer = await ask({
      threadId: "thr_1",
      connection,
      params: form,
      signal,
    });
    expect(answer).toEqual({ action: "accept", content: { region: "eu" } });
    expect(requests[0]).toMatchObject({
      threadId: "thr_1",
      rendererId: "elicitation",
      title: "Docs is asking",
      timeoutMs: 1_000,
      payload: { kind: "form", serverName: "Docs", message: "Which region?" },
    });
  });

  it("shows a link to open and accepts without content", async () => {
    const { ask, requests } = asking({
      outcome: "submitted",
      value: { action: "accept" },
    });
    const answer = await ask({
      threadId: "thr_1",
      connection,
      params: {
        mode: "url",
        message: "Sign in",
        url: "https://example.com/authorize",
        elicitationId: "e1",
      },
      signal,
    });
    expect(answer).toEqual({ action: "accept" });
    expect(requests[0]?.payload).toMatchObject({
      kind: "url",
      url: "https://example.com/authorize",
    });
  });

  it("passes a decline on as a decline", async () => {
    const { ask } = asking({
      outcome: "submitted",
      value: { action: "decline" },
    });
    expect(
      await ask({ threadId: "thr_1", connection, params: form, signal }),
    ).toEqual({ action: "decline" });
  });

  it.each([
    [
      "the card is dismissed or times out",
      { outcome: "cancelled", reason: "timeout" },
    ],
    [
      "the answer is not an elicitation response",
      { outcome: "submitted", value: { nope: true } },
    ],
    [
      "a required field is missing",
      { outcome: "submitted", value: { action: "accept", content: {} } },
    ],
  ] as const)("cancels when %s", async (_name, result) => {
    const { ask } = asking(result);
    expect(
      await ask({ threadId: "thr_1", connection, params: form, signal }),
    ).toEqual({ action: "cancel" });
  });
});
