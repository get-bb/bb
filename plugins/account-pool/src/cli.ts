import {
  CliError,
  cliCommand,
  defineCli,
  type CliResult,
} from "@get-bb/plugin/server";
import type { Cli, Client } from "@get-bb/plugin";
import { setTimeout as wait } from "node:timers/promises";
import {
  accountAddInputSchema,
  accountIdInputSchema,
  accountPriorityInputSchema,
  accountRenameInputSchema,
  accountReorderInputSchema,
  accountPoolConfigSetInputSchema,
  bypassInputSchema,
  codexLoginPollInputSchema,
  loginCompleteInputSchema,
  modelFamilySchema,
  parentModeSchema,
  tokenRotateInputSchema,
  routingSetInputSchema,
  accountPlan,
  type AccountPoolConfig,
  type AccountPoolConfigController,
  type AccountPoolConfigSetInput,
  type AccountSummary,
  type FamilyQuota,
  type LimitWindow,
  type LoginTarget,
  type ModelFamily,
  type PoolProvider,
  type PoolStatus,
  type PoolStatusReport,
} from "./contracts.js";
import type { PoolOperations } from "./operations.js";
import type { ClaudeOAuthLogin } from "./oauth-login.js";
import type { CodexDeviceLogin } from "./codex-device-login.js";
import {
  startAccountThreadSchema,
  switchThreadAccountSchema,
} from "./thread-contract.js";
import type { ThreadAccountRouting } from "./thread-routing.js";

const DESCRIPTION = [
  "accountSelection decides where new conversations and failovers go. stay (the default) keeps the current account until it nears the switch threshold or fails, then moves down the list in priority order and does not go back when earlier accounts recover. first always starts on the first eligible account in priority order. spread starts on the eligible account with the fewest conversations from the last hour, then the most weekly quota left relative to the time until it resets. expiring-first starts on the eligible account whose longest limit window resets soonest; unknown resets sort last. Ties keep the list order. Except with stay, an account that just failed with a server error or connection failure goes last for one minute. Active marks the account new conversations start on; with spread, every account they are spread across.",
  "switchThreshold is a preference, not a cutoff: new conversations go to accounts below it first, existing conversations keep their account past it, and accounts at or above it keep serving until the provider refuses them. Status shows exhausted only for an account the provider refused.",
  "When this bb server runs inside another bb server's thread, parent proxy routes its pooled traffic through that parent; isolate neutralises the inherited routing.",
  "Reorder includes every account for the provider and changes the next failover sequence; existing conversations stay pinned.",
].join("\n");

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const PROVIDER_OPTION = {
  type: "enum",
  values: ["claude", "codex"],
  required: true,
  aliases: ["vendor"],
  description: "Provider this account belongs to",
} as const;

const SESSION_OPTION = {
  type: "string",
  required: true,
  placeholder: "id",
  aliases: ["session-id", "sessionId"],
  description:
    "Session ID printed by `bb pool account add --login` or `bb pool account login`",
} as const;

const ACCOUNT_ID_POSITIONAL = {
  name: "id",
  description: "Account UUID from `bb pool account list`",
  required: true,
} as const;

function formatReset(value: number | null): string {
  return value === null ? "-" : new Date(value).toISOString();
}

function formatUtilization(value: number | null): string {
  return value === null ? "-" : `${Math.round(value * 100)}%`;
}

function familyLabel(family: ModelFamily): string {
  return family[0]?.toUpperCase() + family.slice(1);
}

function formatWindowLabel(window: LimitWindow): string {
  if (window.windowMinutes === null) return window.slot;
  if (window.windowMinutes % 1_440 === 0)
    return `${window.windowMinutes / 1_440}d`;
  if (window.windowMinutes % 60 === 0) return `${window.windowMinutes / 60}h`;
  return `${window.windowMinutes}m`;
}

function formatLimitWindows(windows: readonly LimitWindow[]): string {
  if (windows.length === 0) return "-";
  return windows
    .map(
      (window) =>
        `${formatWindowLabel(window)}=${formatUtilization(window.utilization)} ${formatReset(window.resetAt)}`,
    )
    .join("; ");
}

