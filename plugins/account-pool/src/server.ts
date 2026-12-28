import {
  Background,
  Cli,
  Hosts,
  Http,
  Providers,
  Server,
  Storage,
  Threads,
} from "@get-bb/plugin";
import { Plugins } from "@get-bb/plugin/experimental";
import { definePlugin, type ServerContext } from "@get-bb/plugin/server";
import { AccountPool } from "./contract.js";
import { PoolThreads } from "./thread-contract.js";
import {
  REQUIRED_ACCOUNT_ENV,
  ThreadAccountRouting,
} from "./thread-routing.js";
import { PoolUsage } from "./usage-contract.js";
import { PoolRetry, type RetryAvailability } from "./retry-contract.js";
import { modelFamily } from "./quota.js";
import { modelFamilySchema } from "./contracts.js";
import { createUsageSource } from "./usage-source.js";
import {
  createUpstreamTransport,
  transportErrorCode,
} from "./upstream-transport.js";
import path from "node:path";
import { z } from "zod";
import { registerPoolCli } from "./cli.js";
import {
  accountPoolConfigSchema,
  accountPoolConfigSetInputSchema,
  poolAvailabilitySchema,
  type AccountPoolConfigController,
  type PoolProvider,
  type PoolStatus,
} from "./contracts.js";
import {
  AVAILABILITY_PATH,
  HUB_TOKEN_HEADER,
  PARENT_TOKEN_ENV,
  PARENT_URL_ENV,
  ParentAvailability,
  readParentPool,
  type ParentPool,
} from "./parent-pool.js";
import { createHub } from "./hub.js";
import { createPluginRouteHandler, PoolRoute } from "./plugin-route.js";
import { PoolOperations } from "./operations.js";
import { createRpcHandlers } from "./rpc.js";
import { ClaudeOAuthLogin } from "./oauth-login.js";
import { CodexDeviceLogin } from "./codex-device-login.js";
import {
  AccountStore,
  HubTokenStore,
  moveAccountSecretFiles,
  PoolAffinityStore,
  QUOTA_MIGRATIONS,
  QuotaStore,
  RoutingStore,
} from "./store.js";

export interface AccountPoolPluginOptions {
  fetch?: typeof fetch;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  availabilityTtlMs?: number;
  refreshUrl?: string;
  codexRefreshUrl?: string;
  codexUsageUrl?: string;
  usageUrl?: string;
  drainTimeoutMs?: number;
  maxAffinityBindings?: number;
  disposeTimeoutMs?: number;
  oauthAuthorizeUrl?: string;
  oauthTokenUrl?: string;
  oauthProfileUrl?: string;
  codexAuthBaseUrl?: string;
}

const DISPOSE_INSPECTION_TIMEOUT_MS = 2_000;
const DISPOSE_INSPECTION_TIMEOUT = Symbol("dispose-inspection-timeout");
const HUB_BASE_PATH = "/api/v1/plugins/account-pool/http";
const CLAUDE_MODELS_ROUTE = "/claude/v1/models";
const threadHubPath = (threadId: string | null): string =>
  threadId === null
    ? HUB_BASE_PATH
    : `${HUB_BASE_PATH}/threads/${encodeURIComponent(threadId)}`;
const accountHubPath = (accountId: string): string =>
  `${HUB_BASE_PATH}/accounts/${encodeURIComponent(accountId)}`;
const PLUGIN_ROUTE_PATH: Record<PoolProvider, string> = {
  claude: "",
  codex: "/v1",
};

const PROVIDER_ROUTING_ENV: Record<PoolProvider, readonly string[]> = {
  claude: [
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_CUSTOM_HEADERS",
    "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
    "BB_CLAUDE_MODELS_URL",
  ],
  codex: ["CODEX_OPENAI_BASE_URL", "CODEX_POOL_AUTH_TOKEN"],
};

interface PoolEnvEntry {
  name: string;
  value: string | { serverPath: string };
  reason: string;
  recordValue?: boolean;
}

export function helloResponse(): Response {
  return new Response(null, { status: 200 });
}

const inject = [
  Background,
  Cli,
  Hosts,
  Http,
  Plugins,
  Providers,
  Server,
  Storage,
  Threads,
] as const;
const provides = [
  AccountPool,
  PoolThreads,
  PoolUsage,
  PoolRetry,
  PoolRoute,
] as const;
type PoolContext = ServerContext<typeof inject, typeof provides>;

