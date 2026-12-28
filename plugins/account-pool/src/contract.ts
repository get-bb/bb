import { defineService, event, method } from "@get-bb/plugin";
import { z } from "zod";
import {
  accountAddInputSchema,
  accountPoolConfigSchema,
  accountPoolConfigSetInputSchema,
  accountIdInputSchema,
  accountPriorityInputSchema,
  accountRenameInputSchema,
  accountReorderInputSchema,
  accountSchema,
  accountSummarySchema,
  bypassInputSchema,
  codexLoginCancelSchema,
  codexLoginPollInputSchema,
  codexLoginPollSchema,
  codexLoginStartSchema,
  hubTokenSummarySchema,
  loginCompleteInputSchema,
  loginStartSchema,
  loginTargetSchema,
  routedThreadStatusListSchema,
  statusSchema,
  tokenRotateInputSchema,
  routingSetInputSchema,
} from "./contracts.js";
import {
  ACCOUNT_POOL_ACCOUNTS_CHANGED,
  ACCOUNT_POOL_CONFIG_CHANGED,
} from "./realtime.js";

export const AccountPool = defineService(
  "account-pool",
  {
    addAccount: method({
      input: accountAddInputSchema,
      output: accountSchema,
      alias: "account.add",
    }),
    listAccounts: method({
      output: z.array(accountSummarySchema),
      alias: "account.list",
    }),
    removeAccount: method({
      input: accountIdInputSchema,
      output: z.object({ removed: z.boolean() }).strict(),
      alias: "account.remove",
    }),
    enableAccount: method({
      input: accountIdInputSchema,
      output: z.object({ account: accountSchema.nullable() }).strict(),
      alias: "account.enable",
    }),
    disableAccount: method({
      input: accountIdInputSchema,
      output: z.object({ account: accountSchema.nullable() }).strict(),
      alias: "account.disable",
    }),
    setPriority: method({
      input: accountPriorityInputSchema,
      output: z.object({ account: accountSchema.nullable() }).strict(),
      alias: "account.setPriority",
    }),
    renameAccount: method({
      input: accountRenameInputSchema,
      output: z.object({ account: accountSchema.nullable() }).strict(),
      alias: "account.rename",
    }),
    reorderAccounts: method({
      input: accountReorderInputSchema,
      output: z.null(),
      alias: "account.reorder",
    }),
    refreshUsage: method({
      input: z.object({ accountId: z.string().uuid() }).strict(),
      output: z.object({ account: accountSummarySchema.nullable() }).strict(),
      alias: "account.refreshUsage",
    }),
    setRouting: method({
      input: routingSetInputSchema,
      output: z
        .object({ provider: z.enum(["claude", "codex"]), enabled: z.boolean() })
        .strict(),
      alias: "routing.set",
    }),
    config: method({
      output: accountPoolConfigSchema,
      alias: "config.get",
    }),
    setConfig: method({
      input: accountPoolConfigSetInputSchema,
      output: accountPoolConfigSchema,
      alias: "config.set",
    }),
    startLogin: method({
      input: loginTargetSchema,
      output: loginStartSchema,
      alias: "login.start",
    }),
    completeLogin: method({
      input: loginCompleteInputSchema,
      output: accountSchema,
      alias: "login.complete",
    }),
    startCodexLogin: method({
      input: loginTargetSchema,
      output: codexLoginStartSchema,
      alias: "codexLogin.start",
    }),
    pollCodexLogin: method({
      input: codexLoginPollInputSchema,
      output: codexLoginPollSchema,
      alias: "codexLogin.poll",
    }),
    cancelCodexLogin: method({
      input: codexLoginPollInputSchema,
      output: codexLoginCancelSchema,
      alias: "codexLogin.cancel",
    }),
    status: method({
      output: statusSchema,
      alias: "status.get",
    }),
    routedThreads: method({
      output: routedThreadStatusListSchema,
      alias: "status.routedThreads",
    }),
    rotateToken: method({
      input: tokenRotateInputSchema,
      output: hubTokenSummarySchema,
      alias: "token.rotate",
    }),
    setBypass: method({
      input: bypassInputSchema,
      output: bypassInputSchema,
      alias: "bypass.set",
    }),
    accountsChanged: event(z.object({}), {
      alias: ACCOUNT_POOL_ACCOUNTS_CHANGED,
    }),
    configChanged: event(z.object({}), { alias: ACCOUNT_POOL_CONFIG_CHANGED }),
  },
  { version: "1.1" },
);
