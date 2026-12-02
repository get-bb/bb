/**
 * The entry module of a plugin's isolate, on Cloudflare and in `workerd` on Node alike. The
 * plugin's own code is the module beside it; this wraps it in the guest and offers one method
 * to the host.
 */
export const GUEST_ENTRY = `import { WorkerEntrypoint } from "cloudflare:workers"
import plugin from "./plugin.js"
import { createGuest } from "./guest.js"

const guest = createGuest(plugin)
const METHODS = ["call", "docGet", "docSet", "commit", "report", "fetch", "next", "complete", "decide", "listModels", "publish", "log"]

export default class extends WorkerEntrypoint {
  async invoke(invocation, api) {
    // A failure crosses the boundary as data, both ways: what the host refuses is thrown here,
    // inside the plugin's own code, and what the plugin throws is handed back as an answer.
    const handle = {}
    for (const method of METHODS) {
      handle[method] = async (...args) => {
        const answer = await api[method](...args)
        if (answer.ok) return answer.value
        throw new Error(answer.error)
      }
    }
    try {
      return { ok: true, value: await guest.invoke(invocation, handle) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
}
`
