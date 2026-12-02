import type { PluginDefinition } from "@do-code/plugin"
import { builtinPlugins } from "./index.ts"
import { cloudflareInstalledPlugin } from "./installed/cloudflare.ts"
import { cloudflareMachinesPlugin } from "./machines-cloudflare/cloudflare.ts"
import { modelProviders } from "./model-access/providers.ts"

/** The Durable Object class of a sandbox on Cloudflare Containers, for the Worker to export. */
export { SandboxObject } from "./machines-cloudflare/cloudflare.ts"

/** The built-in plugins of a Cloudflare deployment: the portable ones, and what only Workers can do. */
export const cloudflareBuiltinPlugins: readonly PluginDefinition[] = [
  ...builtinPlugins,
  cloudflareInstalledPlugin,
  cloudflareMachinesPlugin,
]

/**
 * The model providers people can sign in to, as the model-access plugin gives them to a thread
 * with the deployment's settings: what a request to a model made outside its thread is made with.
 */
export const cloudflareModelProviders = (settings: Readonly<Record<string, string | undefined>>) =>
  modelProviders(
    (settings.DOCODE_EXTRA_MODELS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
  )
