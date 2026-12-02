import { RpcTarget } from "cloudflare:workers"
import { GUEST_ENTRY } from "./entry.ts"
import { guestModuleSource } from "./guest.ts"
import type { HostCapabilities, Invocation, Isolate, Wire } from "./protocol.ts"

/** The Worker Loader binding, as far as this uses it. */
export type WorkerLoader = {
  get(
    id: string,
    load: () => Promise<{
      compatibilityDate: string
      mainModule: string
      modules: Record<string, string>
      env?: Record<string, unknown>
      globalOutbound?: unknown
    }>,
  ): { getEntrypoint(): { invoke(invocation: Invocation, api: unknown): Promise<Answer> } }
}

type Answer = { ok: true; value: Wire } | { ok: false; error: string }

const answered = async (work: () => Promise<unknown>): Promise<Answer> => {
  try {
    return { ok: true, value: ((await work()) ?? null) as Wire }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * The capability handle as an RPC target. Only methods declared on a class are callable across
 * the boundary, and the stub the plugin holds dies when the invocation ends, so it cannot keep
 * one for later.
 */
class Capabilities extends RpcTarget {
  readonly #host: HostCapabilities

  constructor(host: HostCapabilities) {
    super()
    this.#host = host
  }

  call(op: string, input: Wire) {
    return answered(() => this.#host.call(op, input))
  }
  docGet(kind: string) {
    return answered(() => this.#host.docGet(kind))
  }
  docSet(kind: string, value: Wire, rev: number) {
    return answered(() => this.#host.docSet(kind, value, rev))
  }
  commit(plan: Parameters<HostCapabilities["commit"]>[0]) {
    return answered(() => this.#host.commit(plan))
  }
  report(input: Parameters<HostCapabilities["report"]>[0]) {
    return answered(() => this.#host.report(input))
  }
  fetch(request: Parameters<HostCapabilities["fetch"]>[0]) {
    return answered(() => this.#host.fetch(request))
  }
  next(...args: Parameters<HostCapabilities["next"]>) {
    return answered(() => this.#host.next(...args))
  }
  complete(request: Parameters<HostCapabilities["complete"]>[0]) {
    return answered(() => this.#host.complete(request))
  }
  publish(...args: Parameters<HostCapabilities["publish"]>) {
    return answered(() => this.#host.publish(...args))
  }
  listModels() {
    return answered(() => this.#host.listModels())
  }
  decide(request: Parameters<HostCapabilities["decide"]>[0]) {
    return answered(() => this.#host.decide(request))
  }
  log(...args: Parameters<HostCapabilities["log"]>) {
    return answered(() => this.#host.log(...args))
  }
}

export type DynamicWorkerOptions = {
  /**
   * Names the isolate. It must include the workspace: two workspaces that install the same
   * plugin must not share one, or a hostile author could keep one tenant's data in a global
   * and read it from their own workspace.
   */
  readonly id: string
  /** The plugin's code, as one JavaScript module whose default export is its server part. */
  readonly code: string
}

/**
 * What the guest's own code is, as a short hash. The Worker Loader keeps a Worker by its id and
 * may hand one back that was loaded before this server was deployed, guest and all: so the id
 * names the guest too, and a deploy that changes the guest loads every plugin afresh.
 */
const GUEST_VERSION = (() => {
  const text = `${GUEST_ENTRY}\n${guestModuleSource()}`
  // FNV-1a, 32 bits: this tells versions apart, it does not need to resist anyone.
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
})()

/** The id a plugin's Worker is loaded under: its own, and the guest's version. */
export const loaderIdOf = (id: string): string => `${id}#guest-${GUEST_VERSION}`

/**
 * A plugin's isolate on Cloudflare: a Dynamic Worker, loaded from code at run time, with
 * exactly the environment passed here. That is none: no database, no bucket, no namespace, no
 * secret, and no network, since its outbound connection is switched off. Everything it can do
 * arrives with each invocation as the capability handle.
 */
export function dynamicWorkerIsolate(loader: WorkerLoader, options: DynamicWorkerOptions): Isolate {
  return {
    async invoke(invocation, capabilities) {
      const worker = loader.get(loaderIdOf(options.id), async () => ({
        compatibilityDate: "2026-08-01",
        mainModule: "entry.js",
        modules: {
          "entry.js": GUEST_ENTRY,
          "guest.js": guestModuleSource(),
          "plugin.js": options.code,
        },
        env: {},
        // `fetch()` throws inside the isolate. The only way out is the handle's own.
        globalOutbound: null,
      }))
      const answer = await worker.getEntrypoint().invoke(invocation, new Capabilities(capabilities))
      if (answer.ok) return answer.value
      throw new Error(answer.error)
    },
  }
}
