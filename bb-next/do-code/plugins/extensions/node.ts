import * as nodeModule from "node:module"
import { definePlugin } from "@do-code/plugin"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { extensions } from "./contract.ts"

/** Node's own remover of TypeScript's types. Present from Node 22.13; older typings lack it. */
const strip = (
  nodeModule as unknown as {
    stripTypeScriptTypes?: (code: string, options?: { mode?: "strip" }) => string
  }
).stripTypeScriptTypes

/**
 * What only a Node deployment can do for a plugin the agent wrote: take a server part written
 * in TypeScript. Its types are removed with Node's own remover and nothing of it is run. This
 * is not a bundler: the server part has to be one module that imports nothing, which
 * `extensions` checks of whatever comes back.
 */
export const nodeExtensionsPlugin = definePlugin({
  manifest: {
    id: "extensions-node",
    name: "Extensions on Node",
    description: "Takes a server part written in TypeScript for a plugin the agent wrote.",
    runtime: "node",
    requires: ["extensions"],
  },
  server(bb: TrustedServerApi) {
    if (bb.realm !== "thread") return
    bb.add(extensions.bundler, async ({ file, text }) => {
      if (!/\.(ts|mts)$/.test(file)) return text
      if (strip === undefined) {
        throw new Error(
          "This Node is too old to read TypeScript: write the server part as server.js",
        )
      }
      try {
        return strip(text, { mode: "strip" })
      } catch (error) {
        throw new Error(
          `${file} could not be read as TypeScript: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    })
  },
})
