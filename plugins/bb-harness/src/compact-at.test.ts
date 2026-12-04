import type { Model } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { describe, expect, it } from "vitest";
import {
  COMPACT_AT_TOKENS,
  largeWindowOverrides,
  reserveFor,
} from "./compact-at.js";

describe("where a thread is compacted while it works", () => {
  it("is at 400,000 tokens on a window of 1M or more, and left to pi-durable on a smaller one", () => {
    expect(COMPACT_AT_TOKENS).toBe(400_000);
    expect(reserveFor(1_000_000)).toBe(600_000);
    expect((reserveFor(1_048_576) ?? 0) + COMPACT_AT_TOKENS).toBe(1_048_576);
    expect(reserveFor(2_000_000)).toBe(1_600_000);
    expect(reserveFor(999_999)).toBeUndefined();
    expect(reserveFor(200_000)).toBeUndefined();
  });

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
