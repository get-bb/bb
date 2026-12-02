import {
  type ContainerLike,
  DEFAULT_IMAGE,
  DEFAULT_INSTANCE,
  type MachineStore,
} from "./machine.ts"

/** How the daemon is started: a command, and the environment it reads its server and token from. */
type Boot = { command: string; env: Record<string, string> }

export type ContainerLinkStatus = "running" | "stopped" | "missing"

/** Where the daemon's own output goes on the machine, for whoever has to find out why it did not dial in. */
export const CONTAINER_DAEMON_LOG = "/tmp/do-code-daemon.log"

/** How often the alarm looks at a running machine. */
const CHECK_INTERVAL_MS = 60_000
/**
 * How long the platform keeps the machine after its object goes quiet. Longer than the check
 * interval, so the machine outlives the gap between checks; if the checks stop, this stops it.
 */
const INACTIVITY_TIMEOUT_MS = 5 * 60_000
/** A running machine is saved this often, to bound what an unexpected stop loses. */
const CHECKPOINT_INTERVAL_MS = 15 * 60_000
/**
 * A snapshot expires 30 days after it was made or last restored. A stopped machine is restored
 * and saved again before that, so one left alone for months still has its disk.
 */
const REFRESH_AFTER_MS = 20 * 24 * 60 * 60_000

/**
 * Starts the daemon and returns, since a daemon never ends: `$1` is the boot command and `$2`
 * the file its output goes to. An exec is given only the environment it is passed, so the home
 * directory a login would have set is put back first. A daemon started before this one in the
 * same machine holds a token that no longer admits it, and is stopped.
 */
const BOOT_SCRIPT = `[ -n "$HOME" ] || HOME=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)
export HOME="\${HOME:-/root}"
cd "$HOME" 2>/dev/null
[ -f "$2.pid" ] && kill "$(cat "$2.pid")" 2>/dev/null
nohup sh -c "$1" > "$2" 2>&1 < /dev/null &
echo $! > "$2.pid"`

export type ContainerLinkConfig = {
  /**
   * The name of an image in the Wrangler configuration, or one of Cloudflare's own. It needs
   * `node` and `curl`: the daemon itself is fetched from the server when it boots.
   */
  readonly image: string
  readonly instance: string
  /** The file on the machine the daemon's output goes to. */
  readonly log: string
}

export const CONTAINER_LINK_DEFAULTS: ContainerLinkConfig = {
  image: DEFAULT_IMAGE,
  instance: DEFAULT_INSTANCE,
  log: CONTAINER_DAEMON_LOG,
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })

const decode = (buffer: ArrayBuffer) => new TextDecoder().decode(buffer)

/**
 * One sandbox on Cloudflare Containers with the daemon in it: a Linux machine that belongs to a
 * Durable Object. The object is only how the machine comes to exist and is switched on and off;
 * commands and files are the daemon's, over the link it holds, and never pass through here.
 *
 * Nothing the daemon does is seen by the object, so the object cannot tell an idle machine from
 * a busy one. It keeps the machine running until it is told to stop, and whoever started it
 * decides when that is. A stop saves a snapshot of the disk and the next start begins from it,
 * so everything on disk persists, installed packages included, and running processes do not. A
 * running machine is also saved every quarter of an hour, which bounds what is lost when the
 * platform stops one by itself.
 *
 * This class is the object's behavior without the Workers runtime, so it can be tested on Node.
 */
export class LinkedContainer {
  readonly #container: () => ContainerLike | undefined
  readonly #store: MachineStore
  readonly #config: ContainerLinkConfig
  readonly #now: () => number
  #last: Promise<unknown> = Promise.resolve()

  constructor(
    container: () => ContainerLike | undefined,
    store: MachineStore,
    config: ContainerLinkConfig,
    now: () => number = Date.now,
  ) {
    this.#container = container
    this.#store = store
    this.#config = config
    this.#now = now
  }

