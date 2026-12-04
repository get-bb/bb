// do-code: Do Code offers every model through one provider instance, so where a model comes
// from is read from its slug, `<provider>/<model>`: the first segment is pi's provider id
// (`anthropic`, `openai-codex`, `openrouter`, ...). A gateway's slug carries the maker in the
// next segment (`openrouter/anthropic/claude-sonnet-5.5`), and the icon is the maker's.

/** Whose glyph a model is drawn with. Makers without one get the vendor's initials. */
export type ModelMaker = "anthropic" | "openai" | "google";

export type ModelVendor = {
  /** The provider id in the slug. */
  readonly id: string;
  /** The row's second line: "Anthropic", "OpenAI Codex", "Anthropic via OpenRouter". */
  readonly label: string;
  readonly maker: ModelMaker | null;
};

const NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  "openai-codex": "OpenAI Codex",
  google: "Google",
  "google-vertex": "Google Vertex AI",
  openrouter: "OpenRouter",
  "openrouter-api": "OpenRouter",
  "github-copilot": "GitHub Copilot",
  "amazon-bedrock": "Amazon Bedrock",
  azure: "Azure",
  xai: "xAI",
  "x-ai": "xAI",
  deepseek: "DeepSeek",
  mistral: "Mistral",
  mistralai: "Mistral",
  groq: "Groq",
  cerebras: "Cerebras",
  fireworks: "Fireworks",
  together: "Together",
  huggingface: "Hugging Face",
  moonshotai: "Moonshot AI",
  "moonshotai-cn": "Moonshot AI",
  "kimi-coding": "Kimi",
  minimax: "MiniMax",
  "minimax-cn": "MiniMax",
  zai: "Z.ai",
  "zai-coding-cn": "Z.ai",
  "meta-llama": "Meta",
  meta: "Meta",
  opencode: "OpenCode",
  "opencode-go": "OpenCode",
  "vercel-ai-gateway": "Vercel AI Gateway",
  "cloudflare-workers-ai": "Cloudflare",
  "cloudflare-ai-gateway": "Cloudflare",
  nvidia: "NVIDIA",
  qwen: "Qwen",
  "qwen-token-plan": "Qwen",
  xiaomi: "Xiaomi",
  echo: "Echo",
};

const MAKERS: Readonly<Record<string, ModelMaker>> = {
  anthropic: "anthropic",
  openai: "openai",
  "openai-codex": "openai",
  "github-copilot": "openai",
  azure: "openai",
  google: "google",
  "google-vertex": "google",
};

/** Models reached through another provider: the maker is the slug's next segment. */
const GATEWAYS = new Set([
  "openrouter",
  "openrouter-api",
  "vercel-ai-gateway",
  "cloudflare-ai-gateway",
]);

/** "moonshotai" → "Moonshotai"; an id nobody listed still reads as a name. */
function titled(id: string): string {
  return id
    .split(/[-_]/u)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

const nameOf = (id: string): string => NAMES[id] ?? titled(id);

/**
 * The vendor of a model slug of Do Code's form, or null for a slug without a provider segment
 * (another driver's model, say).
 */
export function modelVendor(
  slug: string | null | undefined,
): ModelVendor | null {
  if (typeof slug !== "string") return null;
  const parts = slug.split("/").filter((part) => part.length > 0);
  if (parts.length < 2) return null;
  const id = parts[0]!.toLowerCase();
  if (GATEWAYS.has(id) && parts.length >= 3) {
    const maker = parts[1]!.toLowerCase();
    return {
      id,
      label: `${nameOf(maker)} via ${nameOf(id)}`,
      maker: MAKERS[maker] ?? null,
    };
  }
  return { id, label: nameOf(id), maker: MAKERS[id] ?? null };
}
