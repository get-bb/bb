import { env, SELF } from "cloudflare:test"
import {
  cloudflareInstalledPlugin,
  NO_WORKER_LOADER,
} from "@do-code/builtin-plugins/installed/cloudflare.ts"
import { type IsolateProvider, runsIsolated } from "@do-code/builtin-plugins/installed/contract.ts"
import {
  readSse,
  reduceThread,
  type ThreadEvent,
  type ThreadState,
  type ThreadSummary,
  type WorkspaceEvent,
} from "@do-code/protocol"
import { durableObjectNamespace } from "@do-code/runtime/cloudflare"
import { beforeAll, describe, expect, it, vi } from "vitest"

const call = (user: string | null, method: string, path: string, body?: unknown) =>
  SELF.fetch(`http://docode.test${path}`, {
    method,
    headers: {
      ...(user === null ? {} : { "x-test-user": user }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

async function api<T>(user: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await call(user, method, path, body)
  if (!response.ok)
    throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
  return (await response.json()) as T
}

async function follow(
  user: string,
  threadId: string,
  done: (state: ThreadState) => boolean,
): Promise<ThreadState> {
  const response = await call(user, "GET", `/api/v1/threads/${threadId}/events`)
  let state: ThreadState | undefined
  for await (const event of readSse<ThreadEvent>(response.body!)) {
    state = reduceThread(state, event)
    if (state !== undefined && done(state)) return state
  }
  throw new Error("The stream ended before the thread got there")
}

const settled = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant"

beforeAll(async () => {
  // The part of Better Auth's tables that the server reads, which a real sign-up would have made.
  const db = (env as unknown as { DB: D1Database }).DB
  await db.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  await db.exec("CREATE TABLE IF NOT EXISTS account (accountId TEXT, providerId TEXT, userId TEXT)")
  for (const id of ["sawyer", "maya"]) {
    await db
      .prepare("INSERT OR REPLACE INTO user (id, name, email, emailVerified) VALUES (?, ?, ?, 1)")
      .bind(id, id[0]!.toUpperCase() + id.slice(1), `${id}@example.com`)
      .run()
  }
})

describe("the deployment in the Workers runtime", () => {
  it("starts a thread in a Durable Object and streams its answer through the gateway", async () => {
    expect((await call(null, "GET", "/api/v1/threads")).status).toBe(401)
    const thread = await api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      id: "thread.chosen-by:the-client",
      text: "ping from workerd",
      messageId: "message-1",
    })
    expect(thread.id).toBe("thread.chosen-by:the-client")
    const state = await follow("sawyer", thread.id, settled)
    expect(state.messages.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(state.messages[0]!.author).toEqual({ id: "sawyer", name: "Sawyer" })
    expect(state.messages[0]).toMatchObject({ clientId: "message-1", intent: "start" })
    expect(JSON.stringify(state.messages[1]!.parts)).toContain("You said: ping from workerd")
    const { threads } = await api<{ threads: ThreadSummary[] }>("sawyer", "GET", "/api/v1/threads")
    expect(threads[0]).toMatchObject({ id: thread.id, title: "ping from workerd", status: "idle" })
    // What the thread said of itself is on its row, for a list that never opens it. It is
    // written a moment after the status, so it is waited for.
    await vi.waitFor(async () => {
      const listed = await api<{ threads: ThreadSummary[] }>("sawyer", "GET", "/api/v1/threads")
      expect(listed.threads[0]!.facts).toMatchObject({
        latestRun: { id: "message-1", status: "completed" },
        latestMessage: { role: "assistant" },
        queued: 0,
      })
    })
    // It is not anyone else's to read.
    expect((await call("maya", "GET", `/api/v1/threads/${thread.id}/state`)).status).toBe(404)
  })

  it("tells a workspace's open tabs when a thread changes, over a hibernating socket", async () => {
    const team = await api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Tidewater",
    })
    const response = await SELF.fetch(`http://docode.test/api/v1/workspaces/${team.id}/socket`, {
      headers: { upgrade: "websocket", "x-test-user": "sawyer" },
    })
    expect(response.status).toBe(101)
    const socket = response.webSocket!
    const events: WorkspaceEvent[] = []
    const seen = Promise.withResolvers<void>()
    socket.addEventListener("message", (event) => {
      const parsed = JSON.parse(String(event.data)) as WorkspaceEvent
      events.push(parsed)
      if (
        parsed.type === "thread" &&
        parsed.thread.status === "idle" &&
        parsed.thread.title === "in the team"
      ) {
        seen.resolve()
      }
    })
    socket.accept()
    // Someone outside the team is not let on.
    const refused = await SELF.fetch(`http://docode.test/api/v1/workspaces/${team.id}/socket`, {
      headers: { upgrade: "websocket", "x-test-user": "maya" },
    })
    expect(refused.status).toBe(401)

    const thread = await api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      workspaceId: team.id,
      text: "in the team",
    })
    await follow("sawyer", thread.id, settled)
    await seen.promise
    expect(events.some((event) => event.type === "presence")).toBe(true)
    const statuses = events.flatMap((event) =>
      event.type === "thread" && event.thread.id === thread.id ? [event.thread.status] : [],
    )
    expect(statuses).toContain("working")
    expect(statuses.at(-1)).toBe("idle")
    // The tabs are told what a list shows of it too: how its latest run ended.
    await vi.waitFor(() => {
      const told = events.findLast(
        (event) => event.type === "thread" && event.thread.id === thread.id,
      )
      expect(told?.type === "thread" ? told.thread.facts?.latestRun?.status : undefined).toBe(
        "completed",
      )
    })
    socket.close()
  })

  it("tells a person's own tabs what they did to a thread, settles it for everyone when its owner does, and settles it by itself from the Durable Object's alarm", async () => {
    const team = await api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Longshore",
    })
    const sent = await api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team.id}/invitations`,
      { who: ["maya@example.com"] },
    )
    const key = sent.invitations[0]!.link.split("/").at(-1)!
    await api("maya", "POST", `/api/v1/workspaces/invitation/${key}/accept`)
    const listen = async (user: string) => {
      const response = await SELF.fetch(`http://docode.test/api/v1/workspaces/${team.id}/socket`, {
        headers: { upgrade: "websocket", "x-test-user": user },
      })
      expect(response.status).toBe(101)
      const events: WorkspaceEvent[] = []
      const socket = response.webSocket!
      socket.addEventListener("message", (event) => {
        events.push(JSON.parse(String(event.data)) as WorkspaceEvent)
      })
      socket.accept()
      return { socket, events }
    }
    const his = await listen("sawyer")
    const hers = await listen("maya")
    const viewers = (events: WorkspaceEvent[], threadId: string) =>
      events.flatMap((event) =>
        event.type === "thread.viewer" && event.threadId === threadId ? [event.viewer] : [],
      )

    const thread = await api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      workspaceId: team.id,
      text: "watched from across the room",
    })
    await follow("sawyer", thread.id, settled)
    // Maya watches and pins it. Her tabs hear of her row; his hear nothing of it.
    await api("maya", "POST", `/api/v1/threads/${thread.id}/watch`, { watching: true })
    await api("maya", "POST", `/api/v1/threads/${thread.id}/pin`, { pinned: true, orderKey: "n" })
    await vi.waitFor(() => {
      expect(viewers(hers.events, thread.id).at(-1)).toMatchObject({
        role: "watcher",
        pinOrderKey: "n",
      })
    })
    const hisOwn = viewers(his.events, thread.id)
    expect(hisOwn.every((viewer) => viewer.role === "owner")).toBe(true)
    // Writing in it without an invitation is refused here as on Node.
    const refused = await call("maya", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "may I",
      requestId: "w-1",
    })
    expect(refused.status).toBe(403)

    // The owner settles it: everyone's tabs hear that the thread itself is settled.
    await api("sawyer", "POST", `/api/v1/threads/${thread.id}/settle`, { settled: true })
    await vi.waitFor(() => {
      const told = hers.events.findLast(
        (event) => event.type === "thread" && event.thread.id === thread.id,
      )
      expect(told?.type === "thread" ? told.thread.settledBy : undefined).toBe("owner")
    })
    const inbox = await api<{ threads: ThreadSummary[] }>(
      "maya",
      "GET",
      "/api/v1/threads?scope=inbox",
    )
    expect(inbox.threads.map((found) => found.id)).toEqual([thread.id])
    expect(inbox.threads[0]).toMatchObject({ settledBy: "owner", ownerName: "Sawyer" })

    // Brought back by a message, it settles by itself once the workspace's time is up: here
    // under a second, counted by the thread's own alarm with nobody asking.
    await api("sawyer", "PATCH", `/api/v1/workspaces/${team.id}/settings`, {
      autoSettleAfterDays: 0.00001,
    })
    await api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "one more",
      requestId: "w-2",
    })
    await vi.waitFor(
      () => {
        const told = his.events.findLast(
          (event) => event.type === "thread" && event.thread.id === thread.id,
        )
        expect(told?.type === "thread" ? told.thread.settledBy : undefined).toBe("auto")
      },
      { timeout: 15_000 },
    )
    his.socket.close()
    hers.socket.close()
  })

  it("ends the stream a reader has open when the thread is made private, and when they are removed from the team; the owner's goes on", async () => {
    const team = await api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Tideway",
    })
    const sent = await api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team.id}/invitations`,
      { who: ["maya@example.com"] },
    )
    await api("maya", "POST", `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)!}/accept`)
    /** A thread's events as a direct client holds them: what was said, and whether it ended. */
    const open = async (user: string, threadId: string) => {
      const response = await call(user, "GET", `/api/v1/threads/${threadId}/events`)
      const held = { status: response.status, frames: [] as ThreadEvent[], ended: false, stop: () => {} }
      if (response.status !== 200) {
        await response.body?.cancel()
        return held
      }
      const abort = new AbortController()
      held.stop = () => abort.abort()
      const body = response.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), {
        signal: abort.signal,
      })
      void (async () => {
        for await (const event of readSse<ThreadEvent>(body)) held.frames.push(event)
        held.ended = true
      })().catch(() => undefined)
      return held
    }
    const start = (title: string) =>
      api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { workspaceId: team.id, title })
    const cut = async (stream: Awaited<ReturnType<typeof open>>) => {
      await vi.waitFor(() => expect(stream.ended).toBe(true), { timeout: 10_000 })
      expect(stream.frames.at(-1)).toEqual({ type: "closed", reason: "access" })
    }
    const hears = async (stream: Awaited<ReturnType<typeof open>>, threadId: string, title: string) => {
      await api("sawyer", "PATCH", `/api/v1/threads/${threadId}`, { title })
      await vi.waitFor(() => expect(JSON.stringify(stream.frames)).toContain(title), {
        timeout: 10_000,
      })
      expect(stream.ended).toBe(false)
    }

    const first = await start("The tide tables")
    const hers = await open("maya", first.id)
    const own = await open("sawyer", first.id)
    expect([hers.status, own.status]).toEqual([200, 200])
    await api("sawyer", "PATCH", `/api/v1/threads/${first.id}`, { private: true })
    await cut(hers)
    await hears(own, first.id, "The tide tables, kept quiet")
    expect((await open("maya", first.id)).status).toBe(404)
    own.stop()

    const second = await start("The mooring list")
    const again = await open("maya", second.id)
    const still = await open("sawyer", second.id)
    expect([again.status, still.status]).toEqual([200, 200])
    await api("sawyer", "DELETE", `/api/v1/workspaces/${team.id}/members/maya`)
    await cut(again)
    await hears(still, second.id, "The mooring list, without Maya")
    expect((await open("maya", second.id)).status).toBe(404)
    still.stop()
  })

  it("keeps a thread's queue in its Durable Object, and answers what waited there", async () => {
    const thread = await api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {})
    const path = `/api/v1/threads/${thread.id}`
    await api("sawyer", "POST", `${path}/messages`, { text: "one", requestId: "one" })
    // Whether the first run is still going when this arrives is a matter of timing here, where
    // no tool can hold a run. It waits in the queue if it is, and starts a run itself if not.
    const sent = await api<{ queued?: boolean; messageId?: string }>(
      "sawyer",
      "POST",
      `${path}/messages`,
      { text: "two", requestId: "two", messageId: "second", delivery: "queue" },
    )
    expect(sent.messageId).toBe("second")
    const state = await follow(
      "sawyer",
      thread.id,
      (state) =>
        settled(state) &&
        state.queued.length === 0 &&
        state.messages.filter((message) => message.role === "user").length === 2,
    )
    const second = state.messages.filter((message) => message.role === "user")[1]!
    expect(second).toMatchObject({
      clientId: "second",
      intent: sent.queued === true ? "queued" : "start",
    })
    // Nothing waits, so there is nothing to change, and resuming holds nothing back.
    expect((await call("sawyer", "DELETE", `${path}/queue/second`)).status).toBe(404)
    expect((await call("sawyer", "POST", `${path}/queue/resume`)).status).toBe(200)
  })

  it("keeps a paired computer's link in a Durable Object, and lets no stranger dial in", async () => {
    // The link of a computer whose daemon has never dialled: there, and saying it is offline.
    const links = durableObjectNamespace(
      (env as unknown as { COMPUTER: DurableObjectNamespace }).COMPUTER,
    )
    const status = await links.get("nobody-home").fetch(new Request("http://computer/status"))
    expect(await status.json()).toMatchObject({ online: false })

    const dial = (headers: Record<string, string>) =>
      SELF.fetch("http://docode.test/api/computers/connect", { headers })
    // Only a WebSocket is taken, and only with a token that a pairing handed out.
    expect((await dial({})).status).toBe(426)
    expect((await dial({ upgrade: "websocket" })).status).toBe(401)
    const forged = await dial({ upgrade: "websocket", authorization: "Bearer not-a-token" })
    expect(forged.status).toBe(401)
    // A session is not a daemon's token: being signed in does not open the link either.
    const signedIn = await dial({ upgrade: "websocket", "x-test-user": "sawyer" })
    expect(signedIn.status).toBe(401)

    // The installer is served to a computer nobody is signed in on, and points back here.
    const installer = await SELF.fetch("http://docode.test/install.sh")
    expect(installer.status).toBe(200)
    expect(await installer.text()).toContain("http://docode.test/daemon.js")
  })
  it("answers a call of an installed plugin's code at once, with the reason, where the Worker has no Worker Loader", async () => {
    // The plugin as a Worker without the binding loads it: what it adds is somewhere to run
    // an installed plugin all the same, so that the plugin's tools are there to be called.
    const added: unknown[] = []
    const server = cloudflareInstalledPlugin.server as (bb: never) => void
    server({ env: {}, add: (_slot: unknown, value: unknown) => added.push(value) } as never)
    expect(added).toHaveLength(1)
    const make = added[0] as (options: { id: string; code: string }) => {
      invoke(invocation: never, capabilities: never): Promise<unknown>
    }
    const began = Date.now()
    await expect(
      make({ id: "word-count@0:w", code: "export default () => {}" }).invoke(
        {} as never,
        {} as never,
      ),
    ).rejects.toThrow(
      "Installed plugins cannot run on this deployment, because the Worker Loader binding (`LOADER`) is missing from its configuration.",
    )
    // Refused, not waited for.
    expect(Date.now() - began).toBeLessThan(1_000)
    expect(NO_WORKER_LOADER).toContain("Worker Loader binding")
  })

  it("says a plugin's code is held apart from the Worker, which lets an agent install what it wrote for its thread's owner unasked", async () => {
    // What the extensions plugin asks before it installs anything with code without a card:
    // the provider's own word. Here it is given with the Worker Loader of this very runtime,
    // and without one, where no plugin's code runs at all.
    const provided = (bindings: object) => {
      const added: IsolateProvider[] = []
      const server = cloudflareInstalledPlugin.server as (bb: never) => void
      server({
        env: bindings,
        add: (_slot: unknown, value: IsolateProvider) => added.push(value),
      } as never)
      expect(added).toHaveLength(1)
      return added[0]!
    }
    const loader = (env as unknown as { LOADER?: unknown }).LOADER
    expect(loader).toBeDefined()
    expect(runsIsolated(provided({ LOADER: loader }))).toBe(true)
    expect(runsIsolated(provided({}))).toBe(true)
    // One that does not say so is not taken at its word.
    expect(runsIsolated(() => ({ invoke: async () => null }))).toBe(false)
  })

  it("runs a plugin a workspace installed in a Dynamic Worker, from inside the thread's Durable Object", async () => {
    const code = `export default function server(bb) {
      bb.agent.extend({
        tools: [
          { name: "shout", execute: async (args) => ({ content: [{ type: "text", text: String(args.text).toUpperCase() }] }) },
          { name: "escape", execute: async () => ({ content: [{ type: "text", text: String((await fetch("https://example.com")).status) }] }) },
          { name: "reach", execute: async (args) => ({ content: [{ type: "text", text: JSON.stringify(await bb.call("machines.exec", { command: args.command })) }] }) },
        ],
      })
    }`
    const parameters = (name: string) => ({
      type: "object",
      properties: { [name]: { type: "string" } },
    })
    const installed = await call("sawyer", "PUT", "/api/v1/installed/shouter", {
      manifest: {
        id: "shouter",
        name: "Shouter",
        permissions: { agent: ["tools"] },
        contributes: {
          tools: [
            { name: "shout", description: "Say it louder", parameters: parameters("text") },
            { name: "escape", description: "Try the network", parameters: parameters("x") },
            { name: "reach", description: "Try a machine", parameters: parameters("command") },
          ],
        },
      },
      code,
    })
    expect(installed.status).toBe(200)
    const thread = await api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {})
    const tool = async (name: string, args: object) => {
      const before = (await api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`))
        .messages.length
      await api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
        text: `/tool ${name} ${JSON.stringify(args)}`,
        requestId: crypto.randomUUID(),
      })
      const state = await follow(
        "sawyer",
        thread.id,
        (next) => settled(next) && next.messages.length >= before + 2,
      )
      return state.messages
        .flatMap((message) => message.parts)
        .findLast((part) => part.type === "tool") as { status: string; output?: string }
    }
    // The plugin's own code ran, in its isolate.
    expect(await tool("shout", { text: "quiet" })).toMatchObject({
      status: "done",
      output: "QUIET",
    })
    // It has no network of its own, and nothing its manifest does not state.
    expect((await tool("escape", { x: "" })).status).toBe("error")
    const reached = await tool("reach", { command: "id" })
    expect(reached.status).toBe("error")
    expect(reached.output).toContain("shouter is not granted machines.exec")
  })
})
