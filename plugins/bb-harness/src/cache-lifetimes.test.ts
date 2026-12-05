import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model, OAuthCredential } from "@earendil-works/pi-ai";
import { isModelType, type Provider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CACHE_LIFETIMES,
  CACHE_RETENTION,
  CACHE_SOURCES,
  cacheLifetimeOf,
  hasTimedCache,
  longestCachePayload,
} from "./cache-lifetimes.js";
import { createEchoModels } from "./echo-model.js";
import { createAgentModels } from "./models.js";
import { createSignInStore, type SignInStore } from "./sign-ins/store.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function chatModels(provider: Provider): Model<Api>[] {
  return provider.getModels().filter((model) => isModelType(model, "chat"));
}

function named(provider: Provider, id: string): Model<Api> {
  const found = chatModels(provider).find((model) => model.id === id);
  if (found === undefined) {
    throw new Error(`${provider.id} lists no model ${id}`);
  }
  return found;
}

function some(fields: Partial<Model<Api>>): Model<Api> {
  return {
    id: "some-model",
    name: "Some model",
    api: "openai-completions",
    provider: "somewhere",
    baseUrl: "https://example.test/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 8_000,
    ...fields,
  } as Model<Api>;
}

describe("how long each provider keeps a thread in its cache", () => {
  it("is the table: what is counted on, what the request asks for, and where it is written", () => {
    expect(
      Object.entries(CACHE_LIFETIMES).map(([route, row]) => [
        route,
        row.ttlMs / MINUTE,
        row.basis,
        row.source,
      ]),
    ).toEqual([
      ["anthropic", 60, "documented", CACHE_SOURCES.anthropic],
      ["openrouter-claude", 60, "documented", CACHE_SOURCES.openRouter],
      ["openai-explicit", 12 * 60, "documented", CACHE_SOURCES.openai],
      ["openai-extended", 24 * 60, "documented", CACHE_SOURCES.openai],
      ["openai-in-memory", 5, "documented", CACHE_SOURCES.openai],
      ["chatgpt-subscription", 30, "assumed", CACHE_SOURCES.openai],
      ["openrouter-openai", 30, "assumed", CACHE_SOURCES.openRouter],
    ]);
  });

  it("is an hour for every Claude model from Anthropic, which is what pi-ai's catalog says too", () => {
    const models = chatModels(anthropicProvider());
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect([model.id, cacheLifetimeOf(model)?.route]).toEqual([
        model.id,
        "anthropic",
      ]);
      expect(cacheLifetimeOf(model)?.ttlMs).toBe(
        (model.promptCache?.long ?? 0) * 1000,
      );
    }
  });

  it("is an hour for Claude through OpenRouter, by its name or by a latest alias", () => {
    const openRouter = openrouterProvider();
    const claude = chatModels(openRouter).filter((model) =>
      /^~?anthropic\//u.test(model.id),
    );
    expect(claude.some((model) => model.id.startsWith("~"))).toBe(true);
    for (const model of claude) {
      expect([model.id, cacheLifetimeOf(model)?.ttlMs]).toEqual([
        model.id,
        HOUR,
      ]);
    }
    expect(
      cacheLifetimeOf(
        some({
          provider: "openrouter",
          baseUrl: "https://openrouter.ai/api/v1",
          id: "anthropic/claude-sonnet-5",
        }),
      ),
    ).toBeUndefined();
  });

  it("is 12 hours for OpenAI's models from GPT-5.6 on, a day for the earlier ones OpenAI lists, and minutes for the rest", () => {
    const openai = openaiProvider();
    const routes = Object.fromEntries(
      chatModels(openai).map((model) => [
        model.id,
        cacheLifetimeOf(model)?.route,
      ]),
    );
    expect(routes).toMatchObject({
      "gpt-6.2-sol": "openai-explicit",
      "gpt-6-sol": "openai-explicit",
      "gpt-5.6-terra": "openai-explicit",
      "gpt-5.5": "openai-extended",
      "gpt-5.4": "openai-extended",
      "gpt-5.1": "openai-extended",
      "gpt-5": "openai-extended",
      "gpt-4.1": "openai-extended",
      "gpt-5.4-mini": "openai-in-memory",
      "gpt-5-mini": "openai-in-memory",
      "gpt-4.1-mini": "openai-in-memory",
    });
    expect(cacheLifetimeOf(named(openai, "gpt-6.2-sol"))?.ttlMs).toBe(
      12 * HOUR,
    );
    expect(cacheLifetimeOf(named(openai, "gpt-5.5"))?.ttlMs).toBe(24 * HOUR);
    expect(cacheLifetimeOf(named(openai, "gpt-5-mini"))?.ttlMs).toBe(
      5 * MINUTE,
    );
  });

  it("is taken to be half an hour with a ChatGPT subscription, and through OpenRouter from GPT-5.6 on", () => {
    const subscription = chatModels(openaiCodexProvider());
    expect(subscription.length).toBeGreaterThan(0);
    for (const model of subscription) {
      expect([model.id, cacheLifetimeOf(model)]).toEqual([
        model.id,
        expect.objectContaining({
          route: "chatgpt-subscription",
          ttlMs: 30 * MINUTE,
          basis: "assumed",
        }),
      ]);
    }
    const openRouter = openrouterProvider();
    expect(
      cacheLifetimeOf(named(openRouter, "openai/gpt-6-sol")),
    ).toMatchObject({
      route: "openrouter-openai",
      ttlMs: 30 * MINUTE,
      basis: "assumed",
    });
    expect(cacheLifetimeOf(named(openRouter, "openai/gpt-5"))?.route).toBe(
      "openai-in-memory",
    );
  });

  it("tells the models whose cache has a stated lifetime by their version", () => {
    expect(
      ["gpt-5.6-luna", "gpt-5.10", "gpt-6-sol", "gpt-6.2-astra", "gpt-10"].map(
        hasTimedCache,
      ),
    ).toEqual([true, true, true, true, true]);
    expect(
      ["gpt-5.5", "gpt-5", "gpt-4.1", "gpt-5-codex", "o3", "claude-opus-5"].map(
        hasTimedCache,
      ),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("is what pi-ai's catalog states elsewhere, and unknown where nothing is stated or the long cache is not taken", () => {
    const copilot = chatModels(githubCopilotProvider()).find(
      (model) => model.promptCache?.long !== undefined,
    );
    expect(
      copilot === undefined ? undefined : cacheLifetimeOf(copilot),
    ).toEqual({
      route: "stated",
      ttlMs: (copilot?.promptCache?.long ?? 0) * 1000,
      asks: 'what pi-ai sends for cacheRetention "long"',
      basis: "stated",
      source: CACHE_SOURCES.piAi,
    });
    expect(cacheLifetimeOf(some({ promptCache: { long: 300 } }))?.ttlMs).toBe(
      5 * MINUTE,
    );
    expect(cacheLifetimeOf(some({}))).toBeUndefined();
    expect(
      cacheLifetimeOf(
        some({
          provider: "openrouter",
          baseUrl: "https://openrouter.ai/api/v1",
          id: "google/gemini-3-pro",
        }),
      ),
    ).toBeUndefined();
    expect(
      cacheLifetimeOf(
        some({
          provider: "anthropic",
          baseUrl: "https://api.anthropic.com",
          compat: { supportsLongCacheRetention: false } as never,
        }),
      ),
    ).toBeUndefined();
  });
});

describe("what a request really asks the provider to keep", () => {
  let directory: string;
  let store: SignInStore;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-cache-lifetimes-"));
    store = createSignInStore({ directory });
    vi.stubGlobal("fetch", () => {
      throw new Error("a test of the request's payload reached the network");
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(directory, { recursive: true, force: true });
  });

  function subscription(access: string): OAuthCredential {
    return {
      type: "oauth",
      access,
      refresh: "refresh",
      expires: Date.now() + 3_600_000,
    };
  }

  async function payloadFor(
    provider: Provider,
    signIn: string | OAuthCredential,
    id: string,
    retention = CACHE_RETENTION,
  ): Promise<Record<string, unknown>> {
    await store.put(
      provider.id,
      typeof signIn === "string" ? { type: "api_key", key: signIn } : signIn,
    );
    const agentModels = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers: () => [provider],
      store,
    });
    agentModels.list();
    const model = agentModels.models.getModel(provider.id, id);
    if (model === undefined) {
      throw new Error(`${provider.id} lists no model ${id}`);
    }
    const stop = new AbortController();
    let sent: unknown;
    const answer = await agentModels.models
      .streamSimple(
        model,
        {
          systemPrompt: "You work in a thread.",
          messages: [
            { role: "user", content: "first", timestamp: 1 },
            {
              role: "assistant",
              content: [{ type: "text", text: "answer" }],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  total: 0,
                },
              },
              stopReason: "stop",
              timestamp: 2,
            },
            { role: "user", content: "second", timestamp: 3 },
          ],
          tools: [
            {
              name: "look",
              description: "Looks.",
              parameters: { type: "object", properties: {} },
            },
          ],
        },
        {
          cacheRetention: retention,
          sessionId: "the-thread",
          transport: "sse",
          signal: stop.signal,
          onPayload: (payload) => {
            sent = structuredClone(payload);
            stop.abort();
            return undefined;
          },
        },
      )
      .result();
    expect(answer.stopReason).toBe("aborted");
    expect(sent).toBeTypeOf("object");
    return sent as Record<string, unknown>;
  }

  function breakpoints(value: unknown): unknown[] {
    if (Array.isArray(value)) {
      return value.flatMap(breakpoints);
    }
    if (typeof value !== "object" || value === null) {
      return [];
    }
    return Object.entries(value).flatMap(([key, inner]) =>
      key === "cache_control" ? [inner] : breakpoints(inner),
    );
  }

  it("asks Anthropic for an hour at every breakpoint, with an API key and with a Claude subscription", async () => {
    for (const signIn of [
      "sk-ant-api03-test",
      subscription("sk-ant-oat01-test"),
    ]) {
      const sent = await payloadFor(
        anthropicProvider(),
        signIn,
        "claude-opus-5-5",
      );
      expect(JSON.stringify(sent.system).includes("You are Claude Code")).toBe(
        typeof signIn !== "string",
      );
      const marks = breakpoints(sent);
      expect(marks.length).toBeGreaterThanOrEqual(3);
      expect(new Set(marks.map((mark) => JSON.stringify(mark)))).toEqual(
        new Set([JSON.stringify({ type: "ephemeral", ttl: "1h" })]),
      );
      expect(breakpoints(sent.system).length).toBeGreaterThanOrEqual(1);
      expect(breakpoints(sent.tools)).toHaveLength(1);
      expect(breakpoints(sent.messages)).toHaveLength(1);
    }
  });

  it("asks OpenRouter for an hour at every breakpoint of a Claude model", async () => {
    const sent = await payloadFor(
      openrouterProvider(),
      "sk-or-test",
      "anthropic/claude-opus-5.5",
    );
    const marks = breakpoints(sent);
    expect(marks.length).toBeGreaterThanOrEqual(3);
    expect(new Set(marks.map((mark) => JSON.stringify(mark)))).toEqual(
      new Set([JSON.stringify({ type: "ephemeral", ttl: "1h" })]),
    );
  });

  it("asks OpenAI for 12 hours from GPT-5.6 on, where pi-ai by itself asks for 30 minutes, and for a day before", async () => {
    const later = await payloadFor(openaiProvider(), "sk-test", "gpt-6.2-sol");
    expect(later.prompt_cache_options).toEqual({ ttl: "12h" });
    expect(later.prompt_cache_retention).toBeUndefined();
    expect(later.prompt_cache_key).toBe("the-thread");

    const earlier = await payloadFor(openaiProvider(), "sk-test", "gpt-5.5");
    expect(earlier.prompt_cache_retention).toBe("24h");
    expect(earlier.prompt_cache_options).toBeUndefined();
    expect(earlier.prompt_cache_key).toBe("the-thread");
  });

  it("leaves a request that asks for no cache as it is", async () => {
    const sent = await payloadFor(
      openaiProvider(),
      "sk-test",
      "gpt-6.2-sol",
      "none",
    );
    expect(sent.prompt_cache_options).toEqual({ mode: "explicit" });
    expect(sent.prompt_cache_key).toBeUndefined();
  });

  it("can ask a ChatGPT subscription for nothing but the thread's cache key", async () => {
    const claims = btoa(
      JSON.stringify({
        "https://api.openai.com/auth": { chatgpt_account_id: "account" },
      }),
    );
    const sent = await payloadFor(
      openaiCodexProvider(),
      subscription(`header.${claims}.signature`),
      "gpt-6.2-sol",
    );
    expect(sent.prompt_cache_key).toBe("the-thread");
    expect(sent.prompt_cache_options).toBeUndefined();
    expect(sent.prompt_cache_retention).toBeUndefined();
    expect(breakpoints(sent)).toEqual([]);
  });

  it("sends OpenRouter the day OpenAI's earlier models take, which OpenRouter does not say it passes on", async () => {
    const sent = await payloadFor(
      openrouterProvider(),
      "sk-or-test",
      "openai/gpt-6-sol",
    );
    expect(sent.prompt_cache_retention).toBe("24h");
    expect(sent.prompt_cache_options).toBeUndefined();
    expect(breakpoints(sent)).toEqual([]);
  });

  it("raises only the lifetime pi-ai asks OpenAI for, and only on a model that takes one", () => {
    const later = named(openaiProvider(), "gpt-6.2-sol");
    const earlier = named(openaiProvider(), "gpt-5.5");
    const asked = {
      model: "gpt-6.2-sol",
      prompt_cache_options: { ttl: "30m" },
    };
    expect(longestCachePayload(asked, later)).toEqual({
      model: "gpt-6.2-sol",
      prompt_cache_options: { ttl: "12h" },
    });
    expect(asked.prompt_cache_options.ttl).toBe("30m");
    expect(longestCachePayload(asked, earlier)).toBeUndefined();
    expect(
      longestCachePayload(
        { prompt_cache_options: { mode: "explicit" } },
        later,
      ),
    ).toBeUndefined();
    expect(
      longestCachePayload({ model: "gpt-6.2-sol" }, later),
    ).toBeUndefined();
    expect(longestCachePayload("not a payload", later)).toBeUndefined();
  });
});
