import type { ModelCatalog } from "@bb-box/agents-client/appSettings";
import type { ModelChoice } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vite-plus/test";

import {
  choiceOf,
  promptLinkModelOf,
  composerModelOf,
  defaultThinkingOf,
  resolveModel,
  thinkingLabel,
  thinkingOf,
} from "./models";
const thinker = {
  id: "acme/thinker",
  name: "Thinker",
  reasoning: true,
  thinking: ["low", "medium", "high"],
  inputCost: 1,
  outputCost: 2,
} as const;
const echo = {
  id: "echo/echo-1",
  name: "Echo",
  reasoning: false,
  inputCost: 0,
  outputCost: 0,
};
const deep = {
  id: "deep/x",
  name: "Deep X",
  reasoning: true,
  thinking: ["high", "xhigh", "max"],
  inputCost: 1,
  outputCost: 2,
} as const;
const offable = {
  id: "off/able",
  name: "Offable",
  reasoning: true,
  thinking: ["off", "minimal", "low"],
  inputCost: 1,
  outputCost: 2,
} as const;

const catalogs: Record<string, ModelCatalog | null> = {
  none: null,
  thinkerDefault: {
    models: [
      echo,
      { ...thinker, thinking: [...thinker.thinking] },
      { ...deep, thinking: [...deep.thinking] },
    ],
    defaultModel: "acme/thinker",
  },
  echoDefaultHigh: {
    models: [
      echo,
      { ...thinker, thinking: [...thinker.thinking] },
      { ...deep, thinking: [...deep.thinking] },
      { ...offable, thinking: [...offable.thinking] },
    ],
    defaultModel: "echo/echo-1",
    defaultThinking: "high",
  },
  goneDefault: {
    models: [{ ...offable, thinking: [...offable.thinking] }, echo],
    defaultModel: "nobody/here",
    defaultThinking: "xhigh",
  },
};

const choices: Record<string, ModelChoice | null> = {
  null: null,
  echo: { model: "echo/echo-1" },
  thinkerHigh: { model: "acme/thinker", thinking: "high" },
  thinkerNone: { model: "acme/thinker" },
  thinkerMax: { model: "acme/thinker", thinking: "max" },
  deepLow: { model: "deep/x", thinking: "low" },
  deepMax: { model: "deep/x", thinking: "max" },
  byName: { model: "deep x" },
  gone: { model: "gone/model", thinking: "medium" },
  offOff: { model: "off/able", thinking: "off" },
};

