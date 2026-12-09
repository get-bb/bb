import { mkdtempSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createEchoModels } from "../echo-model.js";
import { createAgentModels } from "../models.js";
import {
  ACCOUNT_POOL_PROVIDER,
  ACCOUNT_POOL_ROUTE_TTL_MS,
  accountPoolProviders,
  type AccountPoolRoute,
} from "./account-pool.js";
import { createSignInStore } from "./store.js";

interface Seen {
  path: string | undefined;
  authorization: string | undefined;
  apiKey: string | undefined;
  beta: string | undefined;
  system: unknown;
  metadata: unknown;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function answer(response: ServerResponse, model: string): void {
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

async function fakePool(): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    void readBody(request).then((text) => {
      const body = JSON.parse(text) as {
        model: string;
        system?: unknown;
        metadata?: unknown;
      };
      seen.push({
        path: new URL(request.url ?? "/", "http://pool").pathname,
        authorization: request.headers.authorization,
        apiKey: request.headers["x-api-key"] as string | undefined,
        beta: request.headers["anthropic-beta"] as string | undefined,
        system: body.system,
        metadata: body.metadata,
      });
      answer(response, body.model);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/pool`, seen };
}

function poolModels(ask: () => Promise<AccountPoolRoute>, now = Date.now) {
  const directory = mkdtempSync(join(tmpdir(), "bb-harness-account-pool-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const store = createSignInStore({ directory, now });
  const [provider] = accountPoolProviders(ask, now);
  if (provider === undefined) throw new Error("No Account Pooler provider.");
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

describe("Account Pooler sign-in", () => {
  it("offers Claude's models, each sent with a Claude subscription's request shape", () => {
    const { provider } = poolModels(async () => ({ kind: "absent" }));
    const models = provider.getModels() as Model<Api>[];
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(model.provider).toBe(ACCOUNT_POOL_PROVIDER);
      expect(model.api).toBe("anthropic-messages");
      expect(model.compat).toMatchObject({ claudeSubscriptionAuth: true });
    }
  });

  it("says what to do when the pool is off or cannot serve", async () => {
    const off = poolModels(async () => ({ kind: "absent" }));
    await expect(login(off.provider)).rejects.toThrow(
      /Account Pooler plugin is not on/u,
    );
    const empty = poolModels(async () => ({ kind: "unavailable" }));
    await expect(login(empty.provider)).rejects.toThrow(
      /no Claude account that can take requests/u,
    );
  });

  it("sends a request to the pool with its token and the subscription shape", async () => {
    const pool = await fakePool();
    const { models, store, provider } = poolModels(async () => ({
      kind: "routed",
      baseUrl: pool.url,
      token: "pool-token",
    }));
    await store.put(ACCOUNT_POOL_PROVIDER, await login(provider));
    const model = provider.getModels()[0] as Model<Api>;
    const reply = await models
      .streamSimple(
        model,
        {
          systemPrompt: "Be brief.",
          messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
        },
        { sessionId: "conversation-one" },
      )
      .result();
    expect(reply.errorMessage).toBeUndefined();
    expect(reply.content).toEqual([{ type: "text", text: "pooled" }]);
    expect(pool.seen).toHaveLength(1);
    const [request] = pool.seen;
    expect(request?.path).toBe("/pool/v1/messages");
    expect(request?.authorization).toBe("Bearer pool-token");
    expect(request?.apiKey).toBeUndefined();
    expect(request?.beta).toContain("oauth-2025-04-20");
    expect(request?.metadata).toEqual({
      user_id: JSON.stringify({ session_id: "conversation-one" }),
    });
    expect(request?.system).toEqual([
      expect.objectContaining({
        text: "You are Claude Code, Anthropic's official CLI for Claude.",
      }),
      expect.objectContaining({ text: "Be brief." }),
    ]);
  });

  it("asks the pool again once the route has run out", async () => {
    const pool = await fakePool();
    const tokens = ["first-token", "second-token"];
    const stale = Date.now() - ACCOUNT_POOL_ROUTE_TTL_MS - 1;
    const { models, store, provider } = poolModels(
      async () => ({
        kind: "routed",
        baseUrl: pool.url,
        token: tokens.shift() ?? "spent",
      }),
      () => (tokens.length === 1 ? stale : Date.now()),
    );
    await store.put(ACCOUNT_POOL_PROVIDER, await login(provider));
    const model = provider.getModels()[0] as Model<Api>;
    await models
      .streamSimple(model, {
        messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
      })
      .result();
    expect(pool.seen.map((request) => request.authorization)).toEqual([
      "Bearer second-token",
    ]);
  });
});
