import { mkdtempSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { zstdDecompressSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { afterEach, describe, expect, it } from "vitest";
import { chatMetadata } from "@bb/model-catalog";
import { liveCatalog } from "../remote-catalog.js";
import { cacheLifetimeOf } from "../cache-lifetimes.js";
import { createEchoModels } from "../echo-model.js";
import { createAgentModels } from "../models.js";
import { definePlugin } from "@get-bb/plugin/server";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { fakeService } from "@get-bb/plugin/testing";
import { PoolRoute } from "bb-plugin-account-pool/contract";
import {
  accountPoolFrom,
  type AccountPool,
  ACCOUNT_POOL_PROVIDERS,
  ACCOUNT_POOL_ROUTE_TTL_MS,
  accountPoolProviders,
  type AccountPoolRoute,
  type PooledApi,
} from "./account-pool.js";
import { createSignIns } from "./service.js";
import { createSignInStore } from "./store.js";

interface Seen {
  path: string | undefined;
  authorization: string | undefined;
  apiKey: string | undefined;
  beta: string | undefined;
  accountId: string | undefined;
  sessionId: string | undefined;
  body: Record<string, unknown>;
}

const CLAUDE = "account-pool-claude";
const CODEX = "account-pool-codex";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function answerClaude(response: ServerResponse, model: string): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (event: string, data: Record<string, unknown>): void => {
    response.write(
      `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`,
    );
  };
  send("message_start", {
    message: {
      id: "msg_pool",
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 1 },
    },
  });
  send("content_block_start", {
    index: 0,
    content_block: { type: "text", text: "" },
  });
  send("content_block_delta", {
    index: 0,
    delta: { type: "text_delta", text: "pooled" },
  });
  send("content_block_stop", { index: 0 });
  send("message_delta", {
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  send("message_stop", {});
  response.end();
}

function answerCodex(response: ServerResponse): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data: Record<string, unknown>): void => {
    response.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  const item = {
    type: "message",
    id: "msg_pool",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "pooled", annotations: [] }],
  };
  send({ type: "response.created", response: { id: "resp_pool" } });
  send({
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, status: "in_progress", content: [] },
  });
  send({
    type: "response.output_text.delta",
    output_index: 0,
    delta: "pooled",
  });
  send({ type: "response.output_item.done", output_index: 0, item });
  send({
    type: "response.completed",
    response: {
      id: "resp_pool",
      status: "completed",
      usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
    },
  });
  response.end();
}

async function readJson(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const raw = await readBody(request);
  const text =
    request.headers["content-encoding"] === "zstd"
      ? zstdDecompressSync(raw).toString("utf8")
      : raw.toString("utf8");
  return JSON.parse(text) as Record<string, unknown>;
}

