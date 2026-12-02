import type { ThreadSummary } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type Bb, deployment, newThread } from "./helpers.ts"

/**
 * A plugin that is an integration: operations of its own, routes called from outside, and an
 * ear for what happens in the workspace. What it keeps, it keeps in a workspace document.
 */
const CODE = `export default function server(bb) {
  const Desk = { kind: "desk", initial: () => ({ count: 0, seen: [] }) }
  bb.implement("greet", async (input, { caller }) => ({
    hello: input.name,
    realm: bb.realm,
    workspace: bb.workspace === null ? null : bb.workspace.id,
    thread: bb.thread === null ? null : bb.thread.id,
    by: caller.user,
  }))
  bb.implement("bump", async (input) =>
    bb.workspace.doc(Desk).update((desk) => {
      desk.count += input.by
      return { count: desk.count }
    }),
  )
  bb.implement("count", async () => ({ count: (await bb.workspace.doc(Desk).get()).count }))
  bb.implement("seen", async () => ({ seen: (await bb.workspace.doc(Desk).get()).seen }))
  bb.implement("where", async (input, { caller }) => ({
    realm: bb.realm,
    thread: bb.thread === null ? null : bb.thread.id,
    workspace: bb.workspace === null ? null : bb.workspace.id,
    by: caller.user,
    input,
  }))
  bb.implement("hidden", async () => ({ reached: true }))
  bb.ui.handle("status", async (payload) => ({
    realm: bb.realm,
    thread: bb.thread === null ? null : bb.thread.id,
    workspace: bb.workspace === null ? null : bb.workspace.id,
    payload,
  }))
  bb.routes.handle("echo", async (request) => ({
    status: 201,
    headers: { "Content-Type": "application/json", "Set-Cookie": "session=stolen", "x-other": "1" },
    body: JSON.stringify(request),
  }))
  bb.routes.handle("boom", async () => {
    throw new Error("a detail nobody outside should read")
  })
  bb.routes.handle("start", async (request) => {
    try {
      const made = await bb.call("threads.create", { text: request.body })
      return { headers: { "content-type": "text/plain" }, body: made.threadId }
    } catch (error) {
      return { status: 403, body: String(error && error.message) }
    }
  })
  bb.routes.handle("hidden", async () => ({ body: "reached" }))
  bb.on("threads.created", async (payload) => {
    if (bb.workspace === null) return
    await bb.workspace.doc(Desk).update((desk) => {
      desk.seen.push(payload)
    })
  })
}
`

const manifest = (id: string, granted: boolean) => ({
  id,
  name: "Front desk",
  description: "Takes what comes in from outside.",
  permissions: granted ? { threads: "write", storage: "64KB" } : { storage: "64KB" },
  contributes: {
    operations: [
      "greet",
      { name: "bump", kind: "write", scope: "workspace" },
      { name: "count", kind: "read" },
      { name: "seen", kind: "read", description: "The events this plugin was told of" },
      { name: "where", kind: "read", scope: "thread" },
    ],
    routes: [{ name: "echo", methods: ["POST", "PUT"] }, { name: "boom" }, { name: "start" }],
    // Both ask to hear of threads; only one is granted what hearing of them needs.
    events: ["threads.created"],
    ui: [{ slot: "sidePanel.tab", id: "desk", label: "Desk", frame: "./panel.html" }],
  },
})

