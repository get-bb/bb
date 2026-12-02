import { env, SELF } from "cloudflare:test"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { fakeBrowser, readVapid } from "../../../../packages/server/src/app/web-push-testing.ts"
import {
  encryptPayload,
  fromBase64Url,
  generateVapidKeys,
  vapidAuthorization,
} from "../../../../packages/server/src/app/web-push.ts"

const bindings = env as unknown as { DB: D1Database }
const ENDPOINT = "https://push.example.net/send/abc"

const call = (method: string, path: string, body?: unknown, user = "sawyer") =>
  SELF.fetch(`http://docode.test${path}`, {
    method,
    headers: {
      "x-test-user": user,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

/**
 * The push service: the Worker under test runs in this isolate, so what it fetches from the
 * service's address is answered here, and kept. Anything else goes where it was going.
 */
const service = {
  status: 201,
  sent: [] as Array<{ url: string; headers: Headers; body: Uint8Array }>,
}
const answers = (status: number) => {
  service.status = status
}

beforeAll(async () => {
  await bindings.DB.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  for (const id of ["sawyer", "maya"]) {
    await bindings.DB.prepare("INSERT OR IGNORE INTO user (id, name, email) VALUES (?, ?, ?)")
      .bind(id, id, `${id}@example.com`)
      .run()
  }
  const real = globalThis.fetch
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith("https://push.example.net/")) return real(input, init)
    service.sent.push({
      url,
      headers: new Headers(init?.headers),
      body: new Uint8Array(init?.body as ArrayBuffer),
    })
    return new Response(null, { status: service.status })
  })
})
afterAll(() => vi.unstubAllGlobals())

describe("push notifications, in the Workers runtime", () => {
  it("encrypts for a browser and signs for its push service with the runtime's own WebCrypto", async () => {
    const browser = await fakeBrowser()
    const { keys } = browser.subscription(ENDPOINT)
    const body = await encryptPayload(
      keys,
      new TextEncoder().encode('{"title":"Thread completed"}'),
    )
    expect(await browser.read(body)).toBe('{"title":"Thread completed"}')
    await expect((await fakeBrowser()).read(body)).rejects.toThrow()

    const vapid = await generateVapidKeys()
    const header = await vapidAuthorization(vapid, ENDPOINT, "https://code.example.com")
    expect(await readVapid(header)).toMatchObject({
      valid: true,
      key: vapid.publicKey,
      claims: { aud: "https://push.example.net", sub: "https://code.example.com" },
    })
  })

  it("keeps one key for the deployment, and a person's browser until its push service says it is gone", async () => {
    const key = async () =>
      ((await (await call("GET", "/api/v1/push/key")).json()) as { publicKey: string }).publicKey
    const first = await key()
    expect(fromBase64Url(first).length).toBe(65)
    expect(await key()).toBe(first)

    const browser = await fakeBrowser()
    const registered = await call("POST", "/api/v1/push/devices", {
      subscription: browser.subscription(ENDPOINT),
    })
    expect(registered.status).toBe(200)
    const devices = () =>
      bindings.DB.prepare("SELECT endpoint, user_id FROM docode_push_devices").all()
    expect((await devices()).results).toEqual([{ endpoint: ENDPOINT, user_id: "sawyer" }])

    const tried = async (user = "sawyer") =>
      (await (await call("POST", "/api/v1/push/test", { endpoint: ENDPOINT }, user)).json()) as {
        sent: boolean
      }
    // Somebody else's browser is not theirs to try: nothing is sent.
    expect(await tried("maya")).toEqual({ sent: false })
    expect(service.sent).toEqual([])
    answers(201)
    expect(await tried()).toEqual({ sent: true })
    // What the service was sent is for that browser alone, and signed with the deployment's key.
    const [request] = service.sent
    expect(request!.url).toBe(ENDPOINT)
    expect(JSON.parse(await browser.read(request!.body))).toEqual({
      title: "Do Code",
      body: "Notifications are on. This is what one looks like.",
      threadId: null,
    })
    expect(await readVapid(request!.headers.get("authorization")!)).toMatchObject({
      valid: true,
      key: first,
      claims: { aud: "https://push.example.net" },
    })
    // A push service that only failed is tried again another time.
    answers(500)
    expect(await tried()).toEqual({ sent: false })
    expect((await devices()).results).toHaveLength(1)
    // One that no longer knows the browser never will: the browser is forgotten.
    answers(410)
    expect(await tried()).toEqual({ sent: false })
    expect((await devices()).results).toEqual([])
    expect(await tried()).toEqual({ sent: false })
  })

  it("tells a person's browser that their thread is done, from the thread's own object", async () => {
    const browser = await fakeBrowser()
    await call("POST", "/api/v1/push/devices", { subscription: browser.subscription(ENDPOINT) })
    answers(201)
    service.sent.length = 0
    // Nobody is looking: no socket is open, and nothing says anyone is in front of the app.
    const response = await call("POST", "/api/v1/threads", { text: "Tidy the changelog" })
    expect(response.status).toBeLessThan(300)
    const thread = (await response.json()) as { id: string }
    await expect.poll(() => service.sent.length, { timeout: 20_000, interval: 100 }).toBe(1)
    const title = (
      (await bindings.DB.prepare("SELECT title FROM docode_threads WHERE id = ?")
        .bind(thread.id)
        .first()) as {
        title: string
      }
    ).title
    expect(JSON.parse(await browser.read(service.sent[0]!.body))).toEqual({
      title: "Thread completed",
      body: title,
      threadId: thread.id,
    })
    // Said once: the thread at rest tells its facts again and again without it being news.
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(service.sent).toHaveLength(1)
    await call("POST", "/api/v1/push/devices/forget", { endpoint: ENDPOINT })
  })

  it("takes only a browser's subscription, at an address a server may post to, and forgets one at its person's word", async () => {
    const browser = await fakeBrowser()
    const register = async (subscription: unknown, user = "sawyer") =>
      (await call("POST", "/api/v1/push/devices", { subscription }, user)).status
    expect(await register({ endpoint: ENDPOINT })).toBe(400)
    expect(await register(browser.subscription("https://127.0.0.1/send"))).toBe(400)
    expect(await register(browser.subscription("http://push.example.net/send/abc"))).toBe(400)
    expect(await register(browser.subscription(ENDPOINT))).toBe(200)
    const count = async () =>
      (
        (await bindings.DB.prepare("SELECT COUNT(*) AS n FROM docode_push_devices").first()) as {
          n: number
        }
      ).n
    expect(await count()).toBe(1)
    // Not somebody else's to turn off.
    expect(
      (await call("POST", "/api/v1/push/devices/forget", { endpoint: ENDPOINT }, "maya")).status,
    ).toBe(200)
    expect(await count()).toBe(1)
    expect((await call("POST", "/api/v1/push/devices/forget", { endpoint: ENDPOINT })).status).toBe(
      200,
    )
    expect(await count()).toBe(0)
    // And not for someone who is not signed in at all.
    expect(
      (
        await SELF.fetch("http://docode.test/api/v1/push/devices", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subscription: browser.subscription(ENDPOINT) }),
        })
      ).status,
    ).toBe(401)
  })
})
