import { type BbPluginApi } from "@get-bb/plugin-sdk";
import { accountPlan, type AccountSummary } from "./contracts.js";
import type { AccountPoolHub } from "./hub.js";
import type { ClaudeOAuthLogin } from "./oauth-login.js";
import type { CodexDeviceLogin } from "./codex-device-login.js";
import {
  usageSourceRpcContract,
  usageListMethod,
  usageFetchMethod,
  usageSignInRpcContract,
  usageSignInStartMethod,
  usageSignInFinishMethod,
  type UsageResource,
  type UsageSignInFinish,
  type UsageSignInStart,
} from "./usage-contract.js";

export function usageWindowLabel(
  minutes: number | null,
  fallback: string,
): string {
  if (minutes === 300) return "Five-hour limit";
  if (minutes === 1_440) return "Daily limit";
  if (minutes === 10_080) return "Weekly limit";
  if (minutes === null) return fallback;
  return minutes % 1_440 === 0
    ? `${minutes / 1_440} day limit`
    : `${minutes / 60} hour limit`;
}

function accountKey(account: AccountSummary): string | null {
  return account.provider === "codex"
    ? account.codexAccountId
      ? `openai:chatgpt:${account.codexAccountId}`
      : null
    : account.accountUuid
      ? `anthropic:account:${account.accountUuid}`
      : null;
}

async function subscriptionAccounts(
  hub: AccountPoolHub,
): Promise<AccountSummary[]> {
  const { accounts } = await hub.status();
  return accounts.filter((account) => account.kind === "oauth");
}

export function registerUsageSource(
  bb: BbPluginApi,
  hub: AccountPoolHub,
  now: () => number = () => Date.now(),
) {
  bb.rpc.register(
    usageSourceRpcContract,
    {
      async [usageListMethod]() {
        const accounts = await subscriptionAccounts(hub);
        return {
          label: "Account Pooler",
          resources: accounts.map((account) => ({
            id: account.id,
            accountKey: accountKey(account),
            providerId: account.provider === "claude" ? "claude-code" : "codex",
            label:
              account.email ??
              (account.provider === "claude" ? "Claude Code" : "Codex"),
            scope: { kind: "shared" as const },
          })),
        };
      },
      async [usageFetchMethod]({ resourceId, refresh }) {
        if (
          !(await subscriptionAccounts(hub)).some(
            (account) => account.id === resourceId,
          )
        )
          throw new Error("Usage resource no longer exists.");
        await hub.refreshUsage(resourceId, refresh);
        const accounts = (await subscriptionAccounts(hub)).filter(
          (account) => account.id === resourceId,
        );
        if (accounts.length === 0)
          throw new Error("Usage resource no longer exists.");
        const resources: UsageResource[] = accounts.map((account) => {
          const windows: Extract<
            UsageResource["usage"],
            { status: "ok" }
          >["windows"] = [];
          const add = (
            id: string,
            label: string,
            utilization: number | null,
            reset: number | null,
            model: string | null,
          ) => {
            if (utilization === null) return;
            windows.push({
              kind:
                label === "Five-hour limit"
                  ? "five-hour"
                  : label === "Daily limit"
                    ? "daily"
                    : label.startsWith("Weekly")
                      ? "weekly"
                      : "custom",
              id,
              label,
              usedPercent: Math.round(utilization * 100),
              resetsAt: reset === null ? null : new Date(reset).toISOString(),
              model,
              cost: null,
            });
          };
          for (const window of account.limitWindows) {
            add(
              window.slot,
              usageWindowLabel(window.windowMinutes, window.slot),
              window.utilization,
              window.resetAt,
              null,
            );
          }
          for (const [family, window] of Object.entries(account.familyWeekly)) {
            if (window !== null)
              add(
                `weekly:${family}`,
                `Weekly · ${family}`,
                window.utilization,
                window.resetAt,
                family,
              );
          }
          const plan = accountPlan(account);
          const accountFields = {
            plan: plan ? { id: plan.id, multiplier: null } : null,
            accountEmail: account.email,
            planLabel: plan?.label ?? null,
          };
          if (account.error !== null)
            return {
              id: account.id,
              accountKey: accountKey(account),
              providerId:
                account.provider === "claude" ? "claude-code" : "codex",
              label: account.label,
              scope: { kind: "shared" },
              observedAt: account.observedAt,
              usage: { status: "expired", ...accountFields },
            };
          const currentTime = now();
          const hasCurrentWindow =
            account.limitWindows.some(
              (window) =>
                window.utilization !== null &&
                (window.resetAt === null || window.resetAt > currentTime),
            ) ||
            Object.values(account.familyWeekly).some(
              (window) =>
                window !== null &&
                window.utilization !== null &&
                (window.resetAt === null || window.resetAt > currentTime),
            );
          const checkFailure = hub.usageCheckFailure(account.id);
          const surfaceCheckFailure =
            refresh || account.observedAt === null || !hasCurrentWindow;
          const error =
            (surfaceCheckFailure
              ? checkFailure === "rate-limited"
                ? `${account.provider === "claude" ? "Anthropic" : "OpenAI"} is rate-limiting usage checks for this account.`
                : checkFailure === "failed"
                  ? "Couldn’t check usage for this account."
                  : null
              : null) ??
            (account.observedAt === null
              ? "Usage has not been observed for this account."
              : null);
          return {
            id: account.id,
            accountKey: accountKey(account),
            providerId: account.provider === "claude" ? "claude-code" : "codex",
            label: account.label,
            scope: { kind: "shared" },
            observedAt: account.observedAt,
            usage:
              error === null
                ? { status: "ok", ...accountFields, windows }
                : { status: "error", ...accountFields, message: error },
          };
        });
        const resource = resources[0]!;
        return {
          accountKey: resource.accountKey,
          observedAt: resource.observedAt,
          usage: resource.usage,
        };
      },
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "Usage windows for Account Pooler's signed-in subscription accounts, independent of routing settings and host-local credentials. API-key accounts have no usage windows and are not listed.",
    },
  );
}

