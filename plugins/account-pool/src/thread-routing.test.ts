import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { Client } from "@get-bb/plugin";
import {
  REQUIRED_PROVIDER_ROUTE_METADATA_KEY,
  type Sdk,
} from "@get-bb/plugin/experimental";
import {
  createFakePluginHost,
  makeThreadResponse,
  startPlugin as startPluginEntry,
} from "@get-bb/plugin/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { statusSchema, type Account } from "./contracts.js";
import { PARENT_TOKEN_ENV, PARENT_URL_ENV } from "./parent-pool.js";
import {
  retryAvailabilityMethod,
  retryAvailabilitySchema,
} from "./retry-contract.js";
import { createAccountPoolPlugin } from "./server.js";
import { AccountStore } from "./store.js";
import {
  THREAD_ACCOUNT_METADATA_KEY,
  threadAccountRouteSchema,
} from "./thread-contract.js";
import { REQUIRED_ACCOUNT_ENV } from "./thread-routing.js";

type SpawnArgs = Parameters<Client<typeof Sdk>["threads"]["spawn"]>[0];
type JsonObject = NonNullable<SpawnArgs["pluginMetadata"]>;

const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  vi.stubEnv(PARENT_URL_ENV, undefined);
  vi.stubEnv(PARENT_TOKEN_ENV, undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function startUpstream(
  handler: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void | Promise<void>,
) {
  const server = http.createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch((error) => {
      response.statusCode = 500;
      response.end(error instanceof Error ? error.message : String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Fake upstream did not bind a TCP port.");
  }
  const close = async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
  };
  cleanups.push(close);
  return { url: `http://127.0.0.1:${address.port}`, close };
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

type FakeHost = ReturnType<typeof createFakePluginHost>;

interface ThreadStore {
  threads: Map<
    string,
    { id: string; providerId: string; status: string; metadata: JsonObject }
  >;
  nextId: number;
}

function createThreadStore(): ThreadStore {
  return { threads: new Map(), nextId: 1 };
}

async function startPlugin(args: {
  threadStore: ThreadStore;
  anthropicUrl: string;
  codexUrl: string;
  now?: () => number;
  metadataFails?: () => boolean;
  lookupThreads?: (threadIds: readonly string[]) => void;
  sessionId?: (threadId: string) => string | undefined;
}) {
  const host = createFakePluginHost({
    pluginId: "account-pool",
    sdk: {
      hosts: {
        list: async () => [
          { id: "host-one", name: "One" },
          { id: "host-two", name: "Two" },
        ],
      },
      threads: {
        spawn: async (input: SpawnArgs) => {
          const id = `thr_${args.threadStore.nextId++}`;
          args.threadStore.threads.set(id, {
            id,
            providerId: input.providerId ?? "",
            status: "idle",
            metadata: input.pluginMetadata ?? {},
          });
          return makeThreadResponse({ id });
        },
        get: async ({ threadId }: { threadId: string }) => {
          const thread = args.threadStore.threads.get(threadId);
          if (thread === undefined)
            throw new Error(`Unknown thread ${threadId}`);
          return thread;
        },
        experimental_listDescendants: async ({
          threadIds,
        }: {
          threadIds: readonly string[];
        }) => {
          args.lookupThreads?.(threadIds);
          return {
            threads: threadIds
              .filter((id) => args.threadStore.threads.has(id))
              .map((threadId) => ({ threadId, descendantIds: [] })),
          };
        },
        getPluginMetadata: async ({ threadId }: { threadId: string }) => {
          if (args.metadataFails?.()) throw new Error("metadata unavailable");
          return args.threadStore.threads.get(threadId)?.metadata ?? {};
        },
        updatePluginMetadata: async ({
          threadId,
          set,
        }: {
          threadId: string;
          set?: JsonObject;
        }) => {
          const thread = args.threadStore.threads.get(threadId);
          if (thread === undefined)
            throw new Error(`Unknown thread ${threadId}`);
          thread.metadata = { ...thread.metadata, ...set };
          return thread.metadata;
        },
        events: {
          list: async ({
            threadId,
            types,
          }: {
            threadId: string;
            types?: readonly string[];
          }) => {
            if (!types?.includes("thread/identity"))
              return [
                {
                  data: {
                    requestId: "creq_1",
                    execution: { model: "claude-sonnet-4-5" },
                  },
                },
              ];
            const providerThreadId = args.sessionId?.(threadId);
            return providerThreadId === undefined
              ? []
              : [{ data: { providerThreadId } }];
          },
        },
      },
      system: { providerStates: async () => ({ providers: [] }) },
      plugins: {
        list: async () => ({
          plugins: [{ id: "account-pool", enabled: true }],
        }),
      },
    },
  });
  await host.bb.storage.kv.set("config", {
    anthropicUpstreamBaseUrl: args.anthropicUrl,
    codexUpstreamBaseUrl: args.codexUrl,
  });
  const entry = createAccountPoolPlugin({
    now: args.now,
    env: {},
    usageUrl: `${args.anthropicUrl}/usage`,
    codexUsageUrl: `${args.codexUrl}/usage`,
  });
  const plugin = async (bb: FakeHost["bb"]) => {
    await startPluginEntry(entry, { bb });
  };
  await plugin(host.bb);
  const run = async (current: FakeHost) => {
    const service = current.harness.behavior.runService("hub");
    const stop = async () => {
      service.controller.abort();
      await service.done;
    };
    cleanups.push(async () => {
      await stop();
      await current.harness.lifecycle.dispose();
    });
    await vi.waitFor(async () => {
      const status = await current.harness.behavior.callRpc("status.get", null);
      expect(statusSchema.parse(status).accepting).toBe(true);
    });
    return stop;
  };
  let stop = await run(host);
  const restart = async (current: FakeHost = host): Promise<FakeHost> => {
    await stop();
    const reloaded = await current.harness.lifecycle.reload(plugin);
    stop = await run(reloaded);
    return reloaded;
  };
  return { host, restart };
}

async function startThread(host: FakeHost, accountId: string, prompt: string) {
  return z.object({ threadId: z.string() }).parse(
    await host.harness.behavior.callRpc("svc.account-pool.threads.start", {
      accountId,
      projectId: "proj_1",
      prompt,
    }),
  );
}

async function seedAccounts(host: FakeHost): Promise<{
  claudePersonal: Account;
  claudeWork: Account;
  codexPersonal: Account;
  codexWork: Account;
}> {
  const store = new AccountStore(
    host.bb.storage.kv,
    path.join(host.bb.storage.experimental_directory(), "accounts"),
  );
  const expiresAt = Date.now() + 24 * 60 * 60 * 1_000;
  const claudePersonal = await store.add(
    {
      provider: "claude",
      kind: "oauth",
      label: "Personal",
      email: "personal@example.com",
      accountUuid: "11111111-1111-4111-8111-111111111111",
      subscriptionType: "max",
      rateLimitTier: "max_5x",
      enabled: true,
      priority: 100,
    },
    {
      kind: "oauth",
      accessToken: "claude-personal-access-secret",
      refreshToken: "claude-personal-refresh-secret",
      expiresAt,
    },
  );
  const claudeWork = await store.add(
    {
      provider: "claude",
      kind: "oauth",
      label: "Work",
      email: "work@example.com",
      accountUuid: "22222222-2222-4222-8222-222222222222",
      subscriptionType: "max",
      rateLimitTier: "max_5x",
      enabled: true,
      priority: 200,
    },
    {
      kind: "oauth",
      accessToken: "claude-work-access-secret",
      refreshToken: "claude-work-refresh-secret",
      expiresAt,
    },
  );
  const codexPersonal = await store.add(
    {
      provider: "codex",
      kind: "oauth",
      label: "Personal",
      email: "personal@example.com",
      codexAccountId: "acct-codex-personal",
      accountUuid: null,
      subscriptionType: "plus",
      rateLimitTier: null,
      enabled: true,
      priority: 100,
    },
    {
      kind: "oauth",
      accessToken: "codex-personal-access-secret",
      refreshToken: "codex-personal-refresh-secret",
      expiresAt,
    },
  );
  const codexWork = await store.add(
    {
      provider: "codex",
      kind: "oauth",
      label: "Work",
      email: "work@example.com",
      codexAccountId: "acct-codex-work",
      accountUuid: null,
      subscriptionType: "team",
      rateLimitTier: null,
      enabled: true,
      priority: 200,
    },
    {
      kind: "oauth",
      accessToken: "codex-work-access-secret",
      refreshToken: "codex-work-refresh-secret",
      expiresAt,
    },
  );
  return { claudePersonal, claudeWork, codexPersonal, codexWork };
}

describe("Account-specific thread routing", () => {
  it("routes concurrent different-account threads independently without moving pooled active accounts or leaking secrets", async () => {
    const seen: Array<{
      url: string;
      auth: string | undefined;
      chatgpt: string | undefined;
    }> = [];
    const upstream = await startUpstream(async (request, response) => {
      await readBody(request);
      if (request.url?.includes("/usage")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      seen.push({
        url: request.url ?? "",
        auth: request.headers.authorization,
        chatgpt:
          typeof request.headers["chatgpt-account-id"] === "string"
            ? request.headers["chatgpt-account-id"]
            : undefined,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "ok", data: [] }));
    });
    const threadStore = createThreadStore();
    const { host } = await startPlugin({
      threadStore,
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
    });
    const { claudePersonal, claudeWork, codexPersonal, codexWork } =
      await seedAccounts(host);

    const startedClaudePersonal = await startThread(
      host,
      claudePersonal.id,
      "personal claude",
    );
    const startedClaudeWork = await startThread(
      host,
      claudeWork.id,
      "work claude",
    );
    const startedCodexPersonal = await startThread(
      host,
      codexPersonal.id,
      "personal codex",
    );
    const startedCodexWork = await startThread(
      host,
      codexWork.id,
      "work codex",
    );

    const [envCP, envCW, envXP, envXW, envOrdinary] = await Promise.all([
      host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: startedClaudePersonal.threadId,
        projectId: "proj_1",
        hostId: "host-one",
      }),
      host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: startedClaudeWork.threadId,
        projectId: "proj_1",
        hostId: "host-one",
      }),
      host.harness.behavior.resolveProviderEnv("codex", {
        threadId: startedCodexPersonal.threadId,
        projectId: "proj_1",
        hostId: "host-one",
      }),
      host.harness.behavior.resolveProviderEnv("codex", {
        threadId: startedCodexWork.threadId,
        projectId: "proj_1",
        hostId: "host-one",
      }),
      host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: "thr_ordinary",
        projectId: "proj_1",
        hostId: "host-one",
      }),
    ]);

    expect(envCP.find((e) => e.name === "ANTHROPIC_BASE_URL")?.value).toEqual({
      serverPath: `/api/v1/plugins/account-pool/http/threads/${startedClaudePersonal.threadId}`,
    });
    expect(envCW.find((e) => e.name === REQUIRED_ACCOUNT_ENV)?.value).toBe(
      claudeWork.id,
    );
    expect(
      envXW.find((e) => e.name === "CODEX_OPENAI_BASE_URL")?.value,
    ).toEqual({
      serverPath: `/api/v1/plugins/account-pool/http/threads/${startedCodexWork.threadId}/v1`,
    });
    expect(
      envOrdinary.find((e) => e.name === "ANTHROPIC_BASE_URL")?.value,
    ).toEqual({
      serverPath: "/api/v1/plugins/account-pool/http",
    });
    expect(
      envOrdinary.find((e) => e.name === REQUIRED_ACCOUNT_ENV),
    ).toBeUndefined();

    const claudeToken = String(
      envCP.find((e) => e.name === "ANTHROPIC_AUTH_TOKEN")?.value,
    );
    const codexToken = String(
      envXP.find((e) => e.name === "CODEX_POOL_AUTH_TOKEN")?.value,
    );
    const modelsRes = await host.harness.behavior.fetchHttp(
      "GET",
      `/threads/${startedCodexWork.threadId}/v1/models`,
      { headers: { authorization: `Bearer ${codexToken}` } },
    );
    expect(modelsRes.status).toBe(200);
    await modelsRes.text();
    const unconfirmedRoute = threadAccountRouteSchema.parse(
      await host.harness.behavior.callRpc("svc.account-pool.threads.route", {
        threadId: startedCodexWork.threadId,
      }),
    );
    expect(unconfirmedRoute.binding).toEqual({
      provider: "codex",
      accountId: codexWork.id,
    });
    expect(unconfirmedRoute.lastServed).toBeNull();

    const responses = await Promise.all([
      host.harness.behavior.fetchHttp(
        "POST",
        `/threads/${startedClaudePersonal.threadId}/v1/messages`,
        {
          headers: {
            authorization: `Bearer ${claudeToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
        },
      ),
      host.harness.behavior.fetchHttp(
        "POST",
        `/threads/${startedClaudeWork.threadId}/v1/messages`,
        {
          headers: {
            authorization: `Bearer ${claudeToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
        },
      ),
      host.harness.behavior.fetchHttp(
        "POST",
        `/threads/${startedCodexPersonal.threadId}/v1/responses`,
        {
          headers: {
            authorization: `Bearer ${codexToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model: "gpt-5.4", input: "hi" }),
        },
      ),
      host.harness.behavior.fetchHttp(
        "POST",
        `/threads/${startedCodexWork.threadId}/v1/responses`,
        {
          headers: {
            authorization: `Bearer ${codexToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model: "gpt-5.4", input: "hi" }),
        },
      ),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    await Promise.all(responses.map((r) => r.text()));

    expect(seen.every((entry) => !entry.url.includes("thr_"))).toBe(true);
    expect(seen).toContainEqual({
      url: "/v1/messages",
      auth: "Bearer claude-personal-access-secret",
      chatgpt: undefined,
    });
    expect(seen).toContainEqual({
      url: "/v1/messages",
      auth: "Bearer claude-work-access-secret",
      chatgpt: undefined,
    });
    expect(seen).toContainEqual({
      url: "/responses",
      auth: "Bearer codex-personal-access-secret",
      chatgpt: "acct-codex-personal",
    });
    expect(seen).toContainEqual({
      url: "/responses",
      auth: "Bearer codex-work-access-secret",
      chatgpt: "acct-codex-work",
    });

    const status = statusSchema.parse(
      await host.harness.behavior.callRpc("status.get", null),
    );
    expect(status.accounts.every((account) => !account.active)).toBe(true);

    const dump = JSON.stringify({
      metadata: Array.from(threadStore.threads.values()),
      logs: host.harness.inspection.logEntries,
      recordedEnv: [...envCP, ...envXW].filter((e) => e.recordValue === true),
    });
    for (const secret of [
      "claude-personal-access-secret",
      "claude-work-access-secret",
      "codex-personal-access-secret",
      "codex-work-access-secret",
      "refresh-secret",
      claudeToken,
      codexToken,
    ]) {
      expect(dump).not.toContain(secret);
    }
  });

  it("lists models with only the chosen account's login and never another account's", async () => {
    const seen: Array<string | undefined> = [];
    let workStatus = 200;
    const upstream = await startUpstream(async (request, response) => {
      await readBody(request);
      if (!request.url?.startsWith("/v1/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      const auth = request.headers.authorization;
      seen.push(auth);
      const work = auth === "Bearer claude-work-access-secret";
      response.writeHead(work ? workStatus : 200, {
        "content-type": "application/json",
      });
      response.end(
        JSON.stringify({
          data: [{ id: work ? "claude-mythos-5-2" : "claude-opus-5-6" }],
        }),
      );
    });
    const { host } = await startPlugin({
      threadStore: createThreadStore(),
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
    });
    const { claudePersonal, claudeWork, codexWork } = await seedAccounts(host);
    const started = await startThread(host, claudeWork.id, "work claude");
    const resolve = async (
      providerId: string,
      modelCatalog?: { threadId: string | null; scope: string | null },
    ) => {
      const entries = await host.harness.behavior.resolveProviderEnv(
        providerId,
        {
          threadId: null,
          projectId: null,
          hostId: "host-one",
          ...(modelCatalog === undefined ? {} : { modelCatalog }),
        },
      );
      return (name: string) =>
        entries.find((entry) => entry.name === name)?.value;
    };
    const base = "/api/v1/plugins/account-pool/http";
    const workPath = `/accounts/${claudeWork.id}`;
    const shared = await resolve("claude-code");
    const byScope = await resolve("claude-code", {
      threadId: null,
      scope: claudeWork.id,
    });
    const byThread = await resolve("claude-code", {
      threadId: started.threadId,
      scope: null,
    });
    const models = "BB_CLAUDE_MODELS_URL";
    expect(shared(models)).toEqual({
      serverPath: `${base}/claude/v1/models`,
    });
    expect(byScope(models)).toEqual({
      serverPath: `${base}${workPath}/claude/v1/models`,
    });
    expect(byThread(models)).toEqual(byScope(models));
    expect(
      (await resolve("codex", { threadId: null, scope: codexWork.id }))(
        "CODEX_OPENAI_BASE_URL",
      ),
    ).toEqual({ serverPath: `${base}/accounts/${codexWork.id}/v1` });
    for (const modelCatalog of [
      { threadId: "thr_ordinary", scope: null },
      { threadId: null, scope: codexWork.id },
      { threadId: null, scope: "account-that-is-gone" },
    ])
      expect((await resolve("claude-code", modelCatalog))(models)).toEqual(
        shared(models),
      );

    const token = String(shared("ANTHROPIC_AUTH_TOKEN"));
    const list = async (route: string, bearer = token) => {
      const response = await host.harness.behavior.fetchHttp("GET", route, {
        headers: { authorization: `Bearer ${bearer}` },
      });
      return { status: response.status, body: await response.text() };
    };
    const listing = `${workPath}/claude/v1/models?limit=1000`;
    seen.length = 0;
    const listed = await list(listing);
    expect(listed.status).toBe(200);
    expect(listed.body).toContain("claude-mythos-5-2");
    const personal = await list(
      `/accounts/${claudePersonal.id}/claude/v1/models`,
    );
    expect(personal.body).not.toContain("mythos");
    expect(seen).toEqual([
      "Bearer claude-work-access-secret",
      "Bearer claude-personal-access-secret",
    ]);

    seen.length = 0;
    expect((await list(listing, "wrong")).status).toBe(401);
    expect((await list(`${workPath}/v1/messages`)).status).toBe(404);
    expect(seen).toEqual([]);
    workStatus = 429;
    expect((await list(listing)).status).toBeGreaterThanOrEqual(400);
    expect(
      (await list("/accounts/gone/claude/v1/models")).status,
    ).toBeGreaterThanOrEqual(400);
    await host.harness.behavior.callRpc("account.disable", {
      id: claudeWork.id,
    });
    expect((await list(listing)).status).toBeGreaterThanOrEqual(400);
    expect(seen).not.toContain("Bearer claude-personal-access-secret");
  });

  it("refuses unavailable or rate-limited chosen accounts with zero cross-account fallback and survives restart", async () => {
    const clock = Date.now();
    let rateLimitWork = false;
    const usedTokens: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readBody(request);
      if (request.url?.includes("/usage")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      usedTokens.push(String(request.headers.authorization));
      if (
        rateLimitWork &&
        request.headers.authorization === "Bearer claude-work-access-secret"
      ) {
        response.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "120",
          "anthropic-ratelimit-unified-5h-status": "rejected",
          "anthropic-ratelimit-unified-5h-reset": String(
            Math.floor((clock + 120_000) / 1_000),
          ),
        });
        response.end(JSON.stringify({ error: { message: "quota exhausted" } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "msg_1" }));
    });
    const threadStore = createThreadStore();
    const firstRun = await startPlugin({
      threadStore,
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
      now: () => clock,
    });
    const { claudeWork } = await seedAccounts(firstRun.host);

    const started = await startThread(firstRun.host, claudeWork.id, "use work");
    const savedMetadata = threadStore.threads.get(started.threadId)?.metadata;
    expect(savedMetadata?.[THREAD_ACCOUNT_METADATA_KEY]).toEqual({
      provider: "claude",
      accountId: claudeWork.id,
    });
    expect(savedMetadata?.[REQUIRED_PROVIDER_ROUTE_METADATA_KEY]).toEqual({
      providerId: "claude-code",
      marker: { name: REQUIRED_ACCOUNT_ENV, value: claudeWork.id },
      requiredEnv: [
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_CUSTOM_HEADERS",
      ],
    });

    const envBefore = await firstRun.host.harness.behavior.resolveProviderEnv(
      "claude-code",
      { threadId: started.threadId, projectId: "proj_1", hostId: "host-one" },
    );
    const token = String(
      envBefore.find((e) => e.name === "ANTHROPIC_AUTH_TOKEN")?.value,
    );
    const ok = await firstRun.host.harness.behavior.fetchHttp(
      "POST",
      `/threads/${started.threadId}/v1/messages`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
      },
    );
    expect(ok.status).toBe(200);
    await ok.text();

    const restarted = { host: await firstRun.restart() };

    const afterRestartRoute = threadAccountRouteSchema.parse(
      await restarted.host.harness.behavior.callRpc(
        "svc.account-pool.threads.route",
        { threadId: started.threadId },
      ),
    );
    expect(afterRestartRoute.route).toBe("pool");
    expect(afterRestartRoute.binding?.accountId).toBe(claudeWork.id);
    expect(afterRestartRoute.lastServed?.accountId).toBe(claudeWork.id);

    rateLimitWork = true;
    usedTokens.length = 0;
    const limited = await restarted.host.harness.behavior.fetchHttp(
      "POST",
      `/threads/${started.threadId}/v1/messages`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
      },
    );
    expect(limited.status).toBe(429);
    const limitedBody = await limited.text();
    expect(limitedBody).toContain("No other account was used");
    expect(usedTokens).toEqual(["Bearer claude-work-access-secret"]);

    const retry = retryAvailabilitySchema.parse(
      await restarted.host.harness.behavior.callRpc(retryAvailabilityMethod, {
        threadId: started.threadId,
        requestId: "creq_1",
      }),
    );
    expect(retry.kind).toBe("blocked");

    await restarted.host.harness.behavior.callRpc("account.disable", {
      id: claudeWork.id,
    });
    const envWhileDisabled =
      await restarted.host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: started.threadId,
        projectId: "proj_1",
        hostId: "host-one",
      });
    expect(
      envWhileDisabled.find((e) => e.name === REQUIRED_ACCOUNT_ENV),
    ).toBeUndefined();

    usedTokens.length = 0;
    const refusedDisabled = await restarted.host.harness.behavior.fetchHttp(
      "POST",
      `/threads/${started.threadId}/v1/messages`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
      },
    );
    expect(refusedDisabled.status).toBe(503);
    expect(usedTokens).toEqual([]);

    const unavailableRoute = threadAccountRouteSchema.parse(
      await restarted.host.harness.behavior.callRpc(
        "svc.account-pool.threads.route",
        { threadId: started.threadId },
      ),
    );
    expect(unavailableRoute.route).toBe("unavailable");

    const hostTwoEnv = await restarted.host.harness.behavior.resolveProviderEnv(
      "claude-code",
      { threadId: "thr_other", projectId: "proj_1", hostId: "host-two" },
    );
    const hostTwoToken = String(
      hostTwoEnv.find((e) => e.name === "ANTHROPIC_AUTH_TOKEN")?.value,
    );
    const spoofed = await restarted.host.harness.behavior.fetchHttp(
      "POST",
      `/threads/${started.threadId}/v1/messages`,
      {
        headers: {
          authorization: `Bearer ${hostTwoToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
      },
    );
    expect(spoofed.status).toBe(403);
  });

  it("keeps default pooled failover and serves only known routes below a thread", async () => {
    const usedTokens: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readBody(request);
      response.setHeader("content-type", "application/json");
      if (request.url?.includes("/usage")) {
        response.end("{}");
        return;
      }
      usedTokens.push(String(request.headers.authorization));
      if (request.headers.authorization?.includes("personal")) {
        response.writeHead(429, {
          "anthropic-ratelimit-unified-status": "rejected",
          "anthropic-ratelimit-unified-5h-status": "rejected",
          "anthropic-ratelimit-unified-5h-reset": String(
            Math.floor(Date.now() / 1_000) + 600,
          ),
        });
      }
      response.end("{}");
    });
    const { host } = await startPlugin({
      threadStore: createThreadStore(),
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
    });
    const { claudeWork } = await seedAccounts(host);
    const env = await host.harness.behavior.resolveProviderEnv("claude-code", {
      threadId: "thr_ordinary",
      projectId: "proj_1",
      hostId: "host-one",
    });
    const token = env.find((e) => e.name === "ANTHROPIC_AUTH_TOKEN")?.value;
    const init = {
      headers: {
        authorization: `Bearer ${String(token)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
    };
    const pooled = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/messages",
      init,
    );
    expect(pooled.status).toBe(200);
    await pooled.text();
    expect(usedTokens).toEqual([
      "Bearer claude-personal-access-secret",
      "Bearer claude-work-access-secret",
    ]);

    usedTokens.length = 0;
    const { threadId } = await startThread(host, claudeWork.id, "work");
    for (const [route, status] of [
      [`/threads/${threadId}/v1/unknown`, 404],
      [`/threads/${threadId}/threads/${threadId}/v1/messages`, 404],
      [`/threads/${threadId}/v1/messages`, 403],
    ] as const) {
      const response = await host.harness.behavior.fetchHttp(
        "POST",
        route,
        init,
      );
      expect(response.status).toBe(status);
    }
    expect(usedTokens).toEqual([]);
  });

  it("reports the account that served an ordinary thread, follows failover, and never guesses", async () => {
    const limited = new Set<string>();
    const usedTokens: string[] = [];
    const upstream = await startUpstream(async (request, response) => {
      await readBody(request);
      const auth = String(request.headers.authorization);
      if (request.url?.includes("/usage")) {
        response.end("{}");
        return;
      }
      usedTokens.push(auth);
      if ([...limited].some((name) => auth.includes(name)))
        response.writeHead(429, {
          "anthropic-ratelimit-unified-status": "rejected",
          "anthropic-ratelimit-unified-5h-status": "rejected",
          "anthropic-ratelimit-unified-5h-reset": String(
            Math.floor(Date.now() / 1_000) + 600,
          ),
        });
      else response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    const session = "99999999-9999-4999-8999-999999999999";
    const threadStore = createThreadStore();
    for (const id of ["thr_ordinary", "thr_other"])
      threadStore.threads.set(id, {
        id,
        providerId: "claude-code",
        status: "active",
        metadata: {},
      });
    const { host } = await startPlugin({
      threadStore,
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
      sessionId: (id) => (id === "thr_ordinary" ? session : "another-session"),
    });
    const { claudePersonal, claudeWork } = await seedAccounts(host);
    const env = await host.harness.behavior.resolveProviderEnv("claude-code", {
      threadId: "thr_ordinary",
      projectId: "proj_1",
      hostId: "host-one",
    });
    expect(env.find((e) => e.name === "ANTHROPIC_BASE_URL")?.value).toEqual({
      serverPath: "/api/v1/plugins/account-pool/http",
    });
    const token = env.find((e) => e.name === "ANTHROPIC_AUTH_TOKEN")?.value;
    const send = async (sessionId: string, route = "/v1/messages") => {
      const response = await host.harness.behavior.fetchHttp("POST", route, {
        headers: {
          authorization: `Bearer ${String(token)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-5",
          messages: [],
          metadata: {
            user_id: JSON.stringify({
              device_id: "device",
              account_uuid: "",
              session_id: sessionId,
            }),
          },
        }),
      });
      await response.text();
      return response.status;
    };
    const progress = async (threadId = "thr_ordinary") => {
      const { errors } = await host.harness.behavior.emitThreadEvent(
        "experimental_thread.events",
        {
          thread: makeThreadResponse({
            id: threadId,
            providerId: "claude-code",
          }),
          sequence: 1,
        },
      );
      expect(errors).toEqual([]);
    };
    const served = async (threadId = "thr_ordinary") =>
      threadAccountRouteSchema.parse(
        await host.harness.behavior.callRpc("svc.account-pool.threads.route", {
          threadId,
        }),
      ).lastServed;

    expect(await send(session, "/v1/messages/count_tokens")).toBe(200);
    await progress();
    expect(await served()).toBeNull();

    expect(await send("a-nested-session")).toBe(200);
    await progress();
    await progress("thr_other");
    expect(await served()).toBeNull();
    expect(await served("thr_other")).toBeNull();

    expect(await send(session)).toBe(200);
    await progress("thr_other");
    await progress();
    expect(await served()).toMatchObject({
      accountId: claudePersonal.id,
      requestedAccountId: null,
    });
    expect(await served("thr_other")).toBeNull();

    limited.add("personal");
    usedTokens.length = 0;
    expect(await send(session)).toBe(200);
    expect(usedTokens).toEqual([
      "Bearer claude-personal-access-secret",
      "Bearer claude-work-access-secret",
    ]);
    await progress();
    expect(await served()).toMatchObject({
      accountId: claudeWork.id,
      previousAccountId: claudePersonal.id,
    });

    limited.add("work");
    expect(await send(session)).toBe(429);
    await progress();
    expect(await served()).toMatchObject({ accountId: claudeWork.id });
  });

  it("does not overwrite a chosen account with an earlier pooled reply", async () => {
    const upstream = await startUpstream(async (request, response) => {
      await readBody(request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    const threadStore = createThreadStore();
    const { host } = await startPlugin({
      threadStore,
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
      sessionId: () => "codex-session",
    });
    const { codexWork } = await seedAccounts(host);
    const resolve = (threadId: string) =>
      host.harness.behavior.resolveProviderEnv("codex", {
        threadId,
        projectId: "proj_1",
        hostId: "host-one",
      });
    threadStore.threads.set("thr_codex", {
      id: "thr_codex",
      providerId: "codex",
      status: "idle",
      metadata: {},
    });
    const env = await resolve("thr_codex");
    const token = env.find((e) => e.name === "CODEX_POOL_AUTH_TOKEN")?.value;
    const response = await host.harness.behavior.fetchHttp(
      "POST",
      "/v1/responses",
      {
        headers: {
          authorization: `Bearer ${String(token)}`,
          "content-type": "application/json",
          "thread-id": "codex-session",
        },
        body: JSON.stringify({ model: "gpt-5", input: [] }),
      },
    );
    await response.text();
    expect(response.status).toBe(200);
    await host.harness.behavior.callRpc(
      "svc.account-pool.threads.switchAccount",
      {
        threadId: "thr_codex",
        accountId: codexWork.id,
      },
    );
    await host.harness.behavior.emitThreadEvent("experimental_thread.events", {
      thread: makeThreadResponse({ id: "thr_codex", providerId: "codex" }),
      sequence: 1,
    });
    expect(
      threadAccountRouteSchema.parse(
        await host.harness.behavior.callRpc("svc.account-pool.threads.route", {
          threadId: "thr_codex",
        }),
      ),
    ).toMatchObject({
      binding: { accountId: codexWork.id },
      lastServed: null,
    });
  });

  it("keeps ordinary threads pooled and withholds the marker when thread metadata cannot be read", async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    let metadataFails = false;
    const { host } = await startPlugin({
      threadStore: createThreadStore(),
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
      metadataFails: () => metadataFails,
    });
    const { claudeWork } = await seedAccounts(host);
    const { threadId } = await startThread(host, claudeWork.id, "work");
    metadataFails = true;
    const resolve = (id: string) =>
      host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: id,
        projectId: "proj_1",
        hostId: "host-one",
      });

    const ordinary = await resolve("thr_ordinary");
    expect(
      ordinary.find((e) => e.name === "ANTHROPIC_BASE_URL")?.value,
    ).toEqual({
      serverPath: "/api/v1/plugins/account-pool/http",
    });
    const required = await resolve(threadId);
    expect(
      required.find((e) => e.name === REQUIRED_ACCOUNT_ENV),
    ).toBeUndefined();
  });

  it("confirms an account only from a model request and forgets a deleted thread", async () => {
    let releaseModel = () => {};
    let holdModel = false;
    const modelStarted = vi.fn();
    const upstream = await startUpstream(async (request, response) => {
      await readBody(request);
      if (holdModel && request.url?.endsWith("/v1/messages")) {
        modelStarted();
        await new Promise<void>((resolve) => {
          releaseModel = resolve;
        });
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    const { host } = await startPlugin({
      threadStore: createThreadStore(),
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
    });
    const { claudeWork } = await seedAccounts(host);
    const { threadId } = await startThread(host, claudeWork.id, "work");
    const env = await host.harness.behavior.resolveProviderEnv("claude-code", {
      threadId,
      projectId: "proj_1",
      hostId: "host-one",
    });
    const token = env.find((e) => e.name === "ANTHROPIC_AUTH_TOKEN")?.value;
    const post = async (route: string) => {
      const response = await host.harness.behavior.fetchHttp(
        "POST",
        `/threads/${threadId}${route}`,
        {
          headers: {
            authorization: `Bearer ${String(token)}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [] }),
        },
      );
      await response.text();
      return response.status;
    };
    const servedKey = `thread-served:claude:${threadId}`;
    const threadKeys = async () =>
      (await host.bb.storage.kv.list()).filter((key) => key.endsWith(threadId));

    expect(await post("/v1/messages/count_tokens")).toBe(200);
    expect(await host.bb.storage.kv.get(servedKey)).toBeUndefined();
    expect(await post("/v1/messages")).toBe(200);
    expect(await host.bb.storage.kv.get(servedKey)).toMatchObject({
      accountId: claudeWork.id,
    });

    holdModel = true;
    const late = post("/v1/messages");
    await vi.waitFor(() => expect(modelStarted).toHaveBeenCalledOnce());
    await host.bb.storage.kv.set(`bypass:${threadId}`, true);
    await host.bb.storage.kv.set("bypass:thr_other", true);
    expect(await threadKeys()).toHaveLength(5);
    await host.harness.behavior.emitThreadEvent("thread.deleted", {
      thread: makeThreadResponse({ id: threadId }),
    });
    releaseModel();
    await late;
    expect(await threadKeys()).toEqual([]);
    expect(await host.bb.storage.kv.get("bypass:thr_other")).toBe(true);
    expect(await post("/v1/messages")).toBe(403);
  });

  it("moves an idle thread and its history to another account, and refuses every unsafe switch", async () => {
    const seen: Array<{ auth: string | undefined; body: string }> = [];
    let workLimited = false;
    const upstream = await startUpstream(async (request, response) => {
      const body = await readBody(request);
      if (request.url?.endsWith("/v1/messages")) {
        const auth = request.headers.authorization;
        seen.push({ auth, body });
        if (workLimited && auth === "Bearer claude-work-access-secret") {
          response.writeHead(429, { "content-type": "application/json" });
          response.end("{}");
          return;
        }
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
    const threadStore = createThreadStore();
    const { host } = await startPlugin({
      threadStore,
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
    });
    const { claudePersonal, claudeWork, codexWork } = await seedAccounts(host);
    const { threadId } = await startThread(host, claudeWork.id, "work");
    const thread = threadStore.threads.get(threadId)!;
    const switchTo = (accountId: string, id = threadId) =>
      host.harness.behavior.callRpc("svc.account-pool.threads.switchAccount", {
        threadId: id,
        accountId,
      });
    const environment = (id = threadId) =>
      host.harness.behavior.resolveProviderEnv("claude-code", {
        threadId: id,
        projectId: "proj_1",
        hostId: "host-one",
      });
    const send = async (messages: string[], id = threadId) => {
      const token = (await environment(id)).find(
        (entry) => entry.name === "ANTHROPIC_AUTH_TOKEN",
      )?.value;
      const response = await host.harness.behavior.fetchHttp(
        "POST",
        `/threads/${id}/v1/messages`,
        {
          headers: {
            authorization: `Bearer ${String(token)}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model: "claude-sonnet-4-5", messages }),
        },
      );
      await response.text();
      return response.status;
    };
    const required = async (id = threadId) =>
      (await environment(id)).find(
        (entry) => entry.name === REQUIRED_ACCOUNT_ENV,
      )?.value;

    expect(await send(["first"])).toBe(200);
    workLimited = true;
    expect(await send(["first", "second"])).toBe(429);

    const before = structuredClone(thread.metadata);
    for (const status of ["active", "starting", "stopping", "pending"]) {
      thread.status = status;
      await expect(switchTo(claudePersonal.id)).rejects.toThrow(
        "Wait for this reply to finish",
      );
    }
    thread.status = "error";
    await expect(switchTo(codexWork.id)).rejects.toThrow(
      "A thread cannot change provider",
    );
    await host.harness.behavior.callRpc("account.disable", {
      id: claudePersonal.id,
    });
    await expect(switchTo(claudePersonal.id)).rejects.toThrow("unavailable");
    await host.harness.behavior.callRpc("account.enable", {
      id: claudePersonal.id,
    });
    await host.bb.storage.kv.set(`bypass:${threadId}`, true);
    await expect(switchTo(claudePersonal.id)).rejects.toThrow("bypass");
    await host.bb.storage.kv.delete(`bypass:${threadId}`);
    expect(thread.metadata).toEqual(before);
    expect(await required()).toBe(claudeWork.id);

    const switched = threadAccountRouteSchema.parse(
      await switchTo(claudePersonal.id),
    );
    expect(switched.binding?.accountId).toBe(claudePersonal.id);
    expect(switched.lastServed?.accountId).toBe(claudeWork.id);
    expect(await required()).toBe(claudePersonal.id);
    const history = ["first", "second", "third"];
    expect(await send(history)).toBe(200);
    expect(seen.at(-1)).toMatchObject({
      auth: "Bearer claude-personal-access-secret",
      body: expect.stringContaining(JSON.stringify(history)),
    });
    expect(
      threadAccountRouteSchema.parse(
        await host.harness.behavior.callRpc("svc.account-pool.threads.route", {
          threadId,
        }),
      ).lastServed,
    ).toMatchObject({
      accountId: claudePersonal.id,
      previousAccountId: claudeWork.id,
    });

    threadStore.threads.set("thr_pooled", {
      id: "thr_pooled",
      providerId: "claude-code",
      status: "idle",
      metadata: {},
    });
    expect(await required("thr_pooled")).toBeUndefined();
    const cli = await host.harness.behavior.runCli([
      "thread",
      "switch",
      "thr_pooled",
      "--account",
      claudeWork.id,
    ]);
    expect(cli).toMatchObject({
      exitCode: 0,
      stdout: `Switched thr_pooled to ${claudeWork.id}.\n`,
    });
    expect(await required("thr_pooled")).toBe(claudeWork.id);
    const upstreamCalls = seen.length;
    expect(await send(["pooled"], "thr_pooled")).toBe(429);
    expect(seen.slice(upstreamCalls).map((entry) => entry.auth)).not.toContain(
      "Bearer claude-personal-access-secret",
    );
  });

  it("forgets threads deleted while it was off, and nothing when the lookup fails", async () => {
    const upstream = await startUpstream((_request, response) => {
      response.end("{}");
    });
    const threadStore = createThreadStore();
    let lookupFails = false;
    const lookups: number[] = [];
    const plugin = await startPlugin({
      threadStore,
      anthropicUrl: upstream.url,
      codexUrl: upstream.url,
      lookupThreads: (threadIds) => {
        lookups.push(threadIds.length);
        if (lookupFails) throw new Error("server unavailable");
      },
    });
    const { claudeWork } = await seedAccounts(plugin.host);
    const kept = (await startThread(plugin.host, claudeWork.id, "keep"))
      .threadId;
    const keysFor = (id: string) => [
      `bypass:${id}`,
      `retry-route:${id}`,
      `routed:${id}`,
      `thread-route:claude:${id}`,
      `thread-served:codex:${id}`,
    ];
    const gone = Array.from({ length: 201 }, (_, index) => `thr_gone_${index}`);
    const { kv } = plugin.host.bb.storage;
    for (const id of [kept, ...gone])
      for (const key of keysFor(id)) await kv.set(key, true);
    const stale = async (host: FakeHost) =>
      (await host.bb.storage.kv.list()).filter((key) =>
        key.includes("thr_gone_"),
      );

    lookupFails = true;
    const offline = await plugin.restart();
    await vi.waitFor(() => expect(lookups).toEqual([200]));
    expect(await stale(offline)).toHaveLength(gone.length * 5);

    lookupFails = false;
    const recovered = await plugin.restart(offline);
    await vi.waitFor(async () => expect(await stale(recovered)).toEqual([]));
    expect(lookups).toEqual([200, 200, 2]);
    const keys = await recovered.bb.storage.kv.list();
    expect(keys).toEqual(expect.arrayContaining([...keysFor(kept), "config"]));
  });
});