describe("models", () => {
  it("names thinking levels as the picker did", () => {
    expect(
      ["off", "minimal", "low", "medium", "high", "xhigh", "max"].map(
        thinkingLabel,
      ),
    ).toEqual(["Off", "Minimal", "Low", "Medium", "High", "Extra high", "max"]);
  });

  it("resolves models and thinking", () => {
    const catalog = catalogs.echoDefaultHigh!;
    expect(resolveModel(catalog, " acme/thinker ")).toBe("acme/thinker");
    expect(resolveModel(catalog, "THINKER")).toBe("acme/thinker");
    expect(resolveModel(catalog, "gone")).toBe("echo/echo-1");
    expect(resolveModel(catalogs.goneDefault, "gone")).toBe("off/able");
    expect(resolveModel({ models: [], defaultModel: "" }, "x")).toBeNull();
    expect(defaultThinkingOf(catalog, "acme/thinker")).toBe("high");
    expect(defaultThinkingOf(catalog, "off/able")).toBe("off");
    expect(defaultThinkingOf(catalogs.thinkerDefault, "deep/x")).toBe("high");
    expect(defaultThinkingOf(catalog, "echo/echo-1")).toBeUndefined();
    expect(thinkingOf(catalog, "acme/thinker", "low")).toBe("low");
    expect(thinkingOf(catalog, "acme/thinker", "max")).toBe("high");
    expect(choiceOf(catalog, "acme/thinker", undefined)).toEqual({
      model: "acme/thinker",
    });
    expect(choiceOf(catalog, "acme/thinker", "max")).toEqual({
      model: "acme/thinker",
      thinking: "high",
    });
    expect(choiceOf(catalog, "echo/echo-1", "high")).toEqual({
      model: "echo/echo-1",
    });
  });

  it("keeps a thread's model this person is not offered, rather than moving the thread", () => {
    const catalog = catalogs.echoDefaultHigh!;
    // Another member's own sign-in: what this person sends goes to it, and the backend says why
    // it cannot run.
    const theirs = composerModelOf({
      catalog,
      draft: null,
      thread: { model: "standin/big-1", thinking: "medium" },
      project: null,
    });
    expect([theirs.model, theirs.choice]).toEqual([
      "standin/big-1",
      { model: "standin/big-1" },
    ]);
    // A model they pick is theirs to send with; a new thread starts on one they are offered.
    expect(
      composerModelOf({
        catalog,
        draft: { model: "acme/thinker" },
        thread: { model: "standin/big-1" },
        project: null,
      }).model,
    ).toBe("acme/thinker");
    expect(
      composerModelOf({
        catalog,
        draft: null,
        thread: null,
        project: { model: "gone/model" },
      }).model,
    ).toBe("echo/echo-1");
  });

  // Every case equalled Agents' pipeline over the old adapter (deriveEffectiveComposerModelState,
  // getComposerProviderState, providerOfCatalog) when the snapshot was taken (step 2.4, part two).
  it("makes the composer's model as Agents' pipeline did", () => {
    const rows: string[] = [];
    for (const catalog of Object.keys(catalogs))
      for (const draft of Object.keys(choices))
        for (const thread of [
          "null",
          "echo",
          "thinkerHigh",
          "deepMax",
          "gone",
          "offOff",
        ])
          for (const project of ["null", "thinkerNone", "deepLow", "gone"]) {
            const own = composerModelOf({
              catalog: catalogs[catalog]!,
              draft: choices[draft],
              thread: choices[thread],
              project: choices[project],
            });
            rows.push(
              `${catalog} ${draft} ${thread} ${project} -> ${own.model} ${own.thinking ?? "-"} [${own.levels.join(",")}] ${JSON.stringify(own.choice)}`,
            );
          }
    expect(rows).toMatchSnapshot();
  });
});

describe("promptLinkModelOf", () => {
  const catalog = catalogs.echoDefaultHigh!;

  it("takes the model a link to a new thread names, by id or name", () => {
    expect(
      promptLinkModelOf(catalog, {
        provider: "agents",
        model: "acme/thinker",
      }),
    ).toEqual({
      model: { model: "acme/thinker" },
      exact: true,
    });
    expect(
      promptLinkModelOf(catalog, { provider: "agents", model: "thinker" }),
    ).toEqual({
      model: { model: "acme/thinker" },
      exact: true,
    });
  });

  it("gives way to the default model for a model the deployment does not offer", () => {
    expect(
      promptLinkModelOf(catalog, { provider: "agents", model: "gone/x" }),
    ).toEqual({
      model: { model: "echo/echo-1" },
      exact: false,
    });
    expect(
      promptLinkModelOf(catalog, { provider: "agents", model: null }),
    ).toEqual({
      model: { model: "echo/echo-1" },
      exact: true,
    });
  });

  it("says nothing for another provider, unknown models or none offered", () => {
    expect(
      promptLinkModelOf(catalog, { provider: "codex", model: "acme/thinker" }),
    ).toBeNull();
    expect(
      promptLinkModelOf(null, { provider: "agents", model: "acme/thinker" }),
    ).toBeNull();
    expect(
      promptLinkModelOf(
        { models: [], defaultModel: "" },
        { provider: "agents", model: null },
      ),
    ).toBeNull();
  });
});
