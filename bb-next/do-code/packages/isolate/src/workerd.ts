import { randomBytes } from "node:crypto"
import type { Miniflare, Request as HostRequest } from "miniflare"
import { GUEST_ENTRY } from "./entry.ts"
import { guestModuleSource } from "./guest.ts"
import type { HostCapabilities, Isolate, Wire } from "./protocol.ts"

type Answer = { ok: true; value: Wire } | { ok: false; error: string }

const METHODS = [
  "call",
  "docGet",
  "docSet",
  "commit",
  "report",
  "fetch",
  "next",
  "complete",
  "publish",
  "decide",
  "listModels",
  "log",
] as const

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Miniflare, loaded when a plugin is first run in `workerd` and not when this module is: it
 * brings `workerd` with it, which is large and is not built for every machine, so a server
 * whose plugins run in-process is installed and started without it.
 */
let miniflare: Promise<typeof import("miniflare")> | undefined
function loadMiniflare(): Promise<typeof import("miniflare")> {
  miniflare ??= import("miniflare").catch((error: unknown) => {
    miniflare = undefined
    if ((error as { code?: unknown }).code !== "ERR_MODULE_NOT_FOUND") throw error
    throw new Error(
      "Running installed plugins in workerd needs the `miniflare` package, which is not " +
        "installed here. Install it beside the server, or leave DOCODE_PLUGIN_ISOLATE unset " +
        "to run them in this process.",
      { cause: error },
    )
  })
  return miniflare
}

/**
 * The one fixed worker of the runtime. It is ours, not a plugin's: it holds the Worker Loader
 * and the way back to the Node host, and it does for a Node deployment what `cloudflare.ts`
 * does on Cloudflare. Each plugin is a Dynamic Worker it loads from code, with no environment
 * and no network, and each invocation is handed a capability handle as an RPC stub that dies
 * when the invocation ends.
 *
 * The token of an invocation never leaves this worker. A plugin holds the stub, not the token,
 * so it has nothing it could replay later or use to reach another invocation's handle.
 */
const hostWorkerSource = () => `import { RpcTarget } from "cloudflare:workers"

const ENTRY = ${JSON.stringify(GUEST_ENTRY)}
const GUEST = ${JSON.stringify(guestModuleSource())}

const failed = (error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) })

class Capabilities extends RpcTarget {
  #host
  #token

  constructor(host, token) {
    super()
    this.#host = host
    this.#token = token
  }

  // The Node host answers with the same envelope the plugin's entry module expects.
  async #ask(method, args) {
    try {
      const response = await this.#host.fetch("http://host/capability", {
        method: "POST",
        body: JSON.stringify({ token: this.#token, method, args }),
      })
      return await response.json()
    } catch (error) {
      return failed(error)
    }
  }

  // Only methods declared on the class are callable across the boundary.
  call(...args) {
    return this.#ask("call", args)
  }
  docGet(...args) {
    return this.#ask("docGet", args)
  }
  docSet(...args) {
    return this.#ask("docSet", args)
  }
  commit(...args) {
    return this.#ask("commit", args)
  }
  report(...args) {
    return this.#ask("report", args)
  }
  fetch(...args) {
    return this.#ask("fetch", args)
  }
  next(...args) {
    return this.#ask("next", args)
  }
  complete(...args) {
    return this.#ask("complete", args)
  }
  publish(...args) {
    return this.#ask("publish", args)
  }
  decide(...args) {
    return this.#ask("decide", args)
  }
  listModels(...args) {
    return this.#ask("listModels", args)
  }
  log(...args) {
    return this.#ask("log", args)
  }
}

export default {
  async fetch(request, env) {
    // The listening socket is on the loopback interface, where other local processes are too.
    if (request.headers.get("x-docode-secret") !== env.SECRET) return new Response(null, { status: 403 })
    if (new URL(request.url).pathname === "/ping") return new Response("ok")
    const { id, token, invocation } = await request.json()
    try {
      const worker = env.LOADER.get(id, async () => {
        // The code is asked for only when the isolate is not loaded already.
        const code = await env.HOST.fetch("http://host/code", {
          method: "POST",
          body: JSON.stringify({ token }),
        })
        if (!code.ok) throw new Error("The plugin's code could not be loaded")
        return {
          compatibilityDate: "2026-08-01",
          mainModule: "entry.js",
          modules: { "entry.js": ENTRY, "guest.js": GUEST, "plugin.js": await code.text() },
          env: {},
          // A fetch() throws inside the isolate. The only way out is the handle's own.
          globalOutbound: null,
        }
      })
      const capabilities = new Capabilities(env.HOST, token)
      return Response.json(await worker.getEntrypoint().invoke(invocation, capabilities))
    } catch (error) {
      return Response.json(failed(error))
    }
  },
}
`