  /** One change at a time: a stop that arrives during a start waits for it, and so on. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#last.then(work, work)
    this.#last = next.catch(() => {})
    return next
  }

  #require(): ContainerLike {
    const container = this.#container()
    if (container === undefined) {
      throw new Error(
        "This deployment has no container configured. Add the `containers` entry for the " +
          "sandbox class to wrangler.jsonc.",
      )
    }
    return container
  }

  /**
   * Call when the object starts and finds its machine running: the inactivity timeout belongs to
   * the object instance, so a restarted object has to set it again.
   */
  async resumed(): Promise<void> {
    const container = this.#container()
    if (container?.running) await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS)
  }

  async #made(): Promise<boolean> {
    return (await this.#store.get<boolean>("made")) === true
  }

  /** The running machine, started from the last snapshot if it had stopped. */
  async #up(): Promise<ContainerLike> {
    const container = this.#require()
    if (!container.running) {
      const snapshotId = await this.#store.get<string>("snapshotId")
      // A snapshot that cannot be restored fails here, and keeps failing. That is deliberate:
      // falling back to the image would hand back an empty disk as if it were the machine's own.
      container.start({
        ...(snapshotId === undefined
          ? { image: container.images?.[this.#config.image] ?? this.#config.image }
          : { containerSnapshot: { id: snapshotId } }),
        // The daemon is started by an exec, so that a daemon that ends does not take the disk
        // with it. This only keeps the machine there.
        entrypoint: ["sleep", "infinity"],
        // Always: a daemon that cannot reach the server is no machine at all.
        enableInternet: true,
        instance: this.#config.instance,
      })
      await this.#store.put({ savedAt: this.#now() })
      // `exec` waits for a machine that is still starting, and rejects if it failed to start.
      // What it removes is the last machine's note of its daemon, which names nothing here.
      const ready = await container.exec(["rm", "-f", `${this.#config.log}.pid`], {
        stderr: "combined",
      })
      await ready.output()
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS)
    await this.#store.setAlarm(this.#now() + CHECK_INTERVAL_MS)
    return container
  }

  async #boot(container: ContainerLike, boot: Boot): Promise<void> {
    const started = await container.exec(
      ["sh", "-c", BOOT_SCRIPT, "sh", boot.command, this.#config.log],
      // The token goes in the environment, so it is in no command line and no file.
      { env: { LANG: "C.UTF-8", ...boot.env }, stderr: "combined" },
    )
    const { exitCode, stdout } = await started.output()
    if (exitCode !== 0) {
      throw new Error(`The daemon could not be started on the machine: ${decode(stdout)}`)
    }
  }

  /** Save the running machine's disk. Each save is a new snapshot; old ones expire by themselves. */
  async #save(container: ContainerLike): Promise<void> {
    const startedAt = this.#now()
    const snapshot = await container.snapshotContainer({ name: "do-code" })
    await this.#store.put({ snapshotId: snapshot.id, savedAt: startedAt })
  }

  /** Make the machine and start the daemon in it. */
  create(boot: Boot): Promise<void> {
    return this.#serial(async () => {
      await this.#store.put({ made: true })
      await this.#boot(await this.#up(), boot)
    })
  }

  /**
   * Start the daemon with a fresh token, in the machine as it was last saved if it had stopped.
   * One that stopped before it was ever saved starts from the image again. False where there
   * is no such machine.
   */
  start(boot: Boot): Promise<boolean> {
    return this.#serial(async () => {
      if (!(await this.#made())) return false
      await this.#boot(await this.#up(), boot)
      return true
    })
  }

  /** Save the disk and stop the machine. One that cannot be saved is left running. */
  stop(): Promise<void> {
    return this.#serial(async () => {
      const container = this.#container()
      if (container?.running !== true) return
      await this.#save(container)
      await container.destroy("stopped")
      await this.#store.setAlarm(this.#now() + REFRESH_AFTER_MS)
    })
  }

  /** Throw the machine and what the object knows of it away. Its snapshots expire by themselves. */
  destroy(): Promise<void> {
    return this.#serial(async () => {
      const container = this.#container()
      if (container?.running) await container.destroy("destroyed")
      await this.#store.delete(["made", "snapshotId", "savedAt"])
    })
  }

  async status(): Promise<ContainerLinkStatus> {
    if (!(await this.#made())) return "missing"
    return this.#container()?.running === true ? "running" : "stopped"
  }

  /**
   * The periodic check. While the machine runs: keep the platform from stopping it, and save a
   * checkpoint when the last one is old. While it is stopped: keep its snapshot from expiring.
   */
  alarm(): Promise<void> {
    return this.#serial(async () => {
      const container = this.#container()
      if (container === undefined || !(await this.#made())) return
      const savedAt = (await this.#store.get<number>("savedAt")) ?? 0

      if (container.running) {
        if (this.#now() - savedAt >= CHECKPOINT_INTERVAL_MS) await this.#save(container)
        await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS)
        await this.#store.setAlarm(this.#now() + CHECK_INTERVAL_MS)
        return
      }

      if ((await this.#store.get<string>("snapshotId")) === undefined) return
      if (this.#now() - savedAt < REFRESH_AFTER_MS) {
        await this.#store.setAlarm(savedAt + REFRESH_AFTER_MS)
        return
      }
      // Restore, save again, stop. If this fails the alarm is retried by the runtime.
      const restored = await this.#up()
      await this.#save(restored)
      await restored.destroy("refreshed")
      await this.#store.setAlarm(this.#now() + REFRESH_AFTER_MS)
    })
  }

  async fetch(request: Request): Promise<Response> {
    const route = `${request.method} ${new URL(request.url).pathname}`
    const boot = async () => ((await request.json()) as { boot: Boot }).boot
    try {
      switch (route) {
        case "POST /create":
          await this.create(await boot())
          return json({ ok: true })
        case "POST /start":
          return (await this.start(await boot()))
            ? json({ ok: true })
            : json({ error: "Cloudflare no longer has this machine" }, 404)
        case "POST /stop":
          await this.stop()
          return json({ ok: true })
        case "POST /destroy":
          await this.destroy()
          return json({ ok: true })
        case "GET /status":
          return json({ status: await this.status() })
        default:
          return json({ error: "Not found" }, 404)
      }
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 500)
    }
  }
}

/** The parts of a Durable Object namespace the link uses. `DurableObjectNamespace` satisfies it. */
export interface ContainerNamespaceLike<Id = unknown> {
  idFromName(name: string): Id
  get(id: Id): { fetch(request: Request): Promise<Response> }
}

export type ContainerLinkOptions<Id = unknown> = {
  /** The binding of the class made by `createContainerLinkClass()`. */
  readonly namespace: ContainerNamespaceLike<Id>
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

/**
 * A sandbox on Cloudflare Containers with the daemon in it, reached through the link the daemon
 * holds. This is only how one comes to exist and is switched on and off; commands and files are
 * the daemon's. Each sandbox is a Durable Object named by its id, so the same id always leads
 * to the same machine, and this side holds no state.
 */
export function containerLink<Id>(options: ContainerLinkOptions<Id>) {
  const call = async (externalId: string, path: string, body?: unknown) => {
    const { namespace } = options
    const response = await namespace.get(namespace.idFromName(externalId)).fetch(
      new Request(
        `http://sandbox${path}`,
        body === undefined
          ? { method: "GET" }
          : {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            },
      ),
    )
    const answer = (await response.json().catch(() => ({}))) as {
      error?: string
      status?: ContainerLinkStatus
    }
    if (!response.ok) {
      throw new Error(answer.error ?? `The machine answered with an error (${response.status}).`)
    }
    return answer
  }

  return {
    async create(spec: { name: string; boot: Boot }) {
      // A name of its own every time, so that making one never finds another's machine.
      const externalId = `${slug(spec.name) || "sandbox"}-${crypto.randomUUID().slice(0, 8)}`
      try {
        await call(externalId, "/create", { boot: spec.boot })
      } catch (error) {
        // A machine nobody can reach is not left to be paid for.
        await call(externalId, "/destroy", {}).catch(() => {})
        throw error
      }
      return { externalId }
    },
    async start(externalId: string, boot: Boot) {
      await call(externalId, "/start", { boot })
    },
    async stop(externalId: string) {
      await call(externalId, "/stop", {})
    },
    /** One that is already gone is not an error: its object only has nothing to forget. */
    async destroy(externalId: string) {
      await call(externalId, "/destroy", {})
    },
    async status(externalId: string): Promise<ContainerLinkStatus> {
      return (await call(externalId, "/status")).status ?? "missing"
    },
  }
}