export function registerUsageSignIn(
  bb: BbPluginApi,
  hub: AccountPoolHub,
  login: Pick<ClaudeOAuthLogin, "start" | "complete">,
  codexLogin: Pick<CodexDeviceLogin, "start" | "poll">,
) {
  const sessions = new Map<
    string,
    { provider: "claude" | "codex"; accountId: string }
  >();
  const completed = async (
    sessionId: string,
    accountId: string,
  ): Promise<UsageSignInFinish> => {
    sessions.delete(sessionId);
    await hub.refreshUsage(accountId, true).catch(() => undefined);
    return { status: "complete" };
  };
  bb.rpc.register(
    usageSignInRpcContract,
    {
      async [usageSignInStartMethod]({
        resourceId,
      }): Promise<UsageSignInStart> {
        const account = (await subscriptionAccounts(hub)).find(
          (candidate) => candidate.id === resourceId,
        );
        if (account === undefined)
          throw new Error("Usage resource no longer exists.");
        const target = { kind: "relogin" as const, accountId: account.id };
        if (account.provider === "claude") {
          const started = await login.start(target);
          sessions.set(started.sessionId, {
            provider: "claude",
            accountId: account.id,
          });
          return {
            kind: "code",
            sessionId: started.sessionId,
            url: started.authorizeUrl,
          };
        }
        const started = await codexLogin.start(target);
        sessions.set(started.sessionId, {
          provider: "codex",
          accountId: account.id,
        });
        return {
          kind: "device",
          sessionId: started.sessionId,
          url: started.verificationUri,
          userCode: started.userCode,
          intervalMs: started.intervalMs,
        };
      },
      async [usageSignInFinishMethod]({
        sessionId,
        code,
      }): Promise<UsageSignInFinish> {
        const session = sessions.get(sessionId);
        if (session === undefined)
          return {
            status: "error",
            message: "This sign-in expired. Start again.",
          };
        if (session.provider === "claude") {
          if (code === null) return { status: "pending" };
          try {
            await login.complete({ sessionId, pasted: code });
          } catch (error) {
            return {
              status: "error",
              message: error instanceof Error ? error.message : String(error),
            };
          }
          return completed(sessionId, session.accountId);
        }
        const polled = await codexLogin.poll({ sessionId });
        if (polled.status === "pending") return { status: "pending" };
        if (polled.status === "error") {
          sessions.delete(sessionId);
          return { status: "error", message: polled.message };
        }
        return completed(sessionId, session.accountId);
      },
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "Signs an Account Pooler subscription account in again from its usage card.",
    },
  );
}
