import { describe, expect, it } from "vite-plus/test";

import { modelVendor } from "./modelVendors";

describe("modelVendor", () => {
  it("reads the provider from the slug's first segment", () => {
    expect(modelVendor("anthropic/claude-opus-5.5")).toEqual({
      id: "anthropic",
      label: "Anthropic",
      maker: "anthropic",
    });
    expect(modelVendor("openai-codex/gpt-5.5-codex")).toEqual({
      id: "openai-codex",
      label: "OpenAI Codex",
      maker: "openai",
    });
    expect(modelVendor("google/gemini-3.8-flash")).toEqual({
      id: "google",
      label: "Google",
      maker: "google",
    });
    expect(modelVendor("echo/echo-1")).toEqual({
      id: "echo",
      label: "Echo",
      maker: null,
    });
  });

  it("names a gateway's model after its maker and the gateway, with the maker's glyph", () => {
    expect(modelVendor("openrouter/anthropic/claude-sonnet-5.5")).toEqual({
      id: "openrouter",
      label: "Anthropic via OpenRouter",
      maker: "anthropic",
    });
    expect(modelVendor("openrouter/moonshotai/kimi-k3")).toEqual({
      id: "openrouter",
      label: "Moonshot AI via OpenRouter",
      maker: null,
    });
  });

  it("gives an unlisted provider a readable name and no glyph", () => {
    expect(modelVendor("some-new-lab/model-1")).toEqual({
      id: "some-new-lab",
      label: "Some New Lab",
      maker: null,
    });
  });

  it("has nothing to say about a slug without a provider segment", () => {
    expect(modelVendor("gpt-5.5")).toBeNull();
    expect(modelVendor("")).toBeNull();
    expect(modelVendor(undefined)).toBeNull();
  });
});