function formatFamilyQuota(quota: FamilyQuota | null): string {
  if (quota === null) return "-";
  return [
    formatUtilization(quota.utilization),
    quota.status ?? "-",
    formatReset(quota.resetAt),
    quota.source,
  ].join(" ");
}

function formatAccounts(accounts: readonly AccountSummary[]): string {
  if (accounts.length === 0) return "No accounts configured.";
  const families = modelFamilySchema.options.filter((family) =>
    accounts.some((account) => account.familyWeekly[family] !== null),
  );
  return [
    [
      "ID",
      "Label",
      "Email",
      "Provider",
      "Kind",
      "Plan",
      "Active",
      "Enabled",
      "Priority",
      "Windows",
      "Extra usage",
      ...families.map(familyLabel),
      "Status",
    ].join("\t"),
    ...accounts.map((account) =>
      [
        account.id,
        account.label,
        account.email ?? "-",
        account.provider,
        account.kind,
        accountPlan(account)?.label ?? "-",
        account.active ? "yes" : "-",
        String(account.enabled),
        String(account.priority),
        formatLimitWindows(account.limitWindows),
        account.extraUsage?.status ?? "-",
        ...families.map((family) =>
          formatFamilyQuota(account.familyWeekly[family]),
        ),
        account.status,
      ].join("\t"),
    ),
  ].join("\n");
}

function formatStatus(status: PoolStatusReport): string {
  return [
    `Route: ${status.route}`,
    `Accepting: ${status.accepting}`,
    `Enabled accounts: ${status.enabledAccountCount}`,
    `In flight: ${status.inFlight}`,
    "",
    "Machine tokens:",
    ...(status.hosts.length === 0
      ? ["None minted."]
      : status.hosts.map(
          (host) =>
            `${host.hostName ?? host.hostId}\t${new Date(host.mintedAt).toISOString()}\t${host.lastUsedAt === null ? "never" : new Date(host.lastUsedAt).toISOString()}`,
        )),
    "",
    "Recently routed threads without a local Claude login:",
    ...(status.routedThreadsWithoutLocalLogin.length === 0
      ? ["None."]
      : status.routedThreadsWithoutLocalLogin.map(
          (thread) =>
            `${thread.threadId}\t${thread.hostName ?? thread.hostId}\t${thread.localClaudeStatus}`,
        )),
    "",
    formatAccounts(status.accounts),
  ].join("\n");
}

function formatConfig(config: AccountPoolConfig): string {
  return [
    `anthropicUpstreamBaseUrl: ${config.anthropicUpstreamBaseUrl}`,
    `codexUpstreamBaseUrl: ${config.codexUpstreamBaseUrl}`,
    `switchThreshold: ${config.switchThreshold}`,
    `accountSelection: ${config.accountSelection}`,
    `parentMode: ${config.parentMode}`,
  ].join("\n");
}

function formatParent(parent: PoolStatus["parent"]): string {
  if (parent === null) {
    return "No parent bb server Account Pooler was detected for this instance.";
  }
  return [
    `parent: ${parent.baseUrl}`,
    `mode: ${parent.mode}`,
    `parentServes.claude: ${parent.availability.claude}`,
    `parentServes.codex: ${parent.availability.codex}`,
  ].join("\n");
}

function parseConfigUpdate(
  key: string,
  value: string,
): AccountPoolConfigSetInput {
  if (key === "anthropicUpstreamBaseUrl") {
    return accountPoolConfigSetInputSchema.parse({
      anthropicUpstreamBaseUrl: value,
    });
  }
  if (key === "codexUpstreamBaseUrl") {
    return accountPoolConfigSetInputSchema.parse({
      codexUpstreamBaseUrl: value,
    });
  }
  if (key === "switchThreshold") {
    return accountPoolConfigSetInputSchema.parse({
      switchThreshold: Number(value),
    });
  }
  if (key === "accountSelection") {
    return accountPoolConfigSetInputSchema.parse({ accountSelection: value });
  }
  if (key === "parentMode") {
    return accountPoolConfigSetInputSchema.parse({ parentMode: value });
  }
  throw new CliError(
    "Config key must be anthropicUpstreamBaseUrl, codexUpstreamBaseUrl, switchThreshold, accountSelection, or parentMode.",
    { code: "invalid_value" },
  );
}