export type WorkerdOptions = {
  /**
   * How often, while a plugin is running, the runtime is asked whether it still answers.
   * `workerd` runs every isolate on one thread, so a plugin stuck in a loop stops them all.
   */
  readonly heartbeatMs?: number
  /** How long the runtime may go without answering before it is stopped and started again. */
  readonly stallMs?: number
  /**
   * How long one invocation may take at all. The host stops waiting for a plugin long before
   * this; it is here so that what a plugin never answers is not kept for ever.
   */
  readonly ceilingMs?: number
  /** Told when the runtime is stopped for not answering. */
  readonly onRestart?: (reason: string) => void
}

export type WorkerdIsolates = {
  /**
   * A plugin's isolate. `id` must include the workspace: two workspaces that install the same
   * plugin must not share one, or a hostile author could keep one tenant's data in a global
   * and read it from their own workspace.
   */
  isolate(options: { readonly id: string; readonly code: string }): Isolate
  /** Stop the runtime. A later invocation starts it again. */
  dispose(): Promise<void>
}

type Running = {
  readonly capabilities: HostCapabilities
  readonly code: string
  readonly fail: (error: Error) => void
}

/**
 * A real sandbox for installed plugins on a Node deployment: one `workerd` process, started by
 * Miniflare the first time a plugin is invoked, in which every plugin is a Dynamic Worker of
 * its own. A plugin there has what it has on Cloudflare, which is nothing: no file system, no
 * environment, no network, and no bindings. Everything it can do arrives with each invocation
 * as the capability handle, which this process serves.
 *
 * Starting `workerd` costs a few hundred milliseconds, so a deployment with no installed
 * plugins never starts it.
 */
