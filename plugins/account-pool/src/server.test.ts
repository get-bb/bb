import {
  UsageSources,
  usageMeasurementSchema,
} from "bb-plugin-bb--provider-usage/contract";
import {
  ProviderRetry,
  type RetryAvailability,
} from "bb-plugin-provider-retry/contract";
import { retryAvailabilityMethod } from "./retry-contract.js";
import { usageListMethod, usageFetchMethod } from "./usage-contract.js";
import fs from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountSchema,
  accountSecretSchema,
  accountSummarySchema,
  accountPoolConfigSchema,
  accountPoolConfigSetInputSchema,
  codexLoginPollSchema,
  codexLoginStartSchema,
  routedThreadStatusListSchema,
  statusReportSchema,
  statusSchema,
  type Account,
  type AccountSummary,
} from "./contracts.js";
import { z } from "zod";
import { PARENT_TOKEN_ENV, PARENT_URL_ENV } from "./parent-pool.js";
import { pluginRouteMethod, pluginRouteSchema } from "../contract.js";
import { AccountStore, HubTokenStore } from "./store.js";
import {
  createAccountPoolPlugin,
  helloResponse,
  type AccountPoolPluginOptions,
} from "./server.js";
const testPool =
  (...options: Parameters<typeof createAccountPoolPlugin>) =>
  async (bb: ReturnType<typeof createFakePluginHost>["bb"]) => {
    await startPlugin(createAccountPoolPlugin(...options), { bb });
  };

type UpstreamHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>;

interface Upstream {
  url: string;
  close: () => Promise<void>;
}

interface Fixture {
  dataDir: string;
  host: ReturnType<typeof createFakePluginHost>;
  service: ReturnType<
    ReturnType<typeof createFakePluginHost>["harness"]["behavior"]["runService"]
  >;
  key: string;
  account: AccountSummary;
  logins: ExistingLogins;
}

const cleanups: Array<() => Promise<void>> = [];
const NEW_ACCOUNT = { kind: "add", label: null, priority: 100 } as const;

function sdkStubs() {
  return {
    hosts: {
      list: async () => [
        {
          id: "host-one",
          name: "One",
        },
        {
          id: "host-two",
          name: "Two",
        },
      ],
    },
    threads: {
      events: {
        list: async () => [
          {
            data: {
              requestId: "creq_aaaaaaaaaa",
              execution: { model: "claude-opus-4-1" },
            },
          },
        ],
      },
    },
    system: {
      providerStates: async () => ({ providers: [] }),
    },
    plugins: {
      list: async () => ({
        plugins: [{ id: "account-pool", enabled: true }],
      }),
    },
  };
}

async function resolveToken(
  host: ReturnType<typeof createFakePluginHost>,
  hostId = "host-one",
  threadId = "thread-one",
): Promise<string> {
  const entries = await host.harness.behavior.resolveProviderEnv(
    "claude-code",
    { threadId, projectId: "project-one", hostId },
  );
  const token = entries.find((entry) => entry.name === "ANTHROPIC_AUTH_TOKEN");
  if (token === undefined || typeof token.value !== "string") {
    throw new Error("Account Pool token was not resolved.");
  }
  return token.value;
}

async function resolveCodexToken(
  host: ReturnType<typeof createFakePluginHost>,
  hostId = "host-one",
): Promise<{ token: string; baseUrl: string }> {
  const entries = await host.harness.behavior.resolveProviderEnv("codex", {
    threadId: "thread-codex",
    projectId: "project-one",
    hostId,
  });
  const token = entries.find((entry) => entry.name === "CODEX_POOL_AUTH_TOKEN");
  const baseUrl = entries.find(
    (entry) => entry.name === "CODEX_OPENAI_BASE_URL",
  );
  if (token === undefined || typeof token.value !== "string") {
    throw new Error("Codex Account Pool token was not resolved.");
  }
  if (baseUrl === undefined || typeof baseUrl.value !== "object") {
    throw new Error("Codex Account Pool base URL was not resolved.");
  }
  return { token: token.value, baseUrl: baseUrl.value.serverPath };
}

