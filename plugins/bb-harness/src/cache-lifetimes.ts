import type { Api, CacheRetention, Model } from "@earendil-works/pi-ai";
import { z } from "zod";

export const CACHE_RETENTION: CacheRetention = "long";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const CACHE_SOURCES = {
  anthropic:
    "https://platform.claude.com/docs/en/build-with-claude/prompt-caching",
  claudeCode: "https://code.claude.com/docs/en/prompt-caching",
  openai: "https://developers.openai.com/api/docs/guides/prompt-caching",
  openRouter: "https://openrouter.ai/docs/guides/best-practices/prompt-caching",
  piAi: "promptCache.long of the model in pi-ai's catalog",
} as const;

export type CacheRoute =
  | "anthropic"
  | "openrouter-claude"
  | "openai-explicit"
  | "openai-extended"
  | "openai-in-memory"
  | "chatgpt-subscription"
  | "openrouter-openai"
  | "stated";

export type CacheBasis = "documented" | "assumed" | "stated";

export interface CacheLifetime {
  route: CacheRoute;
  ttlMs: number;
  asks: string;
  basis: CacheBasis;
  source: string;
}

const ONE_HOUR_BREAKPOINTS =
  'cache_control { type: "ephemeral", ttl: "1h" } on every breakpoint';

export const CACHE_LIFETIMES: Record<
  Exclude<CacheRoute, "stated">,
  Omit<CacheLifetime, "route">
> = {
  anthropic: {
    ttlMs: HOUR_MS,
    asks: ONE_HOUR_BREAKPOINTS,
    basis: "documented",
    source: CACHE_SOURCES.anthropic,
  },
  "openrouter-claude": {
    ttlMs: HOUR_MS,
    asks: ONE_HOUR_BREAKPOINTS,
    basis: "documented",
    source: CACHE_SOURCES.openRouter,
  },
  "openai-explicit": {
    ttlMs: 12 * HOUR_MS,
    asks: 'prompt_cache_options { ttl: "12h" }',
    basis: "documented",
    source: CACHE_SOURCES.openai,
  },
  "openai-extended": {
    ttlMs: 24 * HOUR_MS,
    asks: 'prompt_cache_retention "24h"',
    basis: "documented",
    source: CACHE_SOURCES.openai,
  },
  "openai-in-memory": {
    ttlMs: 5 * MINUTE_MS,
    asks: 'prompt_cache_retention "24h", which OpenAI lists no longer cache for on this model',
    basis: "documented",
    source: CACHE_SOURCES.openai,
  },
  "chatgpt-subscription": {
    ttlMs: 30 * MINUTE_MS,
    asks: "nothing: the endpoint takes a prompt_cache_key and no lifetime",
    basis: "assumed",
    source: CACHE_SOURCES.openai,
  },
  "openrouter-openai": {
    ttlMs: 30 * MINUTE_MS,
    asks: 'prompt_cache_retention "24h", which OpenRouter does not document passing on',
    basis: "assumed",
    source: CACHE_SOURCES.openRouter,
  },
};

const OPENAI_EXTENDED = new Set([
  "gpt-5.5",
  "gpt-5.5-pro",
  "gpt-5.4",
  "gpt-5.2",
  "gpt-5.1-codex-max",
  "gpt-5.1",
  "gpt-5.1-codex",
  "gpt-5.1-codex-mini",
  "gpt-5.1-chat-latest",
  "gpt-5",
  "gpt-5-codex",
  "gpt-4.1",
]);

const cacheCompatSchema = z
  .object({
    supportsLongCacheRetention: z.boolean().optional(),
    supportsExplicitPromptCacheMode: z.boolean().optional(),
    cacheControlFormat: z.string().optional(),
  })
  .optional()
  .catch(undefined);

export function hasTimedCache(id: string): boolean {
  const version = /^gpt-(\d+)(?:\.(\d+))?/u.exec(id);
  if (version === null) {
    return false;
  }
  const major = Number(version[1]);
  const minor = Number(version[2] ?? 0);
  return major > 5 || (major === 5 && minor >= 6);
}

function row(route: Exclude<CacheRoute, "stated">): CacheLifetime {
  return { route, ...CACHE_LIFETIMES[route] };
}

export function cacheLifetimeOf(model: Model<Api>): CacheLifetime | undefined {
  const compat = cacheCompatSchema.parse(model.compat);
  if (compat?.supportsLongCacheRetention === false) {
    return undefined;
  }
  const openRouter =
    model.provider === "openrouter" || model.baseUrl.includes("openrouter.ai");
  if (
    model.provider === "anthropic" ||
    model.baseUrl.includes("api.anthropic.com")
  ) {
    return row("anthropic");
  }
  if (openRouter && /^~?anthropic\//u.test(model.id)) {
    return model.api === "anthropic-messages" ||
      compat?.cacheControlFormat === "anthropic"
      ? row("openrouter-claude")
      : undefined;
  }
  if (
    model.provider === "openai-codex" ||
    model.api === "openai-codex-responses"
  ) {
    return row(
      hasTimedCache(model.id) ? "chatgpt-subscription" : "openai-in-memory",
    );
  }
  if (model.provider === "openai" || model.baseUrl.includes("api.openai.com")) {
    if (compat?.supportsExplicitPromptCacheMode === true) {
      return row("openai-explicit");
    }
    return row(
      OPENAI_EXTENDED.has(model.id) ? "openai-extended" : "openai-in-memory",
    );
  }
  if (openRouter && model.id.startsWith("openai/")) {
    return row(
      hasTimedCache(model.id.slice("openai/".length))
        ? "openrouter-openai"
        : "openai-in-memory",
    );
  }
  const stated = model.promptCache?.long;
  return stated === undefined
    ? undefined
    : {
        route: "stated",
        ttlMs: stated * 1000,
        asks: 'what pi-ai sends for cacheRetention "long"',
        basis: "stated",
        source: CACHE_SOURCES.piAi,
      };
}

const defaultLifetimeSchema = z.looseObject({
  prompt_cache_options: z.looseObject({ ttl: z.literal("30m") }),
});

export function longestCachePayload(
  payload: unknown,
  model: Model<Api>,
): unknown {
  if (cacheLifetimeOf(model)?.route !== "openai-explicit") {
    return undefined;
  }
  const asked = defaultLifetimeSchema.safeParse(payload);
  if (!asked.success) {
    return undefined;
  }
  return {
    ...asked.data,
    prompt_cache_options: { ...asked.data.prompt_cache_options, ttl: "12h" },
  };
}

export type PayloadHook = (
  payload: unknown,
  model: Model<Api>,
) => unknown | Promise<unknown>;

export function askingLongestCache(theirs: PayloadHook | undefined) {
  return async (payload: unknown, model: Model<Api>): Promise<unknown> => {
    const raised = longestCachePayload(payload, model);
    const next = await theirs?.(raised ?? payload, model);
    return next ?? raised;
  };
}
