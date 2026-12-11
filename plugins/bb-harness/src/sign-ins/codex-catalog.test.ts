import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { afterEach, describe, expect, it } from "vitest";
import { createEchoModels } from "../echo-model.js";
import { createModelCatalogStore } from "../model-catalog-store.js";
import { createAgentModels } from "../models.js";
import { accountPoolProviders } from "./account-pool.js";
import {
  codexCatalogModels,
  parseCodexModels,
  type LiveCodexModel,
} from "./codex-catalog.js";
import { modelProviders } from "./providers.js";
import { createSignInStore } from "./store.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const known =
  openaiCodexProvider().getModels() as Model<"openai-codex-responses">[];

function entry(
  slug: string,
  more: Partial<LiveCodexModel> = {},
): LiveCodexModel {
  return {
    slug,
    display_name: slug.toUpperCase(),
    visibility: "list",
    supported_in_api: true,
    context_window: 272_000,
    input_modalities: ["text", "image"],
    supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max"].map(
      (effort) => ({ effort }),
    ),
    ...more,
  };
}

const LIVE = {
  models: [
    entry("gpt-6.3-astra", {
      supported_reasoning_levels: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ].map((effort) => ({ effort })),
      input_modalities: ["text", "image", "audio"],
    }),
    entry("gpt-6.2-astra"),
    entry("gpt-reserve", { visibility: "hide" }),
    { slug: "broken" },
  ],
};

function tempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "bb-harness-codex-catalog-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none" })}.${part(claims)}.sig`;
}

interface Asked {
  url: string;
  headers: Record<string, string>;
}

function stubFetch(answer: () => Response, asked: Asked[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    asked.push({
      url: String(input),
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });
    return answer();
  }) as typeof fetch;
}

describe("Codex live model list", () => {
  it("keeps listed models, clones a new one from its family, and narrows its efforts", () => {
    const models = codexCatalogModels(parseCodexModels(LIVE), known);
    expect(models.map((model) => model.id)).toEqual([
      "gpt-6.3-astra",
      "gpt-6.2-astra",
    ]);
    const base = known.find((model) => model.id === "gpt-6.2-astra")!;
    expect(models[1]).toEqual(base);
    expect(models[0]).toMatchObject({
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
      provider: base.provider,
      api: base.api,
      cost: base.cost,
      maxTokens: base.maxTokens,
      contextWindow: 272_000,
      input: ["text", "image"],
    });
  });

  it("drops efforts the live list no longer offers and takes its context window", () => {
    const [model] = codexCatalogModels(
      [
        entry("gpt-6.2-astra", {
          context_window: 500_000,
          supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }],
        }),
      ],
      known,
    );
    expect(model?.contextWindow).toBe(500_000);
    expect(model?.thinkingLevelMap?.high).toBeNull();
    expect(model?.thinkingLevelMap?.low).toBe("low");
  });

  it("names a model of an unknown family after the live list", () => {
    const [model] = codexCatalogModels([entry("gpt-7-nova")], known);
    expect(model).toMatchObject({ id: "gpt-7-nova", name: "GPT-7-NOVA" });
  });

  it("skips models the API does not serve", () => {
    expect(
      codexCatalogModels(
        [entry("gpt-6.3-astra", { supported_in_api: false })],
        known,
      ),
    ).toEqual([]);
  });

  it("asks ChatGPT with the signed-in account and offers what it lists", async () => {
    const directory = tempDirectory();
    const store = createSignInStore({ directory });
    const access = jwt({
      "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" },
    });
    await store.put("openai-codex", {
      type: "oauth",
      access,
      refresh: "refresh",
      expires: Date.now() + 3_600_000,
    });
    const asked: Asked[] = [];
    const providers = modelProviders({
      codexClientVersion: async () => "0.177.1",
      fetch: stubFetch(() => Response.json(LIVE), asked),
    }).filter((provider) => provider.id === "openai-codex");
    const agentModels = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers: () => providers,
      store,
      catalogs: createModelCatalogStore(directory),
    });
    const ids = () => agentModels.list().map((model) => model.id);
    expect(ids()).not.toContain("openai-codex/gpt-6.3-astra");

    const result = await agentModels.refreshCatalog();

    expect(result.errors.size).toBe(0);
    expect(result.changed).toBe(true);
    expect(ids()).toContain("openai-codex/gpt-6.3-astra");
    expect(ids()).not.toContain("openai-codex/gpt-reserve");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.url).toBe(
      "https://chatgpt.com/backend-api/codex/models?client_version=0.177.1",
    );
    expect(asked[0]?.headers).toMatchObject({
      authorization: `Bearer ${access}`,
      "chatgpt-account-id": "acct-1",
    });
    expect(
      agentModels.settingsFor({
        model: "openai-codex/gpt-6.3-astra",
        reasoningLevel: "xhigh",
      }),
    ).toEqual({
      model: { provider: "openai-codex", modelId: "gpt-6.3-astra" },
      thinkingLevel: "xhigh",
    });
  });

  it("keeps the last list when ChatGPT fails, also after a restart", async () => {
    const directory = tempDirectory();
    const store = createSignInStore({ directory });
    await store.put("openai-codex", {
      type: "oauth",
      access: jwt({}),
      refresh: "refresh",
      expires: Date.now() + 3_600_000,
    });
    let failing = false;
    const fetch = stubFetch(
      () =>
        failing ? new Response("down", { status: 503 }) : Response.json(LIVE),
      [],
    );
    const start = () => {
      const providers = modelProviders({
        codexClientVersion: async () => "0.177.1",
        fetch,
      }).filter((provider) => provider.id === "openai-codex");
      return createAgentModels({
        echo: createEchoModels().models,
        offerEcho: () => false,
        providers: () => providers,
        store,
        catalogs: createModelCatalogStore(directory),
      });
    };
    const first = start();
    await first.refreshCatalog();
    failing = true;

    const failed = await first.refreshCatalog();
    const restarted = start();
    const afterRestart = await restarted.refreshCatalog();

    expect(failed.errors.get("openai-codex")?.message).toContain("503");
    expect(afterRestart.errors.get("openai-codex")?.message).toContain("503");
    for (const agentModels of [first, restarted]) {
      expect(agentModels.list().map((model) => model.id)).toContain(
        "openai-codex/gpt-6.3-astra",
      );
    }
  });

  it("asks the Account Pooler's route for the pooled list", async () => {
    const seen: Array<{ url: string; authorization: string | undefined }> = [];
    const server = http.createServer((request, response) => {
      seen.push({
        url: request.url ?? "",
        authorization: request.headers.authorization,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(LIVE));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const { port } = server.address() as AddressInfo;
    const provider = accountPoolProviders({
      ask: async () => ({
        kind: "routed",
        baseUrl: `http://127.0.0.1:${port}/pool/v1`,
        token: "pool-token",
      }),
      codexClientVersion: async () => "0.177.1",
      fetch: globalThis.fetch,
      now: Date.now,
    }).find((candidate) => candidate.id === "account-pool-codex")!;
    const directory = tempDirectory();
    const store = createSignInStore({ directory });
    await store.put(
      provider.id,
      await provider.auth.oauth!.login({
        signal: new AbortController().signal,
        prompt: async () => {
          throw new Error("The Account Pooler sign-in asked a question.");
        },
        notify: () => {},
      }),
    );
    const agentModels = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers: () => [provider],
      store,
      catalogs: createModelCatalogStore(directory),
    });

    await agentModels.refreshCatalog();

    expect(seen).toEqual([
      {
        url: "/pool/v1/models?client_version=0.177.1",
        authorization: "Bearer pool-token",
      },
    ]);
    const pooled = provider
      .getModels()
      .find((model) => model.id === "gpt-6.3-astra");
    expect(pooled).toMatchObject({
      provider: "account-pool-codex",
      compat: expect.objectContaining({ pooledSubscription: true }),
    });
    expect(agentModels.list().map((model) => model.id)).toContain(
      "account-pool-codex/gpt-6.3-astra",
    );
  });
});
