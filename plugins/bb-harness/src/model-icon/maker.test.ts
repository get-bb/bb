import { describe, expect, it } from "vitest";
import { resolveModelMaker } from "./maker.js";

describe("resolveModelMaker", () => {
  it.each([
    ["anthropic/claude-sonnet-4-5", "claude"],
    ["openrouter/anthropic/claude-sonnet-4.5", "claude"],
    ["amazon-bedrock/us.anthropic.claude-sonnet-4-5", "claude"],
    ["openai/gpt-5.4", "openai"],
    ["openai/o3-mini", "openai"],
    ["groq/openai/gpt-oss-120b", "openai"],
    ["google/gemini-2.5-pro", "gemini"],
    ["xai/grok-4", "grok"],
    ["fireworks/accounts/fireworks/models/deepseek-v3p1", "deepseek"],
    ["amazon-bedrock/deepseek.v3-v1:0", "deepseek"],
    ["amazon-bedrock/us-gov.openai.gpt-oss-120b-1:0", "openai"],
    ["groq/deepseek-r1-distill-llama-70b", "deepseek"],
    ["openrouter/qwen/qwen3-coder", "qwen"],
    ["moonshotai/kimi-k2", "kimi"],
    ["zai/glm-4.6", "glm"],
    ["minimax/MiniMax-M2", "minimax"],
    ["mistral/devstral-medium", "mistral"],
    ["openrouter/meta-llama/llama-4-maverick", "meta"],
    ["openrouter/nvidia/llama-3.1-nemotron-70b-instruct", "nvidia"],
    ["amazon-bedrock/amazon.nova-pro-v1:0", "nova"],
    ["openrouter/cohere/command-a", "cohere"],
  ])("names the maker of %s", (model, maker) => {
    expect(resolveModelMaker(model)).toBe(maker);
  });

  it.each([
    "openrouter/nousresearch/hermes-4-llama-3.1-70b",
    "openrouter/xiaomi/mimo-v2",
    "openai/some-new-model",
  ])("does not guess the maker of %s", (model) => {
    expect(resolveModelMaker(model)).toBeNull();
  });
});
