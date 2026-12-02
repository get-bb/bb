import { MODEL_TIERS, type ModelTier } from "@do-code/plugin"
import { DEFAULT_OPENROUTER_MODEL, readConfig } from "@do-code/server"

export { MODEL_TIERS, type ModelTier }

/** The deployment's default for each tier: `provider/model`, or null where there is none. */
export type TierModels = Record<ModelTier, string | null>

/** OpenRouter's decision model, which answers yes/no and choices with probabilities. */
export const DEFAULT_DECIDE_MODEL = "openrouter/typesafe/jev-1.14"
/** A cheap model for a plugin's short writing. */
export const DEFAULT_SMALL_MODEL = "openrouter/openai/gpt-5-nano"

/**
 * What a plugin that names no model is asked with: the deployment's own models, on its
 * OpenRouter key. `decide` is the default for decisions, `small` for writing and agents, `large`
 * for a plugin that still asks by that tier. `DOCODE_PLUGIN_MODEL` (an OpenRouter id) is the
 * small one. Without a key there is nothing to fall back on.
 */
export function tierDefaults(env: Readonly<Record<string, string | undefined>>): TierModels {
  const config = readConfig(env)
  if (config.openrouterApiKey === undefined || config.openrouterApiKey === "") {
    return { decide: null, small: null, large: null }
  }
  const named = env.DOCODE_PLUGIN_MODEL?.trim()
  return {
    decide: DEFAULT_DECIDE_MODEL,
    small: named ? `openrouter/${named}` : DEFAULT_SMALL_MODEL,
    large: `openrouter/${config.defaultModel ?? DEFAULT_OPENROUTER_MODEL}`,
  }
}
