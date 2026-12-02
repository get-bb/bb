import { createGuest } from "./guest.ts"
import type { Isolate } from "./protocol.ts"

/**
 * A stand-in for an isolate on Node: the plugin's code is imported into this process and run
 * through the same guest and the same capability handle as in a real one. It isolates nothing.
 * It is for a deployment whose operator trusts its plugins anyway, and for testing a portable
 * plugin against the protocol our cloud will hold it to.
 */
export function inProcessIsolate(code: string): Isolate {
  let guest: Promise<ReturnType<typeof createGuest>> | undefined
  return {
    invoke(invocation, capabilities) {
      guest ??= (async () => {
        const address = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
        const module = (await import(address)) as { default?: unknown }
        return createGuest(module.default)
      })()
      return guest.then((loaded) => loaded.invoke(invocation, capabilities))
    },
  }
}