async function fakePool(): Promise<{
  url: string;
  seen: Seen[];
  upgrades: string[];
}> {
  const seen: Seen[] = [];
  const upgrades: string[] = [];
  const server = http.createServer((request, response) => {
    void readJson(request).then((body) => {
      const path = new URL(request.url ?? "/", "http://pool").pathname;
      seen.push({
        path,
        authorization: request.headers.authorization,
        apiKey: request.headers["x-api-key"] as string | undefined,
        beta: request.headers["anthropic-beta"] as string | undefined,
        accountId: request.headers["chatgpt-account-id"] as string | undefined,
        sessionId: request.headers["session-id"] as string | undefined,
        body,
      });
      if (path.endsWith("/responses")) answerCodex(response);
      else answerClaude(response, String(body.model));
    });
  });
  server.on("upgrade", (request, socket) => {
    upgrades.push(request.url ?? "/");
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/pool`, seen, upgrades };
}

function poolModels(
  id: string,
  ask: (api: PooledApi) => Promise<AccountPoolRoute>,
  now = Date.now,
) {
  const directory = mkdtempSync(join(tmpdir(), "bb-harness-account-pool-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const store = createSignInStore({ directory, now });
  const provider = accountPoolProviders(ask, now).find(
    (candidate) => candidate.id === id,
  );
  if (provider === undefined) throw new Error(`No ${id} provider.`);
  const { models } = createAgentModels({
    echo: createEchoModels().models,
    offerEcho: () => false,
    providers: () => [provider],
    store,
  });
  return { models, store, provider };
}

const login = async (
  provider: ReturnType<typeof poolModels>["provider"],
  signal = new AbortController().signal,
) =>
  provider.auth.oauth!.login({
    signal,
    prompt: async () => {
      throw new Error("The Account Pooler sign-in asked a question.");
    },
    notify: () => {},
  });

const hello = {
  systemPrompt: "Be brief.",
  messages: [
    { role: "user" as const, content: "Hello", timestamp: Date.now() },
  ],
};

describe("Account Pooler sign-in", () => {
  it("offers Claude and ChatGPT models marked as pooled subscriptions", () => {
    expect(ACCOUNT_POOL_PROVIDERS).toEqual([CLAUDE, CODEX]);
    const apis = {
      [CLAUDE]: "anthropic-messages",
      [CODEX]: "openai-codex-responses",
    };
    for (const [id, api] of Object.entries(apis)) {
      const { provider } = poolModels(id, async () => ({ kind: "absent" }));
      const models = provider.getModels() as Model<Api>[];
      expect(models.length).toBeGreaterThan(0);
      for (const model of models) {
        expect(model.provider).toBe(id);
        expect(model.api).toBe(api);
        expect(model.compat).toMatchObject({ pooledSubscription: true });
      }
    }
  });

  it("keeps the cache lifetime of the same model signed in directly", () => {
    const direct = {
      [CLAUDE]: anthropicProvider(),
      [CODEX]: openaiCodexProvider(),
    };
    for (const [id, upstream] of Object.entries(direct)) {
      const { provider } = poolModels(id, async () => ({ kind: "absent" }));
      for (const model of provider.getModels() as Model<Api>[]) {
        const same = upstream
          .getModels()
          .find((entry) => entry.id === model.id);
        expect(cacheLifetimeOf(model)).toBeDefined();
        expect(cacheLifetimeOf(model)).toEqual(
          cacheLifetimeOf(same as Model<Api>),
        );
      }
    }
  });

  it("asks the pool for the provider's own accounts", async () => {
    const asked: PooledApi[] = [];
    for (const id of ACCOUNT_POOL_PROVIDERS) {
      const { provider } = poolModels(id, async (pool) => {
        asked.push(pool);
        return {
          kind: "routed",
          baseUrl: "http://127.0.0.1:1/pool",
          token: "t",
        };
      });
      await login(provider);
    }
    expect(asked).toEqual(["anthropic-messages", "openai-codex-responses"]);
  });

  it("says what to do when the pool is off or cannot serve", async () => {
    const off = poolModels(CLAUDE, async () => ({ kind: "absent" }));
    await expect(login(off.provider)).rejects.toThrow(
      /Account Pooler plugin is not on/u,
    );
    const claude = poolModels(CLAUDE, async () => ({ kind: "unavailable" }));
    await expect(login(claude.provider)).rejects.toThrow(
      /no Claude account that can take requests/u,
    );
    const codex = poolModels(CODEX, async () => ({ kind: "unavailable" }));
    await expect(login(codex.provider)).rejects.toThrow(
      /no Codex account that can take requests/u,
    );
  });

  it("sends a Claude request to the pool with its token and the subscription shape", async () => {
    const pool = await fakePool();
    const { models, store, provider } = poolModels(CLAUDE, async () => ({
      kind: "routed",
      baseUrl: pool.url,
      token: "pool-token",
    }));
    await store.put(CLAUDE, await login(provider));
    const model = provider.getModels()[0] as Model<Api>;
    const reply = await models
      .streamSimple(model, hello, {
        sessionId: "conversation-one",
        cacheRetention: "long",
      })
      .result();
    expect(reply.errorMessage).toBeUndefined();
    expect(reply.content).toEqual([{ type: "text", text: "pooled" }]);
    expect(pool.seen).toHaveLength(1);
    const [request] = pool.seen;
    expect(request?.path).toBe("/pool/v1/messages");
    expect(request?.authorization).toBe("Bearer pool-token");
    expect(request?.apiKey).toBeUndefined();
    expect(request?.beta).toContain("oauth-2025-04-20");
    expect(request?.body.metadata).toEqual({
      user_id: JSON.stringify({ session_id: "conversation-one" }),
    });
    expect(request?.body.system).toEqual([
      expect.objectContaining({
        text: "You are Claude Code, Anthropic's official CLI for Claude.",
      }),
      expect.objectContaining({
        text: "Be brief.",
        cache_control: { type: "ephemeral", ttl: "1h" },
      }),
    ]);
  });

  it("streams a newly published model through the existing pool route", async () => {
    const pool = await fakePool();
    const live = liveCatalog();
    const directory = mkdtempSync(join(tmpdir(), "bb-pool-catalog-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const signIns = createSignIns({
      directory,
      agentName: "bb",
      log: () => {},
      wrapProvider: live.wrap,
      accountPool: {
        present: async () => true,
        ask: async () => ({
          kind: "routed",
          baseUrl: pool.url,
          token: "pool-token",
        }),
      },
    });
    cleanups.push(() => signIns.dispose());
    const provider = signIns.providers().find((p) => p.id === CLAUDE)!;
    await signIns.store.put(CLAUDE, await login(provider));
    const agent = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers: signIns.providers,
      store: signIns.store,
    });
    const base = chatMetadata.parse(provider.getModels()[0]);
    const extra = { ...base, id: "claude-bb-example", name: "BB example" };
    live.replace({
      version: 1,
      piVersion: "1.12.0",
      groups: [
        {
          provider: "anthropic",
          api: "anthropic-messages",
          models: [base, extra],
        },
      ],
      disabled: [],
    });
    const choice = agent.settingsFor({ model: CLAUDE + "/" + extra.id });
    const model = agent.models.getModel(
      choice.model.provider,
      choice.model.modelId,
    )!;
    const reply = await agent.models.streamSimple(model, hello, {}).result();
    expect(reply.content).toEqual([{ type: "text", text: "pooled" }]);
    expect(pool.seen[0]).toMatchObject({
      path: "/pool/v1/messages",
      authorization: "Bearer pool-token",
      body: { model: extra.id },
    });
  });

  it("sends a ChatGPT request to the pool over SSE, pinned to the conversation", async () => {
    const pool = await fakePool();
    const { models, store, provider } = poolModels(CODEX, async () => ({
      kind: "routed",
      baseUrl: `${pool.url}/v1`,
      token: "pool-token",
    }));
    await store.put(CODEX, await login(provider));
    const model = provider.getModels()[0] as Model<Api>;
    const reply = await models
      .streamSimple(model, hello, { sessionId: "conversation-two" })
      .result();
    expect(reply.errorMessage).toBeUndefined();
    expect(reply.content).toEqual([
      expect.objectContaining({ type: "text", text: "pooled" }),
    ]);
    expect(pool.upgrades).toEqual([]);
    expect(pool.seen).toHaveLength(1);
    const [request] = pool.seen;
    expect(request?.path).toBe("/pool/v1/responses");
    expect(request?.authorization).toBe("Bearer pool-token");
    expect(request?.accountId).toBeUndefined();
    expect(request?.sessionId).toBe("conversation-two");
    expect(request?.body).toMatchObject({
      model: model.id,
      prompt_cache_key: "conversation-two",
      stream: true,
    });
  });

  it("asks the pool again once the route has run out", async () => {
    const pool = await fakePool();
    const tokens = ["first-token", "second-token"];
    const stale = Date.now() - ACCOUNT_POOL_ROUTE_TTL_MS - 1;
    const { models, store, provider } = poolModels(
      CLAUDE,
      async () => ({
        kind: "routed",
        baseUrl: pool.url,
        token: tokens.shift() ?? "spent",
      }),
      () => (tokens.length === 1 ? stale : Date.now()),
    );
    await store.put(CLAUDE, await login(provider));
    const model = provider.getModels()[0] as Model<Api>;
    await models.streamSimple(model, { messages: hello.messages }).result();
    expect(pool.seen.map((request) => request.authorization)).toEqual([
      "Bearer second-token",
    ]);
  });
});

describe("Account Pooler rows in the sign-in list", () => {
  it("shows them only while the Account Pooler is on, or once signed in", async () => {
    const directory = mkdtempSync(join(tmpdir(), "bb-harness-account-pool-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    let on = false;
    const signIns = createSignIns({
      directory,
      agentName: "bb harness",
      log: () => {},
      accountPool: {
        ask: async () => ({ kind: "unavailable" }),
        present: async () => on,
      },
    });
    cleanups.push(() => signIns.dispose());
    const pooledRows = async () =>
      (await signIns.listed())
        .map((provider) => provider.id)
        .filter((id) => ACCOUNT_POOL_PROVIDERS.includes(id));
    expect(await pooledRows()).toEqual([]);
    on = true;
    expect(await pooledRows()).toEqual([CLAUDE, CODEX]);
    await signIns.store.put(CLAUDE, {
      type: "oauth",
      access: "pool-token",
      refresh: "",
      expires: Date.now() + ACCOUNT_POOL_ROUTE_TTL_MS,
    });
    on = false;
    expect(await pooledRows()).toEqual([CLAUDE]);
  });
});

it("follows the Account Pooler as it is turned on and off", async () => {
  let pool!: AccountPool;
  const started = await startPlugin(
    definePlugin({
      optional: [PoolRoute],
      apply(ctx) {
        pool = accountPoolFrom(ctx);
      },
    }),
    { bb: createFakePluginHost({ pluginId: "bb--harness" }).bb },
  );
  expect(await pool.present()).toBe(false);
  expect(await pool.ask("anthropic-messages")).toEqual({ kind: "absent" });
  const asked: string[] = [];
  started.offer(
    fakeService(PoolRoute, {
      route({ api }) {
        asked.push(api);
        return { kind: "unavailable" };
      },
    }),
  );
  expect(await pool.present()).toBe(true);
  expect(await pool.ask("anthropic-messages")).toEqual({ kind: "unavailable" });
  expect(asked).toEqual(["anthropic-messages"]);
  started.withdraw(PoolRoute);
  expect(await pool.present()).toBe(false);
  await started.stop();
});
