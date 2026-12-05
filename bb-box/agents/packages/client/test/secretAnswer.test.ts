// The secret card's answer to the agent's `request_secret` (plugins/secrets) as the call on
// `secrets.answer` (`planSecretAnswer`), and what of a refusal may be said back.
import type { Json, PendingRequest } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import { planSecretAnswer, safeSentence } from "../src/requests.ts";

const T0 = Date.UTC(2026, 9, 13, 12, 0, 0);
const THREAD = "thr_1";

const s = (seconds: number) => T0 + seconds * 1000;
const VALUE = "sk-live-3f9a7c21-never-in-an-item";

/** The request as `plugins/secrets/server.ts` raises it. */
const asked = (
  names: string[],
  extra: Record<string, unknown> = {},
): PendingRequest => ({
  id: "sec_1",
  plugin: "secrets",
  kind: "secret",
  title: `The agent asks for ${names.join(", ")}`,
  detail:
    "To call the API. What you type is saved to /work/.env on sandbox and is not shown to the agent or kept in the conversation.",
  data: {
    fields: names.map((name, index) => ({
      name,
      description: index === 0 ? "From the dashboard, under Keys" : null,
    })),
    file: "/work/.env",
    machine: "sandbox",
    purpose: "To call the API.",
    keep: true,
    ...extra,
  } as Json,
  actions: [{ id: "decline", label: "Don't give it" }],
  answer: "secrets.answer",
  createdAt: s(2),
});
const answer = (values: Record<string, string>, keep?: boolean) => ({
  threadId: THREAD,
  turnItemId: "request:sec_1",
  answer: {
    type: "save" as const,
    values,
    ...(keep === undefined ? {} : { keep }),
  },
});

describe("the card's answer", () => {
  it("is secrets.answer with every value by name and the keep choice", () => {
    const requests = [asked(["API_KEY", "API_SECRET"])];
    expect(
      planSecretAnswer(
        answer({ API_KEY: VALUE, API_SECRET: "two" }, false),
        requests,
      ),
    ).toEqual({
      op: "secrets.answer",
      input: {
        threadId: THREAD,
        requestId: "sec_1",
        values: { API_KEY: VALUE, API_SECRET: "two" },
        keep: false,
      },
    });
    // Keep not said: the backend keeps, as it does by itself.
    expect(
      planSecretAnswer(answer({ API_KEY: VALUE, API_SECRET: "two" }), requests),
    ).toEqual({
      op: "secrets.answer",
      input: {
        threadId: THREAD,
        requestId: "sec_1",
        values: { API_KEY: VALUE, API_SECRET: "two" },
      },
    });
    expect(
      planSecretAnswer(
        {
          threadId: THREAD,
          turnItemId: "request:sec_1",
          answer: { type: "decline" },
        },
        requests,
      ),
    ).toEqual({
      op: "secrets.answer",
      input: { threadId: THREAD, requestId: "sec_1", action: "decline" },
    });
  });

  it("passes a value on as it was typed, whatever it looks like", () => {
    const json = '{"type":"service_account","private_key":"x"}';
    expect(
      planSecretAnswer(answer({ API_KEY: json }), [asked(["API_KEY"])]),
    ).toMatchObject({
      input: { values: { API_KEY: json } },
    });
  });

  it("is refused for a request that is not pending, without the value in the refusal", () => {
    const sent = answer({ API_KEY: VALUE });
    expect(planSecretAnswer(sent, [])).toEqual({ refuse: "not_found" });
    expect(planSecretAnswer(sent, [], () => true)).toEqual({
      refuse: "already_answered",
    });
    expect(
      planSecretAnswer({ ...sent, turnItemId: "item_9" }, [asked(["API_KEY"])]),
    ).toEqual({
      refuse: "not_found",
    });
    // Another plugin's request is not answered with secrets.
    expect(
      planSecretAnswer(sent, [
        { ...asked(["API_KEY"]), plugin: "approvals", kind: "approval" },
      ]),
    ).toEqual({ refuse: "not_found" });
  });

  it("passes on a refusal's sentence only when it repeats nothing that was typed", () => {
    const call = {
      op: "secrets.answer",
      input: { values: { API_KEY: VALUE } },
    };
    expect(safeSentence("Could not write /work/.env on sandbox.", call)).toBe(
      "Could not write /work/.env on sandbox.",
    );
    expect(safeSentence(`Unexpected value ${VALUE}`, call)).toBeUndefined();
    expect(safeSentence("", call)).toBeUndefined();
  });
});
