import { DurableObject } from "cloudflare:workers"
import { CONTAINER_LINK_DEFAULTS, type ContainerLinkConfig, LinkedContainer } from "./link.ts"
import {
  type ContainerLike,
  ContainerMachine,
  DEFAULT_HOME,
  DEFAULT_IMAGE,
  DEFAULT_INSTANCE,
  type MachineConfig,
  type MachineStore,
} from "./machine.ts"

/** Durable Object storage, as much of it as a machine keeps its own notes in. */
const storeOf = (storage: DurableObjectStorage): MachineStore => ({
  get: (key) => storage.get(key),
  put: (entries) => storage.put(entries),
  delete: async (keys) => void (await storage.delete(keys)),
  getAlarm: () => storage.getAlarm(),
  setAlarm: (at) => storage.setAlarm(at),
})

export type ContainerSandboxOptions<Env> = {
  /** Read the machine's settings from the Worker's environment. */
  readonly config?: (env: Env) => Partial<MachineConfig>
}

/**
 * Durable Object class for one agent's computer on Cloudflare Containers. Address it by the
 * agent's id and talk to it with `containerSandbox()`.
 *
 * The class needs a `containers` entry with `"scheduling_policy": "durable_object"` in the Wrangler
 * configuration. Without one the object still exists, and says so when it is used.
 */
export function createContainerSandboxClass<Env>(options: ContainerSandboxOptions<Env> = {}) {
  return class ContainerSandbox extends DurableObject<Env> {
    readonly #machine: ContainerMachine

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env)
      const config: MachineConfig = {
        image: DEFAULT_IMAGE,
        instance: DEFAULT_INSTANCE,
        internet: true,
        home: DEFAULT_HOME,
        ...options.config?.(env),
      }
      this.#machine = new ContainerMachine(
        () => ctx.container as ContainerLike | undefined,
        storeOf(ctx.storage),
        config,
      )
      if (ctx.container?.running) void ctx.blockConcurrencyWhile(() => this.#machine.resumed())
    }

    override fetch(request: Request): Promise<Response> {
      return this.#machine.fetch(request)
    }

    override alarm(): Promise<void> {
      return this.#machine.alarm()
    }
  }
}

export type ContainerLinkClassOptions<Env> = {
  /** Read the machine's settings from the Worker's environment. */
  readonly config?: (env: Env) => Partial<ContainerLinkConfig>
}

/**
 * Durable Object class for one sandbox on Cloudflare Containers with the daemon in it. Address
 * it by the sandbox's id and talk to it with `containerLink()`.
 *
 * The class needs a `containers` entry with `"scheduling_policy": "durable_object"` in the Wrangler
 * configuration. Without one the object still exists, and says so when it is used.
 */
export function createContainerLinkClass<Env>(options: ContainerLinkClassOptions<Env> = {}) {
  return class ContainerLink extends DurableObject<Env> {
    readonly #machine: LinkedContainer

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env)
      this.#machine = new LinkedContainer(
        () => ctx.container as ContainerLike | undefined,
        storeOf(ctx.storage),
        { ...CONTAINER_LINK_DEFAULTS, ...options.config?.(env) },
      )
      if (ctx.container?.running) void ctx.blockConcurrencyWhile(() => this.#machine.resumed())
    }

    override fetch(request: Request): Promise<Response> {
      return this.#machine.fetch(request)
    }

    override alarm(): Promise<void> {
      return this.#machine.alarm()
    }
  }
}
