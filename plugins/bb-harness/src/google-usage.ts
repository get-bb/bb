import type {
  UsageMeasurement,
  UsageResourceList,
} from "bb-plugin-bb--provider-usage/contract";
import type { Credential } from "@earendil-works/pi-ai";
import { z } from "zod";
import { PROVIDER_ID } from "./declaration.js";
import { accountLabel } from "./sign-ins/accounts.js";
import type { SignInStore } from "./sign-ins/store.js";

export const GOOGLE_AI_ULTRA = "google-ai-ultra";
export const GOOGLE_QUOTA_URL =
  "https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota";
const QUOTA_TIMEOUT_MS = 20_000;
const PLAN_NAME = "Google AI Ultra";

const quotaSchema = z.object({
  remainingPercentage: z.number(),
  resetTime: z.string().optional(),
});

const ACCOUNT = {
  plan: { id: "ultra", multiplier: null },
  accountEmail: null,
  planLabel: PLAN_NAME,
};

export interface GoogleUsageArgs {
  store: Pick<SignInStore, "accounts">;
  credentialOfAccount(
    accountId: string,
    signal?: AbortSignal,
  ): Promise<Credential | undefined>;
  fetch(url: string, init: RequestInit): Promise<Response>;
  now?(): number;
}

export interface GoogleUsage {
  list(): UsageResourceList;
  read(request: { resourceId: string }): Promise<UsageMeasurement>;
}

export function createGoogleUsage(args: GoogleUsageArgs): GoogleUsage {
  const now = args.now ?? (() => Date.now());

  async function usageOf(
    accountId: string,
  ): Promise<UsageMeasurement["usage"]> {
    const failed = (message: string): UsageMeasurement["usage"] => ({
      status: "error",
      ...ACCOUNT,
      message,
    });
    const signal = AbortSignal.timeout(QUOTA_TIMEOUT_MS);
    let credential: Credential | undefined;
    try {
      credential = await args.credentialOfAccount(accountId, signal);
    } catch {
      return failed("The Google sign-in could not be renewed.");
    }
    if (credential?.type !== "oauth") {
      return { status: "unauthenticated", ...ACCOUNT };
    }
    let response: Response;
    try {
      response = await args.fetch(GOOGLE_QUOTA_URL, {
        headers: { authorization: `Bearer ${credential.access}` },
        signal,
      });
    } catch {
      return failed("Google could not be reached to check usage.");
    }
    if (response.status === 401) {
      return { status: "expired", ...ACCOUNT };
    }
    if (!response.ok) {
      return failed(
        `Google refused the usage check (HTTP ${response.status}).`,
      );
    }
    const quota = quotaSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!quota.success) {
      return failed("Google did not say how much of the plan is left.");
    }
    const reset = Date.parse(quota.data.resetTime ?? "");
    return {
      status: "ok",
      ...ACCOUNT,
      windows: [
        {
          kind: "custom",
          id: "monthly",
          label: "Monthly limit",
          usedPercent: Math.max(0, 100 - quota.data.remainingPercentage),
          resetsAt: Number.isNaN(reset) ? null : new Date(reset).toISOString(),
          model: null,
          cost: null,
        },
      ],
    };
  }

  return {
    list() {
      const accounts = args.store.accounts(GOOGLE_AI_ULTRA);
      return accounts.length === 0
        ? { resources: [] }
        : {
            label: "bb harness",
            resources: accounts.map((account, index) => ({
              id: account.id,
              accountKey: null,
              providerId: PROVIDER_ID,
              label:
                account.label === undefined && accounts.length === 1
                  ? PLAN_NAME
                  : `${PLAN_NAME}: ${accountLabel(account.label, index)}`,
              scope: { kind: "shared" as const },
            })),
          };
    },

    async read({ resourceId }) {
      const account = args.store
        .accounts(GOOGLE_AI_ULTRA)
        .find((kept) => kept.id === resourceId);
      if (account === undefined) {
        throw new Error("This Google AI Ultra account is no longer signed in.");
      }
      const usage =
        account.ranOut === true
          ? { status: "expired" as const, ...ACCOUNT }
          : await usageOf(account.id);
      return {
        accountKey: null,
        observedAt: usage.status === "ok" ? now() : null,
        usage,
      };
    },
  };
}