beforeEach(() => {
  vi.stubEnv(PARENT_URL_ENV, undefined);
  vi.stubEnv(PARENT_TOKEN_ENV, undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function startUpstream(handler: UpstreamHandler): Promise<Upstream> {
  const server = http.createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch((error) => {
      response.statusCode = 500;
      response.end(error instanceof Error ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Fake upstream did not bind a TCP port.");
  }
  const url = `http://127.0.0.1:${address.port}`;
  return {
    url,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function claudeCredentials(
  overrides: Partial<ExistingClaudeLogin> = {},
): ExistingClaudeLogin {
  return {
    accessToken: "oauth-access",
    refreshToken: "oauth-refresh",
    expiresAt: Date.now() + 60 * 60 * 1_000,
    subscriptionType: "max",
    rateLimitTier: "max_5x",
    email: "pool@example.com",
    accountUuid: "11111111-1111-4111-8111-111111111111",
    ...overrides,
  };
}

function testJwt(payload: object): string {
  return [
    Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
    Buffer.from(JSON.stringify(payload)).toString("base64url"),
    "signature",
  ].join(".");
}

interface ExistingClaudeLogin {
  accessToken: string;
  refreshToken: string;
  expiresAt: number | null;
  subscriptionType: string | null;
  rateLimitTier: string | null;
  email: string | null;
  accountUuid: string | null;
}

interface ExistingCodexLogin {
  accessToken: string;
  refreshToken: string;
  idToken: string | null;
  accountId: string;
  email: string | null;
  expiresAt: number | null;
}

interface FixtureOptions extends AccountPoolPluginOptions {
  claudeLogin?: () => Promise<ExistingClaudeLogin>;
  codexLogin?: () => Promise<ExistingCodexLogin>;
}

type ExistingLogins = Pick<FixtureOptions, "claudeLogin" | "codexLogin">;

async function addExistingAccount(
  target: { host: Fixture["host"]; logins: ExistingLogins },
  provider: "claude" | "codex",
  placement: { label?: string | null; priority?: number } = {},
): Promise<Account> {
  const store = new AccountStore(
    target.host.bb.storage.kv,
    path.join(target.host.bb.storage.experimental_directory(), "accounts"),
  );
  const priority = placement.priority ?? 100;
  let account: Account;
  if (provider === "claude") {
    const login = await (
      target.logins.claudeLogin ?? (async () => claudeCredentials())
    )();
    account = await store.add(
      {
        provider,
        kind: "oauth",
        label: placement.label ?? login.email ?? "Claude Code account",
        email: login.email,
        accountUuid: login.accountUuid,
        subscriptionType: login.subscriptionType,
        rateLimitTier: login.rateLimitTier,
        enabled: true,
        priority,
      },
      {
        kind: "oauth",
        accessToken: login.accessToken,
        refreshToken: login.refreshToken,
        expiresAt: login.expiresAt,
      },
    );
  } else {
    if (target.logins.codexLogin === undefined) {
      throw new Error("The fixture has no existing Codex login.");
    }
    const login = await target.logins.codexLogin();
    account = await store.add(
      {
        provider,
        kind: "oauth",
        label: placement.label ?? login.email ?? "Codex account",
        email: login.email,
        accountUuid: null,
        codexAccountId: login.accountId,
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority,
      },
      {
        kind: "oauth",
        accessToken: login.accessToken,
        refreshToken: login.refreshToken,
        expiresAt: login.expiresAt,
        ...(login.idToken === null ? {} : { idToken: login.idToken }),
      },
    );
  }
  await target.host.harness.behavior.callRpc("account.enable", {
    id: account.id,
  });
  return account;
}

async function createFixture(args: {
  upstreamUrl: string;
  options?: FixtureOptions;
  provider?: "claude" | "codex";
  source?: "api-key" | "oauth";
  apiKey?: string;
  priority?: number;
  beforePlugin?: (host: Fixture["host"]) => void;
}): Promise<Fixture> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "bb-account-pool-"));
  const host = createFakePluginHost({
    pluginId: "account-pool",
    dataDir,
    sdk: sdkStubs(),
  });
  await host.bb.storage.kv.set("config", {
    anthropicUpstreamBaseUrl: args.upstreamUrl,
    codexUpstreamBaseUrl: args.upstreamUrl,
  });
  const { claudeLogin, codexLogin, ...pluginOptions } = args.options ?? {};
  const logins: ExistingLogins = { claudeLogin, codexLogin };
  const plugin = testPool({
    usageUrl: "data:application/json,{}",
    ...pluginOptions,
  });
  args.beforePlugin?.(host);
  await plugin(host.bb);
  const accountMetadata =
    args.source === "oauth"
      ? await addExistingAccount({ host, logins }, args.provider ?? "claude", {
          priority: args.priority ?? 100,
        })
      : accountSchema.parse(
          await host.harness.behavior.callRpc("account.add", {
            provider: "claude",
            apiKey: args.apiKey ?? "sk-account",
            label: null,
            priority: args.priority ?? 100,
          }),
        );
  const service = host.harness.behavior.runService("hub");
  await vi.waitFor(async () => {
    const result = await host.harness.behavior.runCli(["status", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(statusReportSchema.parse(JSON.parse(result.stdout)).accepting).toBe(
      true,
    );
  });
  const statusResult = await host.harness.behavior.runCli(["status", "--json"]);
  const status = statusReportSchema.parse(JSON.parse(statusResult.stdout));
  const account = status.accounts.find(
    (candidate) => candidate.id === accountMetadata.id,
  );
  if (account === undefined) throw new Error("Added account was not listed.");
  cleanups.push(async () => {
    service.controller.abort();
    await service.done;
    await host.harness.lifecycle.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const key =
    args.provider === "codex"
      ? (await resolveCodexToken(host)).token
      : await resolveToken(host);
  return { dataDir, host, service, key, account, logins };
}

async function createOAuthRequestFixture(
  provider: "claude" | "codex",
  upstreamFetch: typeof fetch,
  now: () => number,
): Promise<Fixture> {
  return createFixture({
    upstreamUrl: "https://upstream.example",
    provider,
    source: "oauth",
    options: {
      fetch: (input, init) =>
        String(input) === EMPTY_USAGE_URL
          ? Promise.resolve(Response.json({}))
          : upstreamFetch(input, init),
      now,
      refreshUrl: "https://upstream.example/oauth/token",
      codexRefreshUrl: "https://upstream.example/oauth/token",
      codexUsageUrl: EMPTY_USAGE_URL,
      claudeLogin: async () =>
        claudeCredentials({
          accessToken: "oauth-old",
          expiresAt: now() + 60 * 60 * 1_000,
        }),
      codexLogin: async () => ({
        accessToken: "oauth-old",
        refreshToken: "oauth-refresh",
        idToken: null,
        accountId: "chatgpt-account",
        email: "codex@example.com",
        expiresAt: now() + 60 * 60 * 1_000,
      }),
    },
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

function authHeaders(key: string): Record<string, string> {
  return {
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
  };
}

async function addApiAccount(
  fixture: Fixture,
  apiKey: string,
  priority = 100,
): Promise<AccountSummary> {
  const added = accountSchema.parse(
    await fixture.host.harness.behavior.callRpc("account.add", {
      provider: "claude",
      apiKey,
      label: apiKey,
      priority,
    }),
  );
  const list = z
    .array(accountSummarySchema)
    .parse(await fixture.host.harness.behavior.callRpc("account.list", null));
  const found = list.find((account) => account.id === added.id);
  if (found === undefined) throw new Error("Added account was not listed.");
  return found;
}

async function movePoolToOtherAccount(
  fixture: Fixture,
  provider: "claude" | "codex",
  disabledId = fixture.account.id,
): Promise<void> {
  await fixture.host.harness.behavior.callRpc("account.disable", {
    id: disabledId,
  });
  try {
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      provider === "claude" ? "/v1/messages" : "/v1/responses",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    expect(response.status).toBe(200);
    await response.text();
  } finally {
    await fixture.host.harness.behavior.callRpc("account.enable", {
      id: disabledId,
    });
  }
}

const EMPTY_USAGE_URL = "data:application/json,{}";
const CODEX_USAGE_STUB_URL = "https://usage.example/wham/usage";

describe("Account Pool RPC names", () => {
  it("still answers account.remove, routing.set, codexLogin.cancel and token.rotate", async () => {
    const fixture = await createFixture({ upstreamUrl: "http://127.0.0.1:9" });
    const { callRpc } = fixture.host.harness.behavior;
    expect(
      await callRpc("routing.set", { provider: "codex", enabled: false }),
    ).toEqual({ provider: "codex", enabled: false });
    expect(await callRpc("status.get", null)).toMatchObject({
      routing: { codex: false },
    });
    expect(
      await callRpc("codexLogin.cancel", {
        sessionId: crypto.randomUUID(),
      }),
    ).toEqual({ cancelled: false });
    await expect(
      callRpc("token.rotate", { machine: "no-such-machine" }),
    ).rejects.toThrow("no-such-machine");
    expect(await callRpc("account.remove", { id: fixture.account.id })).toEqual(
      { removed: true },
    );
    expect(await callRpc("account.list", null)).toEqual([]);
  });
});

describe("Account Pool plugin routes", () => {
  async function routeFor(fixture: Fixture, pluginId: string) {
    return pluginRouteSchema.parse(
      await fixture.host.harness.behavior.callRpc(
        pluginRouteMethod,
        { api: "anthropic-messages" },
        { experimental_caller: { kind: "plugin", pluginId } },
      ),
    );
  }

  it("gives a plugin the hub's base URL and a token of its own that the hub serves", async () => {
    const seen: Array<{ url: string | undefined; apiKey: unknown }> = [];
    const upstream = await startUpstream((request, response) => {
      seen.push({ url: request.url, apiKey: request.headers["x-api-key"] });
      response.setHeader("content-type", "application/json");
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-pooled",
    });
    const route = await routeFor(fixture, "bb-harness");
    if (route.kind !== "routed") throw new Error("The plugin was not routed.");
    expect(route.baseUrl).toBe(
      "http://127.0.0.1:38886/api/v1/plugins/account-pool/http",
    );
    expect(route.token).not.toBe(fixture.key);
    expect(await routeFor(fixture, "bb-harness")).toEqual(route);
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: {
          "x-bb-account-pool-token": route.token,
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
        },
        body: "{}",
      },
    );
    expect(response.status).toBe(200);
    await response.text();
    expect(seen).toEqual([{ url: "/v1/messages", apiKey: "sk-pooled" }]);
    const status = statusReportSchema.parse(
      JSON.parse(
        (await fixture.host.harness.behavior.runCli(["status", "--json"]))
          .stdout,
      ),
    );
    expect(status.hosts.map((host) => host.hostId)).toContain(
      "plugin-bb-harness",
    );
  });

  it("routes a plugin to the Codex Responses API under the hub's /v1", async () => {
    const seen: Array<{ url: string | undefined; account: unknown }> = [];
    const upstream = await startUpstream((request, response) => {
      seen.push({
        url: request.url,
        account: request.headers["chatgpt-account-id"],
      });
      response.setHeader("content-type", "application/json");
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      provider: "codex",
      source: "oauth",
      options: {
        codexUsageUrl: EMPTY_USAGE_URL,
        codexLogin: async () => ({
          accessToken: "codex-access",
          refreshToken: "codex-refresh",
          idToken: null,
          accountId: "chatgpt-account",
          email: "codex@example.com",
          expiresAt: Date.now() + 60 * 60 * 1_000,
        }),
      },
    });
    const route = pluginRouteSchema.parse(
      await fixture.host.harness.behavior.callRpc(
        pluginRouteMethod,
        { api: "openai-codex-responses" },
        { experimental_caller: { kind: "plugin", pluginId: "bb-harness" } },
      ),
    );
    if (route.kind !== "routed") throw new Error("The plugin was not routed.");
    expect(route.baseUrl).toBe(
      "http://127.0.0.1:38886/api/v1/plugins/account-pool/http/v1",
    );
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/responses",
      {
        headers: {
          authorization: `Bearer ${route.token}`,
          "content-type": "application/json",
        },
        body: "{}",
      },
    );
    expect(response.status).toBe(200);
    await response.text();
    expect(seen).toEqual([{ url: "/responses", account: "chatgpt-account" }]);
  });

  it("refuses a caller that is not a plugin", async () => {
    const fixture = await createFixture({
      upstreamUrl: "http://127.0.0.1:9",
    });
    await expect(
      fixture.host.harness.behavior.callRpc(pluginRouteMethod, {
        api: "anthropic-messages",
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("answers unavailable while routing is off for the provider", async () => {
    const fixture = await createFixture({
      upstreamUrl: "http://127.0.0.1:9",
    });
    await fixture.host.harness.behavior.runCli(["routing", "claude", "--off"]);
    expect(await routeFor(fixture, "bb-harness")).toEqual({
      kind: "unavailable",
    });
  });
});

describe("Account Pool config schema", () => {
  it("fills defaults and rejects invalid URLs and thresholds", () => {
    expect(accountPoolConfigSchema.parse({})).toEqual({
      anthropicUpstreamBaseUrl: "https://api.anthropic.com",
      codexUpstreamBaseUrl: "https://chatgpt.com/backend-api/codex",
      switchThreshold: 0.98,
      accountSelection: "stay",
      parentMode: "proxy",
    });
    expect(
      accountPoolConfigSetInputSchema.safeParse({
        anthropicUpstreamBaseUrl: "ftp://example.com",
      }).success,
    ).toBe(false);
    expect(
      accountPoolConfigSetInputSchema.safeParse({ switchThreshold: 0 }).success,
    ).toBe(false);
    expect(
      accountPoolConfigSetInputSchema.safeParse({ switchThreshold: 1.01 })
        .success,
    ).toBe(false);
  });
});

describe("Account Pool plugin", () => {
  it("removes persisted cache debugging settings while preserving pool configuration across reloads", async () => {
    const dataDir = await mkdtemp(
      path.join(tmpdir(), "bb-account-pool-config-upgrade-"),
    );
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    const expected = accountPoolConfigSchema.parse({
      anthropicUpstreamBaseUrl: "http://127.0.0.1:9000",
      switchThreshold: 0.75,
      parentMode: "isolate",
    });
    await host.bb.storage.kv.set("config", {
      ...expected,
      cacheMissDebug: true,
      cacheMissMinTokens: 20_000,
    });
    const plugin = testPool();
    await plugin(host.bb);
    expect(await host.bb.storage.kv.get("config")).toEqual(expected);
    expect(await host.harness.behavior.callRpc("config.get", null)).toEqual(
      expected,
    );
    await host.harness.lifecycle.reload(plugin);
    expect(await host.harness.behavior.callRpc("config.get", null)).toEqual(
      expected,
    );
  });

  it("reads and updates one full config record through RPC and CLI", async () => {
    const dataDir = await mkdtemp(
      path.join(tmpdir(), "bb-account-pool-config-"),
    );
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    await testPool()(host.bb);
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });

    expect(
      accountPoolConfigSchema.parse(
        await host.harness.behavior.callRpc("config.get", null),
      ),
    ).toEqual(accountPoolConfigSchema.parse({}));
    const cliGet = await host.harness.behavior.runCli(["config"]);
    expect(cliGet.exitCode).toBe(0);
    expect(cliGet.stdout).toContain(
      "anthropicUpstreamBaseUrl: https://api.anthropic.com",
    );
    expect(cliGet.stdout).toContain(
      "codexUpstreamBaseUrl: https://chatgpt.com/backend-api/codex",
    );
    expect(cliGet.stdout).toContain("switchThreshold: 0.98");

    const cliSet = await host.harness.behavior.runCli([
      "config",
      "set",
      "switchThreshold",
      "0.75",
    ]);
    expect(cliSet.exitCode).toBe(0);
    expect(cliSet.stdout).toContain("switchThreshold: 0.75");
    const updated = accountPoolConfigSchema.parse(
      await host.harness.behavior.callRpc("config.set", {
        anthropicUpstreamBaseUrl: "http://127.0.0.1:9000",
      }),
    );
    expect(updated).toEqual({
      anthropicUpstreamBaseUrl: "http://127.0.0.1:9000",
      codexUpstreamBaseUrl: "https://chatgpt.com/backend-api/codex",
      switchThreshold: 0.75,
      accountSelection: "stay",
      parentMode: "proxy",
    });
    expect(
      accountPoolConfigSchema.parse(await host.bb.storage.kv.get("config")),
    ).toEqual(updated);
    expect(host.harness.inspection.realtimeSignals).toContainEqual({
      channel: "config-changed",
      payload: {},
    });
  });

  it.each([
    {
      path: "images/generations",
      request: { prompt: "A fox astronaut", images: [] },
      result: { data: [{ b64_json: "generated-image" }] },
    },
    {
      path: "images/edits",
      request: { prompt: "A fox astronaut", images: [] },
      result: { data: [{ b64_json: "generated-image" }] },
    },
    {
      path: "alpha/search",
      request: {
        id: "search-1",
        model: "gpt-5.5",
        commands: { search_query: [{ q: "bb account pooler" }] },
      },
      result: { encrypted_output: "encrypted-search-output" },
    },
  ])(
    "routes native Codex $path with pool authentication",
    async ({ path, request, result }) => {
      const requests: Request[] = [];
      const fixture = await createOAuthRequestFixture(
        "codex",
        async (input, init) => {
          requests.push(new Request(input, init));
          return Response.json(result);
        },
        Date.now,
      );
      const route = `/v1/${path}`;
      const body = JSON.stringify(request);
      const denied = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        route,
        { body },
      );
      expect(denied.status).toBe(401);
      expect(requests).toHaveLength(0);
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        route,
        {
          headers: {
            "content-type": "application/json",
            "x-bb-account-pool-token": fixture.key,
            authorization: "Bearer local-token",
          },
          body,
        },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(result);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe(`https://upstream.example/${path}`);
      expect(requests[0]?.headers.get("authorization")).toBe(
        "Bearer oauth-old",
      );
      expect(requests[0]?.headers.get("chatgpt-account-id")).toBe(
        "chatgpt-account",
      );
      expect(requests[0]?.headers.has("x-bb-account-pool-token")).toBe(false);
      expect(await requests[0]?.text()).toBe(body);
    },
  );

  it("refreshes and routes Codex HTTP sessions by provider", async () => {
    const seen: Array<{
      path: string;
      authorization: string | undefined;
      accountId: string | undefined;
      body: string;
    }> = [];
    const modelRequests: string[] = [];
    let responseNumber = 0;
    let planType: unknown = "pro";
    const futureToken = `header.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1_000) + 3_600 })).toString("base64url")}.signature`;
    const upstream = await startUpstream(async (request, response) => {
      const body = (await readRequestBody(request)).toString("utf8");
      if (request.url === "/oauth") {
        const parsed = z
          .object({
            client_id: z.literal("app_EMoamEEZ73f0CkXaXp7hrann"),
            grant_type: z.literal("refresh_token"),
            refresh_token: z.string(),
          })
          .parse(JSON.parse(body));
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            access_token: futureToken,
            refresh_token: `next-${parsed.refresh_token}`,
            id_token: "next-id-token",
          }),
        );
        return;
      }
      if (request.url === "/usage") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            plan_type: planType,
            rate_limit: {
              allowed: true,
              limit_reached: false,
              primary_window: {
                used_percent: 48,
                limit_window_seconds: 604_800,
                reset_after_seconds: 180_092,
                reset_at: 4_102_452_000,
              },
              secondary_window: null,
            },
          }),
        );
        return;
      }
      if (request.url === "/models") {
        modelRequests.push(
          request.headers["chatgpt-account-id"]?.toString() ?? "",
        );
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"data":[]}');
        return;
      }
      responseNumber += 1;
      seen.push({
        path: request.url ?? "",
        authorization: request.headers.authorization,
        accountId: z
          .string()
          .optional()
          .parse(request.headers["chatgpt-account-id"]),
        body,
      });
      if (responseNumber === 1) {
        response.writeHead(200, {
          "content-type": "application/json",
          "x-codex-primary-used-percent": "25",
          "x-codex-primary-window-minutes": "300",
          "x-codex-primary-reset-after-seconds": "3600",
          "x-codex-secondary-used-percent": "40",
          "x-codex-secondary-window-minutes": "10080",
          "x-codex-secondary-reset-after-seconds": "86400",
        });
        response.end('{"id":"http-response"}');
        return;
      }
      if (responseNumber === 2) {
        response.writeHead(429, {
          "content-type": "application/json",
          "x-codex-secondary-used-percent": "100",
        });
        response.end('{"error":{"message":"quota exhausted"}}');
        return;
      }
      const id = `response-${responseNumber}`;
      response.writeHead(200, {
        "content-type": "text/event-stream",
      });
      response.end(
        `event: response.created\ndata: ${JSON.stringify({
          type: "response.created",
          response: { id },
        })}\n\nevent: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id,
            output: [{ type: "message", id: `message-${responseNumber}` }],
          },
        })}\n\ndata: [DONE]\n\n`,
      );
    });
    cleanups.push(upstream.close);
    const dataDir = await mkdtemp(
      path.join(tmpdir(), "bb-account-pool-codex-"),
    );
    let signedIn = 0;
    const codexLogin = async (): Promise<ExistingCodexLogin> => {
      signedIn += 1;
      return {
        accessToken: "expired-token",
        refreshToken: `refresh-${signedIn}`,
        idToken: "id-token",
        accountId: `chatgpt-account-${signedIn}`,
        email: `codex-${signedIn}@example.com`,
        expiresAt: Date.now() - 1,
      };
    };
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    await host.bb.storage.kv.set("config", {
      anthropicUpstreamBaseUrl: upstream.url,
      codexUpstreamBaseUrl: upstream.url,
    });
    await testPool({
      codexRefreshUrl: `${upstream.url}/oauth`,
      codexUsageUrl: `${upstream.url}/usage`,
      usageUrl: "data:application/json,{}",
    })(host.bb);
    const service = host.harness.behavior.runService("hub");
    cleanups.push(async () => {
      service.controller.abort();
      await service.done;
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    await vi.waitFor(async () => {
      expect(
        statusSchema.parse(
          await host.harness.behavior.callRpc("status.get", null),
        ).accepting,
      ).toBe(true);
    });
    await host.harness.behavior.callRpc("account.add", {
      provider: "claude",
      apiKey: "claude-key",
      label: "Claude first",
      priority: 0,
    });
    await addExistingAccount({ host, logins: { codexLogin } }, "codex");
    await addExistingAccount({ host, logins: { codexLogin } }, "codex");
    const accountTable = await host.harness.behavior.runCli([
      "account",
      "list",
    ]);
    expect(accountTable.stdout).toContain("Provider");
    expect(accountTable.stdout).toContain("codex");
    expect(accountTable.stdout).toContain("7d=48% 2100-01-01T02:00:00.000Z");
    expect(accountTable.stdout).not.toContain("5h=");
    const codexAccount = statusSchema
      .parse(await host.harness.behavior.callRpc("status.get", null))
      .accounts.find((account) => account.provider === "codex")!;
    expect(codexAccount.subscriptionType).toBe("pro");
    for (const [reportedPlan, expectedPlan] of [
      ["pro", "pro"],
      ["plus", "plus"],
      [undefined, "plus"],
      [null, "plus"],
      [123, "plus"],
      ["", "plus"],
    ]) {
      planType = reportedPlan;
      expect(
        await host.harness.behavior.callRpc("provider-usage.v1.getResource", {
          resourceId: codexAccount.id,
          refresh: true,
        }),
      ).toMatchObject({
        usage: {
          status: "ok",
          plan: { id: expectedPlan, multiplier: null },
          planLabel: expectedPlan === "pro" ? "Pro" : "Plus",
          windows: [expect.objectContaining({ usedPercent: 48 })],
        },
      });
    }

    const routed = await resolveCodexToken(host);
    expect(routed.baseUrl).toBe("/api/v1/plugins/account-pool/http/v1");
    await expect(
      host.harness.behavior.resolveProviderEnvHealth("codex", {
        hostId: "host-one",
      }),
    ).resolves.toEqual({
      label: "Proxied",
      statusMessage: "Credentials are provided by the Account Pooler hub.",
    });
    const httpResponse = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/responses",
      {
        headers: {
          authorization: "Bearer local-codex-token",
          "x-bb-account-pool-token": routed.token,
          "content-type": "application/json",
          "openai-beta": "responses=experimental",
        },
        body: JSON.stringify({ model: "gpt-5", input: [] }),
      },
    );
    expect(httpResponse.status).toBe(200);
    expect(await httpResponse.json()).toEqual({ id: "http-response" });
    const modelsResponse = await host.harness.behavior.fetchHttp(
      "GET",
      "/v1/models",
      {
        headers: { "x-bb-account-pool-token": routed.token },
      },
    );
    expect(await modelsResponse.json()).toEqual({ data: [] });
    expect(modelRequests).toHaveLength(1);
    expect(modelRequests[0]).toMatch(/^chatgpt-account-[12]$/u);
    expect(seen[0]).toMatchObject({
      path: "/responses",
      authorization: `Bearer ${futureToken}`,
      accountId: "chatgpt-account-1",
    });
    const postResponses = (input: unknown[]) =>
      host.harness.behavior.fetchHttp("POST", "/v1/responses", {
        headers: {
          authorization: "Bearer local-codex-token",
          "x-bb-account-pool-token": routed.token,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "gpt-5", input }),
      });
    const first = await postResponses([
      { type: "message", id: "prefix" },
      { type: "message", id: "delta-one" },
    ]);
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('"type":"response.completed"');
    const second = await postResponses([
      { type: "message", id: "prefix" },
      { type: "message", id: "delta-one" },
      { type: "message", id: "message-3" },
      { type: "message", id: "delta-two" },
    ]);
    expect(second.status).toBe(200);
    await second.text();
    expect(seen[1]?.accountId).not.toBe(seen[2]?.accountId);
    expect(seen[2]?.accountId).toBe(seen[3]?.accountId);
    expect(JSON.parse(seen[3]?.body ?? "{}").input).toEqual([
      { type: "message", id: "prefix" },
      { type: "message", id: "delta-one" },
      { type: "message", id: "message-3" },
      { type: "message", id: "delta-two" },
    ]);
    const status = statusSchema.parse(
      await host.harness.behavior.callRpc("status.get", null),
    );
    const firstCodex = status.accounts.find(
      (account) => account.codexAccountId === "chatgpt-account-1",
    );
    expect(seen[1]?.accountId).toBe("chatgpt-account-1");
    expect(firstCodex).toMatchObject({
      provider: "codex",
      status: "exhausted",
      familyWeekly: { other: null },
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 300,
          utilization: 0.25,
          status: null,
          source: "header",
        },
        {
          slot: "secondary",
          windowMinutes: 10_080,
          utilization: 1,
          status: "rejected",
          source: "header",
        },
      ],
    });
    expect(
      status.accounts.find(
        (account) => account.codexAccountId === seen[2]?.accountId,
      ),
    ).toMatchObject({
      provider: "codex",
      status: "ready",
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 10_080,
          utilization: 0.48,
          status: "allowed",
          source: "usage",
        },
      ],
    });
    const secondCodex = status.accounts.find(
      (account) =>
        account.provider === "codex" && account.id !== firstCodex?.id,
    );
    if (secondCodex === undefined) throw new Error("Missing second account.");
    await host.harness.behavior.callRpc("account.disable", {
      id: secondCodex.id,
    });
    const blocked = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/responses",
      {
        headers: { "x-bb-account-pool-token": routed.token },
        body: JSON.stringify({ model: "gpt-5", input: [] }),
      },
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(80_000);
    const secret = accountSecretSchema.parse(
      JSON.parse(
        await fs.readFile(
          path.join(
            host.bb.storage.experimental_directory(),
            "accounts",
            `account-${firstCodex?.id}.json`,
          ),
          "utf8",
        ),
      ),
    );
    expect(secret).toMatchObject({
      accessToken: futureToken,
      refreshToken: "next-refresh-1",
      idToken: "next-id-token",
    });
  });

  it("cancels a Codex upstream read when the HTTP client aborts", async () => {
    const dataDir = await mkdtemp(
      path.join(tmpdir(), "bb-account-pool-codex-cancel-"),
    );
    let upstreamReadCanceled = false;
    const upstreamFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      if (String(input) === CODEX_USAGE_STUB_URL) return Response.json({});
      const signal = init?.signal;
      if (signal === undefined || signal === null) {
        throw new Error("Expected the upstream request to carry a signal.");
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'event: response.created\ndata: {"type":"response.created","response":{"id":"streaming"}}\n\n',
            ),
          );
          signal.addEventListener(
            "abort",
            () => {
              upstreamReadCanceled = true;
              controller.error(signal.reason);
            },
            { once: true },
          );
        },
      });
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    await host.bb.storage.kv.set("config", {
      codexUpstreamBaseUrl: "https://example.com",
    });
    await testPool({
      fetch: upstreamFetch,
      codexUsageUrl: CODEX_USAGE_STUB_URL,
    })(host.bb);
    const service = host.harness.behavior.runService("hub");
    cleanups.push(async () => {
      service.controller.abort();
      await service.done;
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    await vi.waitFor(async () => {
      expect(
        statusSchema.parse(
          await host.harness.behavior.callRpc("status.get", null),
        ).accepting,
      ).toBe(true);
    });
    await addExistingAccount(
      {
        host,
        logins: {
          codexLogin: async () => ({
            accessToken: "access",
            refreshToken: "refresh",
            idToken: null,
            accountId: "account",
            email: null,
            expiresAt: null,
          }),
        },
      },
      "codex",
    );
    const { token } = await resolveCodexToken(host);
    const client = new AbortController();
    const response = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/responses",
      {
        headers: {
          "x-bb-account-pool-token": token,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "gpt-5", input: [] }),
        signal: client.signal,
      },
    );
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("Expected a streaming body.");
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("response.created");
    client.abort(new Error("interrupted"));
    await reader.cancel().catch(() => undefined);
    await vi.waitFor(async () => {
      expect(upstreamReadCanceled).toBe(true);
      expect(
        statusSchema.parse(
          await host.harness.behavior.callRpc("status.get", null),
        ).inFlight,
      ).toBe(0);
    });
  });

  it("prunes token files for unenrolled hosts on startup and status", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bb-pool-prune-"));
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    const secretDir = path.join(
      host.bb.storage.experimental_directory(),
      "accounts",
    );
    const seededTokens = new HubTokenStore(secretDir);
    await seededTokens.initialize();
    await seededTokens.forHost("host-gone");
    const goneTokenFile = path.join(secretDir, "hub-token-host-gone.json");
    await expect(fs.access(goneTokenFile)).resolves.toBeUndefined();
    await testPool()(host.bb);
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    await expect(fs.access(goneTokenFile)).rejects.toThrow();
    await host.harness.behavior.callRpc("account.add", {
      provider: "claude",
      apiKey: "sk-account",
      label: null,
      priority: 100,
    });
    await resolveToken(host, "host-two", "thread-two");
    const hostTwoTokenFile = path.join(secretDir, "hub-token-host-two.json");
    await expect(fs.access(hostTwoTokenFile)).resolves.toBeUndefined();
    host.harness.sdk.stub("hosts.list", async () => [
      { id: "host-one", name: "One" },
    ]);
    const status = statusSchema.parse(
      await host.harness.behavior.callRpc("status.get", null),
    );
    expect(status.hosts).toEqual([]);
    await expect(fs.access(hostTwoTokenFile)).rejects.toThrow();
  });

  it("moves account and machine-token files out of secrets/accounts once and fails over across them", async () => {
    const keys: string[] = [];
    const upstream = await startUpstream((request, response) => {
      const key = request.headers["x-api-key"]?.toString() ?? "";
      keys.push(key);
      if (key === "sk-one") {
        response.writeHead(429, {
          "content-type": "application/json",
          "anthropic-ratelimit-unified-5h-status": "rejected",
          "anthropic-ratelimit-unified-5h-reset": "4102444800",
        });
        response.end('{"rejected":true}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ servedBy: key }));
    });
    cleanups.push(upstream.close);
    const dataDir = await mkdtemp(path.join(tmpdir(), "bb-pool-move-"));
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    await host.bb.storage.kv.set("config", {
      anthropicUpstreamBaseUrl: upstream.url,
      codexUpstreamBaseUrl: upstream.url,
    });
    const legacyDir = path.join(
      dataDir,
      "plugins",
      "account-pool",
      "secrets",
      "accounts",
    );
    const legacyAccounts = new AccountStore(host.bb.storage.kv, legacyDir);
    for (const [index, apiKey] of ["sk-one", "sk-two", "sk-three"].entries()) {
      await legacyAccounts.add(
        {
          provider: "claude",
          kind: "api-key",
          label: apiKey,
          email: null,
          accountUuid: null,
          subscriptionType: null,
          rateLimitTier: null,
          enabled: true,
          priority: 100 + index,
        },
        { kind: "api-key", apiKey },
      );
    }
    const legacyTokens = new HubTokenStore(legacyDir);
    const machineToken = await legacyTokens.forHost("host-one");
    const readFiles = async (dir: string) =>
      Object.fromEntries(
        await Promise.all(
          (await fs.readdir(dir)).map(async (name) => {
            const file = path.join(dir, name);
            const [content, stat] = await Promise.all([
              fs.readFile(file, "utf8"),
              fs.stat(file),
            ]);
            return [name, { content, mode: stat.mode & 0o777 }] as const;
          }),
        ),
      );
    const legacyFiles = await readFiles(legacyDir);
    expect(Object.keys(legacyFiles)).toHaveLength(4);

    const plugin = testPool({
      usageUrl: "data:application/json,{}",
    });
    await plugin(host.bb);
    const accountsDir = path.join(
      host.bb.storage.experimental_directory(),
      "accounts",
    );
    await expect(fs.access(legacyDir)).rejects.toThrow();
    expect(await readFiles(accountsDir)).toEqual(legacyFiles);
    if (process.platform !== "win32") {
      expect(
        Object.values(legacyFiles).every((file) => file.mode === 0o600),
      ).toBe(true);
      expect((await fs.stat(accountsDir)).mode & 0o777).toBe(0o700);
    }

    const reloaded = await host.harness.lifecycle.reload(plugin);
    cleanups.push(() => reloaded.harness.lifecycle.dispose());
    expect(await readFiles(accountsDir)).toEqual(legacyFiles);

    const service = reloaded.harness.behavior.runService("hub");
    cleanups.push(async () => {
      service.controller.abort();
      await service.done;
    });
    await vi.waitFor(async () => {
      expect(
        statusSchema.parse(
          await reloaded.harness.behavior.callRpc("status.get", null),
        ).accepting,
      ).toBe(true);
    });
    expect(await resolveToken(reloaded)).toBe(machineToken);
    const response = await reloaded.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(machineToken), body: "{}" },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ servedBy: "sk-two" });
    expect(keys).toEqual(["sk-one", "sk-two"]);
  });

  it("uses a single-process token cache and throttles last-use file writes", async () => {
    let now = 1_000;
    const dataDir = await mkdtemp(path.join(tmpdir(), "bb-pool-tokens-"));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const tokens = new HubTokenStore(dataDir, () => now);
    await tokens.initialize();
    const token = await tokens.forHost("host-one");
    const tokenFile = path.join(dataDir, "hub-token-host-one.json");
    await fs.writeFile(
      tokenFile,
      `${JSON.stringify({
        hostId: "host-one",
        value: "A".repeat(43),
        mintedAt: now,
        lastUsedAt: null,
        previous: [],
      })}\n`,
    );
    const writeFile = vi.spyOn(fs, "writeFile");
    try {
      expect(await tokens.authenticate(token)).toBe("host-one");
      now += 30_000;
      expect(await tokens.authenticate(token)).toBe("host-one");
      expect(await tokens.authenticate("A".repeat(43))).toBeNull();
      expect(writeFile).toHaveBeenCalledTimes(1);
      now += 30_000;
      expect(await tokens.authenticate(token)).toBe("host-one");
      expect(writeFile).toHaveBeenCalledTimes(2);
    } finally {
      writeFile.mockRestore();
    }
  });

  it("forwards the next request after adding the first account through the CLI", async () => {
    let forwarded = 0;
    const upstream = await startUpstream(async (request, response) => {
      forwarded += 1;
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"forwarded":true}');
    });
    cleanups.push(upstream.close);
    const dataDir = await mkdtemp(
      path.join(tmpdir(), "bb-account-pool-empty-"),
    );
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    await host.bb.storage.kv.set("config", {
      anthropicUpstreamBaseUrl: upstream.url,
    });
    await testPool()(host.bb);
    const service = host.harness.behavior.runService("hub");
    cleanups.push(async () => {
      service.controller.abort();
      await service.done;
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    const statusResult = await host.harness.behavior.runCli([
      "status",
      "--json",
    ]);
    const status = statusReportSchema.parse(JSON.parse(statusResult.stdout));
    expect(status.accepting).toBe(true);
    expect(status.hosts).toEqual([]);
    expect(
      await host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: "thread-empty",
        projectId: "project-one",
        hostId: "host-one",
      }),
    ).toEqual([]);
    await expect(
      host.harness.behavior.resolveProviderEnvHealth("claude-code", {
        hostId: "host-one",
      }),
    ).resolves.toBeNull();
    await host.harness.behavior.runService("accounts").done;
    expect(host.harness.inspection.needsConfigurationMessages).toEqual([
      "Add and enable a Claude or Codex account with `bb pool account add`.",
    ]);
    const hello = helloResponse();
    expect(hello.status).toBe(200);
    const added = await host.harness.behavior.runCli([
      "account",
      "add",
      "--provider",
      "claude",
      "--api-key",
      "sk-cli-secret",
      "--label",
      "CLI account",
      "--priority",
      "7",
    ]);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).not.toContain("sk-cli-secret");
    expect(added.stdout).not.toContain("reload");
    const key = await resolveToken(host, "host-one", "thread-empty");
    const forwardedResponse = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(key), body: "{}" },
    );
    expect(forwardedResponse.status).toBe(200);
    expect(await forwardedResponse.text()).toBe('{"forwarded":true}');
    expect(forwarded).toBe(1);
  });

  it("exposes every account CLI operation", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    const help = await fixture.host.harness.behavior.runCli([
      "account",
      "add",
      "--help",
    ]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("--login");
    expect(help.stdout).toContain("account login-complete");
    expect(help.stdout).toContain("--api-key-stdin");
    expect(help.stdout).toContain("Unsafe: exposes the key");
    const loginCompleteHelp = await fixture.host.harness.behavior.runCli([
      "account",
      "login-complete",
      "--help",
    ]);
    expect(loginCompleteHelp.exitCode).toBe(0);
    expect(loginCompleteHelp.stdout).toContain("--code-stdin");
    const topLevelHelp = await fixture.host.harness.behavior.runCli(["--help"]);
    expect(topLevelHelp.exitCode).toBe(0);
    expect(topLevelHelp.stdout).toContain("bb pool account refresh");
    expect(topLevelHelp.stdout).toContain("bb pool account login-poll");
    const refreshHelp = await fixture.host.harness.behavior.runCli([
      "account",
      "refresh",
      "--help",
    ]);
    expect(refreshHelp.exitCode).toBe(0);
    expect(refreshHelp.stdout).toContain("bb pool account refresh <id>");
    const list = await fixture.host.harness.behavior.runCli([
      "account",
      "list",
      "--json",
    ]);
    const listed = z
      .object({ accounts: z.array(accountSummarySchema) })
      .strict()
      .parse(JSON.parse(list.stdout));
    const account = listed.accounts[0];
    if (account === undefined) throw new Error("CLI account was not listed.");
    expect(account).toMatchObject({ label: "Claude API key", priority: 100 });
    expect(
      await fixture.host.harness.behavior.runCli([
        "account",
        "refresh",
        account.id,
      ]),
    ).toMatchObject({ exitCode: 0 });
    const refreshedAsJson = await fixture.host.harness.behavior.runCli([
      "account",
      "refresh",
      account.id,
      "--json",
    ]);
    expect(refreshedAsJson.exitCode).toBe(0);
    expect(JSON.parse(refreshedAsJson.stdout)).toMatchObject({
      ok: true,
      account: { id: account.id },
    });
    const configAsJson = await fixture.host.harness.behavior.runCli([
      "config",
      "--json",
    ]);
    expect(configAsJson.exitCode).toBe(0);
    expect(JSON.parse(configAsJson.stdout)).toMatchObject({
      ok: true,
      config: { switchThreshold: expect.any(Number) },
    });
    expect(
      (
        await fixture.host.harness.behavior.runCli([
          "account",
          "disable",
          account.id,
        ])
      ).exitCode,
    ).toBe(0);
    expect(
      z
        .array(accountSummarySchema)
        .parse(
          await fixture.host.harness.behavior.callRpc("account.list", null),
        )[0]?.status,
    ).toBe("disabled");
    expect(
      (
        await fixture.host.harness.behavior.runCli([
          "account",
          "enable",
          account.id,
        ])
      ).exitCode,
    ).toBe(0);
    const publicStatus = statusReportSchema.parse(
      JSON.parse(
        (await fixture.host.harness.behavior.runCli(["status", "--json"]))
          .stdout,
      ),
    );
    expect(publicStatus.accepting).toBe(true);
    expect(publicStatus.hosts).toEqual([
      expect.objectContaining({ hostId: "host-one", hostName: "One" }),
    ]);
    expect(publicStatus).not.toHaveProperty("hubKey");
    expect(JSON.stringify(publicStatus)).not.toContain(fixture.key);
    const counted = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages/count_tokens",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    expect(counted.status).toBe(200);
    expect(await counted.text()).toBe("{}");
    expect(
      (
        await fixture.host.harness.behavior.runCli([
          "account",
          "remove",
          account.id,
        ])
      ).exitCode,
    ).toBe(0);
    expect(
      await fixture.host.harness.behavior.callRpc("account.list", null),
    ).toEqual([]);
  });

  it("refuses unusable pool invocations instead of guessing", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "bb-account-pool-cli-"));
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    await testPool()(host.bb);
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    const run = (argv: string[], ctx?: { threadId: string }) =>
      host.harness.behavior.runCli(argv, ctx);

    const strayArgument = await run(["status", "everything"]);
    expect(strayArgument.exitCode).toBe(1);
    expect(strayArgument.stderr).toContain("unexpected argument 'everything'");

    const allMissing = await run(["account", "login-complete"]);
    expect(allMissing.exitCode).toBe(1);
    expect(allMissing.stderr).toContain(
      "missing required options: --session, --code",
    );

    const stdinFlag = await run([
      "account",
      "login-complete",
      "--session",
      "11111111-1111-4111-8111-111111111111",
      "--code-stdin",
    ]);
    expect(stdinFlag.exitCode).toBe(1);
    expect(stdinFlag.stderr).toContain(
      "--code-stdin is read by the bb CLI, which rewrites it to --code <value>",
    );

    const badProvider = await run([
      "account",
      "add",
      "--provider",
      "gemini",
      "--login",
    ]);
    expect(badProvider.exitCode).toBe(1);
    expect(badProvider.stderr).toContain(
      "invalid value 'gemini' for --provider. Expected one of: claude, codex",
    );

    const conflicting = await run([
      "account",
      "add",
      "--provider",
      "claude",
      "--api-key",
      "sk-conflict",
      "--login",
    ]);
    expect(conflicting.exitCode).toBe(1);
    expect(conflicting.stderr).toContain(
      "--login and --api-key cannot be combined",
    );

    const removedImport = await run([
      "account",
      "add",
      "--provider",
      "claude",
      "--import",
    ]);
    expect(removedImport.exitCode).toBe(1);
    expect(removedImport.stderr).toContain("--import");

    const jsonEnvelope = await run([
      "account",
      "add",
      "--provider",
      "claude",
      "--json",
    ]);
    expect(jsonEnvelope.exitCode).toBe(1);
    expect(JSON.parse(jsonEnvelope.stdout)).toEqual({
      ok: false,
      error: {
        code: "missing_required",
        message: "missing required options: one of --login, --api-key",
        hint: expect.stringContaining("bb pool account add"),
      },
    });
    expect(jsonEnvelope.stderr).toContain(
      "missing required options: one of --login, --api-key",
    );

    const bypassWithoutThread = await run(["bypass"], {
      threadId: "thread-seven",
    });
    expect(bypassWithoutThread.exitCode).toBe(1);
    expect(bypassWithoutThread.stderr).toContain(
      "This thread is thread-seven; re-run with bb pool bypass thread-seven",
    );
  });

  it("exposes manual Claude login over RPC and the two-step CLI", async () => {
    const tokenBodies: object[] = [];
    const oauth = await startUpstream(async (request, response) => {
      if (request.url === "/token") {
        tokenBodies.push(
          JSON.parse((await readRequestBody(request)).toString()),
        );
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            access_token: "login-access",
            refresh_token: "login-refresh",
            expires_in: 3600,
          }),
        );
        return;
      }
      if (request.url === "/profile") {
        expect(request.headers.authorization).toBe("Bearer login-access");
        expect(request.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            account: {
              uuid: "22222222-2222-4222-8222-222222222222",
              email: "login@example.com",
              display_name: "Logged-in Claude",
              has_claude_pro: true,
              rate_limit_tier: "default_claude_pro",
            },
          }),
        );
        return;
      }
      response.statusCode = 404;
      response.end();
    });
    cleanups.push(oauth.close);
    const dataDir = await mkdtemp(path.join(tmpdir(), "bb-pool-login-rpc-"));
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    await testPool({
      oauthAuthorizeUrl: `${oauth.url}/authorize`,
      oauthTokenUrl: `${oauth.url}/token`,
      oauthProfileUrl: `${oauth.url}/profile`,
      usageUrl: "data:application/json,{}",
    })(host.bb);
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    const started = z
      .object({ sessionId: z.string().uuid(), authorizeUrl: z.string().url() })
      .strict()
      .parse(await host.harness.behavior.callRpc("login.start", NEW_ACCOUNT));
    const state = new URL(started.authorizeUrl).searchParams.get("state");
    if (state === null) throw new Error("Login start did not return state.");
    const account = accountSchema.parse(
      await host.harness.behavior.callRpc("login.complete", {
        sessionId: started.sessionId,
        pasted: `login-code#${state}`,
      }),
    );
    expect(account).toMatchObject({
      label: "Logged-in Claude",
      email: "login@example.com",
      subscriptionType: "pro",
      rateLimitTier: "default_claude_pro",
      kind: "oauth",
      enabled: true,
    });
    expect(tokenBodies).toHaveLength(1);
    expect(tokenBodies[0]).toMatchObject({
      code: "login-code",
      state,
      grant_type: "authorization_code",
      redirect_uri: "https://console.anthropic.com/oauth/code/callback",
      client_id: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
    });
    const secret = accountSecretSchema.parse(
      JSON.parse(
        await fs.readFile(
          path.join(
            host.bb.storage.experimental_directory(),
            "accounts",
            `account-${account.id}.json`,
          ),
          "utf8",
        ),
      ),
    );
    expect(secret).toMatchObject({
      kind: "oauth",
      accessToken: "login-access",
      refreshToken: "login-refresh",
    });
    expect(host.harness.inspection.realtimeSignals).toContainEqual({
      channel: "accounts-changed",
      payload: {},
    });

    const cliStarted = await host.harness.behavior.runCli([
      "account",
      "add",
      "--provider",
      "claude",
      "--login",
    ]);
    expect(cliStarted.exitCode).toBe(0);
    expect(cliStarted.stdout).toContain("Open this URL to sign in to Claude:");
    expect(cliStarted.stdout).toContain("account login-complete");
    expect(cliStarted.stdout).toContain("--code-stdin");
    const sessionId = cliStarted.stdout.match(/Session ID: ([0-9a-f-]+)/u)?.[1];
    const authorizeUrl = cliStarted.stdout.match(
      /Open this URL to sign in to Claude:\n([^\n]+)/u,
    )?.[1];
    if (sessionId === undefined || authorizeUrl === undefined) {
      throw new Error("CLI login start did not return its session and URL.");
    }
    const cliState = new URL(authorizeUrl).searchParams.get("state");
    if (cliState === null) throw new Error("CLI login start omitted state.");
    const cliCompleted = await host.harness.behavior.runCli([
      "account",
      "login-complete",
      "--session",
      sessionId,
      "--code",
      `cli-code#${cliState}`,
    ]);
    expect(cliCompleted).toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining("Signed in Logged-in Claude"),
    });
    expect(tokenBodies).toHaveLength(2);
    expect(tokenBodies[1]).toMatchObject({ code: "cli-code", state: cliState });
  });

  it("exposes Codex device login over RPC and the two-step CLI", async () => {
    let holdTokenPoll = false;
    let markTokenPollStarted: () => void = () => {};
    const tokenPollStarted = new Promise<void>((resolve) => {
      markTokenPollStarted = resolve;
    });
    let releaseTokenPoll: () => void = () => {};
    const tokenPollRelease = new Promise<void>((resolve) => {
      releaseTokenPoll = resolve;
    });
    const auth = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.setHeader("content-type", "application/json");
      if (request.url === "/api/accounts/deviceauth/usercode") {
        response.end(
          JSON.stringify({
            device_auth_id: "device-secret",
            user_code: "ABCD-1234",
            interval: "1",
            expires_in: 600,
          }),
        );
        return;
      }
      if (request.url === "/api/accounts/deviceauth/token") {
        if (holdTokenPoll) {
          markTokenPollStarted();
          await tokenPollRelease;
        }
        response.end(
          JSON.stringify({
            authorization_code: "authorization-secret",
            code_challenge: "challenge-secret",
            code_verifier: "verifier-secret",
          }),
        );
        return;
      }
      if (request.url === "/oauth/token") {
        response.end(
          JSON.stringify({
            access_token: testJwt({ exp: 2_000_000_000 }),
            refresh_token: "refresh-secret",
            id_token: testJwt({
              email: "codex@example.com",
              "https://api.openai.com/auth": {
                chatgpt_account_id: "chatgpt-account-1",
              },
            }),
          }),
        );
        return;
      }
      response.statusCode = 404;
      response.end("{}");
    });
    cleanups.push(auth.close);
    const dataDir = await mkdtemp(path.join(tmpdir(), "bb-pool-codex-login-"));
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    await testPool({
      codexAuthBaseUrl: auth.url,
      codexUsageUrl: EMPTY_USAGE_URL,
      usageUrl: "data:application/json,{}",
    })(host.bb);
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });

    const started = codexLoginStartSchema.parse(
      await host.harness.behavior.callRpc("codexLogin.start", NEW_ACCOUNT),
    );
    expect(started).toMatchObject({
      verificationUri: `${auth.url}/codex/device`,
      userCode: "ABCD-1234",
      intervalMs: 1_000,
    });
    expect(
      codexLoginPollSchema.parse(
        await host.harness.behavior.callRpc("codexLogin.poll", {
          sessionId: started.sessionId,
        }),
      ),
    ).toEqual({ status: "pending" });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const completed = codexLoginPollSchema.parse(
      await host.harness.behavior.callRpc("codexLogin.poll", {
        sessionId: started.sessionId,
      }),
    );
    expect(completed).toMatchObject({
      status: "complete",
      account: {
        provider: "codex",
        codexAccountId: "chatgpt-account-1",
        email: "codex@example.com",
      },
    });

    const cliStarted = await host.harness.behavior.runCli([
      "account",
      "add",
      "--provider",
      "codex",
      "--login",
    ]);
    expect(cliStarted).toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining("Open this URL to sign in to Codex:"),
    });
    expect(cliStarted.stdout).toContain("Enter this code: ABCD-1234");
    expect(cliStarted.stdout).toContain("account login-poll --session");
    const sessionId = cliStarted.stdout.match(/Session ID: ([0-9a-f-]+)/u)?.[1];
    if (sessionId === undefined) {
      throw new Error("Codex CLI login start omitted its session ID.");
    }
    const cliCompleted = await host.harness.behavior.runCli([
      "account",
      "login-poll",
      "--session",
      sessionId,
    ]);
    expect(cliCompleted).toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining("Signed in codex@example.com"),
    });
    const cancelledStart = await host.harness.behavior.runCli([
      "account",
      "add",
      "--provider",
      "codex",
      "--login",
    ]);
    const cancelledSessionId = cancelledStart.stdout.match(
      /Session ID: ([0-9a-f-]+)/u,
    )?.[1];
    if (cancelledSessionId === undefined) {
      throw new Error("Codex CLI login start omitted its session ID.");
    }
    holdTokenPoll = true;
    const controller = new AbortController();
    const cancelledPoll = host.harness.behavior.runCli(
      ["account", "login-poll", "--session", cancelledSessionId],
      { signal: controller.signal },
    );
    await tokenPollStarted;
    controller.abort(new Error("cancelled by test"));
    expect(
      codexLoginPollSchema.parse(
        await host.harness.behavior.callRpc("codexLogin.poll", {
          sessionId: cancelledSessionId,
        }),
      ),
    ).toEqual({
      status: "error",
      message: "Login session was not found. Start again.",
    });
    releaseTokenPoll();
    expect(await cancelledPoll).toMatchObject({ exitCode: 1 });
    expect(host.harness.inspection.logEntries.join("\n")).not.toMatch(
      /device-secret|ABCD-1234|authorization-secret|verifier-secret|refresh-secret/u,
    );
  });

  it("resolves distinct secret machine tokens and honors per-thread bypass", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    const first = await fixture.host.harness.behavior.resolveProviderEnv(
      "claude-code",
      {
        threadId: "thread-one",
        projectId: "project-one",
        hostId: "host-one",
      },
    );
    expect(first).toEqual([
      {
        name: "ANTHROPIC_BASE_URL",
        value: { serverPath: "/api/v1/plugins/account-pool/http" },
        reason: "Routed through the Account Pooler hub",
        recordValue: true,
      },
      {
        name: "ANTHROPIC_AUTH_TOKEN",
        value: fixture.key,
        reason: "Account Pooler hub token for this machine",
      },
      {
        name: "ANTHROPIC_CUSTOM_HEADERS",
        value: `x-bb-account-pool-token: ${fixture.key}`,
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
        value: {
          serverPath: "/api/v1/plugins/account-pool/http/claude/v1/models",
        },
        reason:
          "Claude Code lists only its cached models behind a custom base URL; bb lists the pooled accounts' models from the hub",
        recordValue: true,
      },
      {
        name: "BB_ACCOUNT_POOL_PARENT_URL",
        value: { serverPath: "/api/v1/plugins/account-pool/http" },
        reason: "Account Pooler hub for nested bb servers on this machine",
        recordValue: true,
      },
      {
        name: "BB_ACCOUNT_POOL_PARENT_TOKEN",
        value: fixture.key,
        reason: "Account Pooler hub token for this machine",
      },
    ]);
    const remoteHostRequest = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: {
          authorization: "Bearer remote-machine-host-key",
          "x-bb-account-pool-token": fixture.key,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "claude-opus-4", messages: [] }),
      },
    );
    expect(remoteHostRequest.status).toBe(200);
    await remoteHostRequest.text();
    await expect(
      fixture.host.harness.behavior.resolveProviderEnvHealth("claude-code", {
        hostId: "host-one",
      }),
    ).resolves.toEqual({
      label: "Proxied",
      statusMessage: "Credentials are provided by the Account Pooler hub.",
    });
    const secondToken = await resolveToken(
      fixture.host,
      "host-two",
      "thread-two",
    );
    expect(secondToken).not.toBe(fixture.key);
    expect(
      await fixture.host.harness.behavior.callRpc("bypass.set", {
        threadId: "thread-one",
        bypassed: true,
      }),
    ).toEqual({ threadId: "thread-one", bypassed: true });
    expect(
      await fixture.host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: "thread-one",
        projectId: "project-one",
        hostId: "host-one",
      }),
    ).toEqual([]);
    const off = await fixture.host.harness.behavior.runCli([
      "bypass",
      "thread-one",
      "--off",
    ]);
    expect(off.exitCode).toBe(0);
    expect(await resolveToken(fixture.host)).toBe(fixture.key);
  });

  it("lists Claude models through the hub with a pooled account's credentials", async () => {
    const seen: Array<{
      url: string | undefined;
      authorization: string | undefined;
    }> = [];
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      seen.push({
        url: request.url,
        authorization: request.headers.authorization,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"data":[],"has_more":false,"last_id":null}');
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: { claudeLogin: async () => claudeCredentials() },
    });
    const entries = await fixture.host.harness.behavior.resolveProviderEnv(
      "claude-code",
      { threadId: null, projectId: null, hostId: "host-one" },
    );
    const modelsUrl = entries.find(
      (entry) => entry.name === "BB_CLAUDE_MODELS_URL",
    )?.value;
    expect(modelsUrl).toEqual({
      serverPath: "/api/v1/plugins/account-pool/http/claude/v1/models",
    });

    const response = await fixture.host.harness.behavior.fetchHttp(
      "GET",
      "/claude/v1/models?limit=1000",
      {
        headers: {
          authorization: `Bearer ${fixture.key}`,
          "anthropic-version": "2023-06-01",
        },
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [],
      has_more: false,
      last_id: null,
    });
    expect(seen).toEqual([
      { url: "/v1/models?limit=1000", authorization: "Bearer oauth-access" },
    ]);
  });

  it("routes thread-less Codex model listing through the hub without recording a thread route", async () => {
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      provider: "codex",
      source: "oauth",
      options: {
        codexUsageUrl: EMPTY_USAGE_URL,
        codexLogin: async () => ({
          accessToken: "sk-codex",
          refreshToken: "refresh",
          idToken: null,
          accountId: "model-list-codex-account",
          email: null,
          expiresAt: Date.now() + 24 * 60 * 60 * 1_000,
        }),
        fetch: async () => Response.json({}),
      },
    });
    await fixture.host.bb.storage.kv.delete("retry-route:thread-codex");

    const entries = await fixture.host.harness.behavior.resolveProviderEnv(
      "codex",
      { threadId: null, projectId: null, hostId: "host-one" },
    );

    expect(entries.filter((entry) => entry.name.startsWith("CODEX_"))).toEqual([
      {
        name: "CODEX_OPENAI_BASE_URL",
        value: { serverPath: "/api/v1/plugins/account-pool/http/v1" },
        reason: "Routed through the Account Pooler hub",
        recordValue: true,
      },
      {
        name: "CODEX_POOL_AUTH_TOKEN",
        value: fixture.key,
        reason: "Account Pooler hub token for this machine",
      },
    ]);
    expect(await fixture.host.bb.storage.kv.list("retry-route:")).toEqual([]);
  });

  it("restores the 1-hour prompt cache only while a subscription account can serve Claude", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      options: { claudeLogin: async () => claudeCredentials() },
    });
    const cacheEntry = async () =>
      (
        await fixture.host.harness.behavior.resolveProviderEnv("claude-code", {
          threadId: "thread-one",
          projectId: "project-one",
          hostId: "host-one",
        })
      ).find((entry) => entry.name === "ENABLE_PROMPT_CACHING_1H");
    await expect(cacheEntry()).resolves.toBeUndefined();
    const subscription = accountSchema.parse(
      await addExistingAccount(fixture, "claude", {
        label: null,
        priority: 100,
      }),
    );
    await expect(cacheEntry()).resolves.toEqual({
      name: "ENABLE_PROMPT_CACHING_1H",
      value: "1",
      reason:
        "Claude Code uses a 5-minute prompt cache behind a custom base URL; subscription accounts get the 1-hour cache Claude Code uses for a direct subscription login",
      recordValue: true,
    });
    await fixture.host.harness.behavior.callRpc("account.disable", {
      id: subscription.id,
    });
    await expect(cacheEntry()).resolves.toBeUndefined();
  });

  it("withholds env and proxied health when an enabled account secret is missing", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    const accountSecretFile = path.join(
      fixture.host.bb.storage.experimental_directory(),
      "accounts",
      `account-${fixture.account.id}.json`,
    );
    await fs.rm(accountSecretFile);
    await expect(
      fixture.host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: "thread-without-secret",
        projectId: "project-one",
        hostId: "host-one",
      }),
    ).resolves.toEqual([]);
    await expect(
      fixture.host.harness.behavior.resolveProviderEnvHealth("claude-code", {
        hostId: "host-one",
      }),
    ).resolves.toBeNull();
  });

  it("rotates a machine token with a ten-minute grace window", async () => {
    let now = 1_000;
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      options: { now: () => now },
    });
    const first = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    expect(first.status).toBe(200);
    await first.text();
    now = 2_000;
    const rotate = await fixture.host.harness.behavior.runCli([
      "token",
      "rotate",
      "--machine",
      "One",
    ]);
    expect(rotate.exitCode).toBe(0);
    expect(rotate.stdout).not.toContain(fixture.key);
    const nextKey = await resolveToken(fixture.host);
    expect(nextKey).not.toBe(fixture.key);
    now += 9 * 60 * 1_000;
    const grace = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    expect(grace.status).toBe(200);
    await grace.text();
    now = 2_000 + 10 * 60 * 1_000 + 1;
    const expired = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    expect(expired.status).toBe(401);
    const current = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(nextKey), body: "{}" },
    );
    expect(current.status).toBe(200);
    await current.text();
    const tokenFile = path.join(
      fixture.host.bb.storage.experimental_directory(),
      "accounts",
      "hub-token-host-one.json",
    );
    expect(await fs.readFile(tokenFile, "utf8")).not.toContain(fixture.key);
    const status = statusSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.get", null),
    );
    expect(status.hosts).toEqual([
      {
        hostId: "host-one",
        hostName: "One",
        mintedAt: 2_000,
        lastUsedAt: now,
      },
    ]);
    expect(JSON.stringify(status)).not.toContain(fixture.key);
    expect(JSON.stringify(status)).not.toContain(nextKey);
  });

  it("reports routed threads without local login and logs them on disable", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    await resolveToken(fixture.host, "host-two", "thread-two");
    fixture.host.harness.sdk.stub(
      "system.providerStates",
      async ({ hostId }) => ({
        providers: [
          {
            providerId: "claude-code",
            status: hostId === "host-one" ? "unauthenticated" : "ready",
            planLabel: null,
          },
        ],
      }),
    );
    const routedThreads = routedThreadStatusListSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.routedThreads", null),
    );
    expect(routedThreads).toEqual([
      {
        threadId: "thread-one",
        hostId: "host-one",
        hostName: "One",
        routedAt: expect.any(Number),
        localClaudeStatus: "unauthenticated",
      },
    ]);
    fixture.host.harness.sdk.stub("plugins.list", async () => ({
      plugins: [{ id: "account-pool", enabled: false }],
    }));
    await fixture.host.harness.lifecycle.dispose();
    expect(fixture.host.harness.inspection.logEntries).toContainEqual({
      level: "warn",
      message:
        "Account Pooler disabled with 1 recently routed thread on machines without a local Claude login. Run bb pool status before disabling to inspect them.",
    });
  });

  it("does not fail disposal when disable inspection rejects", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    fixture.host.harness.sdk.stub("plugins.list", async () => {
      throw new Error("plugin list unavailable");
    });
    await expect(fixture.host.harness.lifecycle.dispose()).resolves.toBe(
      undefined,
    );
    expect(fixture.host.harness.inspection.logEntries).toContainEqual({
      level: "debug",
      message:
        "Account Pooler disable inspection skipped: plugin list unavailable",
    });
  });

  it("bounds disable inspection when provider states hang", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      options: { disposeTimeoutMs: 10 },
    });
    fixture.host.harness.sdk.stub("plugins.list", async () => ({
      plugins: [{ id: "account-pool", enabled: false }],
    }));
    fixture.host.harness.sdk.stub(
      "system.providerStates",
      () => new Promise(() => {}),
    );
    await expect(fixture.host.harness.lifecycle.dispose()).resolves.toBe(
      undefined,
    );
    expect(fixture.host.harness.inspection.logEntries).toContainEqual({
      level: "debug",
      message: "Account Pooler disable inspection timed out.",
    });
  });

  it("keeps proxied routed hosts visible in status", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    fixture.host.harness.sdk.stub("system.providerStates", async () => ({
      providers: [
        {
          providerId: "claude-code",
          status: "ready",
          planLabel: "Proxied",
        },
      ],
    }));
    const routedThreads = routedThreadStatusListSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.routedThreads", null),
    );
    expect(routedThreads).toEqual([
      {
        threadId: "thread-one",
        hostId: "host-one",
        hostName: "One",
        routedAt: expect.any(Number),
        localClaudeStatus: "proxied",
      },
    ]);
  });

  it("requires a machine token and forwards a streaming SSE response byte for byte", async () => {
    const seen: {
      url: string;
      authorization: string | undefined;
      clientApiKey: string | undefined;
      beta: string | undefined;
      version: string | undefined;
      userAgent: string | undefined;
      app: string | undefined;
      stainlessRetry: string | undefined;
      cookie: string | undefined;
      gateMachineId: string | undefined;
      forwarded: string | undefined;
      cfRay: string | undefined;
      body: Buffer;
    }[] = [];
    const first = Buffer.from('event: message_start\ndata: {"one":1}\n\n');
    const second = Buffer.from('event: message_stop\ndata: {"two":2}\n\n');
    const upstream = await startUpstream(async (request, response) => {
      seen.push({
        url: request.url ?? "",
        authorization: request.headers.authorization,
        clientApiKey: request.headers["x-api-key"]?.toString(),
        beta: request.headers["anthropic-beta"]?.toString(),
        version: request.headers["anthropic-version"]?.toString(),
        userAgent: request.headers["user-agent"]?.toString(),
        app: request.headers["x-app"]?.toString(),
        stainlessRetry: request.headers["x-stainless-retry-count"]?.toString(),
        cookie: request.headers.cookie,
        gateMachineId: request.headers["x-bb-gate-machine-id"]?.toString(),
        forwarded: request.headers.forwarded,
        cfRay: request.headers["cf-ray"]?.toString(),
        body: await readRequestBody(request),
      });
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "anthropic-ratelimit-unified-5h-utilization": "0.25",
        "anthropic-ratelimit-unified-5h-reset": "4102444800",
        "anthropic-ratelimit-unified-5h-status": "allowed",
        "anthropic-ratelimit-unified-7d-utilization": "0.5",
        "anthropic-ratelimit-unified-7d-reset": "4102448400",
        "anthropic-ratelimit-unified-7d-status": "allowed",
        "anthropic-ratelimit-unified-representative-claim": "claim-a",
        "anthropic-ratelimit-unified-status": "rejected",
        "anthropic-ratelimit-unified-overage-status": "rejected",
        "anthropic-ratelimit-unified-7d_oi-status": "rejected",
        "anthropic-ratelimit-unified-7d_oi-reset": "4102452000",
      });
      response.write(first);
      setTimeout(() => response.end(second), 60);
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: { claudeLogin: async () => claudeCredentials() },
    });
    const unauthorized = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: { "content-type": "application/json" }, body: "{}" },
    );
    expect(unauthorized.status).toBe(401);
    expect(seen).toHaveLength(0);
    const body = Buffer.from('{"model":"claude-fable-5","stream":true}');
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages?beta=true",
      {
        headers: {
          ...authHeaders(fixture.key),
          "x-api-key": "client-key-must-not-forward",
          "anthropic-beta": "feature-a,feature-b",
          "user-agent": "claude-code-test",
          "x-app": "cli",
          "x-stainless-retry-count": "2",
          cookie: "bb_session=browser-secret",
          "x-bb-gate-machine-id": "machine-stable-id",
          forwarded: "for=192.0.2.1",
          "cf-ray": "edge-request-id",
          "accept-encoding": "gzip",
        },
        body,
      },
    );
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("Expected an SSE response body.");
    const firstRead = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("First SSE chunk was buffered.")),
          30,
        ),
      ),
    ]);
    expect(firstRead.done).toBe(false);
    expect(Buffer.from(firstRead.value ?? []).equals(first)).toBe(true);
    const remaining: Buffer[] = [];
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      remaining.push(Buffer.from(chunk.value));
    }
    expect(
      Buffer.concat([Buffer.from(firstRead.value ?? []), ...remaining]),
    ).toEqual(Buffer.concat([first, second]));
    expect(seen).toEqual([
      {
        url: "/v1/messages?beta=true",
        authorization: "Bearer oauth-access",
        clientApiKey: undefined,
        beta: "feature-a,feature-b",
        version: "2023-06-01",
        userAgent: "claude-code-test",
        app: "cli",
        stainlessRetry: "2",
        cookie: undefined,
        gateMachineId: undefined,
        forwarded: undefined,
        cfRay: undefined,
        body,
      },
    ]);
    const accounts = z
      .array(accountSummarySchema)
      .parse(await fixture.host.harness.behavior.callRpc("account.list", null));
    expect(accounts[0]).toMatchObject({
      limitWindows: [
        {
          slot: "primary",
          windowMinutes: 300,
          utilization: 0.25,
          status: "allowed",
          source: "header",
        },
        {
          slot: "secondary",
          windowMinutes: 10_080,
          utilization: 0.5,
          status: "allowed",
          source: "header",
        },
      ],
      representativeClaim: "claim-a",
      familyWeekly: {
        fable: {
          utilization: null,
          resetAt: 4_102_452_000_000,
          status: "rejected",
          observedAt: expect.any(Number),
          source: "header",
        },
      },
    });
    expect(fixture.host.harness.inspection.registrations.httpRoutes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "HEAD",
          path: "/api/hello",
          auth: "none",
        }),
      ]),
    );
  });

  it("errors a failed non-SSE stream without appending an SSE frame", async () => {
    const partial = Buffer.from('{"partial":');
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.write(partial);
      setTimeout(() => response.destroy(new Error("upstream failed")), 30);
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("Expected a streaming body.");
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(Buffer.from(first.value ?? [])).toEqual(partial);
    await expect(reader.read()).rejects.toThrow();
  });

  it("applies config threshold changes live and rotates quota rejections", async () => {
    const keys: string[] = [];
    let requestNumber = 0;
    const upstream = await startUpstream((request, response) => {
      requestNumber += 1;
      keys.push(request.headers["x-api-key"]?.toString() ?? "");
      if (requestNumber === 1) {
        response.writeHead(200, {
          "content-type": "application/json",
          "anthropic-ratelimit-unified-5h-utilization": "0.75",
          "anthropic-ratelimit-unified-5h-reset": "4102444800",
          "anthropic-ratelimit-unified-5h-status": "allowed",
        });
        response.end('{"first":true}');
        return;
      }
      if (requestNumber === 2) {
        response.writeHead(429, {
          "content-type": "application/json",
          "anthropic-ratelimit-unified-5h-status": "rejected",
          "anthropic-ratelimit-unified-5h-reset": "4102444800",
        });
        response.end('{"rejected":true}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"rotated":true}');
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
    });
    await addApiAccount(fixture, "sk-two");
    await addApiAccount(fixture, "sk-three");
    const first = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
      },
    );
    expect(first.status).toBe(200);
    await first.text();
    expect(
      accountPoolConfigSchema.parse(
        await fixture.host.harness.behavior.callRpc("config.set", {
          switchThreshold: 0.7,
        }),
      ).switchThreshold,
    ).toBe(0.7);
    const rotated = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
      },
    );
    expect(rotated.status).toBe(200);
    expect(await rotated.text()).toBe('{"rotated":true}');
    expect(keys).toEqual(["sk-one", "sk-two", "sk-three"]);
  });

  it("reports the account new conversations start on as active after a failover", async () => {
    const upstream = await startUpstream((request, response) => {
      if (request.headers["x-api-key"] === "sk-one") {
        response.writeHead(429, {
          "content-type": "application/json",
          "anthropic-ratelimit-unified-5h-status": "rejected",
          "anthropic-ratelimit-unified-5h-reset": "4102444800",
        });
        response.end('{"rejected":true}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"ok":true}');
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
    });
    const second = await addApiAccount(fixture, "sk-two");
    await addApiAccount(fixture, "sk-three");
    const activeIds = async () =>
      statusSchema
        .parse(await fixture.host.harness.behavior.callRpc("status.get", null))
        .accounts.filter((account) => account.active)
        .map((account) => account.id);
    expect(await activeIds()).toEqual([]);
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    expect(response.status).toBe(200);
    await response.text();
    expect(await activeIds()).toEqual([second.id]);
  });

  it("sends new conversations to the account whose weekly window resets soonest with accountSelection expiring-first", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const resetDays: Record<string, number> = {
      "sk-one": 3,
      "sk-two": 1,
      "sk-three": 2,
    };
    const utilization: Record<string, number> = {
      "sk-one": 0.99,
      "sk-two": 0.99,
      "sk-three": 0.99,
    };
    const keys: string[] = [];
    const upstream = await startUpstream((request, response) => {
      const key = request.headers["x-api-key"]?.toString() ?? "";
      keys.push(key);
      response.writeHead(200, {
        "content-type": "application/json",
        "anthropic-ratelimit-unified-7d-status": "allowed",
        "anthropic-ratelimit-unified-7d-utilization": String(utilization[key]),
        "anthropic-ratelimit-unified-7d-reset": String(
          nowSeconds + resetDays[key] * 86_400,
        ),
      });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
    });
    await addApiAccount(fixture, "sk-two");
    await addApiAccount(fixture, "sk-three");
    const send = async () => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body: "{}" },
      );
      expect(response.status).toBe(200);
      await response.text();
    };
    for (let index = 0; index < 4; index += 1) await send();
    expect(keys).toEqual(["sk-one", "sk-two", "sk-three", "sk-three"]);
    utilization["sk-two"] = 0.4;
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "expiring-first",
    });
    await send();
    await send();
    expect(keys.slice(4)).toEqual(["sk-two", "sk-two"]);
    const active = statusSchema
      .parse(await fixture.host.harness.behavior.callRpc("status.get", null))
      .accounts.filter((account) => account.active)
      .map((account) => account.label);
    expect(active).toEqual(["sk-two"]);
  });

  it("returns new conversations to the first account a minute after it fails with accountSelection first", async () => {
    let now = Date.now();
    let outage = false;
    const keys: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      const key = request.headers["x-api-key"]?.toString() ?? "";
      keys.push(key);
      if (outage && key === "sk-one") {
        response.writeHead(529, { "content-type": "application/json" });
        response.end('{"error":{"message":"overloaded"}}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
      priority: 0,
      options: { now: () => now },
    });
    const second = await addApiAccount(fixture, "sk-two", 100);
    const send = async () => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body: "{}" },
      );
      expect(response.status).toBe(200);
      await response.text();
    };
    const activeIds = async () =>
      statusSchema
        .parse(await fixture.host.harness.behavior.callRpc("status.get", null))
        .accounts.filter((account) => account.active)
        .map((account) => account.id);
    outage = true;
    await send();
    outage = false;
    await send();
    expect(keys).toEqual(["sk-one", "sk-two", "sk-two"]);
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "first",
    });
    await send();
    expect(keys.slice(3)).toEqual(["sk-two"]);
    expect(await activeIds()).toEqual([second.id]);
    now += 60_001;
    expect(await activeIds()).toEqual([fixture.account.id]);
    await send();
    await send();
    expect(keys.slice(4)).toEqual(["sk-one", "sk-one"]);
    outage = true;
    now += 1_000;
    await send();
    await send();
    expect(keys.slice(6)).toEqual(["sk-one", "sk-two", "sk-two"]);
    expect(await activeIds()).toEqual([second.id]);
  });

  it("spreads new conversations by conversation count, then weekly pace, with accountSelection spread", async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const utilization: Record<string, number> = {
      "sk-one": 0.9,
      "sk-two": 0.4,
      "sk-three": 0.2,
    };
    const resetDays: Record<string, number> = {
      "sk-one": 3,
      "sk-two": 1,
      "sk-three": 6,
    };
    const keys: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      const key = request.headers["x-api-key"]?.toString() ?? "";
      keys.push(key);
      response.writeHead(200, {
        "content-type": "application/json",
        "anthropic-ratelimit-unified-7d-status": "allowed",
        "anthropic-ratelimit-unified-7d-utilization": String(utilization[key]),
        "anthropic-ratelimit-unified-7d-reset": String(
          nowSeconds + resetDays[key] * 86_400,
        ),
      });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
    });
    await addApiAccount(fixture, "sk-two");
    await addApiAccount(fixture, "sk-three");
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "spread",
    });
    const send = async (session: string | null) => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body:
            session === null
              ? "{}"
              : JSON.stringify({
                  model: "claude-opus-5-5",
                  metadata: {
                    user_id: JSON.stringify({ session_id: session }),
                  },
                }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    };
    await send(null);
    await send("first");
    await send("second");
    await send("first");
    await send("third");
    await send("fourth");
    expect(keys).toEqual([
      "sk-one",
      "sk-two",
      "sk-three",
      "sk-two",
      "sk-one",
      "sk-two",
    ]);
  });

  it("spreads Codex conversations by their session ids with accountSelection spread", async () => {
    const seen: string[] = [];
    const fixture = await createOAuthRequestFixture(
      "codex",
      async (input, init) => {
        const request = new Request(input, init);
        seen.push(request.headers.get("chatgpt-account-id") ?? "");
        return Response.json({});
      },
      Date.now,
    );
    await addExistingAccount(
      {
        host: fixture.host,
        logins: {
          codexLogin: async () => ({
            accessToken: "oauth-second",
            refreshToken: "oauth-refresh-second",
            idToken: null,
            accountId: "chatgpt-second",
            email: "second@example.com",
            expiresAt: Date.now() + 60 * 60 * 1_000,
          }),
        },
      },
      "codex",
    );
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "spread",
    });
    for (const session of ["a", "b", "a", "c", "d"]) {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        {
          headers: {
            "content-type": "application/json",
            "x-bb-account-pool-token": fixture.key,
            authorization: "Bearer local-token",
            "session-id": session,
          },
          body: JSON.stringify({ model: "gpt-5.5" }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(seen).toEqual([
      "chatgpt-account",
      "chatgpt-second",
      "chatgpt-account",
      "chatgpt-account",
      "chatgpt-second",
    ]);
  });

  it("fails over within a request and keeps the conversation where it was answered with accountSelection first", async () => {
    let outage = true;
    const keys: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      const key = request.headers["x-api-key"]?.toString() ?? "";
      keys.push(key);
      if (outage && key === "sk-one") {
        response.writeHead(503, { "content-type": "application/json" });
        response.end('{"error":{"message":"unavailable"}}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
      priority: 0,
    });
    await addApiAccount(fixture, "sk-two", 100);
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "first",
    });
    const send = async (session: string) => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({
            model: "claude-opus-5-5",
            metadata: { user_id: JSON.stringify({ session_id: session }) },
          }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    };
    await send("failed-over");
    expect(keys).toEqual(["sk-one", "sk-two"]);
    outage = false;
    await send("failed-over");
    await send("failed-over");
    expect(keys.slice(2)).toEqual(["sk-two", "sk-two"]);
  });

  it("keeps running conversations on their account when accountSelection changes", async () => {
    const keys: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      keys.push(request.headers["x-api-key"]?.toString() ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
    });
    await addApiAccount(fixture, "sk-two");
    const send = async (session: string) => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({
            model: "claude-opus-5-5",
            metadata: { user_id: JSON.stringify({ session_id: session }) },
          }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    };
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "spread",
    });
    await send("a");
    await send("b");
    expect(keys).toEqual(["sk-one", "sk-two"]);
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "first",
    });
    await send("b");
    await send("c");
    expect(keys.slice(2)).toEqual(["sk-two", "sk-one"]);
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "stay",
    });
    await send("b");
    expect(keys.slice(4)).toEqual(["sk-two"]);
  });

  it("reports every account new conversations are spread across as active, leaving out ones past the threshold or cooling down", async () => {
    let now = Date.now();
    const keys: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      const key = request.headers["x-api-key"]?.toString() ?? "";
      keys.push(key);
      if (key === "sk-two") {
        response.writeHead(529, { "content-type": "application/json" });
        response.end('{"error":{"message":"overloaded"}}');
        return;
      }
      response.writeHead(200, {
        "content-type": "application/json",
        "anthropic-ratelimit-unified-7d-status": "allowed",
        "anthropic-ratelimit-unified-7d-utilization":
          key === "sk-three" ? "0.99" : "0.1",
        "anthropic-ratelimit-unified-7d-reset": String(
          Math.floor(now / 1_000) + 86_400,
        ),
      });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
      options: { now: () => now },
    });
    const second = await addApiAccount(fixture, "sk-two");
    const third = await addApiAccount(fixture, "sk-three");
    const activeIds = async () =>
      statusSchema
        .parse(await fixture.host.harness.behavior.callRpc("status.get", null))
        .accounts.filter((account) => account.active)
        .map((account) => account.id);
    await fixture.host.harness.behavior.callRpc("config.set", {
      accountSelection: "spread",
    });
    expect(await activeIds()).toEqual([
      fixture.account.id,
      second.id,
      third.id,
    ]);
    for (const session of ["a", "b"]) {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({
            model: "claude-opus-5-5",
            metadata: { user_id: JSON.stringify({ session_id: session }) },
          }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(keys).toEqual(["sk-one", "sk-two", "sk-three"]);
    expect(await activeIds()).toEqual([fixture.account.id]);
    now += 60_001;
    expect(await activeIds()).toEqual([fixture.account.id, second.id]);
  });

  it.each(["stay", "first", "spread", "expiring-first"] as const)(
    "routes around a Fable-spent account while retaining it for Opus with accountSelection %s",
    async (accountSelection) => {
      const keys: string[] = [];
      const upstream = await startUpstream(async (request, response) => {
        keys.push(request.headers["x-api-key"]?.toString() ?? "");
        await readRequestBody(request);
        if (keys.length === 1) {
          response.writeHead(200, {
            "content-type": "application/json",
            "anthropic-ratelimit-unified-5h-status": "allowed",
            "anthropic-ratelimit-unified-7d-status": "allowed",
            "anthropic-ratelimit-unified-7d_oi-utilization": "0.99",
            "anthropic-ratelimit-unified-7d_oi-reset": "4102452000",
            "anthropic-ratelimit-unified-7d_oi-status": "allowed",
          });
        } else {
          response.writeHead(200, { "content-type": "application/json" });
        }
        response.end("{}");
      });
      cleanups.push(upstream.close);
      const fixture = await createFixture({
        upstreamUrl: upstream.url,
        apiKey: "sk-one",
      });
      await addApiAccount(fixture, "sk-two");
      await fixture.host.harness.behavior.callRpc("config.set", {
        accountSelection,
      });

      for (const model of [
        "claude-fable-5",
        "claude-fable-5",
        "claude-opus-4-1",
      ]) {
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          "/v1/messages",
          {
            headers: authHeaders(fixture.key),
            body: JSON.stringify({ model }),
          },
        );
        expect(response.status).toBe(200);
        await response.text();
      }

      expect(keys).toEqual(["sk-one", "sk-two", "sk-one"]);
    },
  );

  it("rotates a family-only 429 without exhausting other families", async () => {
    const keys: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      keys.push(request.headers["x-api-key"]?.toString() ?? "");
      await readRequestBody(request);
      if (keys.length === 1) {
        response.writeHead(429, {
          "content-type": "application/json",
          "anthropic-ratelimit-unified-5h-status": "allowed",
          "anthropic-ratelimit-unified-7d-status": "allowed",
          "anthropic-ratelimit-unified-7d_oi-reset": "4102452000",
          "anthropic-ratelimit-unified-7d_oi-status": "rejected",
        });
        response.end('{"rejected":true}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
    });
    await addApiAccount(fixture, "sk-two");

    const fable = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: JSON.stringify({ model: "claude-fable-5" }),
      },
    );
    expect(fable.status).toBe(200);
    await fable.text();
    const opus = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: JSON.stringify({ model: "claude-opus-4-1" }),
      },
    );
    expect(opus.status).toBe(200);
    await opus.text();

    expect(keys).toEqual(["sk-one", "sk-two", "sk-one"]);
    const accounts = z
      .array(accountSummarySchema)
      .parse(await fixture.host.harness.behavior.callRpc("account.list", null));
    expect(accounts[0]).toMatchObject({
      status: "ready",
      familyWeekly: {
        fable: { status: "rejected", source: "header" },
      },
    });
  });

  it("rotates when a same-account retry reveals a family limit", async () => {
    const keys: string[] = [];
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-one",
      options: {
        fetch: async (_input, init) => {
          keys.push(new Headers(init?.headers).get("x-api-key") ?? "");
          if (keys.length === 1) {
            return Response.json(
              { minute: true },
              { status: 429, headers: { "retry-after": "0" } },
            );
          }
          if (keys.length === 2) {
            return Response.json(
              { family: true },
              {
                status: 429,
                headers: {
                  "anthropic-ratelimit-unified-5h-status": "allowed",
                  "anthropic-ratelimit-unified-7d-status": "allowed",
                  "anthropic-ratelimit-unified-7d_oi-reset": "4102452000",
                  "anthropic-ratelimit-unified-7d_oi-status": "rejected",
                },
              },
            );
          }
          return Response.json({ rotated: true });
        },
      },
    });
    await addApiAccount(fixture, "sk-two");
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: JSON.stringify({ model: "claude-fable-5" }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rotated: true });
    expect(keys).toEqual(["sk-one", "sk-one", "sk-two"]);
  });

  it("refreshes usage when an OAuth account is enabled and routes from its family observations", async () => {
    const authorizations: Array<string | undefined> = [];
    const usageCalls = new Map<string, number>();
    const upstream = await startUpstream(async (request, response) => {
      if (request.url === "/usage") {
        const authorization = request.headers.authorization;
        usageCalls.set(
          authorization ?? "",
          (usageCalls.get(authorization ?? "") ?? 0) + 1,
        );
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            five_hour: { utilization: 10, resets_at: "4102444800" },
            seven_day: { utilization: 20, resets_at: "4102448400" },
            limits: [
              {
                kind: "weekly_scoped",
                group: "weekly",
                percent: authorization === "Bearer oauth-a" ? 100 : 0,
                resets_at: "4102452000",
                scope: { model: { display_name: "Fable" } },
              },
            ],
          }),
        );
        return;
      }
      if (request.url === "/profile") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            account: { uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
          }),
        );
        return;
      }
      authorizations.push(request.headers.authorization);
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const logins = [
      claudeCredentials({
        accessToken: "oauth-a",
        accountUuid: null,
      }),
      claudeCredentials({
        accessToken: "oauth-b",
        accountUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      }),
    ];
    let loginIndex = 0;
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: {
        usageUrl: `${upstream.url}/usage`,
        oauthProfileUrl: `${upstream.url}/profile`,
        claudeLogin: async () => {
          const login = logins[loginIndex];
          loginIndex += 1;
          if (login === undefined) throw new Error("No login fixture.");
          return login;
        },
      },
    });
    const second = accountSchema.parse(
      await addExistingAccount(fixture, "claude", {
        label: "second",
        priority: 100,
      }),
    );
    expect(usageCalls).toEqual(
      new Map([
        ["Bearer oauth-a", 1],
        ["Bearer oauth-b", 1],
      ]),
    );
    await fixture.host.harness.behavior.callRpc("account.disable", {
      id: second.id,
    });
    await fixture.host.harness.behavior.callRpc("account.enable", {
      id: second.id,
    });
    expect(usageCalls.get("Bearer oauth-a")).toBe(1);
    expect(usageCalls.get("Bearer oauth-b")).toBe(2);
    const listed = await fixture.host.harness.behavior.runCli([
      "account",
      "list",
    ]);
    expect(listed.stdout).toContain("Fable");
    expect(listed.stdout).toContain("100% rejected");
    expect(listed.stdout).toContain("0% allowed");
    const accounts = z
      .array(accountSummarySchema)
      .parse(await fixture.host.harness.behavior.callRpc("account.list", null));
    expect(accounts[0]?.accountUuid).toBe(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );

    for (const model of ["claude-fable-5", "claude-opus-4-1"]) {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({ model }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    }

    expect(authorizations).toEqual(["Bearer oauth-b", "Bearer oauth-b"]);
  });

  it("rewrites both known metadata account UUID formats", async () => {
    const bodies: Buffer[] = [];
    const upstream = await startUpstream(async (request, response) => {
      bodies.push(await readRequestBody(request));
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const accountUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const oldUuid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: {
        claudeLogin: async () => claudeCredentials({ accountUuid }),
      },
    });
    const inputs = [
      JSON.stringify({
        model: "claude-fable-5",
        metadata: {
          user_id: JSON.stringify({
            device_id: "device",
            account_uuid: oldUuid,
          }),
        },
      }),
      JSON.stringify({
        model: "claude-fable-5",
        metadata: {
          user_id: `user_hash_account_${oldUuid}_session_cccccccc-cccc-4ccc-8ccc-cccccccccccc`,
        },
      }),
    ];
    for (const body of inputs) {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body },
      );
      await response.text();
    }
    expect(bodies).toHaveLength(2);
    expect(bodies.every((body) => body.toString().includes(accountUuid))).toBe(
      true,
    );
    expect(bodies.every((body) => !body.toString().includes(oldUuid))).toBe(
      true,
    );
  });

  it("preserves request bytes when an account UUID rewrite cannot apply", async () => {
    const bodies: Buffer[] = [];
    const upstream = await startUpstream(async (request, response) => {
      bodies.push(await readRequestBody(request));
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    const inputs = [
      JSON.stringify({
        model: "claude-fable-5",
        metadata: {
          user_id: JSON.stringify({
            account_uuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          }),
        },
      }),
      '{ "model": "claude-fable-5", "messages": [] }',
      "not-json-at-all",
    ];
    for (const body of inputs) {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body },
      );
      await response.text();
    }
    expect(bodies.map((body) => body.toString())).toEqual(inputs);
  });

  it("paces a per-minute 429 on the same account without rotating", async () => {
    const keys: string[] = [];
    const times: number[] = [];
    const upstream = await startUpstream((request, response) => {
      keys.push(request.headers["x-api-key"]?.toString() ?? "");
      times.push(Date.now());
      if (keys.length === 1) {
        response.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "0.04",
        });
        response.end('{"minute":true}');
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"retried":true}');
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      apiKey: "sk-one",
    });
    await addApiAccount(fixture, "sk-two");
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
      },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"retried":true}');
    expect(keys).toEqual(["sk-one", "sk-one"]);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(30);
  });

  it.each([401, 403, 408, 500, 502, 503, 504, 529, "disconnect"])(
    "tries another account after a pre-stream %s failure",
    async (failure) => {
      const attempts: Array<string | undefined> = [];
      const upstream = await startUpstream(async (request, response) => {
        await readRequestBody(request);
        const key = request.headers["x-api-key"];
        attempts.push(typeof key === "string" ? key : undefined);
        if (key === "sk-first") {
          if (typeof failure === "string") {
            request.socket.destroy();
            return;
          }
          response.writeHead(failure, { "content-type": "application/json" });
          response.end('{"error":{"message":"first account failed"}}');
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"result":"second"}');
      });
      cleanups.push(upstream.close);
      const fixture = await createFixture({
        upstreamUrl: upstream.url,
        apiKey: "sk-first",
        priority: 0,
      });
      await addApiAccount(fixture, "sk-second", 100);
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body: "{}" },
      );
      const payload = await response.json();
      expect(response.status).toBe(200);
      expect(payload).toEqual({ result: "second" });
      expect(attempts).toEqual(["sk-first", "sk-second"]);
      const accounts = z
        .array(accountSummarySchema)
        .parse(
          await fixture.host.harness.behavior.callRpc("account.list", null),
        );
      expect(
        accounts.find((account) => account.id === fixture.account.id)?.error,
      ).toEqual(failure === 401 || failure === 403 ? expect.any(String) : null);
    },
  );

  describe.each<{ provider: "claude" | "codex"; route: string }>([
    { provider: "claude", route: "/v1/messages" },
    { provider: "codex", route: "/v1/responses" },
  ])("$provider rejected-token recovery", ({ provider, route }) => {
    it.each([
      {
        name: "401",
        statuses: [401, 200],
        refreshStatus: 200,
        sameToken: false,
      },
      {
        name: "429 then 401",
        statuses: [429, 401, 200],
        refreshStatus: 200,
        sameToken: false,
      },
      {
        name: "same-token refresh",
        statuses: [401, 200],
        refreshStatus: 200,
        sameToken: true,
      },
      {
        name: "401 then 429",
        statuses: [401, 429, 200],
        refreshStatus: 200,
        sameToken: false,
      },
      {
        name: "401 after both retry budgets",
        statuses: [401, 429, 401],
        refreshStatus: 200,
        sameToken: false,
      },
      {
        name: "repeated 401",
        statuses: [401, 401],
        refreshStatus: 200,
        sameToken: false,
      },
      {
        name: "refresh outage",
        statuses: [401],
        refreshStatus: 503,
        sameToken: false,
      },
    ])(
      "bounds $name recovery and never reuses rejected fallback credentials",
      async ({ statuses, refreshStatus, sameToken }) => {
        let now = 1_800_000_000_000;
        let refreshCalls = 0;
        let oauthStatus = refreshStatus;
        const newToken = sameToken
          ? "oauth-old"
          : testJwt({ exp: now / 1_000 + 3600 });
        const authorizations: Array<string | null> = [];
        const fixture = await createOAuthRequestFixture(
          provider,
          async (input, init) => {
            if (String(input).endsWith("/oauth/token")) {
              refreshCalls += 1;
              return Response.json(
                oauthStatus === 200
                  ? { access_token: newToken, expires_in: 3600 }
                  : { error: "temporarily_unavailable" },
                { status: oauthStatus },
              );
            }
            authorizations.push(
              new Headers(init?.headers).get("authorization"),
            );
            return Response.json(
              { result: "upstream" },
              {
                status: statuses[authorizations.length - 1] ?? 200,
                headers: { "retry-after": "0" },
              },
            );
          },
          () => now,
        );
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          route,
          {
            headers: authHeaders(fixture.key),
            body: "{}",
          },
        );
        await response.text();
        expect(response.status).toBe(
          refreshStatus === 503 || statuses.at(-1) === 401
            ? 503
            : statuses.at(-1),
        );
        expect(refreshCalls).toBe(1);
        expect(authorizations).toEqual(
          statuses.map(
            (_status, index) =>
              `Bearer ${index > statuses.indexOf(401) && refreshStatus === 200 ? newToken : "oauth-old"}`,
          ),
        );
        if (refreshStatus === 503) {
          const held = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            route,
            {
              headers: authHeaders(fixture.key),
              body: "{}",
            },
          );
          await held.text();
          expect(held.status).toBe(503);
          expect(authorizations).toHaveLength(1);
          expect(refreshCalls).toBe(1);
          now += 1_000;
          oauthStatus = 200;
          const recovered = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            route,
            {
              headers: authHeaders(fixture.key),
              body: "{}",
            },
          );
          await recovered.text();
          expect(recovered.status).toBe(200);
          expect(refreshCalls).toBe(2);
          expect(authorizations.at(-1)).toBe(`Bearer ${newToken}`);
        }
      },
    );

    it("joins an unchanged normal flight once and reuses replacement tokens after a late 401", async () => {
      const now = 1_800_000_000_000;
      const newToken = testJwt({ exp: now / 1_000 + 3600 });
      const oldResponses: Array<() => void> = [];
      const authorizations: Array<string | null> = [];
      let refreshCalls = 0;
      let releaseRefresh = () => {};
      const refreshReleased = new Promise<void>((resolve) => {
        releaseRefresh = resolve;
      });
      const fixture = await createOAuthRequestFixture(
        provider,
        async (input, init) => {
          if (String(input).endsWith("/oauth/token")) {
            refreshCalls += 1;
            await refreshReleased;
            return Response.json({ access_token: newToken, expires_in: 3600 });
          }
          const authorization = new Headers(init?.headers).get("authorization");
          authorizations.push(authorization);
          if (authorization === "Bearer oauth-old") {
            await new Promise<void>((resolve) => {
              oldResponses.push(resolve);
            });
            return Response.json(
              { error: { message: "expired access token" } },
              { status: 401 },
            );
          }
          return Response.json({ result: "refreshed" });
        },
        () => now,
      );
      const requests = [1, 2].map(() =>
        fixture.host.harness.behavior.fetchHttp("POST", route, {
          headers: authHeaders(fixture.key),
          body: "{}",
        }),
      );
      let releaseRead = () => {};
      const readReleased = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const originalRead = AccountStore.prototype.readSecret;
      const read = vi.spyOn(AccountStore.prototype, "readSecret");
      try {
        await vi.waitFor(() => expect(oldResponses).toHaveLength(2));
        read.mockImplementation(async function (this: AccountStore, id) {
          const secret = await originalRead.call(this, id);
          await readReleased;
          return secret;
        });
        read.mockClear();
        requests.push(
          fixture.host.harness.behavior.fetchHttp("POST", route, {
            headers: authHeaders(fixture.key),
            body: "{}",
          }),
        );
        await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
        oldResponses[0]?.();
        oldResponses[1]?.();
        await new Promise<void>((resolve) => setImmediate(resolve));
        releaseRead();
        await vi.waitFor(() => {
          expect(oldResponses).toHaveLength(3);
          expect(refreshCalls).toBe(1);
        });
        releaseRefresh();
        const first = await Promise.all(requests.slice(0, 2));
        expect(first.map((response) => response.status)).toEqual([200, 200]);
        await Promise.all(first.map((response) => response.text()));
        oldResponses[2]?.();
        const late = await requests[2];
        expect(late?.status).toBe(200);
        await late?.text();
        expect(refreshCalls).toBe(1);
        expect(
          authorizations.filter((value) => value === `Bearer ${newToken}`),
        ).toHaveLength(3);
        const accounts = z
          .array(accountSummarySchema)
          .parse(
            await fixture.host.harness.behavior.callRpc("account.list", null),
          );
        expect(accounts[0]?.error).toBeNull();
      } finally {
        releaseRead();
        releaseRefresh();
        for (const release of oldResponses) release();
        await Promise.allSettled(
          requests.map(async (request) => {
            const response = await request;
            await response.text();
          }),
        );
        read.mockRestore();
      }
    });
  });

  it.each(["terminal", "same-token cooldown"])(
    "keeps late 401 recovery bounded after a %s refresh",
    async (outcome) => {
      const oldResponse = deferred();
      const refreshed = deferred();
      let now = 1_800_000_000_000;
      let attempts = 0;
      let refreshCalls = 0;
      const fixture = await createOAuthRequestFixture(
        "claude",
        async (input) => {
          if (String(input).endsWith("/oauth/token")) {
            refreshCalls += 1;
            if (refreshCalls === 1)
              return Response.json(
                {
                  error:
                    outcome === "terminal"
                      ? "invalid_grant"
                      : "temporarily_unavailable",
                },
                { status: outcome === "terminal" ? 400 : 503 },
              );
            await refreshed.promise;
            return Response.json({
              access_token: "oauth-old",
              expires_in: 3600,
            });
          }
          attempts += 1;
          const attempt = attempts;
          if (attempt === 1) await oldResponse.promise;
          return Response.json({}, { status: attempt <= 2 ? 401 : 200 });
        },
        () => now,
      );
      const send = () =>
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body: "{}",
        });
      const requests = [send()];
      try {
        await vi.waitFor(() => expect(attempts).toBe(1));
        const rejected = await send();
        expect(rejected.status).toBe(outcome === "terminal" ? 401 : 503);
        await rejected.text();
        if (outcome === "same-token cooldown") {
          now += 1_000;
          requests.push(send());
          await vi.waitFor(() => expect(refreshCalls).toBe(2));
        }
        oldResponse.resolve();
        await new Promise<void>((resolve) => setImmediate(resolve));
        refreshed.resolve();
        const responses = await Promise.all(requests);
        await Promise.all(responses.map((response) => response.text()));
        expect(responses.map((response) => response.status)).toEqual(
          outcome === "terminal" ? [401] : [200, 200],
        );
        expect(refreshCalls).toBe(outcome === "terminal" ? 1 : 2);
        expect(attempts).toBe(outcome === "terminal" ? 2 : 4);
      } finally {
        oldResponse.resolve();
        refreshed.resolve();
        await Promise.allSettled(
          requests.map(async (request) => (await request).text()),
        );
      }
    },
  );

  it.each([false, true])(
    "separates rejection checks from credential flights when the reporting request is canceled: %s",
    async (cancelReporter) => {
      let attempts = 0;
      const fixture = await createOAuthRequestFixture(
        "claude",
        async (input) => {
          if (String(input).endsWith("/oauth/token"))
            return Response.json({
              access_token: "oauth-new",
              expires_in: 3600,
            });
          attempts += 1;
          return Response.json({}, { status: attempts <= 2 ? 401 : 200 });
        },
        () => 1_800_000_000_000,
      );
      const gate = deferred();
      const checking = deferred();
      const originalRead = AccountStore.prototype.readSecret;
      let reads = 0;
      const read = vi
        .spyOn(AccountStore.prototype, "readSecret")
        .mockImplementation(async function (this: AccountStore, id) {
          const secret = await originalRead.call(this, id);
          reads += 1;
          if (reads === 3) {
            checking.resolve();
            await gate.promise;
          }
          return secret;
        });
      const recordUsed = vi.spyOn(AccountStore.prototype, "recordUsed");
      const controller = new AbortController();
      const requests = [
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body: "{}",
          signal: controller.signal,
        }),
      ];
      try {
        await checking.promise;
        requests.push(
          fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
            headers: authHeaders(fixture.key),
            body: "{}",
          }),
        );
        await vi.waitFor(() => expect(recordUsed).toHaveBeenCalledTimes(2));
        await Promise.all(
          recordUsed.mock.results.map((result) => result.value),
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (cancelReporter) controller.abort();
        gate.resolve();
        const responses = await Promise.all(requests);
        await Promise.all(responses.map((response) => response.text()));
        expect(responses.map((response) => response.status)).toEqual(
          cancelReporter ? [499, 200] : [503, 503],
        );
        expect(attempts).toBe(cancelReporter ? 3 : 2);
      } finally {
        gate.resolve();
        await Promise.allSettled(
          requests.map(async (request) => (await request).text()),
        );
        read.mockRestore();
        recordUsed.mockRestore();
      }
    },
  );

  it("cancels one forced-refresh waiter without canceling shared recovery", async () => {
    const gate = deferred();
    let refreshCalls = 0;
    const authorizations: Array<string | null> = [];
    const fixture = await createOAuthRequestFixture(
      "claude",
      async (input, init) => {
        if (String(input).endsWith("/oauth/token")) {
          refreshCalls += 1;
          await gate.promise;
          return Response.json({ access_token: "oauth-new", expires_in: 3600 });
        }
        const authorization = new Headers(init?.headers).get("authorization");
        authorizations.push(authorization);
        return Response.json(
          {},
          { status: authorization === "Bearer oauth-old" ? 401 : 200 },
        );
      },
      () => 1_800_000_000_000,
    );
    const controller = new AbortController();
    const requests = [controller.signal, undefined].map((signal) =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body: "{}",
        signal,
      }),
    );
    try {
      await vi.waitFor(() => {
        expect(authorizations).toHaveLength(2);
        expect(refreshCalls).toBe(1);
      });
      controller.abort();
      const canceled = await requests[0];
      expect(canceled?.status).toBe(499);
      await canceled?.text();
      gate.resolve();
      const recovered = await requests[1];
      expect(recovered?.status).toBe(200);
      await recovered?.text();
      expect(refreshCalls).toBe(1);
      expect(authorizations).toEqual([
        "Bearer oauth-old",
        "Bearer oauth-old",
        "Bearer oauth-new",
      ]);
    } finally {
      gate.resolve();
      await Promise.allSettled(
        requests.map(async (request) => (await request).text()),
      );
    }
  });

  it("does not let a late second 401 poison a newer credential", async () => {
    const gate = deferred();
    let refreshCalls = 0;
    let newAttempts = 0;
    const fixture = await createOAuthRequestFixture(
      "claude",
      async (input, init) => {
        if (String(input).endsWith("/oauth/token")) {
          refreshCalls += 1;
          return Response.json({
            access_token: `oauth-new-${refreshCalls}`,
            expires_in: 3600,
          });
        }
        const authorization = new Headers(init?.headers).get("authorization");
        if (authorization === "Bearer oauth-new-2") return Response.json({});
        if (authorization === "Bearer oauth-new-1") {
          newAttempts += 1;
          if (newAttempts === 1) await gate.promise;
        }
        return Response.json({ error: "rejected token" }, { status: 401 });
      },
      () => 1_800_000_000_000,
    );
    const send = () =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body: "{}",
      });
    const first = send();
    try {
      await vi.waitFor(() => expect(newAttempts).toBe(1));
      const second = await send();
      expect(second.status).toBe(200);
      await second.text();
      gate.resolve();
      const late = await first;
      expect(late.status).toBe(503);
      await late.text();
      const accounts = z
        .array(accountSummarySchema)
        .parse(
          await fixture.host.harness.behavior.callRpc("account.list", null),
        );
      expect(accounts[0]?.error).toBeNull();
      const next = await send();
      expect(next.status).toBe(200);
      await next.text();
      expect(refreshCalls).toBe(2);
    } finally {
      gate.resolve();
      const response = await first;
      if (!response.bodyUsed) await response.text();
    }
  });

  describe.each<{ provider: "claude" | "codex"; route: string }>([
    { provider: "claude", route: "/v1/messages" },
    { provider: "codex", route: "/v1/responses" },
  ])("$provider upstream credential rejection", ({ provider, route }) => {
    it.each([401, 403])(
      "holds a freshly refreshed token rejected with HTTP %s without marking an account error",
      async (status) => {
        let now = 1_800_000_000_000;
        let outage = true;
        let refreshCalls = 0;
        const authorizations: Array<string | null> = [];
        const fixture = await createOAuthRequestFixture(
          provider,
          async (input, init) => {
            if (String(input).endsWith("/oauth/token")) {
              refreshCalls += 1;
              return Response.json({
                access_token: `oauth-new-${refreshCalls}`,
                expires_in: 3600,
              });
            }
            authorizations.push(
              new Headers(init?.headers).get("authorization"),
            );
            if (!outage) return Response.json({ result: "recovered" });
            return Response.json(
              {
                error: {
                  message:
                    "Incorrect API key provided: sk-svcac***fvMA. You can find your API key at https://platform.openai.com/account/api-keys.",
                  type: "invalid_request_error",
                  code: "invalid_api_key",
                },
              },
              { status },
            );
          },
          () => now,
        );
        const send = async () => {
          const response = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            route,
            { headers: authHeaders(fixture.key), body: "{}" },
          );
          return { status: response.status, body: await response.text() };
        };
        const accountState = async () =>
          z
            .array(accountSummarySchema)
            .parse(
              await fixture.host.harness.behavior.callRpc("account.list", null),
            )[0];

        const rejected = await send();
        expect(rejected.status).toBe(503);
        expect(rejected.body).toContain("invalid_api_key");
        expect(authorizations).toEqual([
          "Bearer oauth-old",
          "Bearer oauth-new-1",
        ]);
        expect(refreshCalls).toBe(1);
        expect(await accountState()).toMatchObject({ error: null });

        now += 30_000;
        const held = await send();
        expect(held.status).toBe(503);
        expect(authorizations).toHaveLength(2);
        expect(refreshCalls).toBe(1);

        now += 31_000;
        outage = false;
        const recovered = await send();
        expect(recovered.status).toBe(200);
        expect(authorizations.at(-1)).toBe("Bearer oauth-new-1");
        expect(refreshCalls).toBe(1);
        expect(await accountState()).toMatchObject({ error: null });
      },
    );

    it("clears a stored credential error through a manual refresh", async () => {
      let refreshStatus = 400;
      let refreshCalls = 0;
      const fixture = await createOAuthRequestFixture(
        provider,
        async (input, init) => {
          if (String(input).endsWith("/oauth/token")) {
            refreshCalls += 1;
            return refreshStatus === 200
              ? Response.json({ access_token: "oauth-new", expires_in: 3600 })
              : Response.json({ error: "invalid_grant" }, { status: 400 });
          }
          return Response.json(
            {},
            {
              status:
                new Headers(init?.headers).get("authorization") ===
                "Bearer oauth-old"
                  ? 401
                  : 200,
            },
          );
        },
        () => 1_800_000_000_000,
      );
      const send = async () => {
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          route,
          { headers: authHeaders(fixture.key), body: "{}" },
        );
        await response.text();
        return response.status;
      };
      const refresh = async () =>
        z
          .object({ account: accountSummarySchema.nullable() })
          .parse(
            await fixture.host.harness.behavior.callRpc(
              "account.refreshUsage",
              { accountId: fixture.account.id },
            ),
          ).account;

      expect(await send()).toBe(401);
      expect(await send()).toBe(429);
      expect(refreshCalls).toBe(1);

      const stillRejected = await refresh();
      expect(refreshCalls).toBe(2);
      expect(stillRejected?.error).toBe(
        "OAuth refresh failed with HTTP 400. invalid_grant.",
      );
      expect(fixture.host.harness.inspection.logEntries).toContainEqual({
        level: "warn",
        message: expect.stringContaining(
          `Account Pooler ${provider} account ${fixture.account.id} OAuth refresh failed`,
        ),
      });

      refreshStatus = 200;
      const recovered = await refresh();
      expect(refreshCalls).toBe(3);
      expect(recovered?.error).toBeNull();
      expect(fixture.host.harness.inspection.logEntries).toContainEqual({
        level: "info",
        message: expect.stringContaining(
          `Account Pooler ${provider} account ${fixture.account.id} OAuth refresh succeeded`,
        ),
      });
      expect(await send()).toBe(200);
      const refreshLogs = fixture.host.harness.inspection.logEntries.filter(
        (entry) =>
          entry.message.includes(`account ${fixture.account.id} OAuth refresh`),
      );
      expect(refreshLogs).toHaveLength(3);
      const logText = JSON.stringify(refreshLogs);
      for (const token of ["oauth-old", "oauth-new", "oauth-refresh"])
        expect(logText).not.toContain(token);
    });
  });

  it("honors a newer token's rejected cooldown when an older 401 arrives late", async () => {
    const gate = deferred();
    let now = 1_800_000_000_000;
    let refreshCalls = 0;
    let attempts = 0;
    const fixture = await createOAuthRequestFixture(
      "claude",
      async (input) => {
        if (String(input).endsWith("/oauth/token")) {
          refreshCalls += 1;
          return refreshCalls === 2
            ? Response.json({}, { status: 503 })
            : Response.json({
                access_token: `oauth-new-${refreshCalls}`,
                expires_in: 3600,
              });
        }
        attempts += 1;
        if (attempts === 1) await gate.promise;
        return Response.json(
          {},
          { status: attempts === 3 || attempts >= 5 ? 200 : 401 },
        );
      },
      () => now,
    );
    const send = () =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body: "{}",
      });
    const first = send();
    try {
      await vi.waitFor(() => expect(attempts).toBe(1));
      const second = await send();
      expect(second.status).toBe(200);
      await second.text();
      const rejected = await send();
      expect(rejected.status).toBe(503);
      await rejected.text();
      gate.resolve();
      const late = await first;
      expect(late.status).toBe(503);
      await late.text();
      const held = await send();
      expect(held.status).toBe(503);
      await held.text();
      expect(attempts).toBe(4);
      now += 1_000;
      const recovered = await send();
      expect(recovered.status).toBe(200);
      await recovered.text();
      expect(refreshCalls).toBe(3);
    } finally {
      gate.resolve();
      const response = await first;
      if (!response.bodyUsed) await response.text();
    }
  });

  it.each(["never ends", "cancel rejects", "cancel hangs"])(
    "bounds failed response disposal when the body %s",
    async (behavior) => {
      const cancel = vi.fn(() =>
        behavior === "cancel hangs"
          ? new Promise<void>(() => {})
          : behavior === "cancel rejects"
            ? Promise.reject(new Error("cancel failed"))
            : Promise.resolve(),
      );
      let attempts = 0;
      const fixture: Fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        priority: 0,
        options: {
          fetch: async (_input, init) => {
            attempts += 1;
            if (attempts === 1)
              return new Response(
                new ReadableStream({
                  start(controller) {
                    if (behavior !== "never ends")
                      controller.enqueue(new Uint8Array(2048).fill(65));
                  },
                  cancel,
                }),
                { status: 503 },
              );
            const status = statusSchema.parse(
              await fixture.host.harness.behavior.callRpc("status.get", null),
            );
            expect(
              status.accounts.find(
                (account) => account.id === fixture.account.id,
              )?.inFlight,
            ).toBe(0);
            expect(init?.signal?.aborted).toBe(false);
            return Response.json({});
          },
        },
      });
      await addApiAccount(fixture, "sk-backup", 100);
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: "{}",
        },
      );
      expect(response.status).toBe(200);
      await response.text();
      expect(attempts).toBe(2);
      expect(cancel).toHaveBeenCalledOnce();
    },
  );

  it("finishes a successful in-flight fetch during graceful hub shutdown", async () => {
    const gate = deferred();
    const started = deferred();
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      options: {
        fetch: async () => {
          started.resolve();
          await gate.promise;
          return Response.json({});
        },
      },
    });
    const request = fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
      },
    );
    await started.promise;
    fixture.service.controller.abort();
    await vi.waitFor(async () => {
      const status = statusSchema.parse(
        await fixture.host.harness.behavior.callRpc("status.get", null),
      );
      expect(status.accepting).toBe(false);
    });
    gate.resolve();
    const response = await request;
    expect(response.status).toBe(200);
    await response.text();
    await fixture.service.done;
  });

  it("accepts requests after stopping and restarting the hub service", async () => {
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      options: { fetch: async () => Response.json({}) },
    });
    fixture.service.controller.abort();
    await fixture.service.done;
    const restarted = fixture.host.harness.behavior.runService("hub");
    cleanups.push(async () => {
      restarted.controller.abort();
      await restarted.done;
    });
    await vi.waitFor(async () => {
      const status = statusSchema.parse(
        await fixture.host.harness.behavior.callRpc("status.get", null),
      );
      expect(status.accepting).toBe(true);
    });
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
      },
    );
    expect(response.status).toBe(200);
    await response.text();
  });

  it.each([true, false])(
    "uses only the initial account snapshot with a healthy fourth account: %s",
    async (healthyFourth) => {
      const attempts: Array<string | null> = [];
      const fixture: Fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        apiKey: "sk-1",
        priority: 1,
        options: {
          fetch: async (_input, init) => {
            const key = new Headers(init?.headers).get("x-api-key");
            attempts.push(key);
            if (attempts.length === 1)
              await addApiAccount(fixture, "sk-late", -1);
            return Response.json(
              { result: key },
              {
                status:
                  key === "sk-late" || (healthyFourth && key === "sk-4")
                    ? 200
                    : 503,
              },
            );
          },
        },
      });
      for (const account of [2, 3, 4])
        await addApiAccount(fixture, `sk-${account}`, account);
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: "{}",
        },
      );
      await response.text();
      expect(response.status).toBe(healthyFourth ? 200 : 503);
      expect(attempts).toEqual(["sk-1", "sk-2", "sk-3", "sk-4"]);
    },
  );

  it("does not start another inference after cancellation during pacing", async () => {
    const controller = new AbortController();
    let attempts = 0;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      options: {
        fetch: async () => {
          attempts += 1;
          return attempts === 1
            ? new Response(
                new ReadableStream({
                  cancel() {
                    controller.abort();
                  },
                }),
                { status: 429, headers: { "retry-after": "0" } },
              )
            : Response.json({});
        },
      },
    });
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
        signal: controller.signal,
      },
    );
    await response.text();
    expect(attempts).toBe(1);
  });

  it("never replays a committed SSE stream on another account", async () => {
    let failStream = () => {};
    let attempts = 0;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      options: {
        fetch: async () => {
          attempts += 1;
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode("data: started\n\n"),
                );
                failStream = () =>
                  controller.error(new Error("stream disconnected"));
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      },
    });
    await addApiAccount(fixture, "sk-backup");
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
      },
    );
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("Missing SSE stream.");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(
      "data: started\n\n",
    );
    failStream();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "event: error",
    );
    expect((await reader.read()).done).toBe(true);
    expect(attempts).toBe(1);
  });

  describe("session affinity", () => {
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const claudeBody = (id: string, model = "claude-fable-5") =>
      JSON.stringify({
        model,
        metadata: {
          user_id: JSON.stringify({
            account_uuid: "invalid-account-uuid",
            device_id: "device",
            parent_session_id: "parent",
            session_id: id,
          }),
        },
      });
    const openStream = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: started\n\n"));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );

    async function affinityFixture(
      provider: "claude" | "codex",
      upstreamFetch: typeof fetch,
      now = () => 1_800_000_000_000,
    ): Promise<Fixture> {
      let signedIn = 0;
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        provider,
        apiKey: "sk-first",
        source: provider === "codex" ? "oauth" : "api-key",
        options: {
          now,
          codexUsageUrl: EMPTY_USAGE_URL,
          fetch: (input, init) =>
            String(input) === EMPTY_USAGE_URL
              ? Promise.resolve(Response.json({}))
              : upstreamFetch(input, init),
          codexLogin: async () => ({
            accessToken:
              ["sk-first", "sk-second", "sk-third"][signedIn++] ?? "sk-extra",
            refreshToken: "refresh",
            idToken: null,
            accountId: `codex-account-${signedIn}`,
            email: null,
            expiresAt: now() + 24 * 60 * 60 * 1_000,
          }),
        },
      });
      if (provider === "claude") await addApiAccount(fixture, "sk-second");
      else
        await addExistingAccount(fixture, provider, {
          label: null,
          priority: 100,
        });
      return fixture;
    }

    const upstreamKey = (init: RequestInit | undefined) => {
      const headers = new Headers(init?.headers);
      return (
        headers.get("x-api-key") ?? headers.get("authorization")?.slice(7) ?? ""
      );
    };

    it.each(["claude", "codex"] as const)(
      "keeps %s sessions and the pool cursor on the third account after two failures",
      async (provider) => {
        let outage = false;
        const attempts: string[] = [];
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const key = upstreamKey(init);
            attempts.push(key);
            return outage && key !== "sk-third"
              ? Response.json(
                  {},
                  { status: 503, headers: { "retry-after": "0" } },
                )
              : Response.json({});
          },
        );
        if (provider === "claude") await addApiAccount(fixture, "sk-third");
        else
          await addExistingAccount(fixture, provider, {
            label: null,
            priority: 100,
          });
        const send = async (id: string) => {
          const response = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            provider === "claude" ? "/v1/messages" : "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), "session-id": id },
              body: provider === "claude" ? claudeBody(id) : "{}",
            },
          );
          expect(response.status).toBe(200);
          await response.text();
        };
        await send("warm");
        outage = true;
        await send("warm");
        await send("warm");
        await send("fresh");
        outage = false;
        await send("warm");
        await send("fresh-after-recovery");
        expect(attempts).toEqual([
          "sk-first",
          "sk-first",
          "sk-first",
          "sk-first",
          "sk-second",
          "sk-third",
          "sk-third",
          "sk-third",
          "sk-third",
          "sk-third",
        ]);
      },
    );

    it.each(["claude", "codex"] as const)(
      "retries a pinned %s session on its account after a transport error",
      async (provider) => {
        let failures = 0;
        const attempts: Array<{ key: string; at: number }> = [];
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const key = upstreamKey(init);
            attempts.push({ key, at: Date.now() });
            if (key === "sk-first" && failures > 0) {
              failures--;
              throw new TypeError("fetch failed");
            }
            return Response.json({});
          },
        );
        const send = async (id: string) => {
          const response = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            provider === "claude" ? "/v1/messages" : "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), "session-id": id },
              body: provider === "claude" ? claudeBody(id) : "{}",
            },
          );
          expect(response.status).toBe(200);
          await response.text();
        };
        await send("warm");
        failures = 1;
        await send("warm");
        expect(attempts.map(({ key }) => key)).toEqual([
          "sk-first",
          "sk-first",
          "sk-first",
        ]);
        expect(
          (attempts[2]?.at ?? 0) - (attempts[1]?.at ?? 0),
        ).toBeGreaterThanOrEqual(990);
      },
    );

    it("fails a pinned session over at once when a transient failure asks for a long wait", async () => {
      let overloaded = false;
      const attempts: string[] = [];
      const fixture = await affinityFixture("claude", async (_input, init) => {
        const key = upstreamKey(init);
        attempts.push(key);
        return overloaded && key === "sk-first"
          ? Response.json({}, { status: 529, headers: { "retry-after": "60" } })
          : Response.json({});
      });
      const send = async (id: string) => {
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          "/v1/messages",
          { headers: authHeaders(fixture.key), body: claudeBody(id) },
        );
        expect(response.status).toBe(200);
        await response.text();
      };
      await send("warm");
      overloaded = true;
      await send("warm");
      overloaded = false;
      await send("warm");
      expect(attempts).toEqual([
        "sk-first",
        "sk-first",
        "sk-second",
        "sk-second",
      ]);
    });

    it.each(["claude", "codex"] as const)(
      "lets new %s conversations bypass long holds while preserving established pins",
      async (provider) => {
        let now = 1_800_000_000_000;
        let limited = false;
        const attempts: string[] = [];
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const headers = new Headers(init?.headers);
            const key =
              headers.get("x-api-key") ??
              headers.get("authorization")?.slice(7) ??
              "";
            attempts.push(key);
            return limited && key === "sk-first"
              ? Response.json(
                  {},
                  { status: 429, headers: { "retry-after": "60" } },
                )
              : Response.json({});
          },
          () => now,
        );
        const send = async (id: string, status = 200) => {
          const response = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            provider === "claude" ? "/v1/messages" : "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), "session-id": id },
              body: provider === "claude" ? claudeBody(id) : "{}",
            },
          );
          expect(response.status).toBe(status);
          await response.text();
        };
        await send("warm");
        limited = true;
        await send("warm", 429);
        await send("fresh");
        await send("warm", 429);
        now += 60_000;
        limited = false;
        await send("warm");
        await send("fresh-after-recovery");
        expect(attempts).toEqual([
          "sk-first",
          "sk-first",
          "sk-second",
          "sk-first",
          "sk-second",
        ]);
      },
    );

    it.each(["claude", "codex"] as const)(
      "fails over immediately when a new %s conversation receives a long rate limit",
      async (provider) => {
        const attempts: string[] = [];
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const headers = new Headers(init?.headers);
            const key =
              headers.get("x-api-key") ??
              headers.get("authorization")?.slice(7) ??
              "";
            attempts.push(key);
            return key === "sk-first"
              ? Response.json(
                  {},
                  { status: 429, headers: { "retry-after": "60" } },
                )
              : Response.json({});
          },
        );
        for (const id of ["fresh", "another"]) {
          const response = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            provider === "claude" ? "/v1/messages" : "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), "session-id": id },
              body: provider === "claude" ? claudeBody(id) : "{}",
            },
          );
          expect(response.status).toBe(200);
          await response.text();
        }
        expect(attempts).toEqual(["sk-first", "sk-second", "sk-second"]);
      },
    );

    it.each(["claude", "codex"] as const)(
      "restores the %s cursor and distinct session pins after a full plugin reload",
      async (provider) => {
        let outage = false;
        const attempts: string[] = [];
        const upstreamFetch: typeof fetch = async (input, init) => {
          if (String(input) === EMPTY_USAGE_URL) return Response.json({});
          const headers = new Headers(init?.headers);
          const key =
            headers.get("x-api-key") ??
            headers.get("authorization")?.slice(7) ??
            "";
          attempts.push(key);
          return Response.json(
            {},
            { status: outage && key === "sk-first" ? 503 : 200 },
          );
        };
        const fixture = await affinityFixture(provider, upstreamFetch);
        let host = fixture.host;
        const send = async (id: string) => {
          const response = await host.harness.behavior.fetchHttp(
            "POST",
            provider === "claude" ? "/v1/messages" : "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), "session-id": id },
              body: provider === "claude" ? claudeBody(id) : "{}",
            },
          );
          expect(response.status).toBe(200);
          await response.text();
        };
        await send("original");
        outage = true;
        await send("fallback");
        outage = false;
        host = await host.harness.lifecycle.reload(
          testPool({
            fetch: upstreamFetch,
            now: () => 1_800_000_000_000,
            usageUrl: EMPTY_USAGE_URL,
            codexUsageUrl: EMPTY_USAGE_URL,
          }),
        );
        const service = host.harness.behavior.runService("hub");
        cleanups.push(async () => {
          service.controller.abort();
          await service.done;
          await host.harness.lifecycle.dispose();
        });
        await vi.waitFor(async () => {
          const status = statusSchema.parse(
            await host.harness.behavior.callRpc("status.get", null),
          );
          expect(status.accepting).toBe(true);
        });
        await send("fresh-after-restart");
        await send("original");
        await send("fallback");
        await send("another-fresh");
        expect(attempts).toEqual([
          "sk-first",
          "sk-first",
          "sk-second",
          "sk-second",
          "sk-first",
          "sk-second",
          "sk-second",
        ]);
      },
    );

    it.each([
      { idleMinutes: 45, reload: false },
      { idleMinutes: 45, reload: true },
      { idleMinutes: 61, reload: false },
      { idleMinutes: 61, reload: true },
    ])(
      "retains Claude session affinity after $idleMinutes idle minutes with reload=$reload",
      async ({ idleMinutes, reload }) => {
        let now = 1_800_000_000_000;
        let outage = false;
        const attempts: Array<string | null> = [];
        const upstreamFetch: typeof fetch = async (_input, init) => {
          const key = new Headers(init?.headers).get("x-api-key");
          attempts.push(key);
          return Response.json(
            {},
            { status: outage && key === "sk-first" ? 503 : 200 },
          );
        };
        const fixture = await affinityFixture(
          "claude",
          upstreamFetch,
          () => now,
        );
        let host = fixture.host;
        const send = async (id: string) => {
          const response = await host.harness.behavior.fetchHttp(
            "POST",
            "/v1/messages",
            {
              headers: authHeaders(fixture.key),
              body: claudeBody(id),
            },
          );
          expect(response.status).toBe(200);
          await response.text();
          return attempts.at(-1);
        };
        expect(await send("original")).toBe("sk-first");
        outage = true;
        expect(await send("fallback")).toBe("sk-second");
        outage = false;
        now += idleMinutes * 60 * 1_000;
        if (reload) {
          host = await host.harness.lifecycle.reload(
            testPool({
              fetch: upstreamFetch,
              now: () => now,
              usageUrl: EMPTY_USAGE_URL,
            }),
          );
          const service = host.harness.behavior.runService("hub");
          cleanups.push(async () => {
            service.controller.abort();
            await service.done;
            await host.harness.lifecycle.dispose();
          });
          await vi.waitFor(async () => {
            const status = statusSchema.parse(
              await host.harness.behavior.callRpc("status.get", null),
            );
            expect(status.accepting).toBe(true);
          });
        }
        expect(await send("original")).toBe("sk-first");
        expect(await send("fresh")).toBe("sk-second");
      },
    );

    it.each(["claude", "codex"] as const)(
      "runs %s sequentially across conversations and keeps a recovered earlier account as backup",
      async (provider) => {
        let now = 1_800_000_000_000;
        let rejected: string | null = null;
        const attempts: string[] = [];
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const headers = new Headers(init?.headers);
            const key =
              headers.get("x-api-key") ??
              headers.get("authorization")?.slice(7) ??
              "";
            attempts.push(key);
            if (key === rejected)
              return Response.json(
                {},
                {
                  status: 429,
                  headers:
                    provider === "claude"
                      ? {
                          "anthropic-ratelimit-unified-5h-status": "rejected",
                          "anthropic-ratelimit-unified-5h-reset": String(
                            now / 1000 + 60,
                          ),
                        }
                      : {
                          "x-codex-primary-over-limit": "true",
                          "x-codex-primary-reset-after-seconds": "60",
                        },
                },
              );
            return attempts.length === 1 ? openStream() : Response.json({});
          },
          () => now,
        );
        const send = (id: string) =>
          fixture.host.harness.behavior.fetchHttp(
            "POST",
            provider === "claude" ? "/v1/messages" : "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), "thread-id": id },
              body: provider === "claude" ? claudeBody(id) : "{}",
            },
          );
        const first = await send("original");
        try {
          await (await send("new-while-busy")).text();
          expect(attempts).toEqual(["sk-first", "sk-first"]);
          rejected = "sk-first";
          await (await send("failover")).text();
          now += 60_000;
          rejected = null;
          await (await send("new-after-recovery")).text();
          await (await send("original")).text();
          await (await send("another-new")).text();
          expect(attempts).toEqual([
            "sk-first",
            "sk-first",
            "sk-first",
            "sk-second",
            "sk-second",
            "sk-first",
            "sk-second",
          ]);
          rejected = "sk-second";
          await (await send("wrap")).text();
          expect(attempts.slice(-2)).toEqual(["sk-second", "sk-first"]);
        } finally {
          await first.body?.cancel();
        }
      },
    );

    it.each<{
      label: string;
      status: number;
      headers: Record<string, string>;
      expected: RetryAvailability;
    }>([
      { label: "ready", status: 200, headers: {}, expected: { kind: "ready" } },
      {
        label: "unknown reset",
        status: 429,
        headers: { "anthropic-ratelimit-unified-5h-status": "rejected" },
        expected: { kind: "unavailable", reason: "reset-unknown" },
      },
      {
        label: "authentication failure",
        status: 401,
        headers: {},
        expected: { kind: "unavailable", reason: "authentication" },
      },
      {
        label: "model-specific window",
        status: 429,
        headers: {
          "anthropic-ratelimit-unified-7d_opus-status": "rejected",
          "anthropic-ratelimit-unified-7d_opus-reset": "1800003600",
        },
        expected: { kind: "blocked", retryAt: 1_800_003_600_000 },
      },
    ])(
      "reports retry availability for $label",
      async ({ status, headers, expected }) => {
        const fixture = await createFixture({
          upstreamUrl: "https://upstream.example",
          options: {
            now: () => 1_800_000_000_000,
            fetch: async () => Response.json({}, { status, headers }),
          },
        });
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          "/v1/messages",
          {
            headers: authHeaders(fixture.key),
            body: JSON.stringify({ model: "claude-opus-4-1", messages: [] }),
          },
        );
        await response.text();
        const input = { threadId: "thread-one", requestId: "creq_aaaaaaaaaa" };
        expect(
          await fixture.host.harness.behavior.callRpc(
            retryAvailabilityMethod,
            input,
          ),
        ).toEqual(expected);
        expect(
          await fixture.host.harness.behavior.callRpc(retryAvailabilityMethod, {
            ...input,
            requestId: "another-request",
          }),
        ).toEqual({ kind: "unavailable", reason: "source-unavailable" });
        await fixture.host.harness.behavior.callRpc("account.disable", {
          id: fixture.account.id,
        });
        expect(
          await fixture.host.harness.behavior.callRpc(
            retryAvailabilityMethod,
            input,
          ),
        ).toEqual({ kind: "unavailable", reason: "no-enabled-account" });
        expect(
          (
            await fixture.host.harness.behavior.fetchHttp(
              "GET",
              "/retry-availability?provider=claude&family=opus",
            )
          ).status,
        ).toBe(401);
        const remote = await fixture.host.harness.behavior.fetchHttp(
          "GET",
          "/retry-availability?provider=claude&family=opus",
          { headers: authHeaders(fixture.key) },
        );
        expect(await remote.json()).toEqual({
          kind: "unavailable",
          reason: "no-enabled-account",
        });
      },
    );

    it.each(["claude", "codex"] as const)(
      "reports the earliest usable %s account after all of its limits reset",
      async (provider) => {
        const now = Date.now();
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const headers = new Headers(init?.headers);
            const first =
              (headers.get("x-api-key") ??
                headers.get("authorization")?.slice(7)) === "sk-first";
            return Response.json(
              {},
              {
                status: 429,
                headers:
                  provider === "claude"
                    ? {
                        "anthropic-ratelimit-unified-5h-status": "rejected",
                        "anthropic-ratelimit-unified-5h-reset": String(
                          (now + (first ? 60_000 : 120_000)) / 1000,
                        ),
                        "anthropic-ratelimit-unified-7d-status": "rejected",
                        "anthropic-ratelimit-unified-7d-reset": String(
                          (now + (first ? 180_000 : 240_000)) / 1000,
                        ),
                      }
                    : {
                        "x-codex-primary-used-percent": "100",
                        "x-codex-primary-window-minutes": "300",
                        "x-codex-primary-reset-after-seconds": first
                          ? "60"
                          : "120",
                        "x-codex-secondary-used-percent": "100",
                        "x-codex-secondary-window-minutes": "10080",
                        "x-codex-secondary-reset-after-seconds": first
                          ? "180"
                          : "240",
                      },
              },
            );
          },
          () => now,
        );
        const threadId = provider === "claude" ? "thread-one" : "thread-codex";
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          provider === "claude" ? "/v1/messages" : "/v1/responses",
          {
            headers: authHeaders(fixture.key),
            body:
              provider === "claude"
                ? claudeBody("pooled-retry")
                : JSON.stringify({ model: "gpt-5", input: [] }),
          },
        );
        expect(response.status).toBe(429);
        await response.text();
        const input = { threadId, requestId: "creq_aaaaaaaaaa" };
        expect(
          await fixture.host.harness.behavior.callRpc(
            retryAvailabilityMethod,
            input,
          ),
        ).toEqual({ kind: "blocked", retryAt: now + 180_000 });
        await fixture.host.harness.behavior.callRpc("bypass.set", {
          threadId,
          bypassed: true,
        });
        await fixture.host.harness.behavior.resolveProviderEnv(
          provider === "claude" ? "claude-code" : "codex",
          { threadId, projectId: "project-one", hostId: "host-one" },
        );
        expect(
          await fixture.host.harness.behavior.callRpc(
            retryAvailabilityMethod,
            input,
          ),
        ).toEqual({ kind: "not-routed" });
      },
    );

    it("returns Codex usage_limit_reached with earliest resets_at only when all usable accounts are quota-exhausted", async () => {
      const now = 1_800_000_000_000;
      const fixture = await affinityFixture(
        "codex",
        async (_input, init) => {
          const key = new Headers(init?.headers).get("authorization");
          const first = key === "Bearer sk-first";
          return Response.json(
            { error: { message: "Account usage exhausted." } },
            {
              status: 429,
              headers: {
                "x-codex-primary-used-percent": "100",
                "x-codex-primary-window-minutes": "300",
                "x-codex-primary-reset-after-seconds": first ? "180" : "360",
              },
            },
          );
        },
        () => now,
      );
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({ model: "gpt-5", input: [] }),
        },
      );
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("180");
      const body = (await response.json()) as {
        error: Record<string, unknown>;
      };
      expect(body.error.type).toBe("usage_limit_reached");
      expect(body.error.resets_at).toBe(now / 1_000 + 180);
      expect("code" in body.error).toBe(false);
    });

    it("omits resets_at on Codex usage_limit_reached when no reset time is known", async () => {
      const now = 1_800_000_000_000;
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        provider: "codex",
        source: "oauth",
        options: {
          now: () => now,
          codexUsageUrl: EMPTY_USAGE_URL,
          codexLogin: async () => ({
            accessToken: "sk-only",
            refreshToken: "refresh",
            idToken: null,
            accountId: "codex-unknown-reset",
            email: null,
            expiresAt: now + 24 * 60 * 60 * 1_000,
          }),
          fetch: async (input) => {
            if (String(input) === EMPTY_USAGE_URL) return Response.json({});
            return Response.json(
              { error: { message: "Account usage exhausted." } },
              {
                status: 429,
                headers: {
                  "x-codex-primary-used-percent": "100",
                  "x-codex-primary-window-minutes": "300",
                },
              },
            );
          },
        },
      });
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({ model: "gpt-5", input: [] }),
        },
      );
      expect(response.status).toBe(429);
      const body = (await response.json()) as {
        error: Record<string, unknown>;
      };
      expect(body.error.type).toBe("usage_limit_reached");
      expect("resets_at" in body.error).toBe(false);
      expect("code" in body.error).toBe(false);
    });

    it("keeps generic Codex rate_limit_error when an account is only transiently held", async () => {
      const now = 1_800_000_000_000;
      const fixture = await affinityFixture(
        "codex",
        async (_input, init) => {
          const key = new Headers(init?.headers).get("authorization");
          if (key === "Bearer sk-first") {
            return Response.json(
              { error: { message: "Account usage exhausted." } },
              {
                status: 429,
                headers: {
                  "x-codex-primary-used-percent": "100",
                  "x-codex-primary-window-minutes": "300",
                  "x-codex-primary-reset-after-seconds": "3600",
                },
              },
            );
          }
          return Response.json(
            { error: { message: "Slow down." } },
            {
              status: 429,
              headers: {
                "retry-after": "30",
              },
            },
          );
        },
        () => now,
      );
      const first = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({ model: "gpt-5", input: [] }),
        },
      );
      expect(first.status).toBe(429);
      await first.text();

      const second = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({ model: "gpt-5", input: [] }),
        },
      );
      expect(second.status).toBe(429);
      expect(second.headers.get("retry-after")).toBe("30");
      const body = (await second.json()) as {
        error: Record<string, unknown>;
      };
      expect(body.error.type).toBe("rate_limit_error");
      expect(body.error.code).toBe("rate_limit_exceeded");
    });

    it("keeps Claude rate_limit_error when all Claude accounts are quota-exhausted", async () => {
      const now = 1_800_000_000_000;
      const fixture = await affinityFixture(
        "claude",
        async () =>
          Response.json(
            { error: { message: "Account usage exhausted." } },
            {
              status: 429,
              headers: {
                "anthropic-ratelimit-unified-5h-status": "rejected",
                "anthropic-ratelimit-unified-5h-reset": String(
                  now / 1_000 + 180,
                ),
              },
            },
          ),
        () => now,
      );
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: claudeBody("exhausted-claude"),
        },
      );
      expect(response.status).toBe(429);
      expect(await response.json()).toMatchObject({
        type: "error",
        error: { type: "rate_limit_error" },
      });
    });

    it.each(["claude", "codex"] as const)(
      "handles %s quota exhaustion and reset with session affinity",
      async (provider) => {
        let now = 1_800_000_000_000;
        const exhausted = new Set<string>();
        const attempts: string[] = [];
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const headers = new Headers(init?.headers);
            const key =
              headers.get("x-api-key") ??
              headers.get("authorization")?.slice(7);
            if (key === undefined)
              throw new Error("Missing account credential.");
            attempts.push(key);
            if (!exhausted.has(key)) return Response.json({ account: key });
            const resetSeconds = key === "sk-first" ? 60 : 120;
            return Response.json(
              { error: { message: "Account usage exhausted." } },
              {
                status: 429,
                headers:
                  provider === "claude"
                    ? {
                        "anthropic-ratelimit-unified-5h-status": "rejected",
                        "anthropic-ratelimit-unified-5h-reset": String(
                          now / 1000 + resetSeconds,
                        ),
                      }
                    : {
                        "x-codex-primary-used-percent": "100",
                        "x-codex-primary-window-minutes": "300",
                        "x-codex-primary-reset-after-seconds":
                          String(resetSeconds),
                      },
              },
            );
          },
          () => now,
        );
        const send = () =>
          fixture.host.harness.behavior.fetchHttp(
            "POST",
            provider === "claude" ? "/v1/messages" : "/v1/responses",
            {
              headers: {
                ...authHeaders(fixture.key),
                "session-id": sessionId,
                "thread-id": "quota-thread",
              },
              body:
                provider === "claude"
                  ? claudeBody(sessionId)
                  : JSON.stringify({ model: "gpt-5", input: [] }),
            },
          );
        const expectAccount = async (account: string) => {
          const response = await send();
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({ account });
        };

        await expectAccount("sk-first");
        exhausted.add("sk-first");
        await expectAccount("sk-second");
        await expectAccount("sk-second");
        now += 60_000;
        exhausted.delete("sk-first");
        await expectAccount("sk-second");
        expect(attempts).toEqual([
          "sk-first",
          "sk-first",
          "sk-second",
          "sk-second",
          "sk-second",
        ]);

        exhausted.add("sk-first");
        exhausted.add("sk-second");
        const unavailable = await send();
        expect(unavailable.status).toBe(429);
        expect(unavailable.headers.get("retry-after")).toBe("60");
        await unavailable.text();
        expect(attempts.slice(5)).toEqual(["sk-second", "sk-first"]);
        const stillUnavailable = await send();
        expect(stillUnavailable.status).toBe(429);
        expect(stillUnavailable.headers.get("retry-after")).toBe("60");
        const unavailableBody = await stillUnavailable.json();
        expect(unavailableBody.error.message).toContain(
          "2027-01-15T08:02:00.000Z",
        );
        expect(unavailableBody.error.message).toContain("60 seconds");
        expect(attempts).toHaveLength(7);

        now += 60_000;
        exhausted.delete("sk-first");
        await expectAccount("sk-first");
        await expectAccount("sk-first");
        expect(attempts.slice(7)).toEqual(["sk-first", "sk-first"]);
        const status = statusSchema.parse(
          await fixture.host.harness.behavior.callRpc("status.get", null),
        );
        expect(status.accounts.map((account) => account.status)).toEqual([
          "ready",
          "exhausted",
        ]);
      },
    );

    describe("parent affinity", () => {
      type Wire =
        | "claude"
        | "codex-fork"
        | "codex-shared-session"
        | "codex-body"
        | "codex-parent-header"
        | "codex-parent-body"
        | "codex-spawn";
      function forkRequest(
        wire: Wire,
        own: string,
        parent: string | null,
      ): { headers: Record<string, string>; body: string } {
        if (wire === "claude")
          return {
            headers: {},
            body: JSON.stringify({
              model: "claude-fable-5",
              metadata: {
                user_id: JSON.stringify({
                  session_id: own,
                  parent_session_id: parent,
                  device_id: "device",
                  account_uuid: "invalid-account-uuid",
                  extra: "keep",
                }),
              },
              messages: [{ role: "user", content: "Identical cached prefix" }],
            }),
          };
        const session =
          (wire === "codex-shared-session" || wire === "codex-body") &&
          parent !== null
            ? parent
            : own;
        const turn = {
          session_id: session,
          thread_id: own,
          forked_from_thread_id:
            wire === "codex-fork" ||
            wire === "codex-shared-session" ||
            wire === "codex-body"
              ? parent
              : null,
          parent_thread_id: wire === "codex-spawn" ? parent : null,
          extra: "keep",
        };
        const bodyOnly = wire === "codex-body" || wire === "codex-parent-body";
        const headers: Record<string, string> = { "session-id": session };
        if (!bodyOnly) headers["thread-id"] = own;
        if (!bodyOnly) headers["x-codex-turn-metadata"] = JSON.stringify(turn);
        if (wire === "codex-parent-header" && parent !== null)
          headers["x-codex-parent-thread-id"] = parent;
        return {
          headers,
          body: JSON.stringify({
            model: "gpt-5",
            prompt_cache_key: "shared-parent-cache",
            client_metadata: {
              session_id: session,
              thread_id: own,
              "x-codex-turn-metadata": JSON.stringify(turn),
              ...(wire === "codex-parent-body" && parent !== null
                ? { "x-codex-parent-thread-id": parent }
                : {}),
            },
            input: [
              {
                type: "message",
                role: "user",
                content: [
                  { type: "input_text", text: "Identical cached prefix" },
                ],
              },
              { type: "compaction", encrypted_content: "preserve" },
            ],
          }),
        };
      }

      it.each<Wire>(["claude", "codex-fork"])(
        "keeps a fork on its short-held parent account over %s",
        async (wire) => {
          const provider = wire === "claude" ? "claude" : "codex";
          const attempts: Array<string | null> = [];
          const parentRetry = deferred();
          const fixture = await affinityFixture(
            provider,
            async (_input, init) => {
              const headers = new Headers(init?.headers);
              attempts.push(
                headers.get("x-api-key") ??
                  headers.get("authorization")?.slice(7) ??
                  null,
              );
              if (attempts.length === 4) await parentRetry.promise;
              return attempts.length === 3
                ? Response.json(
                    {},
                    { status: 429, headers: { "retry-after": "0.25" } },
                  )
                : Response.json({});
            },
          );
          const send = (own: string, parent: string | null) => {
            const request = forkRequest(wire, own, parent);
            return fixture.host.harness.behavior.fetchHttp(
              "POST",
              provider === "claude" ? "/v1/messages" : "/v1/responses",
              {
                headers: { ...authHeaders(fixture.key), ...request.headers },
                body: request.body,
              },
            );
          };
          await (await send("parent", null)).text();
          await movePoolToOtherAccount(fixture, provider);
          const paced = send("parent", null);
          try {
            await vi.waitFor(
              async () => {
                const status = statusSchema.parse(
                  await fixture.host.harness.behavior.callRpc(
                    "status.get",
                    null,
                  ),
                );
                expect(
                  status.accounts.find(
                    (account) => account.id === fixture.account.id,
                  )?.status,
                ).toBe("held");
                expect(attempts).toHaveLength(4);
              },
              { interval: 5 },
            );
            const child = await send("child", "parent");
            expect(child.status).toBe(200);
            await child.text();
            parentRetry.resolve();
            await (await paced).text();
            await (await send("child", "parent")).text();
            expect(attempts).toEqual([
              "sk-first",
              "sk-second",
              "sk-first",
              "sk-first",
              "sk-first",
              "sk-first",
            ]);
          } finally {
            parentRetry.resolve();
            const response = await paced;
            if (!response.bodyUsed) await response.text();
          }
        },
      );

      it.each<Wire>([
        "claude",
        "codex-fork",
        "codex-shared-session",
        "codex-body",
        "codex-parent-header",
        "codex-parent-body",
        "codex-spawn",
      ])(
        "inherits the eligible %s parent once and keeps child failover independent",
        async (wire) => {
          const provider = wire === "claude" ? "claude" : "codex";
          const route =
            provider === "claude" ? "/v1/messages" : "/v1/responses";
          const seen: Array<{ key: string | null; body: string }> = [];
          let rejections = 0;
          const fixture = await affinityFixture(
            provider,
            async (_input, init) => {
              const headers = new Headers(init?.headers);
              seen.push({
                key:
                  headers.get("x-api-key") ??
                  headers.get("authorization")?.slice(7) ??
                  null,
                body: new TextDecoder().decode(
                  init?.body instanceof ArrayBuffer
                    ? init.body
                    : new ArrayBuffer(0),
                ),
              });
              if (seen.length === 1) return openStream();
              if (rejections > 0) {
                rejections--;
                return Response.json(
                  {},
                  { status: 503, headers: { "retry-after": "0" } },
                );
              }
              return Response.json({});
            },
          );
          const send = (own: string, parent: string | null) => {
            const request = forkRequest(wire, own, parent);
            return fixture.host.harness.behavior.fetchHttp("POST", route, {
              headers: { ...authHeaders(fixture.key), ...request.headers },
              body: request.body,
            });
          };
          const held = await send("parent-session", null);
          try {
            const child = await send("child-session", "parent-session");
            expect(child.status).toBe(200);
            await child.text();
            expect(seen[1]?.key).toBe("sk-first");
            expect(seen[1]?.body).toBe(
              forkRequest(wire, "child-session", "parent-session").body,
            );
            rejections = 3;
            const failover = await send("child-session", "parent-session");
            expect(failover.status).toBe(200);
            await failover.text();
            const parent = await send("parent-session", null);
            await parent.text();
            const repeatedChild = await send("child-session", "parent-session");
            await repeatedChild.text();
            expect(seen.map(({ key }) => key)).toEqual([
              "sk-first",
              "sk-first",
              "sk-first",
              "sk-first",
              "sk-first",
              "sk-second",
              "sk-first",
              "sk-second",
            ]);
          } finally {
            await held.body?.cancel();
          }
        },
      );

      describe.each<"claude" | "codex">(["claude", "codex"])(
        "%s parent eligibility",
        (provider) => {
          const wire = provider === "claude" ? "claude" : "codex-fork";
          const route =
            provider === "claude" ? "/v1/messages" : "/v1/responses";
          it.each(["disabled", "expired", "missing", "other host"])(
            "uses ordinary selection when the parent is %s",
            async (reason) => {
              let now = 1_800_000_000_000;
              const attempts: Array<string | null> = [];
              const fixture = await affinityFixture(
                provider,
                async (_input, init) => {
                  const headers = new Headers(init?.headers);
                  attempts.push(
                    headers.get("x-api-key") ??
                      headers.get("authorization")?.slice(7) ??
                      null,
                  );
                  return attempts.length === 1
                    ? openStream()
                    : Response.json({});
                },
                () => now,
              );
              const parent = forkRequest(wire, "parent-session", null);
              const held = await fixture.host.harness.behavior.fetchHttp(
                "POST",
                route,
                {
                  headers: { ...authHeaders(fixture.key), ...parent.headers },
                  body: parent.body,
                },
              );
              try {
                await movePoolToOtherAccount(fixture, provider);
                attempts.splice(1);
                if (reason === "disabled")
                  await fixture.host.harness.behavior.callRpc(
                    "account.disable",
                    { id: fixture.account.id },
                  );
                if (reason === "expired") now += 66 * 60 * 1_000;
                const key =
                  reason === "other host"
                    ? provider === "claude"
                      ? await resolveToken(fixture.host, "host-two")
                      : (await resolveCodexToken(fixture.host, "host-two"))
                          .token
                    : fixture.key;
                const request = forkRequest(
                  wire,
                  "child-session",
                  reason === "missing" ? "missing-parent" : "parent-session",
                );
                const child = await fixture.host.harness.behavior.fetchHttp(
                  "POST",
                  route,
                  {
                    headers: { ...authHeaders(key), ...request.headers },
                    body: request.body,
                  },
                );
                expect(child.status).toBe(200);
                await child.text();
                expect(attempts).toEqual(["sk-first", "sk-second"]);
              } finally {
                await held.body?.cancel();
              }
            },
          );

          it("does not extend the parent lifetime when a child inherits its account", async () => {
            let now = 1_800_000_000_000;
            const attempts: Array<string | null> = [];
            const fixture = await affinityFixture(
              provider,
              async (_input, init) => {
                const headers = new Headers(init?.headers);
                attempts.push(
                  headers.get("x-api-key") ??
                    headers.get("authorization")?.slice(7) ??
                    null,
                );
                return attempts.length === 1 ? openStream() : Response.json({});
              },
              () => now,
            );
            const send = (own: string, parent: string | null) => {
              const request = forkRequest(wire, own, parent);
              return fixture.host.harness.behavior.fetchHttp("POST", route, {
                headers: { ...authHeaders(fixture.key), ...request.headers },
                body: request.body,
              });
            };
            const held = await send("parent-session", null);
            try {
              await movePoolToOtherAccount(fixture, provider);
              attempts.splice(1);
              now += 64 * 60 * 1_000;
              await (await send("child-session", "parent-session")).text();
              now += 2 * 60 * 1_000;
              await (await send("parent-session", null)).text();
              await (await send("child-session", "parent-session")).text();
              expect(attempts).toEqual([
                "sk-first",
                "sk-first",
                "sk-second",
                "sk-first",
              ]);
            } finally {
              await held.body?.cancel();
            }
          });
        },
      );

      it("does not inherit a parent binding from another provider", async () => {
        const attempts: Array<string | null> = [];
        const fixture = await affinityFixture("codex", async (_input, init) => {
          const headers = new Headers(init?.headers);
          attempts.push(
            headers.get("x-api-key") ??
              headers.get("authorization")?.slice(7) ??
              null,
          );
          return attempts.length <= 2 ? openStream() : Response.json({});
        });
        await addApiAccount(fixture, "sk-claude-parent");
        const claude = forkRequest("claude", "parent-session", null);
        const codex = forkRequest("codex-fork", "unrelated-session", null);
        const held = [
          await fixture.host.harness.behavior.fetchHttp(
            "POST",
            "/v1/messages",
            { headers: authHeaders(fixture.key), body: claude.body },
          ),
          await fixture.host.harness.behavior.fetchHttp(
            "POST",
            "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), ...codex.headers },
              body: codex.body,
            },
          ),
        ];
        try {
          await movePoolToOtherAccount(fixture, "codex");
          attempts.splice(2);
          const request = forkRequest(
            "codex-fork",
            "child-session",
            "parent-session",
          );
          const child = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            "/v1/responses",
            {
              headers: { ...authHeaders(fixture.key), ...request.headers },
              body: request.body,
            },
          );
          expect(child.status).toBe(200);
          await child.text();
          expect(attempts).toEqual([
            "sk-claude-parent",
            "sk-first",
            "sk-second",
          ]);
        } finally {
          for (const response of held) await response.body?.cancel();
        }
      });
    });

    it.each<{
      name: string;
      provider: "claude" | "codex";
      headers: Record<string, string>;
      body: string;
    }>([
      {
        name: "Claude JSON",
        provider: "claude",
        headers: {},
        body: claudeBody(sessionId),
      },
      {
        name: "Claude legacy",
        provider: "claude",
        headers: {},
        body: JSON.stringify({
          metadata: {
            user_id: `user_hash_account_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa_session_${sessionId}`,
          },
        }),
      },
      {
        name: "Codex native",
        provider: "codex",
        headers: { "session-id": sessionId, "thread-id": "native-thread" },
        body: "{}",
      },
      {
        name: "Codex legacy",
        provider: "codex",
        headers: { session_id: sessionId },
        body: "{}",
      },
      {
        name: "Codex cache",
        provider: "codex",
        headers: {},
        body: JSON.stringify({ prompt_cache_key: sessionId }),
      },
    ])(
      "keeps $name sessions sticky with host isolation and idle expiry",
      async ({ provider, headers, body }) => {
        let now = 1_800_000_000_000;
        const attempts: Array<string | null> = [];
        const fixture = await affinityFixture(
          provider,
          async (_input, init) => {
            const requestHeaders = new Headers(init?.headers);
            attempts.push(
              provider === "claude"
                ? requestHeaders.get("x-api-key")
                : requestHeaders.get("authorization"),
            );
            return attempts.length === 1 ? openStream() : Response.json({});
          },
          () => now,
        );
        const route = provider === "claude" ? "/v1/messages" : "/v1/responses";
        const keyFor = (key: string) =>
          provider === "claude" ? key : `Bearer ${key}`;
        const send = async (
          key: string,
          requestBody: string,
          sessionHeaders = headers,
        ) => {
          const response = await fixture.host.harness.behavior.fetchHttp(
            "POST",
            route,
            {
              headers: { ...authHeaders(key), ...sessionHeaders },
              body: requestBody,
            },
          );
          await response.text();
          expect(response.status).toBe(200);
          return attempts.at(-1);
        };
        const held = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          route,
          {
            headers: { ...authHeaders(fixture.key), ...headers },
            body,
          },
        );
        try {
          const otherHost =
            provider === "codex"
              ? (await resolveCodexToken(fixture.host, "host-two")).token
              : await resolveToken(fixture.host, "host-two");
          expect(await send(fixture.key, body)).toBe(keyFor("sk-first"));
          await fixture.host.harness.behavior.callRpc("account.disable", {
            id: fixture.account.id,
          });
          expect(await send(otherHost, body)).toBe(keyFor("sk-second"));
          await fixture.host.harness.behavior.callRpc("account.enable", {
            id: fixture.account.id,
          });
          expect(await send(fixture.key, "{}", {})).toBe(keyFor("sk-second"));
          now += 64 * 60 * 1_000;
          expect(await send(fixture.key, body)).toBe(keyFor("sk-first"));
          now += 2 * 60 * 1_000;
          expect(await send(fixture.key, body)).toBe(keyFor("sk-first"));
          now += 66 * 60 * 1_000;
          expect(await send(fixture.key, body)).toBe(keyFor("sk-second"));
        } finally {
          await held.body?.cancel();
        }
      },
    );

    it.each([
      "family quota",
      "auth error",
      "disabled account",
      "network error",
    ])(
      "preserves the correct binding after %s despite an older response completion",
      async (reason) => {
        const attempts: Array<string | null> = [];
        let finishOld = () => {};
        const fixture = await createFixture({
          upstreamUrl: "https://upstream.example",
          apiKey: "sk-first",
          options: {
            fetch: async (_input, init) => {
              const key = new Headers(init?.headers).get("x-api-key");
              attempts.push(key);
              if (attempts.length === 1)
                return new Response(
                  new ReadableStream({
                    start(controller) {
                      controller.enqueue(
                        new TextEncoder().encode("data: old\n\n"),
                      );
                      finishOld = () => {
                        controller.close();
                        finishOld = () => {};
                      };
                    },
                  }),
                  {
                    headers:
                      reason === "family quota"
                        ? {
                            "anthropic-ratelimit-unified-7d_fable-status":
                              "rejected",
                            "anthropic-ratelimit-unified-7d_fable-reset":
                              "4102444800",
                          }
                        : {},
                  },
                );
              if (
                reason === "network error" &&
                key === "sk-first" &&
                attempts.length === 2
              )
                throw new TypeError("network failed");
              return Response.json(
                {},
                {
                  status:
                    reason === "auth error" &&
                    key === "sk-first" &&
                    attempts.length === 2
                      ? 403
                      : 200,
                },
              );
            },
          },
        });
        await addApiAccount(fixture, "sk-second");
        const send = (model: string) =>
          fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
            headers: authHeaders(fixture.key),
            body: claudeBody(sessionId, model),
          });
        const held = await send(
          reason === "family quota" ? "claude-fable-5" : "claude-opus-4-1",
        );
        try {
          if (reason === "disabled account")
            await fixture.host.harness.behavior.callRpc("account.disable", {
              id: fixture.account.id,
            });
          const rebound = await send("claude-fable-5");
          expect(rebound.status).toBe(200);
          await rebound.text();
          if (reason !== "family quota")
            await fixture.host.harness.behavior.callRpc("account.enable", {
              id: fixture.account.id,
            });
          finishOld();
          await held.text();
          const afterCompletion = await send("claude-opus-4-1");
          await afterCompletion.text();
          expect(attempts).toEqual(
            reason === "auth error"
              ? ["sk-first", "sk-first", "sk-second", "sk-second"]
              : reason === "network error"
                ? ["sk-first", "sk-first", "sk-first", "sk-first"]
                : [
                    "sk-first",
                    "sk-second",
                    reason === "family quota" ? "sk-first" : "sk-second",
                  ],
          );
        } finally {
          finishOld();
          if (!held.bodyUsed) await held.body?.cancel();
        }
      },
    );

    it("shares the first binding when simultaneous account listings resume under different load", async () => {
      const attempts: Array<string | null> = [];
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        apiKey: "sk-first",
        options: {
          fetch: async (_input, init) => {
            attempts.push(new Headers(init?.headers).get("x-api-key"));
            return attempts.length === 1 ? openStream() : Response.json({});
          },
        },
      });
      await addApiAccount(fixture, "sk-second");
      const gates = [deferred(), deferred()];
      const originalList = AccountStore.prototype.list;
      let listings = 0;
      const list = vi
        .spyOn(AccountStore.prototype, "list")
        .mockImplementation(async function (this: AccountStore) {
          const index = listings++;
          const accounts = await originalList.call(this);
          if (index < 2) await gates[index]?.promise;
          return accounts;
        });
      const requests = [1, 2].map(() =>
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body: claudeBody(sessionId),
        }),
      );
      try {
        await vi.waitFor(() => expect(listings).toBe(2));
        gates[0]?.resolve();
        await vi.waitFor(() => expect(attempts).toHaveLength(1));
        gates[1]?.resolve();
        const responses = await Promise.all(requests);
        await responses[1]?.text();
        await responses[0]?.body?.cancel();
        expect(attempts).toEqual(["sk-first", "sk-first"]);
      } finally {
        for (const gate of gates) gate.resolve();
        await Promise.allSettled(
          requests.map(async (request) => {
            const response = await request;
            if (!response.bodyUsed) await response.body?.cancel();
          }),
        );
        list.mockRestore();
      }
    });

    it("keeps native Codex HTTP compaction continuations on the same account", async () => {
      const seen: Array<{ headers: Headers; body: string }> = [];
      const compacted = {
        type: "compaction",
        encrypted_content: "encrypted-compaction-fixture",
      };
      const fixture = await affinityFixture("codex", async (_input, init) => {
        seen.push({
          headers: new Headers(init?.headers),
          body: new TextDecoder().decode(
            init?.body instanceof ArrayBuffer ? init.body : new ArrayBuffer(0),
          ),
        });
        if (seen.length === 1) return openStream();
        return new Response(
          `data: ${JSON.stringify({ type: "response.completed", response: { id: `response-${seen.length}`, output: [compacted] } })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      });
      const headers = {
        ...authHeaders(fixture.key),
        "session-id": sessionId,
        "thread-id": "native-thread",
      };
      const held = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        { headers, body: "{}" },
      );
      try {
        const fields = {
          model: "gpt-5",
          prompt_cache_key: "cache-key",
          client_metadata: {
            session_id: "body-session",
            thread_id: "body-thread",
            "x-codex-turn-metadata": "fixture",
          },
          include: ["reasoning.encrypted_content"],
          reasoning: { effort: "high" },
        };
        const input = [
          {
            type: "reasoning",
            encrypted_content: "encrypted-reasoning-fixture",
          },
          { type: "compaction_trigger" },
        ];
        const first = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          "/v1/responses",
          { headers, body: JSON.stringify({ ...fields, input }) },
        );
        expect(first.status).toBe(200);
        await first.text();
        const delta = { type: "message", role: "user", content: "next" };
        const second = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          "/v1/responses",
          {
            headers,
            body: JSON.stringify({
              ...fields,
              input: [...input, compacted, delta],
            }),
          },
        );
        expect(second.status).toBe(200);
        await second.text();
        expect(JSON.parse(seen[1]?.body ?? "{}")).toMatchObject({
          ...fields,
          input,
        });
        expect(JSON.parse(seen[2]?.body ?? "{}")).toMatchObject({
          ...fields,
          input: [...input, compacted, delta],
        });
        expect(seen.map(({ headers }) => headers.get("session-id"))).toEqual([
          sessionId,
          sessionId,
          sessionId,
        ]);
        expect(seen.map(({ headers }) => headers.get("thread-id"))).toEqual([
          "native-thread",
          "native-thread",
          "native-thread",
        ]);
        expect(seen.map(({ headers }) => headers.get("authorization"))).toEqual(
          ["Bearer sk-first", "Bearer sk-first", "Bearer sk-first"],
        );
      } finally {
        await held.body?.cancel();
      }
    });

    it.each([false, true])(
      "preserves a newer session binding outside an older candidate snapshot with a fallback: %s",
      async (hasFallback) => {
        const gate = deferred();
        const attempts: Array<string | null> = [];
        const fixture = await createFixture({
          upstreamUrl: "https://upstream.example",
          apiKey: "sk-first",
          priority: 0,
          options: {
            fetch: async (_input, init) => {
              attempts.push(new Headers(init?.headers).get("x-api-key"));
              if (attempts.length === 1) {
                await gate.promise;
                return Response.json({}, { status: 503 });
              }
              return Response.json({});
            },
          },
        });
        const fallback = await addApiAccount(fixture, "sk-fallback", 20);
        if (!hasFallback)
          await fixture.host.harness.behavior.callRpc("account.disable", {
            id: fallback.id,
          });
        const send = () =>
          fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
            headers: authHeaders(fixture.key),
            body: claudeBody(sessionId),
          });
        const old = send();
        try {
          await vi.waitFor(() => expect(attempts).toEqual(["sk-first"]));
          await addApiAccount(fixture, "sk-new", 10);
          await fixture.host.harness.behavior.callRpc("account.disable", {
            id: fixture.account.id,
          });
          const rebound = await send();
          expect(rebound.status).toBe(200);
          await rebound.text();
          gate.resolve();
          const exhausted = await old;
          expect(exhausted.status).toBe(hasFallback ? 200 : 503);
          await exhausted.text();
          await fixture.host.harness.behavior.callRpc("account.enable", {
            id: fixture.account.id,
          });
          const next = await send();
          expect(next.status).toBe(200);
          await next.text();
          expect(attempts).toEqual(
            hasFallback
              ? ["sk-first", "sk-new", "sk-fallback", "sk-new"]
              : ["sk-first", "sk-new", "sk-new"],
          );
        } finally {
          gate.resolve();
          const response = await old;
          if (!response.bodyUsed) await response.text();
        }
      },
    );

    it("preserves a newer session binding to an already-attempted account", async () => {
      const gate = deferred();
      const attempts: Array<string | null> = [];
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        apiKey: "sk-first",
        priority: 0,
        options: {
          fetch: async (_input, init) => {
            const key = new Headers(init?.headers).get("x-api-key");
            attempts.push(key);
            if (attempts.length === 1)
              return Response.json({}, { status: 503 });
            if (key === "sk-second") {
              await gate.promise;
              return Response.json({}, { status: 503 });
            }
            return Response.json({});
          },
        },
      });
      const second = await addApiAccount(fixture, "sk-second", 10);
      await addApiAccount(fixture, "sk-fallback", 20);
      const send = () =>
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body: claudeBody(sessionId),
        });
      const old = send();
      try {
        await vi.waitFor(() =>
          expect(attempts).toEqual(["sk-first", "sk-second"]),
        );
        await fixture.host.harness.behavior.callRpc("account.disable", {
          id: second.id,
        });
        const rebound = await send();
        expect(rebound.status).toBe(200);
        await rebound.text();
        gate.resolve();
        const fallback = await old;
        expect(fallback.status).toBe(200);
        await fallback.text();
        const next = await send();
        expect(next.status).toBe(200);
        await next.text();
        expect(attempts).toEqual([
          "sk-first",
          "sk-second",
          "sk-first",
          "sk-fallback",
          "sk-first",
        ]);
      } finally {
        gate.resolve();
        const response = await old;
        if (!response.bodyUsed) await response.text();
      }
    });

    it("isolates provider bindings and retains them on hub restart", async () => {
      const attempts: Array<string | null> = [];
      const started = new Set<string>();
      const fixture = await affinityFixture("codex", async (_input, init) => {
        const headers = new Headers(init?.headers);
        const provider = headers.has("x-api-key") ? "claude" : "codex";
        attempts.push(headers.get("x-api-key") ?? headers.get("authorization"));
        if (!started.has(provider)) {
          started.add(provider);
          return openStream();
        }
        return Response.json({});
      });
      await addApiAccount(fixture, "sk-claude-first");
      const claudeSecond = await addApiAccount(fixture, "sk-claude-second");
      const accounts = z
        .array(accountSummarySchema)
        .parse(
          await fixture.host.harness.behavior.callRpc("account.list", null),
        );
      const codexSecond = accounts.find(
        (account) => account.codexAccountId === "codex-account-2",
      );
      if (codexSecond === undefined)
        throw new Error("Missing second Codex account.");
      const sendClaude = () =>
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body: claudeBody(sessionId),
        });
      const sendCodex = () =>
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/responses", {
          headers: { ...authHeaders(fixture.key), "session-id": sessionId },
          body: "{}",
        });
      const held = [await sendClaude(), await sendCodex()];
      try {
        for (const account of [claudeSecond, codexSecond])
          await fixture.host.harness.behavior.callRpc("account.setPriority", {
            accountId: account.id,
            priority: 0,
          });
        await (await sendClaude()).text();
        await (await sendCodex()).text();
        for (const response of held) await response.body?.cancel();
        fixture.service.controller.abort();
        await fixture.service.done;
        const restarted = fixture.host.harness.behavior.runService("hub");
        cleanups.push(async () => {
          restarted.controller.abort();
          await restarted.done;
        });
        await vi.waitFor(async () => {
          const status = statusSchema.parse(
            await fixture.host.harness.behavior.callRpc("status.get", null),
          );
          expect(status.accepting).toBe(true);
        });
        await (await sendClaude()).text();
        await (await sendCodex()).text();
        expect(attempts).toEqual([
          "sk-claude-first",
          "Bearer sk-first",
          "sk-claude-first",
          "Bearer sk-first",
          "sk-claude-first",
          "Bearer sk-first",
        ]);
      } finally {
        for (const response of held)
          if (!response.bodyUsed) await response.body?.cancel();
      }
    });

    it("evicts the least recently used binding at capacity", async () => {
      let lastKey: string | null = null;
      let attempts = 0;
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        apiKey: "sk-first",
        options: {
          now: () => 1_800_000_000_000,
          maxAffinityBindings: 4,
          fetch: async (_input, init) => {
            lastKey = new Headers(init?.headers).get("x-api-key");
            attempts += 1;
            return attempts === 1 ? openStream() : Response.json({});
          },
        },
      });
      const second = await addApiAccount(fixture, "sk-second");
      const send = async (id: string) => {
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          "/v1/messages",
          {
            headers: authHeaders(fixture.key),
            body: claudeBody(id),
          },
        );
        await response.text();
        return lastKey;
      };
      const held = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: claudeBody("oldest"),
        },
      );
      try {
        await movePoolToOtherAccount(fixture, "claude");
        for (let index = 1; index < 4; index += 1)
          await send(`session-${index}`);
        const touched = await send("oldest");
        await send("newest");
        const retained = await send("oldest");
        await held.body?.cancel();
        await movePoolToOtherAccount(fixture, "claude", second.id);
        const nextOldest = await send("session-2");
        const evicted = await send("session-1");
        expect([touched, retained, nextOldest, evicted]).toEqual([
          "sk-first",
          "sk-first",
          "sk-second",
          "sk-first",
        ]);
      } finally {
        if (!held.bodyUsed) await held.body?.cancel();
      }
    });
  });

  it("serializes refresh, writes new tokens with 0600 mode, and uses them", async () => {
    let now = 1_800_000_000_000;
    let refreshCalls = 0;
    const authorizations: Array<string | undefined> = [];
    const upstream = await startUpstream(async (request, response) => {
      if (request.url === "/oauth/token") {
        refreshCalls += 1;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            access_token: "oauth-new",
            refresh_token: "refresh-new",
            expires_in: 3600,
          }),
        );
        return;
      }
      authorizations.push(request.headers.authorization);
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: {
        now: () => now,
        claudeLogin: async () =>
          claudeCredentials({ expiresAt: now + 10 * 60 * 1_000 }),
        refreshUrl: `${upstream.url}/oauth/token`,
      },
    });
    expect(refreshCalls).toBe(0);
    now += 6 * 60 * 1_000;
    let releaseSecretReads = () => {};
    const secretReadsReleased = new Promise<void>((resolve) => {
      releaseSecretReads = resolve;
    });
    const readSecret = AccountStore.prototype.readSecret;
    const pendingSecretReads: ReturnType<typeof readSecret>[] = [];
    const readSecretSpy = vi
      .spyOn(AccountStore.prototype, "readSecret")
      .mockImplementation(async function (this: AccountStore, accountId) {
        const reading = readSecret.call(this, accountId);
        pendingSecretReads.push(reading);
        const secret = await reading;
        await secretReadsReleased;
        return secret;
      });
    const recordUsed = vi.spyOn(AccountStore.prototype, "recordUsed");
    const requests = [1, 2].map(() =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body: "{}",
      }),
    );
    try {
      await vi.waitFor(() => {
        expect(recordUsed).toHaveBeenCalledTimes(2);
      });
      await Promise.all(recordUsed.mock.results.map((result) => result.value));
      await new Promise<void>((resolve) => setImmediate(resolve));
      await Promise.all(pendingSecretReads);
      releaseSecretReads();
      const responses = await Promise.all(requests);
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      await Promise.all(responses.map((response) => response.text()));
    } finally {
      releaseSecretReads();
      await Promise.allSettled(requests);
      readSecretSpy.mockRestore();
      recordUsed.mockRestore();
    }
    expect(refreshCalls).toBe(1);
    expect(authorizations).toEqual(["Bearer oauth-new", "Bearer oauth-new"]);
    const secretPath = path.join(
      fixture.host.bb.storage.experimental_directory(),
      "accounts",
      `account-${fixture.account.id}.json`,
    );
    const secret = accountSecretSchema.parse(
      JSON.parse(await fs.readFile(secretPath, "utf8")),
    );
    expect(secret).toMatchObject({
      kind: "oauth",
      accessToken: "oauth-new",
      refreshToken: "refresh-new",
    });
    if (process.platform !== "win32") {
      expect((await fs.stat(secretPath)).mode & 0o777).toBe(0o600);
    }
  });

  it("refreshes unrelated accounts independently", async () => {
    let now = 1_800_000_000_000;
    let releaseFirstRefresh = () => {};
    const firstRefreshReleased = new Promise<void>((resolve) => {
      releaseFirstRefresh = resolve;
    });
    const refreshes: string[] = [];
    const authorizations: Array<string | undefined> = [];
    const upstream = await startUpstream(async (request, response) => {
      if (request.url === "/oauth/token") {
        const { refresh_token } = z
          .object({ refresh_token: z.string() })
          .parse(JSON.parse((await readRequestBody(request)).toString()));
        refreshes.push(refresh_token);
        if (refresh_token === "refresh-1") await firstRefreshReleased;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            access_token: `new-${refresh_token}`,
            refresh_token: `next-${refresh_token}`,
            expires_in: 3600,
          }),
        );
        return;
      }
      authorizations.push(request.headers.authorization);
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    let signedIn = 0;
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: {
        now: () => now,
        claudeLogin: async () => {
          signedIn += 1;
          return claudeCredentials({
            accessToken: `access-${signedIn}`,
            refreshToken: `refresh-${signedIn}`,
            email: `account-${signedIn}@example.com`,
            expiresAt: now + 10 * 60 * 1_000,
          });
        },
        refreshUrl: `${upstream.url}/oauth/token`,
      },
    });
    const second = accountSchema.parse(
      await addExistingAccount(fixture, "claude", {
        label: "second",
        priority: 200,
      }),
    );
    expect(refreshes).toEqual([]);
    now += 6 * 60 * 1_000;
    const requests: Promise<Response>[] = [];
    try {
      requests.push(
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body: "{}",
        }),
      );
      await vi.waitFor(() => {
        expect(refreshes).toEqual(["refresh-1"]);
      });
      await fixture.host.harness.behavior.callRpc("account.disable", {
        id: fixture.account.id,
      });
      requests.push(
        fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body: "{}",
        }),
      );
      await vi.waitFor(() => {
        expect(authorizations).toEqual(["Bearer new-refresh-2"]);
      });
    } finally {
      releaseFirstRefresh();
      await Promise.allSettled(requests);
    }
    const responses = await Promise.all(requests);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    await Promise.all(responses.map((response) => response.text()));
    expect(refreshes).toEqual(["refresh-1", "refresh-2"]);
    expect(authorizations).toEqual([
      "Bearer new-refresh-2",
      "Bearer new-refresh-1",
    ]);
  });

  describe.each<{ provider: "claude" | "codex"; route: string }>([
    { provider: "claude", route: "/v1/messages" },
    { provider: "codex", route: "/v1/responses" },
  ])("$provider OAuth refresh recovery", ({ provider, route }) => {
    it.each([
      {
        name: "uses valid tokens during temporary failure and retries after backoff",
        elapsedMinutes: 6,
        failureStatus: 503,
        expectedStatus: 200,
      },
      {
        name: "temporarily rejects expired tokens and recovers after backoff",
        elapsedMinutes: 11,
        failureStatus: 503,
        expectedStatus: 503,
      },
      {
        name: "keeps serving a valid access token after invalid_grant without replaying the refresh token",
        elapsedMinutes: 6,
        failureStatus: 400,
        expectedStatus: 200,
      },
    ])("$name", async ({ elapsedMinutes, failureStatus, expectedStatus }) => {
      let now = 1_800_000_000_000;
      const expiresAt = now + 10 * 60 * 1_000;
      const oldToken = testJwt({ exp: expiresAt / 1_000 });
      const newToken = testJwt({ exp: now / 1_000 + 3600 });
      let refreshStatus = failureStatus;
      let refreshCalls = 0;
      const authorizations: Array<string | undefined> = [];
      const upstream = await startUpstream(async (request, response) => {
        await readRequestBody(request);
        response.writeHead(
          request.url === "/oauth/token" ? refreshStatus : 200,
          { "content-type": "application/json" },
        );
        if (request.url === "/oauth/token") {
          refreshCalls += 1;
          response.end(
            JSON.stringify(
              refreshStatus === 200
                ? {
                    access_token: newToken,
                    refresh_token: "new-refresh",
                    expires_in: 3600,
                  }
                : {
                    error:
                      refreshStatus === 400
                        ? "invalid_grant"
                        : "temporarily_unavailable",
                  },
            ),
          );
          return;
        }
        authorizations.push(request.headers.authorization);
        response.end("{}");
      });
      cleanups.push(upstream.close);
      const fixture = await createFixture({
        upstreamUrl: upstream.url,
        provider,
        source: "oauth",
        options: {
          now: () => now,
          claudeLogin: async () =>
            claudeCredentials({ accessToken: oldToken, expiresAt }),
          codexLogin: async () => ({
            accessToken: oldToken,
            refreshToken: "old-refresh",
            idToken: null,
            accountId: "chatgpt-account",
            email: "codex@example.com",
            expiresAt,
          }),
          refreshUrl: `${upstream.url}/oauth/token`,
          codexRefreshUrl: `${upstream.url}/oauth/token`,
          codexUsageUrl: EMPTY_USAGE_URL,
        },
      });
      expect(refreshCalls).toBe(0);
      now += elapsedMinutes * 60 * 1_000;
      for (let request = 0; request < 2; request += 1) {
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          route,
          { headers: authHeaders(fixture.key), body: "{}" },
        );
        await response.text();
        expect(response.status).toBe(expectedStatus);
        expect(refreshCalls).toBe(1);
      }
      const accounts = z
        .array(accountSummarySchema)
        .parse(
          await fixture.host.harness.behavior.callRpc("account.list", null),
        );
      expect(accounts[0]?.error).toBeNull();
      expect(authorizations).toEqual(
        expectedStatus === 200
          ? [`Bearer ${oldToken}`, `Bearer ${oldToken}`]
          : [],
      );
      refreshStatus = 200;
      now += 1_000;
      const recovered = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        route,
        { headers: authHeaders(fixture.key), body: "{}" },
      );
      await recovered.text();
      expect(recovered.status).toBe(200);
      expect(refreshCalls).toBe(failureStatus === 400 ? 1 : 2);
      expect(authorizations.at(-1)).toBe(
        `Bearer ${failureStatus === 400 ? oldToken : newToken}`,
      );
      const recoveredAccounts = z
        .array(accountSummarySchema)
        .parse(
          await fixture.host.harness.behavior.callRpc("account.list", null),
        );
      expect(recoveredAccounts[0]?.error).toBeNull();
    });
  });

  it("expires fallback tokens during refresh backoff and caps Retry-After", async () => {
    let now = 1_800_000_000_000;
    const expiresAt = now + 10 * 60 * 1_000;
    let refreshCalls = 0;
    let refreshStatus = 503;
    const authorizations: Array<string | undefined> = [];
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      if (request.url === "/oauth/token") {
        refreshCalls += 1;
        response.writeHead(refreshStatus, {
          "content-type": "application/json",
          "retry-after": "120",
        });
        response.end(
          JSON.stringify(
            refreshStatus === 503
              ? { error: "temporarily_unavailable" }
              : { access_token: "oauth-new", expires_in: 3600 },
          ),
        );
        return;
      }
      authorizations.push(request.headers.authorization);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: {
        now: () => now,
        claudeLogin: async () => claudeCredentials({ expiresAt }),
        refreshUrl: `${upstream.url}/oauth/token`,
      },
    });
    now = expiresAt - 500;
    const attempts: Array<
      [advanceMs: number, expectedStatus: number, expectedRefreshes: number]
    > = [
      [0, 200, 1],
      [500, 503, 1],
      [59_499, 503, 1],
      [1, 200, 2],
    ];
    for (const [advanceMs, expectedStatus, expectedRefreshes] of attempts) {
      now += advanceMs;
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body: "{}" },
      );
      await response.text();
      expect(response.status).toBe(expectedStatus);
      expect(refreshCalls).toBe(expectedRefreshes);
      refreshStatus = 200;
    }
    expect(authorizations).toEqual(["Bearer oauth-access", "Bearer oauth-new"]);
  });

  it("marks refresh and upstream authorization failures as account errors", async () => {
    const upstream = await startUpstream((request, response) => {
      if (request.url === "/oauth/token") {
        response.writeHead(401, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      response.writeHead(401, { "content-type": "application/json" });
      response.end('{"error":{"message":"bad account"}}');
    });
    cleanups.push(upstream.close);
    const refreshFixture = await createFixture({
      upstreamUrl: upstream.url,
      source: "oauth",
      options: {
        claudeLogin: async () =>
          claudeCredentials({ expiresAt: Date.now() - 1_000 }),
        refreshUrl: `${upstream.url}/oauth/token`,
      },
    });
    const refreshResponse =
      await refreshFixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(refreshFixture.key), body: "{}" },
      );
    expect(refreshResponse.status).toBe(429);
    const refreshAccounts = z
      .array(accountSummarySchema)
      .parse(
        await refreshFixture.host.harness.behavior.callRpc(
          "account.list",
          null,
        ),
      );
    expect(refreshAccounts[0]?.status).toBe("error");
    expect(refreshAccounts[0]?.error).toContain("OAuth refresh failed");

    const authFixture = await createFixture({ upstreamUrl: upstream.url });
    const authResponse = await authFixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(authFixture.key), body: "{}" },
    );
    expect(authResponse.status).toBe(401);
    await authResponse.text();
    const authAccounts = z
      .array(accountSummarySchema)
      .parse(
        await authFixture.host.harness.behavior.callRpc("account.list", null),
      );
    expect(authAccounts[0]?.status).toBe("error");
    expect(authAccounts[0]?.error).toContain("bad account");
  });

  it("suppresses env and health only for the provider whose routing is off", async () => {
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      options: {
        fetch: async () => Response.json({}),
        codexUsageUrl: EMPTY_USAGE_URL,
        codexLogin: async () => ({
          accessToken: "codex-access",
          refreshToken: "codex-refresh",
          idToken: "codex-id",
          accountId: "chatgpt-account",
          email: "codex@example.com",
          expiresAt: Date.now() + 60_000,
        }),
      },
    });
    await addExistingAccount(fixture, "codex", { label: null, priority: 100 });
    const disabled = await fixture.host.harness.behavior.runCli([
      "routing",
      "claude",
      "--off",
    ]);
    expect(disabled).toMatchObject({ exitCode: 0 });
    await expect(
      fixture.host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: "thread-off",
        projectId: "project-one",
        hostId: "host-one",
      }),
    ).resolves.toEqual([]);
    await expect(
      fixture.host.harness.behavior.resolveProviderEnvHealth("claude-code", {
        hostId: "host-one",
      }),
    ).resolves.toBeNull();
    await expect(resolveCodexToken(fixture.host)).resolves.toMatchObject({
      baseUrl: "/api/v1/plugins/account-pool/http/v1",
    });
    const result = statusSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.get", null),
    );
    expect(result.routing).toEqual({ claude: false, codex: true });
  });

  it("records the selected account's last-use time and host", async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    let now = 1_800_000_000_000;
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      options: { now: () => now },
    });
    const changedCount = () =>
      fixture.host.harness.inspection.realtimeSignals.filter(
        (signal) => signal.channel === "accounts-changed",
      ).length;
    const baseline = changedCount();
    const forward = async (key: string) => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(key), body: "{}" },
      );
      await response.text();
    };
    await forward(fixture.key);
    expect(changedCount()).toBe(baseline + 1);
    now += 1_000;
    await forward(fixture.key);
    expect(changedCount()).toBe(baseline + 1);
    const secondHostKey = await resolveToken(
      fixture.host,
      "host-two",
      "thread-two",
    );
    await forward(secondHostKey);
    expect(changedCount()).toBe(baseline + 2);
    const result = statusSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.get", null),
    );
    expect(result.accounts[0]).toMatchObject({
      lastUsedAt: now,
      lastUsedHostId: "host-two",
      lastUsedHostName: "Two",
    });
  });

  it("drains completed streams and aborts a stuck stream after the stop deadline", async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("data: started\n\n");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({
      upstreamUrl: upstream.url,
      options: { drainTimeoutMs: 40 },
    });
    const response = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: authHeaders(fixture.key),
        body: "{}",
      },
    );
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("Expected a streaming body.");
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("data: started\n\n");
    const startedAt = Date.now();
    fixture.service.controller.abort();
    await fixture.service.done;
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(30);
    const stopped = await reader.read();
    expect(new TextDecoder().decode(stopped.value)).toContain(
      "Account Pooler stopped",
    );
    const rejected = await fixture.host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: authHeaders(fixture.key), body: "{}" },
    );
    expect(rejected.status).toBe(503);
  });
});

describe("sequential pool recovery", () => {
  const body = JSON.stringify({
    model: "claude-opus-4-1",
    metadata: { user_id: JSON.stringify({ session_id: "review-session" }) },
  });

  it("bounds repeated waits when a session's rate-limit hold keeps extending", async () => {
    let attempts = 0;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      options: {
        now: () => 1_800_000_000_000,
        fetch: async () =>
          ++attempts === 1
            ? Response.json({})
            : Response.json(
                {},
                { status: 429, headers: { "retry-after": "0.01" } },
              ),
      },
    });
    const send = () =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body,
        signal: AbortSignal.timeout(1_000),
      });
    await (await send()).text();
    const paced = await send();
    expect(paced.status).toBe(429);
    await paced.text();
    const held = await send();
    expect(held.status).toBe(429);
    await held.text();
    expect(attempts).toBe(3);
  });

  it("keeps a paced session on its account when another request arrives during a short hold", async () => {
    const attempts: Array<string | null> = [];
    let now = 1_800_000_000_000;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-first",
      options: {
        now: () => now,
        fetch: async (_input, init) => {
          attempts.push(new Headers(init?.headers).get("x-api-key"));
          return attempts.length === 2
            ? Response.json(
                {},
                {
                  status: 429,
                  headers: {
                    "retry-after": "0.25",
                    "anthropic-ratelimit-unified-5h-status": "allowed",
                    "anthropic-ratelimit-unified-overage-status": "rejected",
                  },
                },
              )
            : Response.json({});
        },
      },
    });
    await addApiAccount(fixture, "sk-second");
    const send = () =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body,
      });
    await (await send()).text();
    const paced = send();
    try {
      await vi.waitFor(async () => {
        const status = statusSchema.parse(
          await fixture.host.harness.behavior.callRpc("status.get", null),
        );
        expect(
          status.accounts.find((account) => account.id === fixture.account.id)
            ?.status,
        ).toBe("held");
      });
      const duringHold = send();
      now += 249;
      const duringHoldResponse = await duringHold;
      expect(duringHoldResponse.status).toBe(200);
      await duringHoldResponse.text();
      now += 1;
      await (await paced).text();
      await (await send()).text();
      expect(attempts).toEqual([
        "sk-first",
        "sk-first",
        "sk-first",
        "sk-first",
        "sk-first",
      ]);
    } finally {
      const response = await paced;
      if (!response.bodyUsed) await response.text();
    }
  });

  it("keeps the last working binding after every account fails during a provider outage", async () => {
    const attempts: Array<string | null> = [];
    let outage = false;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-first",
      options: {
        fetch: async (_input, init) => {
          attempts.push(new Headers(init?.headers).get("x-api-key"));
          return outage
            ? Response.json(
                {},
                { status: 503, headers: { "retry-after": "0" } },
              )
            : Response.json({});
        },
      },
    });
    await addApiAccount(fixture, "sk-second");
    const send = () =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body,
      });
    await (await send()).text();
    outage = true;
    const failed = await send();
    expect(failed.status).toBe(503);
    await failed.text();
    outage = false;
    await (await send()).text();
    expect(attempts).toEqual([
      "sk-first",
      "sk-first",
      "sk-first",
      "sk-first",
      "sk-second",
      "sk-first",
    ]);
  });

  it("sends new conversations to accounts past the switch threshold behind those below it until the provider refuses them", async () => {
    const now = 1_800_000_000_000;
    const resetAt = String((now + 60 * 60 * 1_000) / 1_000);
    const attempts: Array<string | null> = [];
    const refused = new Set<string>();
    const utilization: Record<string, string> = {
      "sk-first": "0.99",
      "sk-second": "1",
    };
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-first",
      options: {
        now: () => now,
        fetch: async (_input, init) => {
          const key = new Headers(init?.headers).get("x-api-key") ?? "";
          attempts.push(key);
          if (refused.has(key))
            return Response.json(
              {},
              {
                status: 429,
                headers: {
                  "anthropic-ratelimit-unified-5h-status": "rejected",
                  "anthropic-ratelimit-unified-5h-reset": resetAt,
                },
              },
            );
          return Response.json(
            {},
            {
              headers:
                key in utilization
                  ? {
                      "anthropic-ratelimit-unified-5h-utilization":
                        utilization[key] ?? "",
                      "anthropic-ratelimit-unified-5h-status": "allowed",
                      "anthropic-ratelimit-unified-5h-reset": resetAt,
                    }
                  : {},
            },
          );
        },
      },
    });
    await addApiAccount(fixture, "sk-second");
    const send = async () => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body: "{}" },
      );
      await response.text();
      return response.status;
    };

    expect(await send()).toBe(200);
    expect(await send()).toBe(200);
    expect(await send()).toBe(200);
    expect(attempts).toEqual(["sk-first", "sk-second", "sk-second"]);

    refused.add("sk-second");
    expect(await send()).toBe(200);
    expect(attempts.slice(3)).toEqual(["sk-second", "sk-first"]);

    await addApiAccount(fixture, "sk-third");
    expect(await send()).toBe(200);
    expect(attempts.at(-1)).toBe("sk-third");
  });

  it("keeps a conversation on its account past the switch threshold until the provider refuses it", async () => {
    const attempts: Array<string | null> = [];
    let refused = false;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-first",
      options: {
        now: () => 1_800_000_000_000,
        fetch: async (_input, init) => {
          const key = new Headers(init?.headers).get("x-api-key");
          attempts.push(key);
          const rejected = refused && key === "sk-first";
          return Response.json(
            {},
            {
              status: rejected ? 429 : 200,
              headers:
                key === "sk-first"
                  ? {
                      "anthropic-ratelimit-unified-5h-utilization": "0.99",
                      "anthropic-ratelimit-unified-5h-status": rejected
                        ? "rejected"
                        : "allowed",
                      "anthropic-ratelimit-unified-5h-reset": "1800003600",
                    }
                  : {},
            },
          );
        },
      },
    });
    await addApiAccount(fixture, "sk-second");
    const send = async (session: string) => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({
            model: "claude-opus-4-1",
            metadata: { user_id: JSON.stringify({ session_id: session }) },
          }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    };

    await send("pinned");
    await send("pinned");
    await send("new");
    await send("pinned");
    refused = true;
    await send("pinned");
    await send("pinned");

    expect(attempts).toEqual([
      "sk-first",
      "sk-first",
      "sk-second",
      "sk-first",
      "sk-first",
      "sk-second",
      "sk-second",
    ]);
  });

  it("prefers an account past the threshold that the provider accepts over extra usage", async () => {
    const attempts: Array<string | null> = [];
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-first",
      options: {
        now: () => 1_800_000_000_000,
        fetch: async (_input, init) => {
          const key = new Headers(init?.headers).get("x-api-key");
          attempts.push(key);
          return Response.json(
            {},
            {
              headers:
                key === "sk-first"
                  ? {
                      "anthropic-ratelimit-unified-5h-utilization": "0.99",
                      "anthropic-ratelimit-unified-5h-status": "allowed",
                      "anthropic-ratelimit-unified-5h-reset": "1800003600",
                    }
                  : {
                      "anthropic-ratelimit-unified-5h-utilization": "1",
                      "anthropic-ratelimit-unified-5h-status": "rejected",
                      "anthropic-ratelimit-unified-5h-reset": "1800003600",
                      "anthropic-ratelimit-unified-overage-status": "allowed",
                    },
            },
          );
        },
      },
    });
    await addApiAccount(fixture, "sk-second");
    const send = async (requestBody: string) => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body: requestBody },
      );
      expect(response.status).toBe(200);
      await response.text();
    };

    await send("{}");
    await send(body);
    await send("{}");
    await send(body);

    expect(attempts).toEqual(["sk-first", "sk-second", "sk-first", "sk-first"]);
  });

  it("reports an account past the switch threshold as exhausted only once the provider refuses it", async () => {
    let refused = false;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      options: {
        now: () => 1_800_000_000_000,
        fetch: async () =>
          Response.json(
            {},
            {
              status: refused ? 429 : 200,
              headers: {
                "anthropic-ratelimit-unified-7d-utilization": "0.99",
                "anthropic-ratelimit-unified-7d-status": refused
                  ? "rejected"
                  : "allowed",
                "anthropic-ratelimit-unified-7d-reset": "1800086400",
              },
            },
          ),
      },
    });
    const status = async () => {
      await (
        await fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
          headers: authHeaders(fixture.key),
          body,
        })
      ).text();
      const result = await fixture.host.harness.behavior.runCli([
        "status",
        "--json",
      ]);
      return statusReportSchema.parse(JSON.parse(result.stdout)).accounts[0]
        ?.status;
    };

    expect(await status()).toBe("ready");
    refused = true;
    expect(await status()).toBe("exhausted");
  });

  it("waits only for windows the provider refused before retrying", async () => {
    const now = 1_800_000_000_000;
    const seconds = (milliseconds: number) =>
      String((now + milliseconds) / 1_000);
    const hour = 60 * 60 * 1_000;
    const day = 24 * hour;
    const attempts: Array<string | null> = [];
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-first",
      options: {
        now: () => now,
        fetch: async (_input, init) => {
          const key = new Headers(init?.headers).get("x-api-key");
          attempts.push(key);
          return key === "sk-first"
            ? Response.json(
                {},
                {
                  headers: {
                    "anthropic-ratelimit-unified-5h-utilization": "1",
                    "anthropic-ratelimit-unified-5h-reset": seconds(2 * hour),
                    "anthropic-ratelimit-unified-7d-utilization": "0.99",
                    "anthropic-ratelimit-unified-7d-status": "allowed",
                    "anthropic-ratelimit-unified-7d-reset": seconds(6 * day),
                  },
                },
              )
            : Response.json(
                {},
                {
                  status: 429,
                  headers: {
                    "anthropic-ratelimit-unified-5h-status": "rejected",
                    "anthropic-ratelimit-unified-5h-reset": seconds(hour),
                    "anthropic-ratelimit-unified-7d-utilization": "0.99",
                    "anthropic-ratelimit-unified-7d-status": "allowed",
                    "anthropic-ratelimit-unified-7d-reset": seconds(5 * day),
                  },
                },
              );
        },
      },
    });
    await addApiAccount(fixture, "sk-second");
    const send = () =>
      fixture.host.harness.behavior.fetchHttp("POST", "/v1/messages", {
        headers: authHeaders(fixture.key),
        body,
      });
    await (await send()).text();

    const refused = await send();

    expect(attempts).toEqual(["sk-first", "sk-second"]);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("3600");
    expect(await refused.text()).toContain(new Date(now + hour).toISOString());
    expect(
      await fixture.host.harness.behavior.callRpc(retryAvailabilityMethod, {
        threadId: "thread-one",
        requestId: "creq_aaaaaaaaaa",
      }),
    ).toEqual({ kind: "blocked", retryAt: now + hour });
  });

  it("keeps Codex over-limit accounts ineligible until reset when utilization is omitted", async () => {
    let signedIn = 0;
    const attempts: Array<string | null> = [];
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      provider: "codex",
      source: "oauth",
      options: {
        codexUsageUrl: EMPTY_USAGE_URL,
        codexLogin: async () => ({
          accessToken: signedIn++ === 0 ? "sk-first" : "sk-second",
          refreshToken: "refresh",
          idToken: null,
          accountId: `review-codex-account-${signedIn}`,
          email: null,
          expiresAt: Date.now() + 24 * 60 * 60 * 1_000,
        }),
        fetch: async (input, init) => {
          if (String(input) === EMPTY_USAGE_URL) return Response.json({});
          const key = new Headers(init?.headers).get("authorization");
          attempts.push(key);
          return key === "Bearer sk-first"
            ? Response.json(
                {},
                {
                  status: 429,
                  headers: {
                    "x-codex-primary-over-limit": "true",
                    "x-codex-primary-reset-after-seconds": "60",
                    "x-codex-primary-window-minutes": "300",
                  },
                },
              )
            : Response.json({});
        },
      },
    });
    await addExistingAccount(fixture, "codex", { label: null, priority: 100 });
    for (const session of ["first-session", "second-session"]) {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        {
          headers: { ...authHeaders(fixture.key), "thread-id": session },
          body: "{}",
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    }
    expect(attempts).toEqual([
      "Bearer sk-first",
      "Bearer sk-second",
      "Bearer sk-second",
    ]);
    const status = statusSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.get", null),
    );
    expect(
      status.accounts.find((account) => account.id === fixture.account.id)
        ?.status,
    ).toBe("exhausted");
  });

  const emptyPlan = {
    primary_window: { used_percent: 100, reset_at: 4102444800 },
  };
  const includedPlan = {
    allowed: true,
    primary_window: {
      used_percent: 0,
      reset_at: 4102444800,
      limit_window_seconds: 604800,
    },
  };
  const funded = { has_credits: true, unlimited: false };
  const depleted = { has_credits: false, unlimited: false };
  const cap = { reached: true };
  it.each([
    ["funded", emptyPlan, funded, null, 200],
    [
      "unlimited",
      emptyPlan,
      { has_credits: false, unlimited: true },
      null,
      200,
    ],
    ["depleted", emptyPlan, depleted, null, 429],
    ["unknown", emptyPlan, null, null, 429],
    ["workspace cap with included capacity", includedPlan, depleted, cap, 200],
    [
      "individual cap with included capacity",
      includedPlan,
      funded,
      {
        reached: false,
        individual_limit: { remaining_percent: 0, reset_at: 4102444800 },
      },
      200,
    ],
    ["cap without windows", {}, funded, cap, 429],
    [
      "cap with exhausted secondary window",
      { ...includedPlan, secondary_window: emptyPlan.primary_window },
      funded,
      cap,
      429,
    ],
    [
      "cap with refused plan",
      { ...includedPlan, allowed: false },
      funded,
      cap,
      429,
    ],
  ])(
    "routes Codex requests with %s",
    async (_label, rateLimit, credits, spendControl, expected) => {
      let calls = 0;
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        provider: "codex",
        source: "oauth",
        options: {
          codexUsageUrl: "https://upstream.example/usage",
          codexLogin: async () => ({
            accessToken: "codex-credit",
            refreshToken: "refresh",
            expiresAt: Date.now() + 3600000,
            idToken: null,
            accountId: "codex-qa",
            email: null,
          }),
          fetch: async (input) => {
            if (new URL(String(input)).pathname === "/usage")
              return Response.json({
                rate_limit: rateLimit,
                credits,
                spend_control: spendControl,
              });
            calls++;
            return Response.json({ ok: true });
          },
        },
      });
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        { headers: authHeaders(fixture.key), body: "{}" },
      );
      expect(response.status).toBe(expected);
      await response.text();
      expect(calls).toBe(expected === 200 ? 1 : 0);
      const report = statusSchema.parse(
        await fixture.host.harness.behavior.callRpc("status.get", null),
      );
      expect(report.accounts[0]?.status).toBe(
        expected === 200 ? "ready" : "exhausted",
      );
      expect(report.accounts[0]?.extraUsage?.status ?? null).toBe(
        credits === null
          ? null
          : expected === 200 && spendControl === null
            ? "allowed"
            : "rejected",
      );
    },
  );

  it("returns Codex paid pins to recovered subscriptions and persists spending restrictions", async () => {
    let now = Date.now();
    let signIns = 0;
    let includedPercent = 10;
    let spendingBlocked = false;
    const calls: string[] = [];
    const options: FixtureOptions = {
      now: () => now,
      codexUsageUrl: "https://upstream.example/usage",
      codexLogin: async () => ({
        accessToken: ++signIns === 1 ? "paid" : "included",
        refreshToken: "refresh",
        expiresAt: now + 3600000,
        idToken: null,
        accountId: "codex-qa",
        email: null,
      }),
      fetch: async (input, init) => {
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        if (new URL(String(input)).pathname === "/usage")
          return Response.json({
            rate_limit: {
              primary_window: {
                used_percent: auth === "Bearer paid" ? 100 : includedPercent,
                reset_at: 4102444800,
              },
            },
            credits: {
              has_credits: auth === "Bearer paid",
              unlimited: false,
            },
          });
        calls.push(auth);
        return spendingBlocked
          ? Response.json(
              {},
              {
                status: 429,
                headers: {
                  "x-codex-rate-limit-reached-type":
                    "workspace_member_usage_limit_reached",
                },
              },
            )
          : Response.json({ ok: true });
      },
    };
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      provider: "codex",
      source: "oauth",
      priority: 1,
      options,
    });
    const second = accountSchema.parse(
      await addExistingAccount(fixture, "codex", {
        label: "Included",
        priority: 2,
      }),
    );
    let host = fixture.host;
    const send = async () => {
      const response = await host.harness.behavior.fetchHttp(
        "POST",
        "/v1/responses",
        {
          headers: {
            ...authHeaders(fixture.key),
            "session-id": "credit-session",
          },
          body: "{}",
        },
      );
      await response.text();
      return response.status;
    };
    expect(await send()).toBe(200);
    includedPercent = 100;
    await host.harness.behavior.callRpc("account.refreshUsage", {
      accountId: second.id,
    });
    expect(await send()).toBe(200);
    includedPercent = 10;
    now += 30000;
    expect(await send()).toBe(200);
    expect(calls).toEqual([
      "Bearer included",
      "Bearer paid",
      "Bearer included",
    ]);
    includedPercent = 100;
    await host.harness.behavior.callRpc("account.refreshUsage", {
      accountId: second.id,
    });
    spendingBlocked = true;
    expect(await send()).toBe(429);
    host = await host.harness.lifecycle.reload(testPool(options));
    const service = host.harness.behavior.runService("hub");
    cleanups.push(async () => {
      service.controller.abort();
      await service.done;
      await host.harness.lifecycle.dispose();
    });
    await vi.waitFor(async () =>
      expect(
        statusSchema.parse(
          await host.harness.behavior.callRpc("status.get", null),
        ).accepting,
      ).toBe(true),
    );
    expect(await send()).toBe(429);
    expect(calls).toHaveLength(4);
    expect(
      statusSchema
        .parse(await host.harness.behavior.callRpc("status.get", null))
        .accounts.find((a) => a.id === fixture.account.id)?.usageRestriction
        ?.reason,
    ).toBe("workspace_member_usage_limit_reached");
  });

  it.each([
    [
      "enabled",
      {
        is_enabled: true,
        monthly_limit: 1000,
        used_credits: 100,
        utilization: 10,
      },
      200,
    ],
    [
      "unlimited",
      {
        is_enabled: true,
        monthly_limit: null,
        used_credits: 100,
        utilization: null,
      },
      200,
    ],
    [
      "disabled",
      { is_enabled: false, monthly_limit: 1000, used_credits: 0 },
      429,
    ],
    [
      "spent",
      { is_enabled: true, monthly_limit: 1000, used_credits: 1000 },
      429,
    ],
    ["100 percent", { is_enabled: true, utilization: 100 }, 429],
    ["unobserved", null, 429],
  ])(
    "routes exhausted Claude accounts with %s extra usage",
    async (_name, extraUsage, expectedStatus) => {
      const calls: string[] = [];
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        source: "oauth",
        options: {
          usageUrl: "https://upstream.example/usage",
          claudeLogin: async () => claudeCredentials(),
          fetch: async (input) => {
            const pathname = new URL(String(input)).pathname;
            if (pathname === "/usage")
              return Response.json({
                five_hour: { utilization: 100, resets_at: "4102444800" },
                extra_usage: extraUsage,
              });
            calls.push(pathname);
            return Response.json({ ok: true });
          },
        },
      });
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body,
        },
      );
      expect(response.status).toBe(expectedStatus);
      await response.text();
      expect(calls).toEqual(expectedStatus === 200 ? ["/v1/messages"] : []);
      const status = await fixture.host.harness.behavior.runCli([
        "status",
        "--json",
      ]);
      expect(
        statusReportSchema.parse(JSON.parse(status.stdout)).accounts[0],
      ).toMatchObject({
        status: expectedStatus === 200 ? "ready" : "exhausted",
        extraUsage:
          extraUsage === null
            ? null
            : {
                status: expectedStatus === 200 ? "allowed" : "rejected",
                source: "usage",
              },
      });
    },
  );

  it.each(["shared", "family"])(
    "prefers subscription quota over %s extra usage and leaves paid pins on recovery",
    async (scope) => {
      let now = Date.now();
      let firstPercent = 100;
      let secondPercent = 10;
      let signInCount = 0;
      const attempts: string[] = [];
      const fixture = await createFixture({
        upstreamUrl: "https://upstream.example",
        source: "oauth",
        priority: 1,
        options: {
          now: () => now,
          usageUrl: "https://upstream.example/usage",
          claudeLogin: async () =>
            claudeCredentials({
              accessToken: ++signInCount === 1 ? "paid" : "included",
            }),
          fetch: async (input, init) => {
            const key = new Headers(init?.headers).get("authorization");
            if (new URL(String(input)).pathname === "/usage")
              return Response.json({
                [scope === "shared" ? "five_hour" : "seven_day_opus"]: {
                  utilization:
                    key === "Bearer paid" ? firstPercent : secondPercent,
                  resets_at: "4102444800",
                },
                extra_usage: {
                  is_enabled: key === "Bearer paid",
                  monthly_limit: 1000,
                  used_credits: 0,
                },
              });
            attempts.push(key ?? "missing");
            return Response.json({ ok: true });
          },
        },
      });
      const second = accountSchema.parse(
        await addExistingAccount(fixture, "claude", {
          label: "included",
          priority: 2,
        }),
      );
      const send = async (id: string) => {
        const response = await fixture.host.harness.behavior.fetchHttp(
          "POST",
          "/v1/messages",
          {
            headers: authHeaders(fixture.key),
            body: JSON.stringify({
              model: "claude-opus-4-1",
              metadata: { user_id: JSON.stringify({ session_id: id }) },
            }),
          },
        );
        expect(response.status).toBe(200);
        await response.text();
      };
      await send("pinned");
      secondPercent = 100;
      await fixture.host.harness.behavior.callRpc("account.refreshUsage", {
        accountId: second.id,
      });
      await send("pinned");
      await send("new-paid");
      secondPercent = 10;
      now += 30_000;
      await send("new-paid");
      await send("new-included");
      firstPercent = 0;
      await fixture.host.harness.behavior.callRpc("account.refreshUsage", {
        accountId: fixture.account.id,
      });
      await send("new-included");
      expect(attempts).toEqual([
        "Bearer included",
        "Bearer paid",
        "Bearer paid",
        "Bearer included",
        "Bearer included",
        "Bearer included",
      ]);
    },
  );

  it("learns extra usage from headers, preserves it across restart, and stops on an overage rejection", async () => {
    let rejectOverage = false;
    let upstreamCalls = 0;
    const options: AccountPoolPluginOptions = {
      usageUrl: "https://upstream.example/usage",
      fetch: async (input) => {
        if (new URL(String(input)).pathname === "/usage")
          return Response.json({});
        upstreamCalls++;
        return Response.json(
          {},
          {
            status: rejectOverage ? 429 : 200,
            headers: {
              "anthropic-ratelimit-unified-5h-utilization": "1",
              "anthropic-ratelimit-unified-5h-status": "rejected",
              "anthropic-ratelimit-unified-5h-reset": "4102444800",
              "anthropic-ratelimit-unified-overage-status": rejectOverage
                ? "rejected"
                : "allowed_warning",
            },
          },
        );
      },
    };
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      source: "oauth",
      options,
    });
    let host = fixture.host;
    const send = async () => {
      const response = await host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body },
      );
      await response.text();
      return response.status;
    };
    expect(await send()).toBe(200);
    host = await host.harness.lifecycle.reload(testPool(options));
    const service = host.harness.behavior.runService("hub");
    cleanups.push(async () => {
      service.controller.abort();
      await service.done;
      await host.harness.lifecycle.dispose();
    });
    await vi.waitFor(async () => {
      expect(
        statusSchema.parse(
          await host.harness.behavior.callRpc("status.get", null),
        ).accepting,
      ).toBe(true);
    });
    expect(await send()).toBe(200);
    rejectOverage = true;
    expect(await send()).toBe(429);
    expect(await send()).toBe(429);
    expect(upstreamCalls).toBe(3);
  });

  it("refreshes exhausted usage before refusing a request, at most every 30 seconds per account", async () => {
    let now = Date.now();
    let usagePercent = 100;
    const calls: string[] = [];
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      source: "oauth",
      options: {
        now: () => now,
        usageUrl: "https://upstream.example/usage",
        claudeLogin: async () => claudeCredentials(),
        fetch: async (input) => {
          const url = new URL(String(input));
          calls.push(url.pathname);
          if (url.pathname === "/usage")
            return Response.json({
              seven_day: {
                utilization: usagePercent,
                resets_at: String(Math.floor(now / 1_000) + 3 * 86_400),
              },
            });
          return Response.json({});
        },
      },
    });
    const send = async () => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body },
      );
      await response.text();
      return response.status;
    };
    expect(calls).toEqual(["/usage"]);
    expect(await send()).toBe(429);
    now += 30_000;
    expect(await send()).toBe(429);
    expect(await send()).toBe(429);
    usagePercent = 30;
    expect(await send()).toBe(429);
    now += 30_000;
    expect(await send()).toBe(200);
    expect(calls).toEqual(["/usage", "/usage", "/usage", "/v1/messages"]);
  });

  it("lets concurrent requests share an exhausted-usage recheck", async () => {
    let now = Date.now();
    let usagePercent = 100;
    let releaseUsage = () => {};
    const usageGate = new Promise<void>((resolve) => {
      releaseUsage = resolve;
    });
    const calls: string[] = [];
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      source: "oauth",
      options: {
        now: () => now,
        usageUrl: "https://upstream.example/usage",
        claudeLogin: async () => claudeCredentials(),
        fetch: async (input) => {
          const url = new URL(String(input));
          calls.push(url.pathname);
          if (url.pathname === "/usage") {
            if (usagePercent < 100) await usageGate;
            return Response.json({
              seven_day: {
                utilization: usagePercent,
                resets_at: String(Math.floor(now / 1_000) + 3 * 86_400),
              },
            });
          }
          return Response.json({});
        },
      },
    });
    const send = async () => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        { headers: authHeaders(fixture.key), body },
      );
      await response.text();
      return response.status;
    };
    usagePercent = 30;
    now += 30_000;
    const statuses = Promise.all([send(), send()]);
    await vi.waitFor(() => expect(calls).toEqual(["/usage", "/usage"]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    releaseUsage();
    expect(await statuses).toEqual([200, 200]);
    expect(calls).toEqual(["/usage", "/usage", "/v1/messages", "/v1/messages"]);
  });

  it("applies reordered failover atomically without moving current conversations", async () => {
    const attempts: Array<string | null> = [];
    let rejectFirst = false;
    let rejectThird = false;
    const fixture = await createFixture({
      upstreamUrl: "https://upstream.example",
      apiKey: "sk-first",
      options: {
        fetch: async (_input, init) => {
          const key = new Headers(init?.headers).get("x-api-key");
          attempts.push(key);
          return Response.json(
            {},
            {
              status:
                (key === "sk-first" && rejectFirst) ||
                (key === "sk-third" && rejectThird)
                  ? 503
                  : 200,
            },
          );
        },
      },
    });
    const second = await addApiAccount(fixture, "sk-second");
    const third = await addApiAccount(fixture, "sk-third");
    const send = async (session: string) => {
      const response = await fixture.host.harness.behavior.fetchHttp(
        "POST",
        "/v1/messages",
        {
          headers: authHeaders(fixture.key),
          body: JSON.stringify({
            metadata: { user_id: JSON.stringify({ session_id: session }) },
          }),
        },
      );
      expect(response.status).toBe(200);
      await response.text();
    };
    await send("original");
    const reorder = await fixture.host.harness.behavior.runCli([
      "account",
      "reorder",
      "claude",
      fixture.account.id,
      third.id,
      second.id,
    ]);
    expect(reorder.exitCode).toBe(0);
    const ordered = z
      .array(accountSummarySchema)
      .parse(await fixture.host.harness.behavior.callRpc("account.list", null));
    expect(ordered.map((account) => account.id)).toEqual([
      fixture.account.id,
      third.id,
      second.id,
    ]);
    const persisted = z
      .array(accountSchema)
      .parse(await fixture.host.bb.storage.kv.get("accounts:v1"));
    expect(
      persisted.find((account) => account.id === third.id)?.priority,
    ).toBeLessThan(
      persisted.find((account) => account.id === second.id)?.priority ?? 0,
    );
    for (const accountIds of [
      [fixture.account.id],
      [fixture.account.id, third.id, third.id],
      [fixture.account.id, third.id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
    ]) {
      await expect(
        fixture.host.harness.behavior.callRpc("account.reorder", {
          provider: "claude",
          accountIds,
        }),
      ).rejects.toThrow("exactly once");
    }
    expect(await fixture.host.bb.storage.kv.get("accounts:v1")).toEqual(
      persisted,
    );
    await send("new-before-failover");
    rejectFirst = true;
    await send("advance");
    rejectFirst = false;
    await send("new-after-recovery");
    rejectThird = true;
    await send("advance-again");
    expect(attempts).toEqual([
      "sk-first",
      "sk-first",
      "sk-first",
      "sk-third",
      "sk-third",
      "sk-third",
      "sk-second",
    ]);
    const negativePriority = await fixture.host.harness.behavior.runCli([
      "account",
      "priority",
      second.id,
      "-1",
    ]);
    expect(negativePriority.exitCode, negativePriority.stderr).toBe(0);
    const priority = await fixture.host.harness.behavior.runCli([
      "account",
      "priority",
      second.id,
      "0",
    ]);
    expect(priority.exitCode).toBe(0);
    expect(
      z
        .array(accountSummarySchema)
        .parse(
          await fixture.host.harness.behavior.callRpc("account.list", null),
        )[0]?.id,
    ).toBe(second.id);
  });
});

it("logs a sanitized transport cause when pooled fetch fails", async () => {
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    options: {
      fetch: async () => {
        throw new TypeError("fetch failed with private request data", {
          cause: Object.assign(
            new Error("The session has been destroyed: secret-token"),
            {
              code: "ERR_HTTP2_INVALID_SESSION",
            },
          ),
        });
      },
    },
  });
  const response = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    {
      headers: authHeaders(fixture.key),
      body: "{}",
    },
  );
  expect(response.status).toBe(502);
  expect(await response.text()).not.toContain("secret-token");
  expect(fixture.host.harness.inspection.logEntries).toContainEqual({
    level: "warn",
    message:
      "Account Pooler claude transport failed: ERR_HTTP2_INVALID_SESSION.",
  });
  expect(
    JSON.stringify(fixture.host.harness.inspection.logEntries),
  ).not.toContain("secret-token");
  expect(
    JSON.stringify(fixture.host.harness.inspection.logEntries),
  ).not.toContain("private request data");
});

it("stops fanning out across pooled accounts and backs off per provider on host-level ETIMEDOUT", async () => {
  let now = 1_000_000;
  let claudeUnreachable = false;
  const attempts: string[] = [];
  const timedOutError = () =>
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ETIMEDOUT 160.79.104.10:443"), {
        code: "ETIMEDOUT",
      }),
    });
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    apiKey: "sk-first",
    priority: 0,
    options: {
      now: () => now,
      codexUsageUrl: "data:application/json,{}",
      codexLogin: async () => ({
        accessToken: testJwt({ exp: Math.floor((now + 3_600_000) / 1_000) }),
        refreshToken: "codex-refresh",
        idToken: null,
        accountId: "codex-acct-1",
        email: "codex@example.com",
        expiresAt: now + 3_600_000,
      }),
      fetch: async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.startsWith("data:")) return Response.json({});
        const headers = new Headers(init?.headers);
        if (url.includes("/responses")) {
          attempts.push("codex");
          return Response.json({ ok: true });
        }
        const key = headers.get("x-api-key") ?? "unknown";
        attempts.push(key);
        if (claudeUnreachable) throw timedOutError();
        return Response.json({ ok: true });
      },
    },
  });
  await addApiAccount(fixture, "sk-second", 100);
  await addApiAccount(fixture, "sk-third", 200);
  await addExistingAccount(
    {
      host: fixture.host,
      logins: {
        codexLogin: async () => ({
          accessToken: testJwt({ exp: Math.floor((now + 3_600_000) / 1_000) }),
          refreshToken: "codex-refresh",
          idToken: null,
          accountId: "codex-acct-1",
          email: "codex@example.com",
          expiresAt: now + 3_600_000,
        }),
      },
    },
    "codex",
    { priority: 0 },
  );

  const pinnedBody = JSON.stringify({
    model: "claude-sonnet-4-6",
    metadata: { user_id: JSON.stringify({ session_id: "pinned-1" }) },
  });
  const warm = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: pinnedBody },
  );
  expect(warm.status).toBe(200);
  await warm.text();
  expect(attempts).toEqual(["sk-first"]);

  attempts.length = 0;
  claudeUnreachable = true;
  const firstFailure = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: pinnedBody },
  );
  expect(firstFailure.status).toBe(502);
  expect(firstFailure.headers.get("retry-after")).toBe("2");
  expect(attempts).toEqual(["sk-first"]);

  now += 500;
  const shortCircuited = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: pinnedBody },
  );
  expect(shortCircuited.status).toBe(502);
  expect(shortCircuited.headers.get("retry-after")).toBe("2");
  expect(attempts).toEqual(["sk-first"]);

  const codexResponse = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/responses",
    { headers: authHeaders(fixture.key), body: "{}" },
  );
  expect(codexResponse.status).toBe(200);
  await codexResponse.text();
  expect(attempts).toEqual(["sk-first", "codex"]);

  now += 1_500;
  const secondFailure = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: pinnedBody },
  );
  expect(secondFailure.status).toBe(502);
  expect(secondFailure.headers.get("retry-after")).toBe("4");
  expect(attempts).toEqual(["sk-first", "codex", "sk-first"]);

  now += 4_000;
  claudeUnreachable = false;
  const recovered = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: pinnedBody },
  );
  expect(recovered.status).toBe(200);
  await recovered.text();
  const followUp = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: pinnedBody },
  );
  expect(followUp.status).toBe(200);
  await followUp.text();
  expect(attempts).toEqual([
    "sk-first",
    "codex",
    "sk-first",
    "sk-first",
    "sk-first",
  ]);
});

it("allows only one probe at a time after a provider transport backoff expires and recovers if the probe is canceled", async () => {
  let now = 2_000_000;
  let calls = 0;
  let probeGate = deferred();
  let mode: "timeout" | "hold-then-abort" | "hold-then-ok" = "timeout";
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    apiKey: "sk-first",
    priority: 0,
    options: {
      now: () => now,
      fetch: async (_input, init) => {
        calls++;
        if (mode === "timeout") {
          throw new TypeError("fetch failed", {
            cause: new AggregateError(
              [
                Object.assign(new Error("connect ENETUNREACH"), {
                  code: "ENETUNREACH",
                }),
                Object.assign(new Error("connect ETIMEDOUT"), {
                  code: "ETIMEDOUT",
                }),
              ],
              "",
            ),
          });
        }
        if (mode === "hold-then-abort") {
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("aborted")),
              { once: true },
            );
          });
        }
        await probeGate.promise;
        return Response.json({ ok: true });
      },
    },
  });
  await addApiAccount(fixture, "sk-second", 100);

  const initial = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: "{}" },
  );
  expect(initial.status).toBe(502);
  expect(calls).toBe(1);

  now += 2_000;
  mode = "hold-then-abort";
  const abortController = new AbortController();
  const canceledProbe = fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    {
      headers: authHeaders(fixture.key),
      body: "{}",
      signal: abortController.signal,
    },
  );
  await vi.waitFor(() => {
    expect(calls).toBe(2);
  });

  const concurrentWhileProbing = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: "{}" },
  );
  expect(concurrentWhileProbing.status).toBe(502);
  expect(concurrentWhileProbing.headers.get("retry-after")).toBe("1");
  expect(calls).toBe(2);

  abortController.abort();
  const canceledResponse = await canceledProbe;
  expect(canceledResponse.status).toBe(499);

  mode = "hold-then-ok";
  probeGate = deferred();
  const liveProbe = fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: "{}" },
  );
  await vi.waitFor(() => {
    expect(calls).toBe(3);
  });

  const blockedDuringLiveProbe = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    { headers: authHeaders(fixture.key), body: "{}" },
  );
  expect(blockedDuringLiveProbe.status).toBe(502);
  expect(calls).toBe(3);

  probeGate.resolve();
  const okProbe = await liveProbe;
  expect(okProbe.status).toBe(200);
  await okProbe.text();
});

it("drains a streamed response before disposing the owned transport", async () => {
  const finish = deferred();
  const upstream = await startUpstream(async (request, response) => {
    await readRequestBody(request);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("first");
    await finish.promise;
    response.end("last");
  });
  cleanups.push(upstream.close);
  const hooks: Array<() => void | Promise<void>> = [];
  const fixture = await createFixture({
    upstreamUrl: upstream.url,
    beforePlugin(host) {
      const register = host.bb.onDispose.bind(host.bb);
      vi.spyOn(host.bb, "onDispose").mockImplementation((hook) => {
        hooks.push(hook);
        register(hook);
      });
    },
  });
  const response = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    {
      headers: authHeaders(fixture.key),
      body: "{}",
    },
  );
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("Expected a stream");
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
  const disposeTransport = hooks[0];
  if (disposeTransport === undefined)
    throw new Error("Expected transport disposal");
  const tail = reader.read().then(
    (result) => ({
      kind: "chunk",
      text: new TextDecoder().decode(result.value),
    }),
    () => ({ kind: "error", text: "" }),
  );
  const disposing = disposeTransport();
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    finish.resolve();
    expect(await tail).toEqual({ kind: "chunk", text: "last" });
    expect((await reader.read()).done).toBe(true);
    await disposing;
  } finally {
    finish.resolve();
    await reader.cancel().catch(() => undefined);
    await disposing;
  }
});

it("publishes pooled subscription usage without a display plugin and does not invent unobserved utilization", async () => {
  const upstream = await startUpstream((_request, response) => {
    response.end();
  });
  cleanups.push(upstream.close);
  const fixture = await createFixture({
    upstreamUrl: upstream.url,
    source: "oauth",
    options: {
      usageUrl: `${upstream.url}/usage`,
      claudeLogin: async () => claudeCredentials(),
    },
  });
  const apiKeyAccount = await addApiAccount(fixture, "sk-pay-as-you-go");
  const inventory = UsageSources.members.list.output.parse(
    await fixture.host.harness.behavior.callRpc(usageListMethod, {}),
  );
  expect(inventory.label).toBe("Account Pooler");
  expect(inventory.resources).toEqual([
    expect.objectContaining({
      id: fixture.account.id,
      providerId: "claude-code",
      scope: { kind: "shared" },
    }),
  ]);
  const result = usageMeasurementSchema.parse(
    await fixture.host.harness.behavior.callRpc(usageFetchMethod, {
      resourceId: fixture.account.id,
      refresh: false,
    }),
  );
  expect(result).toMatchObject({
    observedAt: null,
    usage: {
      status: "error",
      message: "Couldn’t check usage for this account.",
    },
  });
  await expect(
    fixture.host.harness.behavior.callRpc(usageFetchMethod, {
      resourceId: apiKeyAccount.id,
      refresh: false,
    }),
  ).rejects.toThrow("no longer exists");
  expect(
    fixture.host.harness.registrations.experimental_publishedRpcMethods.map(
      (entry) => entry.method,
    ),
  ).toEqual(expect.arrayContaining([usageListMethod, usageFetchMethod]));
});

it("answers Provider Usage and Provider Retry when those plugins are on", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "bb-asked-pool-"));
  const host = createFakePluginHost({
    pluginId: "account-pool",
    dataDir,
    sdk: sdkStubs(),
  });
  const usage = fakeService(UsageSources);
  const retry = fakeService(ProviderRetry);
  try {
    await startPlugin(createAccountPoolPlugin(), {
      bb: host.bb,
      services: [usage, retry],
    });
    const [list] = usage.listeners("list");
    await expect(list!({})).resolves.toEqual({
      label: "Account Pooler",
      resources: [],
    });
    const [read] = usage.listeners("read");
    await expect(
      read!({ resourceId: "removed", refresh: false }),
    ).rejects.toThrow("no longer exists");
    const [availability] = retry.listeners("availability");
    await expect(
      availability!({ threadId: "thread", requestId: "request" }),
    ).resolves.toEqual({ kind: "not-routed" });
  } finally {
    await host.harness.lifecycle.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

it("publishes an empty shared usage group before any accounts or settings are configured", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "bb-empty-usage-pool-"));
  const host = createFakePluginHost({
    pluginId: "account-pool",
    dataDir,
    sdk: sdkStubs(),
  });
  const fetch = vi.fn(async () => {
    throw new Error("An empty pool must not contact an upstream");
  });
  try {
    await testPool({ fetch })(host.bb);
    expect(
      host.harness.registrations.experimental_publishedRpcMethods.map(
        (entry) => entry.method,
      ),
    ).toContain(usageListMethod);
    await expect(
      host.harness.behavior.callRpc(usageListMethod, {}),
    ).resolves.toEqual({ label: "Account Pooler", resources: [] });
    await expect(
      host.harness.behavior.callRpc(usageFetchMethod, {
        resourceId: "removed",
        refresh: false,
      }),
    ).rejects.toThrow("no longer exists");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await host.harness.lifecycle.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

describe("Account Pool nested proxy", () => {
  const PARENT_TOKEN = "vqMIj4xUiI3PyvKS2SllSKHsOfxLF_sAZwzNAAvV9TQ";

  interface ParentRecord {
    url: string;
    token: string | null;
    authorization: string | null;
    body: string;
  }

  async function startParent(args: {
    availability?: { claude: boolean; codex: boolean };
    availabilityStatus?: number;
  }): Promise<{ upstream: Upstream; records: ParentRecord[] }> {
    const records: ParentRecord[] = [];
    const upstream = await startUpstream(async (request, response) => {
      const body = await readRequestBody(request);
      records.push({
        url: request.url ?? "",
        token:
          (request.headers["x-bb-account-pool-token"] as string | undefined) ??
          null,
        authorization: request.headers.authorization ?? null,
        body: body.toString("utf8"),
      });
      if ((request.url ?? "").startsWith("/availability")) {
        const status = args.availabilityStatus ?? 200;
        response.writeHead(status, { "content-type": "application/json" });
        response.end(
          JSON.stringify(args.availability ?? { claude: true, codex: true }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
    return { upstream, records };
  }

  async function createChild(args: {
    parentUrl: string | null;
    parentMode?: "proxy" | "isolate";
  }): Promise<ReturnType<typeof createFakePluginHost>> {
    const dataDir = await mkdtemp(
      path.join(tmpdir(), "bb-account-pool-child-"),
    );
    const host = createFakePluginHost({
      pluginId: "account-pool",
      dataDir,
      sdk: sdkStubs(),
    });
    if (args.parentMode !== undefined) {
      await host.bb.storage.kv.set("config", { parentMode: args.parentMode });
    }
    await testPool({
      usageUrl: "data:application/json,{}",
      availabilityTtlMs: 0,
      env:
        args.parentUrl === null
          ? {}
          : {
              BB_ACCOUNT_POOL_PARENT_URL: args.parentUrl,
              BB_ACCOUNT_POOL_PARENT_TOKEN: PARENT_TOKEN,
            },
    })(host.bb);
    host.harness.behavior.runService("hub");
    cleanups.push(async () => {
      await host.harness.lifecycle.dispose();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    return host;
  }

  it("reads retry availability from the parent and fails closed on an unsupported parent", async () => {
    let supported = true;
    const parent = await startUpstream((request, response) => {
      expect(request.headers["x-bb-account-pool-token"]).toBe(PARENT_TOKEN);
      response.setHeader("content-type", "application/json");
      if (request.url === "/availability")
        response.end(JSON.stringify({ claude: true, codex: true }));
      else {
        expect(request.url).toBe(
          "/retry-availability?provider=claude&family=opus",
        );
        response.statusCode = supported ? 200 : 404;
        response.end(
          JSON.stringify({ kind: "blocked", retryAt: 1_800_003_600_000 }),
        );
      }
    });
    cleanups.push(parent.close);
    const child = await createChild({ parentUrl: parent.url });
    await resolveToken(child);
    const input = { threadId: "thread-one", requestId: "creq_aaaaaaaaaa" };
    expect(
      await child.harness.behavior.callRpc(retryAvailabilityMethod, input),
    ).toEqual({ kind: "blocked", retryAt: 1_800_003_600_000 });
    supported = false;
    expect(
      await child.harness.behavior.callRpc(retryAvailabilityMethod, input),
    ).toEqual({ kind: "unavailable", reason: "source-unavailable" });
  });

  const PROVIDER_ENV = {
    claude: [
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_CUSTOM_HEADERS",
      "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
      "BB_CLAUDE_MODELS_URL",
    ],
    codex: ["CODEX_OPENAI_BASE_URL", "CODEX_POOL_AUTH_TOKEN"],
  } as const;

  function envNames(entries: Array<{ name: string }>): string[] {
    return entries.map((entry) => entry.name);
  }

  const neutralised = (provider: "claude" | "codex") =>
    PROVIDER_ENV[provider].map((name) => ({
      name,
      value: "",
      reason:
        "Account Pooler is isolated from the parent bb server's pool on this instance",
      recordValue: true,
    }));

  it.each([
    {
      label: "the instance is set to isolate",
      provider: "claude" as const,
      parentMode: "isolate" as const,
      availability: undefined,
      stopParent: false,
    },
    {
      label: "the parent cannot serve the provider",
      provider: "codex" as const,
      parentMode: undefined,
      availability: { claude: true, codex: false },
      stopParent: false,
    },
    {
      label: "the parent is unreachable",
      provider: "claude" as const,
      parentMode: undefined,
      availability: undefined,
      stopParent: true,
    },
  ])("neutralises inherited routing when $label", async (args) => {
    const parent = await startParent(
      args.availability === undefined
        ? {}
        : { availability: args.availability },
    );
    if (args.stopParent) await parent.upstream.close();
    else cleanups.push(parent.upstream.close);
    const host = await createChild({
      parentUrl: parent.upstream.url,
      ...(args.parentMode === undefined ? {} : { parentMode: args.parentMode }),
    });
    await expect(
      host.harness.behavior.resolveProviderEnv(
        args.provider === "claude" ? "claude-code" : "codex",
        {
          threadId: "thread-one",
          projectId: "project-one",
          hostId: "host-one",
        },
      ),
    ).resolves.toEqual(neutralised(args.provider));
  });

  it("contributes self-pointing routing and the marker while proxying", async () => {
    const parent = await startParent({});
    cleanups.push(parent.upstream.close);
    const host = await createChild({ parentUrl: parent.upstream.url });
    const entries = await host.harness.behavior.resolveProviderEnv(
      "claude-code",
      { threadId: "thread-one", projectId: "project-one", hostId: "host-one" },
    );
    expect(envNames(entries)).toEqual([
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_CUSTOM_HEADERS",
      "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
      "ENABLE_TOOL_SEARCH",
      "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
      "BB_CLAUDE_MODELS_URL",
      "ENABLE_PROMPT_CACHING_1H",
      "BB_ACCOUNT_POOL_PARENT_URL",
      "BB_ACCOUNT_POOL_PARENT_TOKEN",
    ]);
    expect(
      entries.find((entry) => entry.name === "ANTHROPIC_BASE_URL")?.value,
    ).toEqual({ serverPath: "/api/v1/plugins/account-pool/http" });
    expect(
      entries.find((entry) => entry.name === "ANTHROPIC_AUTH_TOKEN")?.value,
    ).not.toBe(PARENT_TOKEN);
  });

  it("forwards pooled traffic to the parent with the parent token", async () => {
    const parent = await startParent({});
    cleanups.push(parent.upstream.close);
    const host = await createChild({ parentUrl: parent.upstream.url });
    const entries = await host.harness.behavior.resolveProviderEnv(
      "claude-code",
      { threadId: "thread-one", projectId: "project-one", hostId: "host-one" },
    );
    const childToken = entries.find(
      (entry) => entry.name === "ANTHROPIC_AUTH_TOKEN",
    )?.value;
    const response = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      {
        headers: { authorization: `Bearer ${String(childToken)}` },
        body: JSON.stringify({ model: "claude-opus-4", messages: [] }),
      },
    );
    expect(response.status).toBe(200);
    await response.text();
    const forwarded = parent.records.filter(
      (record) => record.url === "/v1/messages",
    );
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.token).toBe(PARENT_TOKEN);
    expect(forwarded[0]?.authorization).toBeNull();
    expect(JSON.parse(forwarded[0]?.body ?? "{}")).toEqual({
      model: "claude-opus-4",
      messages: [],
    });
  });

  it("rejects pooled traffic that does not present the child's own token", async () => {
    const parent = await startParent({});
    cleanups.push(parent.upstream.close);
    const host = await createChild({ parentUrl: parent.upstream.url });
    const response = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      { headers: { authorization: `Bearer ${PARENT_TOKEN}` }, body: "{}" },
    );
    expect(response.status).toBe(401);
    expect(
      parent.records.filter((record) => record.url === "/v1/messages"),
    ).toHaveLength(0);
  });

  it("serves availability only to hub token holders", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readRequestBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    cleanups.push(upstream.close);
    const fixture = await createFixture({ upstreamUrl: upstream.url });
    const denied = await fixture.host.harness.behavior.fetchHttp(
      "GET",
      "/availability",
      {},
    );
    expect(denied.status).toBe(401);
    const allowed = await fixture.host.harness.behavior.fetchHttp(
      "GET",
      "/availability",
      { headers: { "x-bb-account-pool-token": fixture.key } },
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ claude: true, codex: false });
  });
});

it("backs off usage checks the provider rate-limits and reports the failure until a check succeeds", async () => {
  let now = Date.now();
  let usage: Response | null = null;
  const calls: string[] = [];
  const weekly = (utilization: number) =>
    Response.json({
      seven_day: {
        utilization,
        resets_at: String(Math.floor(now / 1_000) + 86_400),
      },
    });
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    source: "oauth",
    options: {
      now: () => now,
      usageUrl: "https://upstream.example/usage",
      claudeLogin: async () =>
        claudeCredentials({ expiresAt: now + 30 * 86_400_000 }),
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname !== "/usage") return Response.json({});
        calls.push(url.pathname);
        return usage ?? weekly(83);
      },
    },
  });
  const fetchUsage = async () =>
    usageMeasurementSchema.parse(
      await fixture.host.harness.behavior.callRpc(usageFetchMethod, {
        resourceId: fixture.account.id,
        refresh: true,
      }),
    ).usage;
  const rateLimited = {
    status: "error",
    message: "Anthropic is rate-limiting usage checks for this account.",
  };
  expect(await fetchUsage()).toMatchObject({
    status: "ok",
    windows: [expect.objectContaining({ usedPercent: 83 })],
  });
  usage = Response.json(
    { error: { type: "rate_limit_error" } },
    { status: 429, headers: { "retry-after": "3000" } },
  );
  expect(await fetchUsage()).toMatchObject(rateLimited);
  const rateLimitedCalls = calls.length;
  now += 2_999_000;
  expect(await fetchUsage()).toMatchObject(rateLimited);
  expect(calls).toHaveLength(rateLimitedCalls);
  now += 1_000;
  usage = weekly(10);
  expect(await fetchUsage()).toMatchObject({
    status: "ok",
    windows: [expect.objectContaining({ usedPercent: 10 })],
  });
  expect(calls).toHaveLength(rateLimitedCalls + 1);
});

it("returns current cached usage on passive reads during a 429, but surfaces the error on forced refresh or after reset", async () => {
  let now = Date.now();
  const resetAtSeconds = Math.floor(now / 1_000) + 3_600;
  let usage: Response | null = null;
  const calls: string[] = [];
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    source: "oauth",
    options: {
      now: () => now,
      usageUrl: "https://upstream.example/usage",
      claudeLogin: async () =>
        claudeCredentials({ expiresAt: now + 30 * 86_400_000 }),
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname !== "/usage") return Response.json({});
        calls.push(url.pathname);
        return (
          usage ??
          Response.json({
            five_hour: {
              utilization: 83,
              resets_at: String(resetAtSeconds),
            },
          })
        );
      },
    },
  });
  const fetchUsage = async (refresh: boolean) =>
    usageMeasurementSchema.parse(
      await fixture.host.harness.behavior.callRpc(usageFetchMethod, {
        resourceId: fixture.account.id,
        refresh,
      }),
    ).usage;
  const rateLimited = {
    status: "error",
    message: "Anthropic is rate-limiting usage checks for this account.",
  };
  now += 5 * 60_000;
  usage = Response.json(
    { error: { type: "rate_limit_error" } },
    { status: 429, headers: { "retry-after": "3000" } },
  );
  expect(await fetchUsage(false)).toMatchObject({
    status: "ok",
    windows: [expect.objectContaining({ usedPercent: 83 })],
  });
  const afterRateLimitCalls = calls.length;
  expect(await fetchUsage(true)).toMatchObject(rateLimited);
  expect(calls).toHaveLength(afterRateLimitCalls);
  now = resetAtSeconds * 1_000;
  expect(await fetchUsage(false)).toMatchObject(rateLimited);
  expect(calls).toHaveLength(afterRateLimitCalls + 1);
});

it("backs off 429 usage checks exponentially without Retry-After and retries passively once backoff expires", async () => {
  let now = Date.now();
  let mode: "ok" | "429-no-header" | "500" = "ok";
  const calls: string[] = [];
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    source: "oauth",
    options: {
      now: () => now,
      usageUrl: "https://upstream.example/usage",
      claudeLogin: async () =>
        claudeCredentials({ expiresAt: now + 30 * 86_400_000 }),
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname !== "/usage") return Response.json({});
        calls.push(url.pathname);
        if (mode === "429-no-header")
          return Response.json(
            { error: { type: "rate_limit_error" } },
            { status: 429 },
          );
        if (mode === "500") return Response.json({}, { status: 500 });
        return Response.json({
          seven_day: {
            utilization: 50,
            resets_at: String(Math.floor(now / 1_000) + 86_400),
          },
        });
      },
    },
  });
  const fetchUsage = async (refresh: boolean) =>
    usageMeasurementSchema.parse(
      await fixture.host.harness.behavior.callRpc(usageFetchMethod, {
        resourceId: fixture.account.id,
        refresh,
      }),
    ).usage;
  mode = "429-no-header";
  now += 5 * 60_000;
  expect(await fetchUsage(false)).toMatchObject({ status: "ok" });
  expect(calls).toHaveLength(2);
  now += 29_000;
  expect(await fetchUsage(true)).toMatchObject({ status: "error" });
  expect(calls).toHaveLength(2);
  now += 1_000;
  expect(await fetchUsage(false)).toMatchObject({ status: "ok" });
  expect(calls).toHaveLength(3);
  now += 59_000;
  expect(await fetchUsage(true)).toMatchObject({ status: "error" });
  expect(calls).toHaveLength(3);
  now += 1_000;
  mode = "ok";
  expect(await fetchUsage(false)).toMatchObject({ status: "ok" });
  expect(calls).toHaveLength(4);
  expect(await fetchUsage(true)).toMatchObject({ status: "ok" });
  expect(calls).toHaveLength(5);
  mode = "500";
  now += 5 * 60_000;
  expect(await fetchUsage(false)).toMatchObject({ status: "ok" });
  expect(calls).toHaveLength(6);
  now += 10_000;
  expect(await fetchUsage(false)).toMatchObject({ status: "ok" });
  expect(calls).toHaveLength(6);
  mode = "ok";
  expect(await fetchUsage(true)).toMatchObject({ status: "ok" });
  expect(calls).toHaveLength(7);
});

it("serializes multi-account usage refreshes per provider on hub startup", async () => {
  let signIns = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let usageCalls = 0;
  const options: FixtureOptions = {
    usageUrl: "https://upstream.example/usage",
    claudeLogin: async () =>
      claudeCredentials({ accessToken: `tok-${++signIns}` }),
    fetch: async (input) => {
      if (new URL(String(input)).pathname !== "/usage")
        return Response.json({});
      usageCalls++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 25));
      inFlight--;
      return Response.json({
        seven_day: {
          utilization: 10,
          resets_at: String(Math.floor(Date.now() / 1_000) + 86_400),
        },
      });
    },
  };
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    source: "oauth",
    options,
  });
  await addExistingAccount(fixture, "claude", { label: "second" });
  await addExistingAccount(fixture, "claude", { label: "third" });
  usageCalls = 0;
  maxInFlight = 0;
  const host = await fixture.host.harness.lifecycle.reload(testPool(options));
  const service = host.harness.behavior.runService("hub");
  cleanups.push(async () => {
    service.controller.abort();
    await service.done;
    await host.harness.lifecycle.dispose();
  });
  await vi.waitFor(() => expect(usageCalls).toBe(3));
  expect(maxInFlight).toBe(1);
});

it("refreshes usage and drops a stale 5h window while a streaming request is in flight", async () => {
  const now = Date.now();
  const futureReset = Math.floor(now / 1_000) + 3_600;
  const sevenDayReset = Math.floor(now / 1_000) + 86_400;
  let usageCalls = 0;
  let releaseStream!: () => void;
  const streamDone = new Promise<void>((resolve) => {
    releaseStream = resolve;
  });
  let signalStreamOpen!: () => void;
  const streamOpen = new Promise<void>((resolve) => {
    signalStreamOpen = resolve;
  });
  const fixture = await createFixture({
    upstreamUrl: "https://upstream.example",
    source: "oauth",
    options: {
      now: () => now,
      usageUrl: "https://upstream.example/usage",
      claudeLogin: async () =>
        claudeCredentials({ expiresAt: now + 30 * 86_400_000 }),
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/usage") {
          usageCalls += 1;
          return Response.json({
            five_hour: null,
            seven_day: {
              utilization: 30,
              resets_at: String(sevenDayReset),
            },
          });
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                'event: message_start\ndata: {"type":"message_start"}\n\n',
              ),
            );
            signalStreamOpen();
            void streamDone.then(() => {
              controller.close();
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "anthropic-ratelimit-unified-5h-utilization": "0.5",
            "anthropic-ratelimit-unified-5h-reset": String(futureReset),
            "anthropic-ratelimit-unified-5h-status": "allowed",
            "anthropic-ratelimit-unified-7d-utilization": "0.3",
            "anthropic-ratelimit-unified-7d-reset": String(sevenDayReset),
            "anthropic-ratelimit-unified-7d-status": "allowed",
          },
        });
      },
    },
  });

  const response = await fixture.host.harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    {
      headers: authHeaders(fixture.key),
      body: JSON.stringify({
        model: "claude-sonnet-4-5",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    },
  );
  expect(response.status).toBe(200);
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("Expected a streaming body.");
  try {
    await streamOpen;
    await reader.read();

    const beforeRefresh = statusSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.get", null),
    );
    expect(beforeRefresh.inFlight).toBe(1);
    expect(
      beforeRefresh.accounts[0]?.limitWindows.map((window) => window.slot),
    ).toEqual(["primary", "secondary"]);

    const usageCallsBefore = usageCalls;
    await fixture.host.harness.behavior.callRpc("account.refreshUsage", {
      accountId: fixture.account.id,
    });
    expect(usageCalls).toBe(usageCallsBefore + 1);

    const afterRefresh = statusSchema.parse(
      await fixture.host.harness.behavior.callRpc("status.get", null),
    );
    expect(afterRefresh.inFlight).toBe(1);
    expect(
      afterRefresh.accounts[0]?.limitWindows.map((window) => window.slot),
    ).toEqual(["secondary"]);
  } finally {
    releaseStream();
  }
  while (!(await reader.read()).done) {}
});

it.each(["empty", "malformed", "rate-limited"] as const)(
  "reports %s usage checks through account refresh without discarding cached usage",
  async (failure) => {
    let now = Date.now();
    let fail = false;
    let calls = 0;
    const { host, account } = await createFixture({
      upstreamUrl: "https://upstream.example",
      source: "oauth",
      options: {
        now: () => now,
        usageUrl: "https://upstream.example/usage",
        claudeLogin: async () =>
          claudeCredentials({ expiresAt: now + 30 * 86_400_000 }),
        fetch: async (input) => {
          if (new URL(String(input)).pathname !== "/usage")
            return Response.json({});
          calls++;
          if (fail) {
            if (failure === "malformed")
              return Response.json({ seven_day: { utilization: "invalid" } });
            if (failure === "empty") return Response.json({});
            return new Response(null, {
              status: 429,
              headers: { "retry-after": "300" },
            });
          }
          return Response.json({
            seven_day: {
              utilization: 0,
              resets_at: String(Math.floor(now / 1_000) + 86_400),
            },
          });
        },
      },
    });
    const usage = async (refresh: boolean) =>
      usageMeasurementSchema.parse(
        await host.harness.behavior.callRpc(usageFetchMethod, {
          resourceId: account.id,
          refresh,
        }),
      );
    const refresh = () =>
      host.harness.behavior.runCli(["account", "refresh", account.id]);
    const observedAt = now;
    expect(account.observedAt).toBe(observedAt);
    now += 7 * 3_600_000;
    fail = true;
    expect(await usage(false)).toMatchObject({
      observedAt,
      usage: { status: "ok", windows: [{ usedPercent: 0 }] },
    });
    const before = calls;
    const result = await refresh();
    expect(calls - before).toBe(failure === "rate-limited" ? 0 : 1);
    const list = await host.harness.behavior.runCli([
      "account",
      "list",
      "--json",
    ]);
    expect(JSON.parse(list.stdout)).toMatchObject({
      accounts: [{ observedAt, error: null }],
    });
    expect.soft(result.exitCode, result.stdout).toBe(1);
    expect
      .soft(result.stderr)
      .toMatch(failure === "rate-limited" ? /rate.limit/i : /check usage/i);
    expect.soft((await usage(true)).usage.status).toBe("error");
    fail = false;
    now += 300_000;
    expect((await refresh()).exitCode).toBe(0);
    expect((await usage(false)).observedAt).toBe(now);
  },
);

it("keeps the usage result and Retry-After when the optional profile lookup throws", async () => {
  let now = Date.now();
  let limited = false;
  let calls = 0;
  const { host, account } = await createFixture({
    upstreamUrl: "https://upstream.example",
    source: "oauth",
    options: {
      now: () => now,
      usageUrl: "https://upstream.example/usage",
      oauthProfileUrl: "https://upstream.example/profile",
      claudeLogin: async () => claudeCredentials({ accountUuid: null }),
      fetch: async (input) => {
        if (new URL(String(input)).pathname === "/profile")
          throw new Error("Profile timeout");
        calls++;
        return limited
          ? new Response(null, {
              status: 429,
              headers: { "retry-after": "600" },
            })
          : Response.json({ seven_day: { utilization: 21 } });
      },
    },
  });
  const refresh = () =>
    host.harness.behavior.runCli(["account", "refresh", account.id, "--json"]);
  now += 1_000;
  const success = await refresh();
  expect.soft(success.exitCode).toBe(0);
  expect.soft(JSON.parse(success.stdout)).toMatchObject({
    ok: true,
    account: { observedAt: now, limitWindows: [{ utilization: 0.21 }] },
  });

  limited = true;
  expect.soft((await refresh()).stderr).toMatch(/rate.limit/i);
  const before = calls;
  now += 599_999;
  expect.soft((await refresh()).stderr).toMatch(/rate.limit/i);
  expect.soft(calls).toBe(before);
  now++;
  limited = false;
  expect((await refresh()).exitCode).toBe(0);
  expect(calls).toBe(before + 1);
});

it.each([true, false])(
  "reports the CLI's own refresh (success: %s) when another check finishes during status collection",
  async (success) => {
    let valid = true;
    const { host, account } = await createFixture({
      upstreamUrl: "https://upstream.example",
      source: "oauth",
      options: {
        usageUrl: "https://upstream.example/usage",
        fetch: async () =>
          Response.json(valid ? { seven_day: { utilization: 67 } } : {}),
      },
    });
    const collecting = deferred();
    const resume = deferred();
    host.harness.sdk.stub("hosts.list", async () => {
      collecting.resolve();
      await resume.promise;
      return sdkStubs().hosts.list();
    });
    valid = success;
    const first = host.harness.behavior.runCli([
      "account",
      "refresh",
      account.id,
      "--json",
    ]);
    await collecting.promise;
    try {
      valid = !success;
      const second = usageMeasurementSchema.parse(
        await host.harness.behavior.callRpc(usageFetchMethod, {
          resourceId: account.id,
          refresh: true,
        }),
      );
      expect(second.usage.status).toBe(success ? "error" : "ok");
    } finally {
      resume.resolve();
    }
    const result = await first;
    expect(result.exitCode).toBe(success ? 0 : 1);
    expect(JSON.parse(result.stdout)).toMatchObject(
      success
        ? { ok: true }
        : { ok: false, error: { code: "usage_refresh_failed" } },
    );
  },
);
