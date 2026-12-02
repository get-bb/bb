import { definePlugin, type ServerApi } from "@do-code/plugin"
import { CodingTools } from "@earendil-works/pi-durable/tools"

/**
 * The tools that do the same thing when run again: a call cut by a restart of the server is run
 * again rather than answered "interrupted, may have partially run". `read` changes nothing, and
 * `write` writes the same content to the same file. `edit` is not among them: run again after it
 * was applied, it would apply to its own result. `bash` is the commands plugin's.
 */
const REPLAY_SAFE = new Set(["read", "write"])

/**
 * The tools a coding agent starts with: read, write, edit and bash, as pi-durable ships them.
 * They touch files and processes only through the environment a call is given, which is the
 * machines plugin's to build.
 */
export const codingToolsPlugin = definePlugin({
  manifest: {
    id: "coding-tools",
    name: "Coding tools",
    description: "Read, write and edit files, and run shell commands, on a machine.",
    core: true,
    requires: ["machines"],
    permissions: { agent: ["tools"], computer: "exec" },
  },
  server(bb: ServerApi) {
    bb.agent.extend({
      tools: (CodingTools.tools ?? []).map((tool) =>
        REPLAY_SAFE.has(tool.name) ? { ...tool, replay: "safe" as const } : tool,
      ),
    })
  },
})
