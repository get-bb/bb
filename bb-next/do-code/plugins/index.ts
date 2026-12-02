import type { PluginDefinition } from "@do-code/plugin"
import { approvalsPlugin } from "./approvals/server.ts"
import { askPlugin } from "./ask/server.ts"
import { codingToolsPlugin } from "./coding-tools/server.ts"
import { commandsPlugin } from "./commands/server.ts"
import { connectorsPlugin } from "./connectors/server.ts"
import { credentialsPlugin } from "./credentials/server.ts"
import { extensionsPlugin } from "./extensions/server.ts"
import { gitPlugin } from "./git/server.ts"
import { githubPlugin } from "./github/server.ts"
import { historyPlugin } from "./history/server.ts"
import { installedPlugin } from "./installed/server.ts"
import { instructionsPlugin } from "./instructions/server.ts"
import { keepGoingPlugin } from "./keep-going/server.ts"
import { machinesPlugin } from "./machines/server.ts"
import { daytonaMachinesPlugin } from "./machines-daytona/server.ts"
import { mcpPlugin } from "./mcp/server.ts"
import { memoryPlugin } from "./memory/server.ts"
import { remotePlugin } from "./remote/server.ts"
import { resourcesPlugin } from "./resources/server.ts"
import { schedulesPlugin } from "./schedules/server.ts"
import { secretsPlugin } from "./secrets/server.ts"
import { skillsPlugin } from "./skills/server.ts"
import { subthreadsPlugin } from "./subthreads/server.ts"
import { modelAccessPlugin } from "./model-access/server.ts"
import { plansPlugin } from "./plans/server.ts"
import { pagesPlugin } from "./pages/server.ts"
import { usagePlugin } from "./usage/server.ts"
import { webSearchPlugin } from "./web-search/server.ts"

/**
 * The plugins compiled into a deployment, in the order they are loaded. The order matters and
 * is the host's: a guard listed first has its hooks run before anyone else's, and a plugin
 * that wraps or replaces a tool comes after the one that brings it.
 */
export const builtinPlugins: readonly PluginDefinition[] = [
  // First, so that a call that is not allowed causes nothing at all.
  approvalsPlugin,
  // Whose sign-in a thread's model is asked with: its owner's, its workspace's, the deployment's.
  modelAccessPlugin,
  // Counts what is spent, and refuses new work once a workspace has reached its limit.
  usagePlugin,
  codingToolsPlugin,
  machinesPlugin,
  // Sandboxes from Daytona, added to the machines plugin's connectors.
  daytonaMachinesPlugin,
  resourcesPlugin,
  // Pages the agent writes with nothing installed: one in the timeline, one beside the thread.
  pagesPlugin,
  // After resources: its kind of resource, a sub-thread that can be stopped, replaces the plain one.
  subthreadsPlugin,
  // Its `bash` takes the place of the plain one, and can leave a command running.
  commandsPlugin,
  gitPlugin,
  githubPlugin,
  memoryPlugin,
  instructionsPlugin,
  skillsPlugin,
  connectorsPlugin,
  schedulesPlugin,
  // What the agent asks of a person: a question, or a secret that goes straight to a file.
  askPlugin,
  // What the agent plans: a proposed plan to end plan mode with, and a to-do list as it works.
  plansPlugin,
  secretsPlugin,
  // What a person or a workspace stored once, put onto each sandbox and masked in what is read.
  credentialsPlugin,
  webSearchPlugin,
  historyPlugin,
  // Asks a small model whether a run that stopped meant to, and sets it going again if not.
  keepGoingPlugin,
  // API tokens for programs that call in, and signed webhooks that tell them what happened.
  remotePlugin,
  // Agents outside Do Code, signed in with OAuth to the MCP server the gateway serves at /mcp.
  mcpPlugin,
  extensionsPlugin, // A plugin the agent writes, tries in its thread and proposes; before what it installs into.
  // Last: what a workspace installed stands after everything the deployment ships.
  installedPlugin,
]
