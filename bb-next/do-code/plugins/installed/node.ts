import { inProcessIsolate } from "@do-code/isolate/node"
import type { WorkerdIsolates } from "@do-code/isolate/workerd"
import { definePlugin } from "@do-code/plugin"
import type { TrustedServerApi } from "@do-code/plugin/trusted"
import { installed, isolatedProvider } from "./contract.ts"

/**
 * The one `workerd` runtime of this process, and how many realms hold it. A plugin's server
 * part is loaded once for the gateway and once for every workspace and thread that is awake,
 * and starting `workerd` costs far too much to do for each: they share one, which is stopped
 * when the last of them is gone. It is not started until an installed plugin is first run, and
 * the module that starts it is not even loaded before then.
 */
let runtime: Promise<WorkerdIsolates> | undefined
let holders = 0

function workerd(): Promise<WorkerdIsolates> {
  if (runtime !== undefined) return runtime
  const loading = import("@do-code/isolate/workerd").then((module) =>
    module.workerdIsolates({
      onRestart: (reason) => console.warn(`[installed] ${reason}`),
    }),
  )
  // A load that failed is not kept: the next plugin to run tries again and says why.
  loading.catch(() => {
    if (runtime === loading) runtime = undefined
  })
  return (runtime = loading)
}

async function release() {
  if (--holders === 0) await stopInstalledIsolates()
}

/** Whether the runtime is up, or coming up. */
export const installedIsolatesRunning = (): boolean => runtime !== undefined

/**
 * Stop the runtime, if one is running. Every realm that goes releases its hold, the gateway's
 * with the deployment, so closing a deployment stops it; this is for anything else that needs
 * it gone.
 */
export async function stopInstalledIsolates(): Promise<void> {
  const stopping = runtime
  runtime = undefined
  if (stopping !== undefined) await (await stopping).dispose()
}

/**
 * Where installed plugins run on a Node deployment. `DOCODE_PLUGIN_ISOLATE` chooses:
 *
 * - `process` (the default): in the server's own process, through the same guest and the same
 *   capability handle as in an isolate. The handle still refuses what a manifest does not
 *   state, but the process is shared, so this is for a deployment whose operator trusts what
 *   its admins install. That is what a deployment you run yourself is.
 * - `workerd`: each in an isolate of its own in one `workerd` process beside the server, with
 *   no network, no file system and nothing of Node. This is what our cloud holds a plugin to.
 *
 * Only `workerd` states that it isolates (`isolatedProvider`). This is the one place the
 * variable is read: whoever needs to know whether a plugin's code is really held apart asks
 * the provider (`runsIsolated`), and with `process` the answer is no, so an agent's own plugin
 * that has code waits for its thread's owner to press Install.
 */
export const nodeInstalledPlugin = definePlugin({
  manifest: {
    id: "installed-node",
    name: "Installed plugins on this server",
    description: "Runs installed plugins in the server's process, or in workerd beside it.",
    runtime: "node",
    requires: ["installed"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const kind = bb.env.DOCODE_PLUGIN_ISOLATE ?? "process"
    if (kind === "process") {
      bb.add(installed.isolate, ({ code }) => inProcessIsolate(code))
      return
    }
    // A name that is not known must not quietly mean no sandbox.
    if (kind !== "workerd") {
      throw new Error(`DOCODE_PLUGIN_ISOLATE is "${kind}": it is "process" or "workerd"`)
    }
    holders++
    bb.onDispose(release)
    bb.add(
      installed.isolate,
      isolatedProvider((options) => ({
        invoke: async (invocation, capabilities) =>
          (await workerd()).isolate(options).invoke(invocation, capabilities),
      })),
    )
  },
})
