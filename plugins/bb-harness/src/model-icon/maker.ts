import type { ModelMaker } from "./marks.js";

const MAKER_PATTERNS: readonly (readonly [ModelMaker, RegExp])[] = [
  ["nvidia", /nemotron/u],
  ["claude", /(?:^|\.)claude/u],
  ["openai", /(?:^|\.)(?:gpt|chatgpt|codex|chat-latest|o\d)/u],
  ["gemini", /(?:^|\.)(?:gemini|gemma|deep-research)/u],
  ["grok", /(?:^|\.)grok/u],
  ["deepseek", /(?:^|\.)deepseek/u],
  ["qwen", /(?:^|\.)(?:qwen|qwq|qvq)/u],
  ["kimi", /(?:^|\.)(?:kimi|k\d)/u],
  ["glm", /(?:^|\.)(?:zai-)?glm/u],
  ["minimax", /(?:^|\.)minimax/u],
  [
    "mistral",
    /(?:^|\.)(?:mistral|ministral|mixtral|codestral|devstral|magistral|pixtral|voxtral)/u,
  ],
  ["meta", /(?:^|\.)(?:(?:meta-)?llama|muse)/u],
  ["nova", /(?:^|\.)nova/u],
  ["cohere", /(?:^|\.)(?:command|cohere|c4ai)/u],
];

export function resolveModelMaker(model: string): ModelMaker | null {
  const slug = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  return MAKER_PATTERNS.find(([, pattern]) => pattern.test(slug))?.[0] ?? null;
}