function json(value: object): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function registerPoolCli(
  cli: Client<typeof Cli>,
  operations: PoolOperations,
  login: ClaudeOAuthLogin,
  codexLogin: CodexDeviceLogin,
  config: AccountPoolConfigController,
  threadRouting: ThreadAccountRouting,
): void {
  async function startLogin(
    provider: PoolProvider,
    target: LoginTarget,
    asJson: boolean,
  ): Promise<CliResult> {
    if (provider === "codex") {
      const started = await codexLogin.start(target);
      return {
        exitCode: 0,
        stdout: asJson
          ? json({ ok: true, login: started })
          : `${[
              "Open this URL to sign in to Codex:",
              started.verificationUri,
              "",
              `Enter this code: ${started.userCode}`,
              `Session ID: ${started.sessionId}`,
              "",
              "After authorizing, wait for the login to be saved with:",
              `bb pool account login-poll --session ${started.sessionId}`,
            ].join("\n")}\n`,
      };
    }
    const started = await login.start(target);
    return {
      exitCode: 0,
      stdout: asJson
        ? json({ ok: true, login: started })
        : `${[
            "Open this URL to sign in to Claude:",
            started.authorizeUrl,
            "",
            `Session ID: ${started.sessionId}`,
            "",
            "After signing in, pipe the code shown on the final page into:",
            `printf '%s\\n' \"$CLAUDE_AUTH_CODE\" | bb pool account login-complete --session ${started.sessionId} --code-stdin`,
          ].join("\n")}\n`,
    };
  }
  cli.register(
    defineCli({
      name: "pool",
      summary:
        "Manage Claude and Codex accounts and inspect the Account Pooler hub",
      description: DESCRIPTION,
      commands: {
        "thread start": cliCommand({
          summary: "Start a thread that requires one pool account",
          description:
            "The selected account is saved before the first message. If it is unavailable, the thread fails instead of silently using another account.",
          options: {
            account: {
              type: "string",
              required: true,
              description: "Account UUID from `bb pool account list`",
            },
            project: {
              type: "string",
              required: true,
              description: "Project ID",
            },
            prompt: {
              type: "string",
              required: true,
              stdin: true,
              description: "First message",
            },
            model: {
              type: "string",
              description: "Provider model; defaults to the project's choice",
            },
            environment: {
              type: "string",
              description: "Existing environment ID to reuse",
            },
            json: JSON_OPTION,
          },
          run: async (input) => {
            const result = await threadRouting.start(
              startAccountThreadSchema.parse({
                accountId: input.options.account,
                projectId: input.options.project,
                prompt: input.options.prompt,
                model: input.options.model,
                environmentId: input.options.environment,
              }),
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json(result)
                : `Started ${result.threadId}.\n`,
            };
          },
        }),
        "thread switch": cliCommand({
          summary: "Move an idle thread to another account of its provider",
          description:
            "Keeps the conversation. The next message uses the new account, and the thread fails instead of silently using another one.",
          positionals: [
            { name: "thread-id", required: true, description: "Thread ID" },
          ],
          options: {
            account: {
              type: "string",
              required: true,
              description: "Account UUID from `bb pool account list`",
            },
            json: JSON_OPTION,
          },
          run: async (input) => {
            const route = await threadRouting.switchAccount(
              switchThreadAccountSchema.parse({
                threadId: input.positionals["thread-id"],
                accountId: input.options.account,
              }),
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json(route)
                : `Switched ${route.threadId} to ${route.binding?.accountId}.\n`,
            };
          },
        }),
        "thread route": cliCommand({
          summary: "Show a thread's required and last confirmed pool account",
          positionals: [
            { name: "thread-id", required: true, description: "Thread ID" },
          ],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const route = await threadRouting.get(
              input.positionals["thread-id"],
            );
            const confirmed =
              route.binding !== null
                ? route.lastServed?.requestedAccountId ===
                    route.binding.accountId &&
                  route.lastServed.accountId === route.binding.accountId
                  ? route.lastServed.accountId
                  : "unconfirmed"
                : (route.lastServed?.accountId ?? "unavailable");
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json(route)
                : [
                    `Thread: ${route.threadId}`,
                    `Provider: ${route.providerId}`,
                    `Route: ${route.route}`,
                    `Required account: ${route.binding?.accountId ?? "automatic"}`,
                    `Last confirmed account: ${confirmed}`,
                    `Observed at: ${route.lastServed === null ? "unavailable" : new Date(route.lastServed.observedAt).toISOString()}`,
                    "",
                  ].join("\n"),
            };
          },
        }),
        "account add": cliCommand({
          summary:
            "Sign in to a Claude or Codex account, or add an Anthropic API key",
          description:
            "--login prints the browser or device step and exits; finish it with `bb pool account login-complete` (Claude) or `bb pool account login-poll` (Codex).\nThe pool keeps its own login, separate from this machine's Claude Code or Codex login, so neither signs the other out.",
          unexpectedPositionalHint:
            "the provider belongs in --provider <claude|codex>, not a bare argument",
          options: {
            provider: PROVIDER_OPTION,
            login: {
              type: "boolean",
              aliases: ["signin", "sign-in"],
              description:
                "Start a browser (Claude) or device-code (Codex) login and print the next command",
            },
            "api-key": {
              type: "string",
              placeholder: "key",
              stdin: true,
              aliases: ["apikey", "key"],
              description:
                "Anthropic API key, --provider claude only. Unsafe: exposes the key in process arguments, shell history, and agent transcripts",
            },
            label: {
              type: "string",
              placeholder: "text",
              aliases: ["name"],
              description:
                "Label shown in listings; defaults to a provider-derived label",
            },
            priority: {
              type: "integer",
              min: -1_000_000,
              max: 1_000_000,
              default: 100,
              placeholder: "n",
              aliases: ["order"],
              description:
                "Failover position; lower numbers run first, ties keep the order added",
            },
            json: JSON_OPTION,
          },
          constraints: [{ kind: "exactly-one", options: ["login", "api-key"] }],
          run: async (input) => {
            const provider = input.options.provider;
            if (input.options.login) {
              return startLogin(
                provider,
                {
                  kind: "add",
                  label: input.options.label ?? null,
                  priority: input.options.priority,
                },
                input.options.json === true,
              );
            }
            if (provider !== "claude") {
              throw new CliError(
                "Anthropic API keys require --provider claude.",
                { code: "invalid_value" },
              );
            }
            const parsed = accountAddInputSchema.parse({
              provider,
              apiKey: input.options["api-key"],
              label: input.options.label ?? null,
              priority: input.options.priority,
            });
            const account = await operations.add(parsed);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, account })
                : `Added ${account.label} (${account.id}).\n`,
            };
          },
        }),
        "account login": cliCommand({
          summary:
            "Sign in again to an existing account, keeping its id, priority, enabled state, and pinned conversations",
          description:
            "Use this when a login expired, was revoked, or was shared with another program. Prints the browser or device step and exits; finish it with `bb pool account login-complete` (Claude) or `bb pool account login-poll` (Codex). The new login must belong to the same account.",
          aliases: ["account relogin", "account reauth"],
          positionals: [ACCOUNT_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const { id } = accountIdInputSchema.parse({
              id: input.positionals.id,
            });
            const account = (await operations.list()).find(
              (candidate) => candidate.id === id,
            );
            if (account === undefined) {
              throw new CliError(`Account ${id} does not exist.`, {
                code: "account_not_found",
              });
            }
            return startLogin(
              account.provider,
              { kind: "relogin", accountId: id },
              input.options.json === true,
            );
          },
        }),
        "account login-poll": cliCommand({
          summary: "Wait for a Codex device-code login to complete",
          description:
            "Blocks until the Codex authorization finishes, fails, or the invocation is cancelled.",
          options: { session: SESSION_OPTION, json: JSON_OPTION },
          run: async (input, ctx) => {
            const parsed = codexLoginPollInputSchema.parse({
              sessionId: input.options.session,
            });
            const signal = ctx.signal;
            const cancel = () => codexLogin.cancel(parsed);
            signal?.addEventListener("abort", cancel, { once: true });
            try {
              if (signal?.aborted) {
                cancel();
                throw signal.reason ?? new Error("Codex login was cancelled.");
              }
              while (true) {
                await wait(
                  codexLogin.nextPollDelayMs(parsed.sessionId),
                  undefined,
                  { signal },
                );
                const result = await codexLogin.poll(parsed);
                if (signal?.aborted) {
                  throw (
                    signal.reason ?? new Error("Codex login was cancelled.")
                  );
                }
                if (result.status === "complete") {
                  return {
                    exitCode: 0,
                    stdout: input.options.json
                      ? json({ ok: true, account: result.account })
                      : `Signed in ${result.account.label} (${result.account.id}).\n`,
                  };
                }
                if (result.status === "error") {
                  throw new CliError(result.message, {
                    code: "codex_login_failed",
                  });
                }
              }
            } catch (error) {
              if (signal?.aborted) codexLogin.cancel(parsed);
              throw error;
            } finally {
              signal?.removeEventListener("abort", cancel);
            }
          },
        }),
        "account login-complete": cliCommand({
          summary: "Complete a Claude browser login with its manual code",
          description:
            "Pipe the code the final login page shows:\n  printf '%s\\n' \"$CLAUDE_AUTH_CODE\" | bb pool account login-complete --session <id> --code-stdin",
          options: {
            session: SESSION_OPTION,
            code: {
              type: "string",
              required: true,
              placeholder: "code",
              stdin: true,
              aliases: ["pasted", "auth-code"],
              description:
                "Manual callback code from the final login page. Unsafe: exposes the code in process arguments",
            },
            json: JSON_OPTION,
          },
          run: async (input) => {
            const parsed = loginCompleteInputSchema.parse({
              sessionId: input.options.session,
              pasted: input.options.code,
            });
            const account = await login.complete(parsed);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, account })
                : `Signed in ${account.label} (${account.id}).\n`,
            };
          },
        }),
        "account list": cliCommand({
          summary: "List pool accounts and observed quota",
          aliases: ["account ls"],
          suggestFor: ["accounts", "list", "ls"],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const accounts = await operations.list();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ accounts })
                : `${formatAccounts(accounts)}\n`,
            };
          },
        }),
        "account remove": cliCommand({
          summary: "Remove an account and its secret token file",
          aliases: ["account rm", "account delete"],
          positionals: [ACCOUNT_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const { id } = accountIdInputSchema.parse({
              id: input.positionals.id,
            });
            if (!(await operations.remove(id))) {
              throw new CliError(`Account ${id} does not exist.`, {
                code: "account_not_found",
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, removed: id })
                : `Removed ${id}.\n`,
            };
          },
        }),
        "account enable": cliCommand({
          summary: "Enable an account",
          positionals: [ACCOUNT_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const { id } = accountIdInputSchema.parse({
              id: input.positionals.id,
            });
            const account = await operations.enable(id);
            if (account === null) {
              throw new CliError(`Account ${id} does not exist.`, {
                code: "account_not_found",
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, account })
                : `Enabled ${id}.\n`,
            };
          },
        }),
        "account disable": cliCommand({
          summary: "Disable an account",
          positionals: [ACCOUNT_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const { id } = accountIdInputSchema.parse({
              id: input.positionals.id,
            });
            const account = await operations.disable(id);
            if (account === null) {
              throw new CliError(`Account ${id} does not exist.`, {
                code: "account_not_found",
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, account })
                : `Disabled ${id}.\n`,
            };
          },
        }),
        "account priority": cliCommand({
          summary: "Set an account's position in the failover priority order",
          positionals: [
            ACCOUNT_ID_POSITIONAL,
            {
              name: "priority",
              description: "Whole number; lower numbers run first",
              required: true,
            },
          ],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const raw = input.positionals.priority;
            if (!/^-?\d+$/.test(raw.trim())) {
              throw new CliError(
                `invalid value '${raw}' for <priority>. Expected a whole number`,
                { code: "invalid_value" },
              );
            }
            const parsed = accountPriorityInputSchema.parse({
              accountId: input.positionals.id,
              priority: Number(raw),
            });
            const account = await operations.setPriority(
              parsed.accountId,
              parsed.priority,
            );
            if (account === null) {
              throw new CliError("Account not found.", {
                code: "account_not_found",
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, account })
                : `Set ${account.label} priority to ${account.priority}.\n`,
            };
          },
        }),
        "account rename": cliCommand({
          summary: "Change the name shown for an account",
          description:
            "Changes only the displayed name. The account keeps its id, login, priority, and pinned conversations.",
          positionals: [
            { name: "id", description: "Account id", required: true },
            {
              name: "name",
              description: "New name, up to 80 characters",
              required: true,
            },
          ],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const parsed = accountRenameInputSchema.safeParse({
              accountId: input.positionals.id,
              name: input.positionals.name,
            });
            if (!parsed.success) {
              throw new CliError(
                parsed.error.issues[0]?.message ?? "Invalid account name.",
                { code: "invalid_value" },
              );
            }
            const account = await operations.rename(
              parsed.data.accountId,
              parsed.data.name,
            );
            if (account === null) {
              throw new CliError("Account not found.", {
                code: "account_not_found",
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, account })
                : `Renamed ${account.id} to ${account.label}.\n`,
            };
          },
        }),
        "account reorder": cliCommand({
          summary: "Set the complete failover order for one provider",
          description:
            "List every account for the provider, including disabled ones, in the order they should be tried.",
          positionals: [
            {
              name: "provider",
              description: "claude or codex",
              required: true,
            },
            {
              name: "account-id",
              description: "Every account UUID for that provider, in order",
              required: true,
              variadic: true,
            },
          ],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const parsed = accountReorderInputSchema.parse({
              provider: input.positionals.provider,
              accountIds: input.positionals["account-id"],
            });
            await operations.reorder(parsed.provider, parsed.accountIds);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({
                    ok: true,
                    provider: parsed.provider,
                    accountIds: parsed.accountIds,
                  })
                : `Updated ${parsed.provider} account order.\n`,
            };
          },
        }),
        "account refresh": cliCommand({
          summary:
            "Refresh one account's observed usage; retries an errored OAuth login and clears the error on success",
          positionals: [ACCOUNT_ID_POSITIONAL],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const { id } = accountIdInputSchema.parse({
              id: input.positionals.id,
            });
            const account = await operations.refreshUsage(id);
            if (account === null) {
              throw new CliError("Account not found.", {
                code: "account_not_found",
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, account })
                : account.error === null
                  ? `Refreshed usage for ${id}.\n`
                  : `Account ${id} is still in error: ${account.error}\n`,
            };
          },
        }),
        status: cliCommand({
          summary: "Show hub, machine token, routing, and account status",
          suggestFor: ["info", "hub"],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const [poolStatus, routedThreadsWithoutLocalLogin] =
              await Promise.all([
                operations.status(),
                operations.routedThreadsWithoutLocalLogin(),
              ]);
            const status: PoolStatusReport = {
              ...poolStatus,
              routedThreadsWithoutLocalLogin,
            };
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json(status)
                : `${formatStatus(status)}\n`,
            };
          },
        }),
        routing: cliCommand({
          summary: "Enable or disable pooled routing for one provider",
          positionals: [
            {
              name: "provider",
              description: "claude or codex",
              required: true,
            },
          ],
          options: {
            off: {
              type: "boolean",
              aliases: ["disable"],
              description: "Disable pooled routing instead of enabling it",
            },
            json: JSON_OPTION,
          },
          run: async (input) => {
            const parsed = routingSetInputSchema.parse({
              provider: input.positionals.provider,
              enabled: !input.options.off,
            });
            await operations.setRouting(parsed.provider, parsed.enabled);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({
                    ok: true,
                    provider: parsed.provider,
                    enabled: parsed.enabled,
                  })
                : `${parsed.enabled ? "Enabled" : "Disabled"} ${parsed.provider} Account Pooler routing.\n`,
            };
          },
        }),
        config: cliCommand({
          summary: "Show Account Pooler routing configuration",
          options: { json: JSON_OPTION },
          run: async (input) => {
            const current = config.get();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, config: current })
                : `${formatConfig(current)}\n`,
            };
          },
        }),
        "config set": cliCommand({
          summary: "Update one Account Pooler routing configuration value",
          positionals: [
            {
              name: "key",
              description:
                "anthropicUpstreamBaseUrl, codexUpstreamBaseUrl, switchThreshold, accountSelection, or parentMode",
              required: true,
            },
            {
              name: "value",
              description:
                "HTTP(S) URL for the upstream keys, a number above 0 and at most 1 for switchThreshold (the quota fraction from which other accounts are preferred), stay, first, spread, or expiring-first for accountSelection, proxy or isolate for parentMode",
              required: true,
            },
          ],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const next = await config.set(
              parseConfigUpdate(input.positionals.key, input.positionals.value),
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, config: next })
                : `${formatConfig(next)}\n`,
            };
          },
        }),
        parent: cliCommand({
          summary:
            "Show or set how this instance uses a parent bb server's Account Pooler",
          positionals: [
            {
              name: "mode",
              description:
                "proxy routes pooled traffic through the parent; isolate neutralises the inherited routing. Omit to report the detected parent",
            },
          ],
          options: { json: JSON_OPTION },
          run: async (input) => {
            const mode = input.positionals.mode;
            if (mode === undefined) {
              const status = await operations.status();
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? json({ ok: true, parent: status.parent })
                  : `${formatParent(status.parent)}\n`,
              };
            }
            const parentMode = parentModeSchema.parse(mode);
            const next = await config.set({ parentMode });
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, parentMode: next.parentMode })
                : `Set the Account Pooler parent mode to ${next.parentMode}.\n`,
            };
          },
        }),
        "token rotate": cliCommand({
          summary: "Rotate one machine's Account Pooler bearer token",
          description:
            "The previous token keeps working for ten minutes. Tokens are never printed.",
          suggestFor: ["rotate", "token"],
          options: {
            machine: {
              type: "string",
              required: true,
              placeholder: "id-or-name",
              aliases: ["host", "host-id", "machine-id"],
              description:
                "Enrolled machine name or host ID from `bb pool status`",
            },
            json: JSON_OPTION,
          },
          run: async (input) => {
            const { machine } = tokenRotateInputSchema.parse({
              machine: input.options.machine,
            });
            const token = await operations.rotateToken(machine);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({ ok: true, token })
                : `Rotated the Account Pooler token for ${token.hostName ?? token.hostId}.\n`,
            };
          },
        }),
        bypass: cliCommand({
          summary: "Bypass Account Pooler routing for one thread",
          positionals: [
            {
              name: "thread-id",
              description:
                "Thread that should use its own provider credentials",
            },
          ],
          options: {
            off: {
              type: "boolean",
              aliases: ["disable"],
              description: "Restore pooled routing for the thread",
            },
            json: JSON_OPTION,
          },
          run: async (input, ctx) => {
            const threadId = input.positionals["thread-id"];
            if (threadId === undefined) {
              throw new CliError("missing required arguments: <thread-id>", {
                code: "missing_required",
                ...(ctx.threadId === undefined
                  ? {}
                  : {
                      hint: `This thread is ${ctx.threadId}; re-run with bb pool bypass ${ctx.threadId}`,
                    }),
              });
            }
            const parsed = bypassInputSchema.parse({
              threadId,
              bypassed: !input.options.off,
            });
            const result = await operations.setBypass(
              parsed.threadId,
              parsed.bypassed,
            );
            return {
              exitCode: 0,
              stdout: input.options.json
                ? json({
                    ok: true,
                    threadId: result.threadId,
                    bypassed: result.bypassed,
                  })
                : `${result.bypassed ? "Enabled" : "Disabled"} Account Pooler bypass for ${result.threadId}.\n`,
            };
          },
        }),
      },
    }),
  );
}
