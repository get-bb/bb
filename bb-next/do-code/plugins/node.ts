import type { PluginDefinition } from "@do-code/plugin"
import { builtinPlugins } from "./index.ts"
import { nodeExtensionsPlugin } from "./extensions/node.ts"
import { nodeInstalledPlugin } from "./installed/node.ts"
import { nodeMachinesPlugin } from "./machines/node.ts"
import { modalMachinesPlugin } from "./machines-modal/node.ts"
import { repoPluginsPlugin } from "./repo-plugins/node.ts"

/** The built-in plugins of a Node deployment: the portable ones, and what only Node can do. */
export const nodeBuiltinPlugins: readonly PluginDefinition[] = [
  ...builtinPlugins,
  nodeMachinesPlugin,
  modalMachinesPlugin,
  repoPluginsPlugin,
  nodeInstalledPlugin,
  nodeExtensionsPlugin,
]