export function workerdIsolates(options: WorkerdOptions = {}): WorkerdIsolates {
  const heartbeatMs = options.heartbeatMs ?? 500
  const stallMs = options.stallMs ?? 2_000
  const ceilingMs = options.ceilingMs ?? 300_000
  const running = new Map<string, Running>()
  let runtime: Promise<{ mf: Miniflare; secret: string }> | undefined
  /** Miniflare's own `Response`, there from the moment the runtime starts: only it calls `serve`. */
  let HostResponse!: typeof import("miniflare").Response
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let checking: Promise<void> | undefined
  /** Runtimes on their way out, so that stopping for good can wait for every one of them. */
  const leaving = new Set<Promise<void>>()

  const json = (answer: Answer) => HostResponse.json(answer)

  /** What the fixed worker asks of this process. Nothing here is believed without a live token. */
  const serve = async (request: { url: string; text(): Promise<string> }) => {
    let body: { token?: unknown; method?: unknown; args?: unknown }
    try {
      body = JSON.parse(await request.text())
    } catch {
      return new HostResponse(null, { status: 400 })
    }
    const invocation = typeof body.token === "string" ? running.get(body.token) : undefined
    if (new URL(request.url).pathname === "/code") {
      return invocation === undefined
        ? new HostResponse(null, { status: 404 })
        : new HostResponse(invocation.code)
    }
    if (invocation === undefined) return json({ ok: false, error: "This invocation has ended" })
    const method = METHODS.find((name) => name === body.method)
    if (method === undefined || !Array.isArray(body.args)) {
      return json({ ok: false, error: "No such capability" })
    }
    try {
      const work = invocation.capabilities[method] as (...args: unknown[]) => Promise<unknown>
      const value = await work.apply(invocation.capabilities, body.args)
      return json({ ok: true, value: (value ?? null) as Wire })
    } catch (error) {
      return json({ ok: false, error: messageOf(error) })
    }
  }

  const start = async () => {
    const { Miniflare, Response } = await loadMiniflare()
    HostResponse = Response
    const secret = randomBytes(32).toString("hex")
    const mf = new Miniflare({
      host: "127.0.0.1",
      port: 0,
      workers: [
        {
          config: {
            name: "docode-plugin-host",
            compatibilityDate: "2026-08-01",
            manifest: {
              mainModule: "host.js",
              modulesRoot: "/",
              modules: { "host.js": { type: "esm", contents: hostWorkerSource() } },
            },
            env: {
              SECRET: { type: "text", value: secret },
              LOADER: { type: "worker-loader" },
              HOST: { type: "fetcher", handler: (request: HostRequest) => serve(request) },
            },
          },
        },
      ],
    })
    try {
      await mf.ready
    } catch (error) {
      // Whatever part of it did start is not left behind.
      await mf.dispose().catch(() => {})
      throw error
    }
    return { mf, secret }
  }

  const stop = async (reason: string) => {
    const stopping = runtime
    runtime = undefined
    clearInterval(heartbeat)
    heartbeat = undefined
    // What was running cannot be told apart from what was stuck: all of it fails.
    for (const invocation of [...running.values()]) invocation.fail(new Error(reason))
    running.clear()
    if (stopping === undefined) return
    const gone = stopping
      .then(({ mf }) => mf.dispose())
      // It is being thrown away either way.
      .catch(() => {})
      .finally(() => leaving.delete(gone))
    leaving.add(gone)
    await gone
  }

  /** Ask the runtime whether it still answers, and stop it if not, so the next call starts one. */
  const check = (): Promise<void> => {
    // A check already under way is the one to wait for: whoever asks hears of a restart
    // before they go on, and the runtime is never asked twice at once.
    checking ??= look().finally(() => {
      checking = undefined
    })
    return checking
  }
  const look = async () => {
    const current = runtime
    if (current === undefined) return
    try {
      const { mf, secret } = await current
      const gaveUp = new AbortController()
      const pong = mf
        .dispatchFetch("http://runtime/ping", {
          headers: { "x-docode-secret": secret },
          signal: gaveUp.signal,
        })
        .then((response) => response.arrayBuffer())
      await new Promise<void>((resolve, reject) => {
        // When this process was itself busy for that long, the timer fires before the answer
        // that is already waiting has been read. Two turns of the loop let it be read first.
        const late = () => setImmediate(() => setImmediate(() => reject(new Error("no answer"))))
        const timer = setTimeout(late, stallMs)
        pong.then(() => resolve(), reject).finally(() => clearTimeout(timer))
      }).finally(() => gaveUp.abort())
    } catch {
      if (runtime === current) {
        const reason = "The plugin sandbox stopped answering and was restarted"
        options.onRestart?.(reason)
        // What was running has failed by the time this returns. Stopping a process that is
        // stuck takes a while, and nothing waits for it: the next call starts a new one.
        void stop(reason)
      }
    }
  }

  /**
   * While a plugin runs, keep asking. The host gives up on a plugin that runs past its budget,
   * but giving up does not free the thread a loop is holding, and every later call would wait
   * behind it.
   */
  const watch = () => {
    if (heartbeat !== undefined) return
    heartbeat = setInterval(() => {
      if (running.size > 0) return void check()
      clearInterval(heartbeat)
      heartbeat = undefined
    }, heartbeatMs)
    // A server that is otherwise done must be able to exit.
    heartbeat.unref()
  }

  return {
    isolate({ id, code }) {
      return {
        async invoke(invocation, capabilities) {
          // Unguessable, and good for this one invocation: it is forgotten when this returns.
          const token = randomBytes(32).toString("hex")
          const failure = new Promise<never>((_, reject) => {
            running.set(token, { capabilities, code, fail: reject })
          })
          failure.catch(() => {})
          const abandoned = new AbortController()
          const ceiling = setTimeout(() => {
            const given = running.get(token)
            running.delete(token)
            given?.fail(new Error("The plugin did not answer in time"))
          }, ceilingMs)
          ceiling.unref()
          try {
            if (runtime === undefined) {
              const starting = start()
              runtime = starting
              // A start that failed is not kept: the next invocation tries again.
              starting.catch(() => {
                if (runtime === starting) runtime = undefined
              })
            }
            const { mf, secret } = await Promise.race([runtime, failure])
            watch()
            const response = await Promise.race([
              mf.dispatchFetch("http://runtime/invoke", {
                method: "POST",
                headers: { "x-docode-secret": secret },
                body: JSON.stringify({ id, token, invocation }),
                signal: abandoned.signal,
              }),
              failure,
            ]).catch(async (error: unknown) => {
              // No answer at all means the runtime itself is in trouble: it may have crashed.
              if (!running.has(token)) throw error
              await check()
              throw new Error(`The plugin sandbox did not answer: ${messageOf(error)}`)
            })
            const answer = (await Promise.race([response.json(), failure])) as Answer
            if (answer.ok) return answer.value
            throw new Error(answer.error)
          } finally {
            // The handle dies with the invocation, whatever the plugin still holds.
            running.delete(token)
            clearTimeout(ceiling)
            abandoned.abort()
          }
        },
      }
    },
    async dispose() {
      await stop("The plugin sandbox was stopped")
      await Promise.all(leaving)
    },
  }
}
