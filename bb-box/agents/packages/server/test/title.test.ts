// A thread's title, as a small model writes it: which model is asked, what is kept of its
// answer, and what happens when it does not give one. No real provider is asked anything.
import { createModels, type Models } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import {
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { describe, expect, it } from "vitest";
import {
  cleanTitle,
  generateTitle,
  smallSibling,
} from "../src/thread/title.ts";

const catalog = (): Models => {
  const models = createModels();
  for (const provider of [
    anthropicProvider(),
    openaiProvider(),
    openaiCodexProvider(),
    googleProvider(),
    githubCopilotProvider(),
    openrouterProvider(),
  ]) {
    models.setProvider(provider);
  }
  return models;
};

describe("the small model that titles a thread", () => {
  const models = catalog();
  const sibling = (provider: string, modelId: string) =>
    smallSibling(models, { provider, modelId })?.id;

  it("is a small one of the thread's own provider and family", () => {
    expect(sibling("anthropic", "claude-sonnet-5-5")).toBe("claude-haiku-5-5");
    expect(sibling("anthropic", "claude-opus-5-5")).toBe("claude-haiku-5-5");
    expect(sibling("openai-codex", "gpt-6-sol")).toBe("gpt-6-luna");
    expect(sibling("openai", "gpt-6-sol")).toBe("gpt-6-luna");
    expect(sibling("google", "gemini-3.1-pro-preview")).toMatch(
      /^gemini-.*flash-lite/,
    );
    // One provider with several vendors' models: Claude is titled by Claude, GPT by GPT.
    expect(sibling("github-copilot", "claude-opus-5.5")).toBe(
      "claude-haiku-5.5",
    );
    expect(sibling("github-copilot", "gpt-6-sol")).toBe("gpt-6-luna");
    expect(sibling("openrouter", "anthropic/claude-sonnet-5.5")).toBe(
      "anthropic/claude-haiku-5.5",
    );
  });

  it("is never a batch, image or audio model, nor one that costs nothing", () => {
    for (const model of models.getModels()) {
      const found = smallSibling(models, {
        provider: model.provider,
        modelId: model.id,
      });
      if (found === undefined) continue;
      expect(found.provider).toBe(model.provider);
      expect(found.id).not.toMatch(/:|batch|image|audio|live|realtime/);
      expect(found.cost.input + found.cost.output).toBeGreaterThan(0);
      expect(found.cost.input + found.cost.output).toBeLessThan(
        model.cost.input + model.cost.output,
      );
    }
  });

  it("is nothing for the smallest model itself, or a model nobody knows", () => {
    expect(sibling("anthropic", "claude-haiku-5-5")).toBeUndefined();
    expect(sibling("anthropic", "no-such-model")).toBeUndefined();
  });
});

describe("a model's answer as a title", () => {
  it("is its first line, bare", () => {
    expect(cleanTitle("Fix Thread Auto Naming")).toBe("Fix Thread Auto Naming");
    expect(cleanTitle('\n"Fix Thread Auto Naming."\n\nThat is my title.')).toBe(
      "Fix Thread Auto Naming",
    );
    expect(cleanTitle("Title: **Fix Thread Auto Naming**")).toBe(
      "Fix Thread Auto Naming",
    );
    expect(
      cleanTitle(
        '{"title": "Fix Thread Auto Naming", "needsRefinement": false}',
      ),
    ).toBe("Fix Thread Auto Naming");
  });
  it("is cut where it runs long, and nothing where there are no words", () => {
    expect(cleanTitle("word ".repeat(40))!.length).toBeLessThanOrEqual(60);
    expect(cleanTitle("  \n ")).toBeUndefined();
    expect(cleanTitle('""')).toBeUndefined();
  });
});

/** A provider with a big model and a small one, which notes which was asked and with what. */
function standIn() {
  const cost = (each: number) => ({
    input: each,
    output: each,
    cacheRead: 0,
    cacheWrite: 0,
  });
  const faux = fauxProvider({
    provider: "standin",
    models: [
      { id: "kind-big-2", cost: cost(10) },
      { id: "kind-small-2", cost: cost(1) },
      { id: "other-tiny-1", cost: cost(0.1) },
    ],
    tokensPerSecond: 100_000,
  });
  const asked: { model: string; prompt: string }[] = [];
  const models = createModels();
  models.setProvider({
    ...faux.provider,
    streamSimple: (model: never, context: never, options?: never) => {
      const { id } = model as { id: string };
      asked.push({ model: id, prompt: JSON.stringify(context) });
      return faux.provider.streamSimple(model, context, options);
    },
  } as never);
  return { faux, models, asked };
}
const BIG = { provider: "standin", modelId: "kind-big-2" };
const never = () => new AbortController().signal;

describe("writing a title", () => {
  it("asks the small sibling, with the first message", async () => {
    const { faux, models, asked } = standIn();
    faux.appendResponses([fauxAssistantMessage("Fix Thread Auto Naming")]);
    const title = await generateTitle({
      models,
      model: BIG,
      source: { message: "auto naming the thread titles doesn't work" },
      signal: never(),
    });
    expect(title).toBe("Fix Thread Auto Naming");
    expect(asked.map((one) => one.model)).toEqual(["kind-small-2"]);
    expect(asked[0]!.prompt).toContain(
      "auto naming the thread titles doesn't work",
    );
  });

  it("asks the thread's own model when the small one fails", async () => {
    const { faux, models, asked } = standIn();
    faux.appendResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "not on this plan",
      }),
      fauxAssistantMessage("Fix Thread Auto Naming"),
    ]);
    const title = await generateTitle({
      models,
      model: BIG,
      source: { message: "hello" },
      signal: never(),
    });
    expect(title).toBe("Fix Thread Auto Naming");
    expect(asked.map((one) => one.model)).toEqual([
      "kind-small-2",
      "kind-big-2",
    ]);
  });

  it("asks the model the deployment names instead, where it names one", async () => {
    const { faux, models, asked } = standIn();
    faux.appendResponses([fauxAssistantMessage("Named")]);
    await generateTitle({
      models,
      model: BIG,
      override: { provider: "standin", modelId: "other-tiny-1" },
      source: { message: "hello" },
      signal: never(),
    });
    expect(asked.map((one) => one.model)).toEqual(["other-tiny-1"]);
  });

  it("gives nothing when nobody answers, and does not throw", async () => {
    const { faux, models, asked } = standIn();
    const failed = () =>
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "down" });
    faux.appendResponses([failed(), failed()]);
    expect(
      await generateTitle({
        models,
        model: BIG,
        source: { message: "hello" },
        signal: never(),
      }),
    ).toBeUndefined();
    expect(asked).toHaveLength(2);
    const stopped = new AbortController();
    stopped.abort();
    expect(
      await generateTitle({
        models,
        model: BIG,
        source: { message: "hello" },
        signal: stopped.signal,
      }),
    ).toBeUndefined();
    expect(asked).toHaveLength(2);
  });

  it("shows the conversation and the title it has when asked again", async () => {
    const { faux, models, asked } = standIn();
    faux.appendResponses([fauxAssistantMessage("Thread Title Generation")]);
    const title = await generateTitle({
      models,
      model: BIG,
      source: {
        previous: "I noticed that auto naming",
        conversation: [
          { role: "user", text: "I noticed that auto naming doesn't work" },
          {
            role: "assistant",
            text: "There is no title generation in the backend.",
          },
        ],
      },
      signal: never(),
    });
    expect(title).toBe("Thread Title Generation");
    expect(asked[0]!.prompt).toContain("I noticed that auto naming");
    expect(asked[0]!.prompt).toContain(
      "There is no title generation in the backend.",
    );
  });
});
