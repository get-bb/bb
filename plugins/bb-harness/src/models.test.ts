import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { opencodeProvider } from "@earendil-works/pi-ai/providers/opencode";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEchoModels } from "./echo-model.js";
import { createAgentModels } from "./models.js";
import { createSignInStore, type SignInStore } from "./sign-ins/store.js";

describe("the models bb harness offers", () => {
  let directory: string;
  let store: SignInStore;
  let offerEcho: boolean;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-agent-models-"));
    store = createSignInStore({ directory });
    offerEcho = false;
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function agentModels() {
    const providers = [
      anthropicProvider(),
      openaiCodexProvider(),
      openaiProvider(),
      opencodeProvider(),
    ];
    return createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => offerEcho,
      providers: () => providers,
      store,
    });
  }

  it("offers nothing with nobody signed in, and the echo model only with the development switch", () => {
    const models = agentModels();
    expect(models.list()).toEqual([]);
    offerEcho = true;
    expect(models.list().map((model) => model.id)).toEqual(["echo-1"]);
    expect(models.list()[0]?.isDefault).toBe(true);
  });

  it("lists a signed-in provider's models newest-first with dated snapshots in selectedOnlyModels", async () => {
    await store.put("anthropic", { type: "api_key", key: "sk-test" });
    offerEcho = true;
    const catalog = agentModels().listCatalog();
    const listed = catalog.models;
    expect(listed.at(-1)?.id).toBe("echo-1");
    const real = listed.slice(0, -1);
    expect(real.length + catalog.selectedOnlyModels.length).toBe(
      anthropicProvider().getModels().length,
    );
    expect(real.every((model) => model.id.startsWith("anthropic/"))).toBe(true);
    expect(real.filter((model) => model.isDefault)).toHaveLength(1);
    expect(real[0]?.isDefault).toBe(true);
    expect(real[0]?.id).toBe("anthropic/claude-fable-5-2");
    expect(catalog.selectedOnlyModels.map((model) => model.id)).toEqual(
      expect.arrayContaining([
        "anthropic/claude-opus-4-5-20251101",
        "anthropic/claude-haiku-4-5-20251001",
      ]),
    );
    const sonnet = real.find(
      (model) => model.id === "anthropic/claude-sonnet-5",
    );
    expect(sonnet).toMatchObject({
      displayName: "Claude Sonnet 5",
      description: "Anthropic, 1M context",
      defaultReasoningEffort: "medium",
    });
    expect(
      sonnet?.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
    ).toEqual(["none", "low", "medium", "high", "xhigh", "max"]);
    const haiku = real.find(
      (model) => model.id === "anthropic/claude-haiku-4-5",
    );
    expect(haiku?.description).toBe("Anthropic, 200K context");
    expect(
      haiku?.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
    ).toEqual(["none", "low", "medium", "high"]);
  });

  it("identifies which sign-in offers each copy of Claude Opus", async () => {
    await store.put("anthropic", { type: "api_key", key: "sk-test" });
    await store.put("opencode", { type: "api_key", key: "sk-test" });
    const { models, selectedOnlyModels } = agentModels().listCatalog();
    const opus = [...models, ...selectedOnlyModels].filter(
      (model) => model.displayName === "Claude Opus 5.5",
    );
    expect(opus).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "anthropic/claude-opus-5-5",
          routeProviderId: "anthropic",
          routeProviderLabel: "Anthropic",
        }),
        expect.objectContaining({
          id: "opencode/claude-opus-5-5",
          routeProviderId: "opencode",
          routeProviderLabel: "OpenCode Zen",
        }),
      ]),
    );
  });

  it("offers Astra with the reasoning levels supported by OpenAI", async () => {
    await store.put("openai", { type: "api_key", key: "sk-test" });
    const models = agentModels();
    const astra = models.list()[0];
    expect(astra).toMatchObject({
      id: "openai/gpt-6.3-astra",
      defaultReasoningEffort: "medium",
      isDefault: true,
    });
    expect(
      astra?.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
    ).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(
      models.settingsFor({
        model: "openai/gpt-6.3-astra",
        reasoningLevel: "xhigh",
      }),
    ).toEqual({
      model: { provider: "openai", modelId: "gpt-6.3-astra" },
      thinkingLevel: "xhigh",
    });
  });

  it("does not list a provider whose kept sign-in is of a kind it does not take", async () => {
    await store.put("openai-codex", { type: "api_key", key: "sk-test" });
    expect(agentModels().list()).toEqual([]);
  });

  it("turns bb's model id and reasoning level into pi's model and thinking level", () => {
    const models = agentModels();
    expect(models.settingsFor({})).toEqual({
      model: { provider: "echo", modelId: "echo-1" },
    });
    expect(
      models.settingsFor({
        model: "anthropic/claude-sonnet-5",
        reasoningLevel: "none",
      }),
    ).toEqual({
      model: { provider: "anthropic", modelId: "claude-sonnet-5" },
      thinkingLevel: "off",
    });
    expect(
      models.settingsFor({
        model: "anthropic/claude-haiku-4-5",
        reasoningLevel: "max",
      }).thinkingLevel,
    ).toBe("high");
    expect(
      models.settingsFor({
        model: "openrouter/openai/gpt-5",
        reasoningLevel: "high",
      }),
    ).toEqual({ model: { provider: "openrouter", modelId: "openai/gpt-5" } });
    expect(
      models.contextWindowOf({
        provider: "anthropic",
        modelId: "claude-sonnet-5",
      }),
    ).toBe(1_000_000);
    expect(
      models.contextWindowOf({ provider: "echo", modelId: "echo-1" }),
    ).toBe(128_000);
    expect(
      models.contextWindowOf({ provider: "anthropic", modelId: "gone" }),
    ).toBeNull();
  });

  it("gives web search a sign-in through the path the model requests take, renewed when it has run out, and none of a kind the provider does not take", async () => {
    const renewed: OAuthCredential = {
      type: "oauth",
      access: "fresh-access",
      refresh: "fresh-refresh",
      expires: Date.now() + 3_600_000,
    };
    const refreshed: string[] = [];
    const subscription = createProvider({
      id: "anthropic",
      name: "Anthropic",
      baseUrl: "http://127.0.0.1:9/never",
      auth: {
        oauth: {
          name: "Claude subscription",
          isSubscription: true,
          login: async () => {
            throw new Error("no login here");
          },
          refresh: async (credential) => {
            refreshed.push(credential.refresh);
            return renewed;
          },
          toAuth: async (credential) => ({ apiKey: credential.access }),
        },
      },
      models: [],
      api: anthropicMessagesApi(),
    });
    const models = createAgentModels({
      echo: createEchoModels().models,
      offerEcho: () => false,
      providers: () => [subscription, openaiCodexProvider()],
      store,
    });
    expect(await models.credentialFor("anthropic")).toBeUndefined();
    expect(await models.credentialFor("nowhere")).toBeUndefined();
    await store.put("anthropic", {
      type: "oauth",
      access: "old-access",
      refresh: "old-refresh",
      expires: Date.now() - 1_000,
    });
    expect(await models.credentialFor("anthropic")).toEqual(renewed);
    expect(refreshed).toEqual(["old-refresh"]);
    expect(await store.read("anthropic")).toEqual(renewed);
    expect(await models.credentialFor("anthropic")).toEqual(renewed);
    expect(refreshed).toEqual(["old-refresh"]);
    await store.put("openai-codex", { type: "api_key", key: "sk-test" });
    expect(await models.credentialFor("openai-codex")).toBeUndefined();
  });
  it("offers a provider's models once for all its accounts, with a choice of account when it has more than one", async () => {
    await store.put("anthropic", { type: "api_key", key: "sk-first" });
    const models = agentModels();
    expect(models.list()[0]?.sessionOptions).toBeUndefined();
    expect(
      models.accountOptionsFor({
        provider: "anthropic",
        modelId: "claude-sonnet-5",
      }),
    ).toEqual([]);

    const work = store.newAccountId("anthropic");
    await store.put(work, { type: "api_key", key: "sk-work" }, "Work");
    const catalog = models.listCatalog();
    const listed = catalog.models;
    expect(listed.length + catalog.selectedOnlyModels.length).toBe(
      anthropicProvider().getModels().length,
    );
    expect(listed.every((model) => model.id.startsWith("anthropic/"))).toBe(
      true,
    );
    const option = {
      id: "account:anthropic",
      label: "Anthropic account",
      type: "select",
      value: "anthropic",
      values: [
        {
          id: "anthropic",
          label: "Account 1",
          description: "The account new threads use",
        },
        { id: work, label: "Work" },
      ],
    };
    expect(listed[0]?.sessionOptions).toEqual([option]);
    expect(catalog.selectedOnlyModels[0]?.sessionOptions).toEqual([option]);

    expect(
      models.settingsFor({ model: "anthropic/claude-sonnet-5" }).model,
    ).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet-5",
    });
    const chosen = models.settingsFor({
      model: "anthropic/claude-sonnet-5",
      sessionOptions: { "account:anthropic": work },
    }).model;
    expect(chosen).toEqual({ provider: work, modelId: "claude-sonnet-5" });
    expect(models.contextWindowOf(chosen)).toBe(1_000_000);
    expect(models.models.getModel(work, "claude-sonnet-5")?.provider).toBe(
      work,
    );
    expect((await models.models.getAuth(work))?.auth.apiKey).toBe("sk-work");
    expect(models.accountOptionsFor(chosen)).toEqual([
      { ...option, value: work },
    ]);

    expect(
      models.settingsFor({ model: "anthropic/claude-haiku-4-5" }, chosen).model,
    ).toEqual({ provider: work, modelId: "claude-haiku-4-5" });
    expect(
      models.settingsFor(
        {
          model: "anthropic/claude-haiku-4-5",
          sessionOptions: { "account:anthropic": "anthropic#gone" },
        },
        chosen,
      ).model.provider,
    ).toBe(work);

    await store.setDefault(work);
    expect(
      models.settingsFor({ model: "anthropic/claude-sonnet-5" }).model.provider,
    ).toBe(work);
    expect(
      models.settingsFor(
        { model: "anthropic/claude-sonnet-5" },
        { provider: "anthropic", modelId: "claude-sonnet-5" },
      ).model.provider,
    ).toBe("anthropic");
    expect(await models.credentialFor("anthropic")).toEqual({
      type: "api_key",
      key: "sk-work",
    });

    await store.delete(work);
    expect(
      models.settingsFor({ model: "anthropic/claude-sonnet-5" }, chosen).model
        .provider,
    ).toBe("anthropic");
    expect(models.list()[0]?.sessionOptions).toBeUndefined();
    await store.delete("anthropic");
    expect(
      models.settingsFor({ model: "anthropic/claude-sonnet-5" }).model.provider,
    ).toBe("anthropic");
  });
});
