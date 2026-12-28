import type { Implementation } from "@get-bb/plugin";
import type { AccountPool } from "./contract.js";
import type { AccountPoolConfigController } from "./contracts.js";
import type { PoolOperations } from "./operations.js";
import type { ClaudeOAuthLogin } from "./oauth-login.js";
import type { CodexDeviceLogin } from "./codex-device-login.js";

export function createRpcHandlers(
  operations: PoolOperations,
  login: ClaudeOAuthLogin,
  codexLogin: CodexDeviceLogin,
  config: AccountPoolConfigController,
): Implementation<typeof AccountPool> {
  return {
    addAccount: (input) => operations.add(input),
    listAccounts: () => operations.list(),
    removeAccount: async ({ id }) => ({
      removed: await operations.remove(id),
    }),
    enableAccount: async ({ id }) => ({
      account: await operations.enable(id),
    }),
    disableAccount: async ({ id }) => ({
      account: await operations.disable(id),
    }),
    setPriority: async ({ accountId, priority }) => ({
      account: await operations.setPriority(accountId, priority),
    }),
    renameAccount: async ({ accountId, name }) => ({
      account: await operations.rename(accountId, name),
    }),
    refreshUsage: async ({ accountId }) => ({
      account: await operations.refreshUsage(accountId),
    }),
    reorderAccounts: async ({ provider, accountIds }) => {
      await operations.reorder(provider, accountIds);
      return null;
    },
    setRouting: async ({ provider, enabled }) => {
      await operations.setRouting(provider, enabled);
      return { provider, enabled };
    },
    config: () => config.get(),
    setConfig: (input) => config.set(input),
    startLogin: (target) => login.start(target),
    completeLogin: (input) => login.complete(input),
    startCodexLogin: (target) => codexLogin.start(target),
    pollCodexLogin: (input) => codexLogin.poll(input),
    cancelCodexLogin: (input) => ({
      cancelled: codexLogin.cancel(input),
    }),
    status: () => operations.status(),
    routedThreads: () => operations.routedThreadsWithoutLocalLogin(),
    rotateToken: ({ machine }) => operations.rotateToken(machine),
    setBypass: ({ threadId, bypassed }) =>
      operations.setBypass(threadId, bypassed),
  };
}