export function createAccountPoolPlugin(
  options: AccountPoolPluginOptions = {},
) {
  return definePlugin({ inject, provides, apply: accountPoolPlugin });
  async function accountPoolPlugin(ctx: PoolContext): Promise<void> {
    const { pluginId } = ctx;
    const storedConfig = z
      .record(z.string(), z.unknown())
      .parse((await ctx.storage.kv.get("config")) ?? {});
    const hasRemovedSettings =
      "cacheMissDebug" in storedConfig || "cacheMissMinTokens" in storedConfig;
    delete storedConfig.cacheMissDebug;
    delete storedConfig.cacheMissMinTokens;
    let currentSettings = accountPoolConfigSchema.parse(storedConfig);
    if (hasRemovedSettings) {
      await ctx.storage.kv.set("config", currentSettings);
    }
    const config: AccountPoolConfigController = {
      get: () => currentSettings,
      set: async (input) => {
        const update = accountPoolConfigSetInputSchema.parse(input);
        const next = accountPoolConfigSchema.parse({
          ...currentSettings,
          ...update,
        });
        await ctx.storage.kv.set("config", next);
        currentSettings = next;
        void pool.emit("configChanged", {});
        return next;
      },
    };
    const secretDir = path.join(ctx.storage.directory(), "accounts");
    await moveAccountSecretFiles(
      path.join(ctx.server.dataDir, "plugins", pluginId, "secrets", "accounts"),
      secretDir,
    );
    const accounts = new AccountStore(ctx.storage.kv, secretDir);
    await accounts.initialize();
    const now = options.now ?? Date.now;
    const hubTokens = new HubTokenStore(secretDir, now);
    await hubTokens.initialize();
    const enrolledHosts = await ctx.hosts.list();
    await hubTokens.prune(enrolledHosts.map((host) => host.id));
    const installedPlugins = await ctx.plugins.list();
    await hubTokens.prunePlugins(
      installedPlugins.plugins.map((plugin) => plugin.id),
    );
    const routing = new RoutingStore(ctx.storage.kv, now);
    const parentPool = readParentPool(options.env ?? process.env);
    const proxyingParent = (): ParentPool | null =>
      parentPool !== null && currentSettings.parentMode === "proxy"
        ? parentPool
        : null;
    const threadRouting = new ThreadAccountRouting(
      ctx,
      accounts,
      routing,
      () => proxyingParent() !== null,
      (threadId) => void poolThreads.emit("routeChanged", { threadId }),
      now,
    );
    const db = ctx.storage.sqlite();
    ctx.storage.migrate(db, QUOTA_MIGRATIONS);
    const quotas = new QuotaStore(db);
    const transport =
      options.fetch === undefined ? createUpstreamTransport() : null;
    const upstreamFetch = options.fetch ?? transport?.fetch;
    const hub = createHub({
      accounts,
      quotas,
      affinity: new PoolAffinityStore(db),
      hubTokens,
      getSettings: () => currentSettings,
      fetch: upstreamFetch,
      now,
      refreshUrl: options.refreshUrl,
      codexRefreshUrl: options.codexRefreshUrl,
      codexUsageUrl: options.codexUsageUrl,
      usageUrl: options.usageUrl,
      profileUrl: options.oauthProfileUrl,
      drainTimeoutMs: options.drainTimeoutMs,
      maxAffinityBindings: options.maxAffinityBindings,
      getParentRoute: proxyingParent,
      threadRouting,
      onUpstreamError: (provider, error) =>
        ctx.log.warn(
          `Account Pooler ${provider} transport failed: ${transportErrorCode(error)}.`,
        ),
      onAccountsChanged: () => void pool.emit("accountsChanged", {}),
      onOAuthRefresh: (provider, accountId, outcome, detail) => {
        const message = `Account Pooler ${provider} account ${accountId} OAuth refresh ${outcome}: ${detail}`;
        if (outcome === "succeeded") ctx.log.info(message);
        else ctx.log.warn(message);
      },
    });
    if (transport !== null) {
      ctx.effect(() => async () => {
        await hub.stop();
        await transport.destroy();
      });
    }
    const availability =
      parentPool === null
        ? null
        : new ParentAvailability({
            parent: parentPool,
            fetch: upstreamFetch ?? fetch,
            now,
            ...(options.availabilityTtlMs === undefined
              ? {}
              : { ttlMs: options.availabilityTtlMs }),
            onError: (error) =>
              ctx.log.warn(
                `Account Pooler could not read parent availability: ${error instanceof Error ? error.message : String(error)}.`,
              ),
          });
    const parentStatus = async (): Promise<PoolStatus["parent"]> =>
      parentPool === null || availability === null
        ? null
        : {
            baseUrl: parentPool.baseUrl,
            mode: currentSettings.parentMode,
            availability: await availability.get(),
          };
    const operations = new PoolOperations(
      accounts,
      quotas,
      hub,
      hubTokens,
      routing,
      () => ctx.hosts.list(),
      async (hostId) => (await ctx.providers.states({ hostId })).providers,
      now,
      () => void pool.emit("accountsChanged", {}),
      (accountId) => hub.refreshUsage(accountId, true),
      parentStatus,
    );
    const login = new ClaudeOAuthLogin({
      fetch: upstreamFetch,
      now,
      authorizeUrl: options.oauthAuthorizeUrl,
      tokenUrl: options.oauthTokenUrl,
      profileUrl: options.oauthProfileUrl,
      validateTarget: (target) =>
        operations.validateLoginTarget("claude", target),
      saveLogin: (authenticated, target) =>
        operations.addOAuth(authenticated, target),
    });
    const codexLogin = new CodexDeviceLogin({
      fetch: upstreamFetch,
      now,
      authBaseUrl: options.codexAuthBaseUrl,
      validateTarget: (target) =>
        operations.validateLoginTarget("codex", target),
      saveLogin: (authenticated, target) =>
        operations.addCodexOAuth(authenticated, target),
    });
    if ((await accounts.list()).every((account) => !account.enabled)) {
      ctx.background.service("accounts", () => {
        throw Object.assign(
          new Error(
            "Add and enable a Claude or Codex account with `bb pool account add`.",
          ),
          { name: "NeedsConfigurationError" },
        );
      });
    }
    const routedProviderSchema = z.enum(["claude", "codex"]);
    const failedRequestSchema = z.object({
      requestId: z.string(),
      execution: z.object({ model: z.string() }),
    });
    const retryAvailability = async (input: {
      threadId: string;
      requestId: string;
    }): Promise<RetryAvailability> => {
      const provider = routedProviderSchema.safeParse(
        await ctx.storage.kv.get(`retry-route:${input.threadId}`),
      );
      if (!provider.success) return { kind: "not-routed" };
      const events = await ctx.threads.events.list(input.threadId, {
        types: ["client/turn/requested"],
        order: "desc",
        limit: "1",
      });
      const request = failedRequestSchema.safeParse(events[0]?.data);
      if (!request.success || request.data.requestId !== input.requestId)
        return { kind: "unavailable", reason: "source-unavailable" };
      const binding = await threadRouting.binding(input.threadId).catch(() => {
        ctx.log.warn(
          "Account Pooler could not read a failed thread's account binding.",
        );
        return null;
      });
      if (
        binding !== null &&
        (binding.provider !== provider.data ||
          (await routing.isBypassed(input.threadId)) ||
          !(await operations.isRoutingEnabled(provider.data)))
      )
        return { kind: "unavailable", reason: "source-unavailable" };
      return hub.retryAvailability(
        provider.data,
        modelFamily(request.data.execution.model),
        binding?.accountId ?? null,
      );
    };
    ctx.provide(PoolRetry, { availability: retryAvailability });
    ctx.provide(PoolUsage, createUsageSource(hub, operations, now));
    const poolThreads = ctx.provide(PoolThreads, {
      prepare: (input) => threadRouting.prepare(input),
      start: (input) => threadRouting.start(input),
      switchAccount: (input) => threadRouting.switchAccount(input),
      route: ({ threadId }) => threadRouting.get(threadId),
    });
    const forgetThread = async (threadId: string) => {
      await threadRouting.forget(threadId);
      await routing.forgetThread(threadId);
      await ctx.storage.kv.delete(`retry-route:${threadId}`);
    };
    ctx.on("threads/deleted", ({ thread }) => forgetThread(thread.id));
    ctx.on("threads/appended", ({ thread }) =>
      threadRouting.claimSession(thread),
    );
    const pool = ctx.provide(
      AccountPool,
      createRpcHandlers(operations, login, codexLogin, config),
    );
    registerPoolCli(
      ctx.cli,
      operations,
      login,
      codexLogin,
      config,
      threadRouting,
    );
    const canServe = async (provider: PoolProvider): Promise<boolean> => {
      if (!(await operations.isRoutingEnabled(provider))) return false;
      if (proxyingParent() !== null && availability !== null) {
        return (await availability.get())[provider];
      }
      return operations.hasUsableEnabledAccount(provider);
    };
    ctx.provide(PoolRoute, {
      route: createPluginRouteHandler({
        canServe,
        baseUrl: (provider) =>
          `${ctx.server.loopbackBaseUrl}${HUB_BASE_PATH}${PLUGIN_ROUTE_PATH[provider]}`,
        tokenFor: (principal) => hubTokens.forHost(principal),
      }),
    });
    const markerEntries = (token: string): PoolEnvEntry[] => [
      {
        name: PARENT_URL_ENV,
        value: { serverPath: HUB_BASE_PATH },
        reason: "Account Pooler hub for nested bb servers on this machine",
        recordValue: true,
      },
      {
        name: PARENT_TOKEN_ENV,
        value: token,
        reason: "Account Pooler hub token for this machine",
      },
    ];
    const neutralized = (provider: PoolProvider): PoolEnvEntry[] =>
      PROVIDER_ROUTING_ENV[provider].map((name) => ({
        name,
        value: "",
        reason:
          "Account Pooler is isolated from the parent bb server's pool on this instance",
        recordValue: true,
      }));
    const modelCatalogAccountId = async (
      provider: PoolProvider,
      catalog: { threadId: string | null; scope: string | null },
    ): Promise<string | null> => {
      const accountId =
        catalog.scope ??
        (catalog.threadId === null
          ? null
          : (await threadRouting.binding(catalog.threadId).catch(() => null))
              ?.accountId) ??
        null;
      if (
        accountId === null ||
        proxyingParent() !== null ||
        !(await operations.isRoutingEnabled(provider))
      )
        return null;
      const account = await accounts.get(accountId);
      return account?.provider === provider ? account.id : null;
    };
    const contributeFor =
      (
        provider: PoolProvider,
        serving: (token: string, hubPath: string) => Promise<PoolEnvEntry[]>,
      ) =>
      async (context: {
        threadId: string | null;
        hostId: string;
        modelCatalog?: { threadId: string | null; scope: string | null };
      }) => {
        const { threadId } = context;
        const catalogAccountId =
          context.modelCatalog === undefined
            ? null
            : await modelCatalogAccountId(provider, context.modelCatalog);
        if (catalogAccountId !== null) {
          const token = await hubTokens.forHost(context.hostId);
          return [
            ...(await serving(token, accountHubPath(catalogAccountId))),
            ...markerEntries(token),
          ];
        }
        const bypassed =
          threadId !== null && (await routing.isBypassed(threadId));
        const binding =
          threadId === null
            ? null
            : await threadRouting.binding(threadId).catch(() => {
                ctx.log.warn(
                  "Account Pooler could not read a thread's account selection.",
                );
                return null;
              });
        const boundAccount =
          binding === null ? null : await accounts.get(binding.accountId);
        const routable =
          binding === null
            ? !bypassed && (await canServe(provider))
            : binding.provider === provider &&
              boundAccount?.enabled === true &&
              !bypassed &&
              proxyingParent() === null &&
              (await operations.isRoutingEnabled(provider));
        if (routable) {
          const token = await hubTokens.forHost(context.hostId);
          const routeThreadId = binding === null ? null : threadId;
          if (threadId !== null) {
            if (binding !== null) {
              await threadRouting.contributed(
                threadId,
                provider,
                context.hostId,
              );
            }
            await ctx.storage.kv.set(`retry-route:${threadId}`, provider);
            if (provider === "claude") {
              await routing.recordRouted(threadId, context.hostId);
            }
          }
          return [
            ...(await serving(token, threadHubPath(routeThreadId))),
            ...markerEntries(token),
            ...(binding === null
              ? []
              : [
                  {
                    name: REQUIRED_ACCOUNT_ENV,
                    value: binding.accountId,
                    reason:
                      "This thread requires the selected Account Pooler account",
                    recordValue: true,
                  },
                ]),
          ];
        }
        if (threadId !== null) {
          await ctx.storage.kv.delete(`retry-route:${threadId}`);
        }
        return parentPool === null ? [] : neutralized(provider);
      };
    const subscriptionCacheEntries = async (): Promise<PoolEnvEntry[]> =>
      proxyingParent() === null &&
      (await operations.routesOnlyApiKeys("claude"))
        ? []
        : [
            {
              name: "ENABLE_PROMPT_CACHING_1H",
              value: "1",
              reason:
                "Claude Code uses a 5-minute prompt cache behind a custom base URL; subscription accounts get the 1-hour cache Claude Code uses for a direct subscription login",
              recordValue: true,
            },
          ];
    const proxiedHealth = async (provider: PoolProvider) =>
      (await canServe(provider))
        ? {
            label: "Proxied",
            statusMessage:
              proxyingParent() === null
                ? "Credentials are provided by the Account Pooler hub."
                : "Credentials are proxied to the parent bb server's Account Pooler.",
          }
        : null;
    ctx.on(
      "providers/environment",
      contributeFor("claude", async (token, hubPath) => [
        {
          name: "ANTHROPIC_BASE_URL",
          value: { serverPath: hubPath },
          reason: "Routed through the Account Pooler hub",
          recordValue: true,
        },
        {
          name: "ANTHROPIC_AUTH_TOKEN",
          value: token,
          reason: "Account Pooler hub token for this machine",
        },
        {
          name: "ANTHROPIC_CUSTOM_HEADERS",
          value: `${HUB_TOKEN_HEADER}: ${token}`,
          reason:
            "A remote machine's bb proxy replaces Authorization with its host key, so the hub reads this machine's token from its own header",
        },
        {
          name: "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
          value: "1",
          reason:
            "Claude Code otherwise refreshes this machine's own Claude login while routed, which can spend its single-use refresh token and sign it out",
          recordValue: true,
        },
        {
          name: "ENABLE_TOOL_SEARCH",
          value: "true",
          reason:
            "Claude Code turns tool search off behind a custom base URL; the hub forwards tool_reference blocks",
          recordValue: true,
        },
        {
          name: "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
          value: "1",
          reason:
            "Claude Code limits Opus to a 200k context window behind a custom base URL; the hub forwards to Anthropic's API",
          recordValue: true,
        },
        {
          name: "BB_CLAUDE_MODELS_URL",
          value: { serverPath: `${hubPath}${CLAUDE_MODELS_ROUTE}` },
          reason:
            "Claude Code lists only its cached models behind a custom base URL; bb lists the pooled accounts' models from the hub",
          recordValue: true,
        },
        ...(await subscriptionCacheEntries()),
      ]),
      { providerId: "claude-code" },
    );
    ctx.on("providers/environmentHealth", () => proxiedHealth("claude"), {
      providerId: "claude-code",
    });
    ctx.on(
      "providers/environment",
      contributeFor("codex", async (token, hubPath) => [
        {
          name: "CODEX_OPENAI_BASE_URL",
          value: { serverPath: `${hubPath}/v1` },
          reason: "Routed through the Account Pooler hub",
          recordValue: true,
        },
        {
          name: "CODEX_POOL_AUTH_TOKEN",
          value: token,
          reason: "Account Pooler hub token for this machine",
        },
      ]),
      { providerId: "codex" },
    );
    ctx.on("providers/environmentHealth", () => proxiedHealth("codex"), {
      providerId: "codex",
    });
    ctx.effect(() => async () => {
      codexLogin.dispose();
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const inspection = inspectDisableState(ctx, operations);
        const timeout = new Promise<typeof DISPOSE_INSPECTION_TIMEOUT>(
          (resolve) => {
            timer = setTimeout(
              () => resolve(DISPOSE_INSPECTION_TIMEOUT),
              options.disposeTimeoutMs ?? DISPOSE_INSPECTION_TIMEOUT_MS,
            );
            timer.unref();
          },
        );
        const result = await Promise.race([inspection, timeout]);
        if (result === DISPOSE_INSPECTION_TIMEOUT) {
          ctx.log.debug("Account Pooler disable inspection timed out.");
          return;
        }
        if (result !== null) ctx.log.warn(result);
      } catch (error) {
        ctx.log.debug(
          `Account Pooler disable inspection skipped: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    });
    const hubRoutes = new Map<string, PoolProvider>();
    const registerHubRoute = (
      method: "GET" | "POST",
      route: string,
      provider: PoolProvider,
    ) => {
      hubRoutes.set(`${method} ${route}`, provider);
      ctx.http.route(
        method,
        route,
        (context) => hub.handle(context.req.raw, provider, route),
        { auth: "none" },
      );
    };
    for (const route of ["/v1/messages", "/v1/messages/count_tokens"]) {
      registerHubRoute("POST", route, "claude");
    }
    for (const route of [
      "/v1/responses",
      "/v1/images/generations",
      "/v1/images/edits",
      "/v1/alpha/search",
    ]) {
      registerHubRoute("POST", route, "codex");
    }
    registerHubRoute("GET", CLAUDE_MODELS_ROUTE, "claude");
    registerHubRoute("GET", "/v1/models", "codex");
    for (const method of ["GET", "POST"] as const) {
      ctx.http.route(
        method,
        "/threads",
        (context) => {
          const [, threadId, route] =
            /\/threads\/([^/]+)(\/.+)$/u.exec(context.req.path) ?? [];
          const provider = hubRoutes.get(`${method} ${route}`);
          if (
            threadId === undefined ||
            route === undefined ||
            provider === undefined
          )
            return new Response(null, { status: 404 });
          return hub.handle(
            context.req.raw,
            provider,
            route,
            decodeURIComponent(threadId),
          );
        },
        { auth: "none", prefix: true },
      );
    }
    ctx.http.route(
      "GET",
      "/accounts",
      (context) => {
        const [, accountId, route] =
          /\/accounts\/([^/]+)(\/.+)$/u.exec(context.req.path) ?? [];
        const provider = hubRoutes.get(`GET ${route}`);
        if (
          accountId === undefined ||
          route === undefined ||
          provider === undefined
        )
          return new Response(null, { status: 404 });
        return hub.handle(
          context.req.raw,
          provider,
          route,
          null,
          decodeURIComponent(accountId),
        );
      },
      { auth: "none", prefix: true },
    );
    ctx.http.route(
      "GET",
      AVAILABILITY_PATH,
      async (context) => {
        if ((await hub.authenticate(context.req.raw)) === null) {
          return new Response(null, { status: 401 });
        }
        return Response.json(
          poolAvailabilitySchema.parse({
            claude: await canServe("claude"),
            codex: await canServe("codex"),
          }),
        );
      },
      { auth: "none" },
    );
    ctx.http.route(
      "GET",
      "/retry-availability",
      async (context) => {
        if ((await hub.authenticate(context.req.raw)) === null)
          return new Response(null, { status: 401 });
        const query = z
          .object({ provider: routedProviderSchema, family: modelFamilySchema })
          .safeParse(
            Object.fromEntries(new URL(context.req.raw.url).searchParams),
          );
        if (!query.success) return new Response(null, { status: 400 });
        return Response.json(
          await hub.retryAvailability(query.data.provider, query.data.family),
        );
      },
      { auth: "none" },
    );
    ctx.http.route("HEAD", "/api/hello", () => helloResponse(), {
      auth: "none",
    });
    ctx.background.service("hub", ({ signal }) => {
      void forgetDeletedThreads(ctx, forgetThread, signal).catch(() =>
        ctx.log.warn(
          "Account Pooler could not check for threads deleted while it was off.",
        ),
      );
      return hub.start(signal);
    });
  }
}

const THREAD_RECORD_KEY =
  /^(?:bypass|routed|retry-route|thread-(?:route|served):(?:claude|codex)):(.+)$/u;
const THREAD_LOOKUP_BATCH = 200;

async function forgetDeletedThreads(
  ctx: PoolContext,
  forget: (threadId: string) => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  const threadIds = [
    ...new Set(
      (await ctx.storage.kv.list()).flatMap(
        (key) => THREAD_RECORD_KEY.exec(key)?.[1] ?? [],
      ),
    ),
  ];
  for (let index = 0; index < threadIds.length; index += THREAD_LOOKUP_BATCH) {
    const batch = threadIds.slice(index, index + THREAD_LOOKUP_BATCH);
    const { threads } = await ctx.threads.relationships.descendants({
      threadIds: batch,
    });
    const live = new Set(threads.map(({ threadId }) => threadId));
    for (const threadId of batch) {
      if (signal.aborted) return;
      if (!live.has(threadId)) await forget(threadId);
    }
  }
}

async function inspectDisableState(
  ctx: PoolContext,
  operations: PoolOperations,
): Promise<string | null> {
  const installed = await ctx.plugins.list();
  const disabled =
    installed.plugins.find((plugin) => plugin.id === ctx.pluginId)?.enabled ===
    false;
  if (!disabled) return null;
  const warnings = await operations.routedThreadsWithoutLocalLogin();
  if (warnings.length === 0) return null;
  return `Account Pooler disabled with ${warnings.length} recently routed thread${warnings.length === 1 ? "" : "s"} on machines without a local Claude login. Run bb pool status before disabling to inspect them.`;
}

export default createAccountPoolPlugin();