const PANEL = "<!doctype html><title>Desk</title>"

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let tries = 0; tries < 100; tries++) {
    const found = await read()
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

// The same in each place an installed plugin's code runs on Node.
describe.each([
  ["in the server's process", {}],
  ["in workerd", { DOCODE_PLUGIN_ISOLATE: "workerd" }],
])("an installed plugin as an integration, %s", (_where, isolate) => {
  let bb: Bb
  let team: { id: string }
  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local", ...isolate })
    await bb.person("maya")
    await bb.person("jon")
    team = await bb.api("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team.id}/invitations`,
      { who: ["maya@example.com"] },
    )
    await bb.api(
      "maya",
      "POST",
      `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)}/accept`,
    )
    for (const [id, granted] of [
      ["desk", true],
      ["plain", false],
    ] as const) {
      const installed = await bb.request("sawyer", "PUT", `/api/v1/installed/${id}`, {
        workspaceId: team.id,
        manifest: manifest(id, granted),
        code: CODE,
        frames: { "panel.html": PANEL },
      })
      expect(installed.status, await installed.clone().text()).toBe(200)
    }
  })
  afterAll(() => bb.close())

  const op = (user: string, name: string, body: object = {}, door = "ops", plugin = "desk") =>
    bb.request(user, "POST", `/api/v1/installed/${plugin}/${door}/${name}`, {
      workspaceId: team.id,
      ...body,
    })
  const result = async <T>(response: Response): Promise<T> => {
    expect(response.status, await response.clone().text()).toBe(200)
    return ((await response.json()) as { result: T }).result
  }
  /** Call a route as the outside does: no session, and the body as it is. */
  const hook = async (name: string, init: RequestInit = {}, plugin = "desk", query = "") => {
    if (process.env.DOCODE_TEST_EVICT === "1") await bb.evict()
    return bb.fetch(
      new Request(`http://docode.test/api/v1/hooks/${team.id}/${plugin}/${name}${query}`, {
        method: "POST",
        ...init,
      }),
    )
  }

  it("answers a member who calls an operation of its own, and no name it does not state", async () => {
    const greeted = await result(await op("maya", "greet", { input: { name: "Maya" } }))
    expect(greeted).toEqual({
      hello: "Maya",
      realm: "workspace",
      workspace: team.id,
      thread: null,
      by: "maya",
    })
    // The code implements `hidden`; the manifest does not state it, so it does not exist.
    const hidden = await op("maya", "hidden")
    expect(hidden.status).toBe(404)
    expect(await hidden.text()).not.toContain("reached")
    expect((await op("maya", "greet", {}, "ops", "nobody")).status).toBe(404)
    // Someone who is not of the workspace has no way in.
    expect((await op("jon", "greet", { input: { name: "Jon" } })).status).toBeGreaterThanOrEqual(
      400,
    )
    expect((await op("jon", "greet", { input: { name: "Jon" } })).status).toBeLessThan(500)
    expect((await bb.request(null, "POST", "/api/v1/installed/desk/ops/greet", {})).status).toBe(
      401,
    )
  })

  it("keeps a write in the audit log, naming the plugin and the operation", async () => {
    await result(await op("maya", "bump", { input: { by: 0 } }))
    type Line = { op: string; kind: string; outcome: string; input: string | null }
    const entry = await until(async () => {
      const log = await bb.api<{ records: Line[] }>(
        "sawyer",
        "GET",
        `/api/v1/audit?workspaceId=${team.id}`,
      )
      return log.records.find((one) => one.op === "installed.call" && one.input?.includes("bump"))
    }, "the audit entry")
    expect(entry).toMatchObject({ op: "installed.call", kind: "write" })
    // Which plugin and which of its operations is kept; what it was handed is not.
    expect(JSON.parse(entry.input!)).toMatchObject({
      pluginId: "desk",
      name: "bump",
      input: "[secret]",
    })
    expect(JSON.stringify(entry)).toContain("maya")
  })

  it("answers a read through the queries address, and refuses a write there", async () => {
    const before = await result<{ count: number }>(await op("maya", "count", {}, "queries"))
    expect(typeof before.count).toBe("number")
    const write = await op("maya", "bump", { input: { by: 1 } }, "queries")
    expect(write.status).toBe(400)
    expect(await write.text()).toContain("is a write")
    // Nothing was done by the refused call.
    expect(await result(await op("maya", "count", {}, "queries"))).toEqual(before)
    // A read does not leave a line in the audit log.
    const log = JSON.stringify(
      await bb.api("sawyer", "GET", `/api/v1/audit?workspaceId=${team.id}`),
    )
    expect(log).not.toContain("installed.query")
  })

  it("keeps its workspace documents from one call to the next", async () => {
    const { count } = await result<{ count: number }>(await op("maya", "count", {}, "queries"))
    expect(await result(await op("maya", "bump", { input: { by: 2 } }))).toEqual({
      count: count + 2,
    })
    await bb.evict()
    expect(await result(await op("sawyer", "bump", { input: { by: 3 } }))).toEqual({
      count: count + 5,
    })
    expect(await result(await op("maya", "count", {}, "queries"))).toEqual({ count: count + 5 })
    // Each plugin has its own.
    expect(await result(await op("maya", "count", {}, "queries", "plain"))).toEqual({ count: 0 })
  })

  it("answers its own page where there is no thread", async () => {
    const asked = await bb.request("maya", "POST", "/api/v1/installed/desk/ask", {
      workspaceId: team.id,
      name: "status",
      payload: { tab: "desk" },
    })
    expect(await result(asked)).toEqual({
      realm: "workspace",
      thread: null,
      workspace: team.id,
      payload: { tab: "desk" },
    })
    const unknown = await bb.request("maya", "POST", "/api/v1/installed/desk/ask", {
      workspaceId: team.id,
      name: "nothing",
    })
    expect(unknown.status).toBe(400)
  })

  it("hands a route the request as it came from outside, with no session", async () => {
    const body = '{"text":  "exactly as sent"}\n'
    const response = await hook(
      "echo",
      {
        body,
        headers: {
          "content-type": "application/json",
          "X-Signature": "sha256=abc",
          cookie: "session=mine",
          authorization: "Bearer secret",
          "x-forwarded-for": "10.0.0.1",
        },
      },
      "desk",
      "?from=test",
    )
    expect(response.status).toBe(201)
    const seen = (await response.json()) as {
      method: string
      path: string
      query: Record<string, string>
      headers: Record<string, string>
      body: string
      encoding: string
    }
    expect(seen).toMatchObject({
      method: "POST",
      path: `/api/v1/hooks/${team.id}/desk/echo`,
      query: { from: "test" },
      body,
      encoding: "text",
    })
    expect(seen.headers).toMatchObject({
      "content-type": "application/json",
      "x-signature": "sha256=abc",
    })
    // What is meant for this server, and how the request got here, is not the plugin's to see.
    expect(seen.headers).not.toHaveProperty("cookie")
    expect(seen.headers).not.toHaveProperty("authorization")
    expect(seen.headers).not.toHaveProperty("x-forwarded-for")
    // Of what it answers, a few headers go out: never a cookie.
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(response.headers.get("set-cookie")).toBeNull()
    expect(response.headers.get("x-other")).toBeNull()
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(response.headers.get("content-security-policy")).toContain("sandbox")
    // Bytes that are not text arrive as base64.
    const binary = await hook("echo", { method: "PUT", body: new Uint8Array([0xff, 0xfe, 0x00]) })
    expect(await binary.json()).toMatchObject({ method: "PUT", body: "//4A", encoding: "base64" })
  })

  it("answers 404, 405, 413 and 502 without saying more", async () => {
    // The code handles `hidden`; the manifest does not state it.
    const unstated = await hook("hidden")
    expect(unstated.status).toBe(404)
    expect(await unstated.text()).toBe("")
    expect((await hook("echo", {}, "nobody")).status).toBe(404)
    const nowhere = await bb.fetch(
      new Request("http://docode.test/api/v1/hooks/no-such-workspace/desk/echo", {
        method: "POST",
      }),
    )
    expect(nowhere.status).toBe(404)
    expect((await hook("echo", { method: "GET" })).status).toBe(405)
    expect((await hook("echo", { method: "DELETE" })).status).toBe(405)
    expect((await hook("echo", { body: "x".repeat(1024 * 1024 + 1) })).status).toBe(413)
    expect((await hook("echo", { body: "x".repeat(1024 * 1024) })).status).toBe(201)
    const failed = await hook("boom", { body: "anything" })
    expect(failed.status).toBe(502)
    expect(await failed.text()).toBe("")
  })

  it("starts a thread in its workspace from a route, when it was granted that", async () => {
    const response = await hook("start", { body: "A parcel arrived for Maya" })
    expect(response.status).toBe(200)
    const threadId = await response.text()
    expect(threadId).not.toBe("")
    const thread = await bb.api<ThreadSummary>("maya", "GET", `/api/v1/threads/${threadId}`)
    expect(thread).toMatchObject({
      id: threadId,
      workspaceId: team.id,
      private: false,
      kind: "plugin",
      createdBy: null,
    })
    const { threads } = await bb.api<{ threads: ThreadSummary[] }>(
      "maya",
      "GET",
      `/api/v1/threads?workspaceId=${team.id}`,
    )
    expect(threads.map((one) => one.id)).toContain(threadId)
    // What was posted is its first message.
    const state = await bb.follow("maya", threadId, (next) =>
      next.messages.some((message) => message.role === "user"),
    )
    expect(JSON.stringify(state.messages)).toContain("A parcel arrived for Maya")
    // What the plugin did is in the audit log, as the system's doing through the plugin: the
    // message the thread was started with. That it was called from outside is not.
    type Line = { op: string; caller: { user: string | null; via: string[] } }
    const mine = (one: Line) =>
      one.op === "threads.send" && one.caller.user === null && one.caller.via.includes("desk")
    const records = await until(async () => {
      const log = await bb.api<{ records: Line[] }>(
        "sawyer",
        "GET",
        `/api/v1/audit?workspaceId=${team.id}`,
      )
      return log.records.some(mine) ? log.records : undefined
    }, "the audit entry")
    expect(records.map((one) => one.op)).not.toContain("installed.inbound")
  })

  it("is refused a thread when its manifest does not ask for one", async () => {
    const before = await bb.api<{ threads: ThreadSummary[] }>(
      "maya",
      "GET",
      `/api/v1/threads?workspaceId=${team.id}`,
    )
    const response = await hook("start", { body: "Let me in" }, "plain")
    expect(response.status).toBe(403)
    expect(await response.text()).toContain("plain is not granted threads.create")
    const after = await bb.api<{ threads: ThreadSummary[] }>(
      "maya",
      "GET",
      `/api/v1/threads?workspaceId=${team.id}`,
    )
    expect(after.threads.length).toBe(before.threads.length)
  })

  it("is told of a thread a person starts, and not of one it started itself", async () => {
    const started = await hook("start", { body: "One the plugin starts" })
    const own = await started.text()
    const thread = await newThread(bb, "maya", { workspaceId: team.id })
    type Told = { event: string; workspaceId: string; at: number; data: Record<string, unknown> }
    const told = await until(async () => {
      const { seen } = await result<{ seen: Told[] }>(await op("maya", "seen", {}, "queries"))
      return seen.some((one) => one.data.id === thread.id) ? seen : undefined
    }, "the event")
    const event = told.find((one) => one.data.id === thread.id)!
    expect(event).toMatchObject({
      event: "threads.created",
      workspaceId: team.id,
      data: { id: thread.id, kind: thread.kind, createdBy: "maya" },
    })
    expect(typeof event.at).toBe("number")
    expect(typeof event.data.title).toBe("string")
    expect(told.map((one) => one.data.id)).not.toContain(own)
    // Hearing of threads needs a grant to read them: the plugin without one heard nothing.
    expect(await result(await op("maya", "seen", {}, "queries", "plain"))).toEqual({ seen: [] })
    // A private thread is told to nobody.
    const hidden = await newThread(bb, "maya", { workspaceId: team.id, private: true })
    expect(hidden.private).toBe(true)
    const next = await newThread(bb, "maya", { workspaceId: team.id })
    const later = await until(async () => {
      const { seen } = await result<{ seen: Told[] }>(await op("maya", "seen", {}, "queries"))
      return seen.some((one) => one.data.id === next.id) ? seen : undefined
    }, "the next event")
    expect(later.map((one) => one.data.id)).not.toContain(hidden.id)
  })

  it("answers an operation that is a thread's, beside that thread", async () => {
    const thread = await newThread(bb, "maya", { workspaceId: team.id })
    const where = await result(
      await op("maya", "where", { threadId: thread.id, input: { n: 1 } }, "queries"),
    )
    expect(where).toEqual({
      realm: "thread",
      thread: thread.id,
      workspace: null,
      by: "maya",
      input: { n: 1 },
    })
    // It needs a thread, and one of this workspace.
    expect((await op("maya", "where", {}, "queries")).status).toBe(400)
    const elsewhere = await newThread(bb, "maya")
    const other = await op("maya", "where", { threadId: elsewhere.id }, "queries")
    expect(other.status).toBe(404)
  })

  it("answers 429 once a plugin's routes were called more than 120 times in a minute", async () => {
    // Counted where the workspace runs, so nothing is unloaded in between here.
    const call = () =>
      bb.fetch(
        new Request(`http://docode.test/api/v1/hooks/${team.id}/plain/echo`, {
          method: "POST",
          body: "again",
        }),
      )
    let answered = 0
    let last = await call()
    while (last.status === 201 && answered < 200) {
      answered += 1
      last = await call()
    }
    expect(last.status).toBe(429)
    expect(await last.text()).toBe("")
    // Calls made of it earlier in this file may fall in the same minute.
    expect(answered).toBeGreaterThan(100)
    expect(answered).toBeLessThanOrEqual(120)
    // Each plugin is counted on its own.
    expect((await hook("echo", { body: "still here" })).status).toBe(201)
  })
})
