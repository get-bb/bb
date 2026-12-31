import { UsageSources } from "bb-plugin-bb--provider-usage/contract";
import { describe, expect, it } from "vitest";
import {
  createGoogleUsage,
  GOOGLE_AI_ULTRA,
  GOOGLE_QUOTA_URL,
} from "./google-usage.js";
import type { AccountRecord } from "./sign-ins/store.js";

const { list, read } = UsageSources.members;

function account(id: string, more: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id,
    provider: GOOGLE_AI_ULTRA,
    type: "oauth",
    at: 1,
    label: undefined,
    ...more,
  };
}

function world(accounts: AccountRecord[], answer: () => Response) {
  const sent: { url: string; authorization: string | null }[] = [];
  const usage = createGoogleUsage({
    store: { accounts: () => accounts },
    credentialOfAccount: async (id) => ({
      type: "oauth",
      access: `token of ${id}`,
      refresh: "",
      expires: 0,
    }),
    fetch: async (url, init) => {
      sent.push({
        url,
        authorization: new Headers(init.headers).get("authorization"),
      });
      return answer();
    },
    now: () => 5_000,
  });
  return { usage, sent };
}

describe("usage of the Google AI Ultra plan", () => {
  it("reports what is used of the month for the account asked about", async () => {
    const { usage, sent } = world(
      [account("google-ai-ultra", { label: "Work" }), account("second")],
      () =>
        Response.json({
          remainingPercentage: 25.5,
          resetTime: "2027-01-01T08:00:00Z",
          modelUsages: [{ modelId: "gemini-4-neon", usedPercentage: 100 }],
        }),
    );
    expect(list.output.parse(usage.list())).toMatchObject({
      label: "bb harness",
      resources: [
        {
          id: "google-ai-ultra",
          providerId: "bb-harness",
          label: "Google AI Ultra: Work",
        },
        { id: "second", label: "Google AI Ultra: Account 2" },
      ],
    });
    const measured = read.output.parse(
      await usage.read({ resourceId: "second" }),
    );
    expect(sent).toEqual([
      { url: GOOGLE_QUOTA_URL, authorization: "Bearer token of second" },
    ]);
    expect(measured).toMatchObject({
      observedAt: 5_000,
      usage: {
        status: "ok",
        plan: { id: "ultra" },
        windows: [
          {
            label: "Monthly limit",
            usedPercent: 74.5,
            resetsAt: "2027-01-01T08:00:00.000Z",
          },
        ],
      },
    });
  });

  it("shows no group without an account, and refuses one that is gone", async () => {
    const { usage, sent } = world([], () => Response.json({}));
    expect(usage.list()).toEqual({ resources: [] });
    await expect(usage.read({ resourceId: "second" })).rejects.toThrow(
      "no longer signed in",
    );
    expect(sent).toEqual([]);
  });

  it("never shows a failed check as unused quota", async () => {
    const one = [account("one")];
    const statusOf = async (
      accounts: AccountRecord[],
      answer: () => Response,
    ) =>
      read.output.parse(
        await world(accounts, answer).usage.read({ resourceId: "one" }),
      );
    expect(await statusOf(one, () => Response.json({}))).toMatchObject({
      observedAt: null,
      usage: { status: "error" },
    });
    expect(
      await statusOf(one, () => new Response("no", { status: 403 })),
    ).toMatchObject({
      usage: { status: "error", message: expect.stringContaining("403") },
    });
    expect(
      await statusOf(one, () => new Response("no", { status: 401 })),
    ).toMatchObject({ usage: { status: "expired" } });
    expect(
      await statusOf([account("one", { ranOut: true })], () => {
        throw new Error("asked with a sign-in that ran out");
      }),
    ).toMatchObject({ usage: { status: "expired" } });
  });
});
