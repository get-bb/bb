import type { Described, HostCapabilities, Invocation, Wire } from "./protocol.ts"

/**
 * The guest: what runs inside the isolate, around a plugin's own code. It gives the plugin the
 * `bb` handle it was written against, made of nothing but the capabilities the host passed in
 * for this one invocation, and it routes what the host asks for to what the plugin registered.
 *
 * This function is sent into the isolate as source text, so it must stand alone: it may not
 * use anything declared outside its own body.
 */
export function createGuest(plugin: unknown): {
  invoke(invocation: Invocation, api: HostCapabilities): Promise<Wire>
} {
  type Handler = (...args: never[]) => unknown
  type Registered = {
    tools: Map<string, { execute: Handler }>
    sections: Map<string, { render: Handler }>
    hooks: Map<string, Handler[]>
    wraps: Map<string, Handler>
    events: Map<string, Handler[]>
    requests: Map<string, Handler>
    operations: Map<string, Handler>
    routes: Map<string, Handler>
  }

  const serverOf = (value: unknown): ((bb: unknown) => unknown) => {
    if (typeof value === "function") return value as (bb: unknown) => unknown
    const server = (value as { server?: unknown } | null)?.server
    if (typeof server === "function") return server as (bb: unknown) => unknown
    throw new Error("The plugin exports no server part")
  }

  /** Run the plugin's server part against a handle built from this invocation's capabilities. */
  const load = async (api: HostCapabilities, invocation: Invocation): Promise<Registered> => {
    const registered: Registered = {
      tools: new Map(),
      sections: new Map(),
      hooks: new Map(),
      wraps: new Map(),
      events: new Map(),
      requests: new Map(),
      operations: new Map(),
      routes: new Map(),
    }
    const caller = invocation.kind === "describe" ? null : invocation.caller
    const nameOf = (member: unknown): string =>
      typeof member === "string" ? member : String((member as { name?: unknown }).name)
    const doc = (def: { kind: string; initial(): unknown }) => ({
      get: async () => {
        const { value } = await api.docGet(def.kind)
        return value === null ? def.initial() : value
      },
      // The change is made to a copy and sent back, and made again from the newer value if the
      // document moved on in between: the host never holds its commits open for a plugin.
      update: async (change: (value: unknown) => unknown) => {
        for (let tries = 0; tries < 8; tries++) {
          const { value, rev } = await api.docGet(def.kind)
          const draft = value === null ? def.initial() : value
          const result = change(draft)
          if (await api.docSet(def.kind, draft as Wire, rev)) return result
        }
        throw new Error(`The document ${def.kind} kept changing while it was being changed`)
      },
    })
    /**
     * Read and change several documents as one. The work is given a view: what it reads is
     * noted with the revision it was read at, what it writes is kept back, and at the end the
     * host applies all of it only if everything read is unchanged. If something moved on, the
     * work is run again from the start with what is there now, so it must do nothing else
     * that cannot be done twice.
     */
    const tx = async (work: (view: unknown) => unknown) => {
      for (let tries = 0; tries < 8; tries++) {
        const reads: Record<string, number> = {}
        const seen = new Map<string, unknown>()
        const writes: Record<string, Wire> = {}
        const reports: { kind: string; data: Wire; note?: string; key: string }[] = []
        const read = async (def: { kind: string; initial(): unknown }) => {
          if (!seen.has(def.kind)) {
            const { value, rev } = await api.docGet(def.kind)
            reads[def.kind] = rev
            seen.set(def.kind, value === null ? def.initial() : value)
          }
          return seen.get(def.kind)
        }
        const view = {
          doc: (def: { kind: string; initial(): unknown }) => ({
            get: () => read(def),
            set: (value: unknown) => {
              seen.set(def.kind, value)
              writes[def.kind] = value as Wire
            },
            update: async (change: (value: unknown) => unknown) => {
              const value = await read(def)
              const result = change(value)
              writes[def.kind] = value as Wire
              return result
            },
          }),
          report: (input: { kind: string; data: Wire; note?: string; key: string }) =>
            void reports.push(input),
        }
        const result = await work(view)
        if (await api.commit({ reads, writes, reports })) return result
      }
      throw new Error("The documents kept changing while they were being changed")
    }
    const log = (level: "debug" | "info" | "warn" | "error") => (message: string, fields?: Wire) =>
      void api.log(level, String(message), fields)
    const bb = {
      // A plugin runs beside a thread, or beside its workspace where no thread is concerned.
      realm: caller !== null && caller.thread === null ? "workspace" : "thread",
      now: () => Date.now(),
      log: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
      call: (op: unknown, input: Wire) => api.call(nameOf(op), input ?? {}),
      on: (target: unknown, listener: Handler) => {
        const name = nameOf(target)
        registered.events.set(name, [...(registered.events.get(name) ?? []), listener])
        return { failClosed: () => undefined }
      },
      fetch: (request: unknown) => api.fetch(request as never),
      // The host asks the model, checks every part of the request, and counts what it cost.
      models: {
        list: () => api.listModels(),
        complete: (request: unknown) => api.complete(request as never),
        decide: (request: unknown) => api.decide(request as never),
      },
      // What the plugin's own framed UI may ask of it, by name.
      ui: {
        handle: (name: string, handler: Handler) => void registered.requests.set(name, handler),
        publish: (topic: unknown, data?: Wire) => api.publish(String(topic), data ?? null),
      },
      // Operations of its own, which the manifest states: the host refuses any other name.
      implement: (target: unknown, handler: Handler) =>
        void registered.operations.set(nameOf(target), handler),
      // Requests from outside, to the routes the manifest states.
      routes: {
        handle: (name: string, handler: Handler) => void registered.routes.set(name, handler),
      },
      onStart: () => undefined,
      onDispose: () => undefined,
      agent: {
        extend: (extension: {
          tools?: { name: string; execute: Handler }[]
          sections?: { key: string; render: Handler }[]
          hooks?: { task?: string; handlers?: Record<string, Handler> }[]
          wraps?: { tool: string; around: Handler }[]
        }) => {
          for (const wrap of extension.wraps ?? []) registered.wraps.set(wrap.tool, wrap.around)
          for (const tool of extension.tools ?? []) registered.tools.set(tool.name, tool)
          for (const section of extension.sections ?? [])
            registered.sections.set(section.key, section)
          for (const registration of extension.hooks ?? []) {
            for (const [on, handler] of Object.entries(registration.handlers ?? {})) {
              registered.hooks.set(on, [...(registered.hooks.get(on) ?? []), handler])
            }
          }
        },
      },
      thread:
        caller === null || caller.thread === null
          ? null
          : {
              id: caller.thread,
              workspaceId: caller.workspace ?? "",
              doc,
              report: (input: { kind: string; data: Wire; note?: string; key: string }) =>
                api.report(input),
              tx,
            },
      // Documents kept with the workspace are for the instance that runs beside it; beside a
      // thread a plugin keeps what it knows with that thread.
      workspace:
        caller === null || caller.thread !== null || caller.workspace === null
          ? null
          : { id: caller.workspace, doc, tx },
    }
    await serverOf(plugin)(bb)
    return registered
  }

  const guest: ReturnType<typeof createGuest> = {
    async invoke(invocation, api) {
      // Loaded afresh for every invocation: nothing a plugin keeps in memory is relied on.
      const registered = await load(api, invocation)
      switch (invocation.kind) {
        case "describe":
          return {
            tools: [...registered.tools.keys()],
            sections: [...registered.sections.keys()],
            hooks: [...registered.hooks.keys()],
            wraps: [...registered.wraps.keys()],
            events: [...registered.events.keys()],
            operations: [...registered.operations.keys()],
            routes: [...registered.routes.keys()],
            requests: [...registered.requests.keys()],
          } satisfies Described
        case "tool": {
          const tool = registered.tools.get(invocation.name)
          if (tool === undefined) throw new Error(`The plugin has no tool "${invocation.name}"`)
          const toolApi = { output: () => undefined, details: async () => undefined }
          return ((await (tool.execute as (...args: unknown[]) => unknown)(
            invocation.args,
            toolApi,
          )) ?? {}) as Wire
        }
        case "section": {
          const section = registered.sections.get(invocation.key)
          if (section === undefined) return null
          return ((await (section.render as (...args: unknown[]) => unknown)({})) ?? null) as Wire
        }
        case "hook": {
          let result: unknown
          for (const handler of registered.hooks.get(invocation.on) ?? []) {
            const payload = invocation.payload as unknown[]
            result = await (handler as (...args: unknown[]) => unknown)(...payload)
            // The first hook to decide decides.
            if (result !== undefined && result !== null) break
          }
          return (result ?? null) as Wire
        }
        case "wrap": {
          const around = registered.wraps.get(invocation.tool)
          if (around === undefined) throw new Error(`The plugin wraps no "${invocation.tool}"`)
          // `next` runs the real tool on the host. Without arguments it runs the call as it came.
          const next = (args?: Wire) => api.next(args === undefined ? null : args)
          return ((await (around as (...args: unknown[]) => unknown)(invocation.call, next)) ??
            {}) as Wire
        }
        case "request": {
          const handler = registered.requests.get(invocation.name)
          if (handler === undefined) throw new Error(`The plugin answers no "${invocation.name}"`)
          return ((await (handler as (...args: unknown[]) => unknown)(invocation.payload)) ??
            null) as Wire
        }
        case "operation": {
          const handler = registered.operations.get(invocation.name)
          if (handler === undefined) {
            throw new Error(`The plugin implements no "${invocation.name}"`)
          }
          return ((await (handler as (...args: unknown[]) => unknown)(invocation.input, {
            caller: invocation.caller,
          })) ?? null) as Wire
        }
        case "route": {
          const handler = registered.routes.get(invocation.name)
          if (handler === undefined) throw new Error(`The plugin handles no "${invocation.name}"`)
          return ((await (handler as (...args: unknown[]) => unknown)(invocation.request)) ??
            {}) as Wire
        }
        case "event": {
          for (const listener of registered.events.get(invocation.name) ?? []) {
            await (listener as (...args: unknown[]) => unknown)(invocation.payload)
          }
          return null
        }
      }
    },
  }

  return {
    async invoke(invocation, api) {
      // `bb.log` does not wait for the host, but the handle dies when the invocation ends and
      // workerd drops a call still on its way then, so the answer waits for the logs sent.
      const logs: Promise<unknown>[] = []
      const log: HostCapabilities["log"] = (...args) => {
        const sent = api.log(...args)
        logs.push(sent.catch(() => undefined))
        return sent
      }
      // The rest of the handle is the one given, whatever kind of object it is.
      const tracked: HostCapabilities = Object.create(api, { log: { value: log } })
      try {
        return await guest.invoke(invocation, tracked)
      } finally {
        await Promise.all(logs)
      }
    },
  }
}

/**
 * What the bundler's helper that names functions is called in this build, read off a function
 * of this module as the bundler left it: `__name`, or the short name a minifier gave it.
 * Undefined where nothing wrapped the function.
 */
function namingHelper(): string | undefined {
  const probe = () => {
    const inner = () => 0
    return inner
  }
  return /([\w$]+)\(\s*\(\)\s*=>\s*0\s*,\s*"inner"\s*\)/.exec(probe.toString())?.[1]
}

/**
 * The guest as a module's source text, for an isolate that is given code and not objects.
 * A bundler may have wrapped functions in a helper that names them, and a minifier may have
 * renamed that helper (a Worker uploaded minified calls it by one letter); the first lines
 * stand in for it, under the name it has here, where it is not defined.
 */
export function guestModuleSource(): string {
  const helper = namingHelper()
  return [
    "const __name = (target) => target",
    ...(helper === undefined || helper === "__name" ? [] : [`const ${helper} = __name`]),
    `export const createGuest = ${createGuest.toString()}`,
  ].join("\n")
}
