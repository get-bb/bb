import type { Model } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { describe, expect, it } from "vitest";
import { largeWindowOverrides } from "./compact-at.js";

describe("where a thread is compacted while it works", () => {
  it("is looked up by provider/model each time, where the model id may itself have a slash", () => {
    const windows: Record<string, number> = {
      "anthropic/claude-opus-5": 1_000_000,
      "openrouter/anthropic/claude-sonnet-5.5": 1_000_000,
      "openai/gpt-5.1": 400_000,
    };
    const models = {
      getModel: (provider: string, id: string) => {
        const contextWindow = windows[`${provider}/${id}`];
        return contextWindow === undefined
          ? undefined
          : ({ contextWindow } as Model<string>);
      },
    } as Models;
    const overrides = largeWindowOverrides(() => models);
    expect(overrides["anthropic/claude-opus-5"]).toEqual({
      reserveTokens: 600_000,
    });
    expect(overrides["openrouter/anthropic/claude-sonnet-5.5"]).toEqual({
      reserveTokens: 600_000,
    });
    expect(overrides["openai/gpt-5.1"]).toBeUndefined();
    expect(overrides["nobody/nothing"]).toBeUndefined();
    expect(overrides["no-slash"]).toBeUndefined();

    windows["later/signed-in"] = 1_000_000;
    expect(overrides["later/signed-in"]).toEqual({ reserveTokens: 600_000 });
  });
});
