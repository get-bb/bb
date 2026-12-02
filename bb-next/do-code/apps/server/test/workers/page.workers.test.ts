// A page (`@do-code/client/page`, as the web app makes it) against the Workers runtime: over the
// Worker's operations and sockets, as the person.
import { createPage } from "@do-code/client/page"
import { visualAttachmentId } from "@do-code/protocol"
import { runInDurableObject, SELF } from "cloudflare:test"
import { beforeAll, describe, expect, it, vi } from "vitest"
import {
  bindings,
  connect,
  hostOf,
  launchInput,
  messageInput,
  ORIGIN,
  pageOf,
  seedUsers,
  textOf,
  type Frame,
} from "./page-of.ts"

beforeAll(seedUsers)
describe("who a page is for", () => {
  it("is who the gateway says is signed in, and a page nobody is signed in to makes no connection", async () => {
    expect((await pageOf("ada").signedIn())?.id).toBe("ada")
    const nobody = createPage({ ...hostOf("ada"), fetch: (request) => SELF.fetch(request) })
    expect(await nobody.signedIn()).toBeUndefined()
    expect(await nobody.hold()).toBeUndefined()
  })

  it("keeps the rows of a signed-in person only", async () => {
    const mine = (await pageOf("grace").threadRows())!
    await vi.waitFor(() => expect(mine.state().status).toBe("live"), 20_000)
    expect([...mine.state().rows.keys()]).toEqual([])
    mine.close()
    const nobody = createPage({ ...hostOf("grace"), fetch: (request) => SELF.fetch(request) })
    expect(await nobody.threadRows()).toBeUndefined()
  })
})

describe("pages an agent wrote, and a thread's previews, on Workers", () => {
  it("serves a visual and a panel under their signed links with no cookie, and lists panels and previews for who may read the thread", async () => {
    const page = pageOf("edsger")
    const socket = await connect("edsger", page)
    const threadId = "thread-with-pages"
    await (await socket.commands()).launch(launchInput(threadId, '/tool visual {"title":"T","html":"<h1>hello visual</h1>"}'))
    const thread = await socket.thread(threadId)
    const drawn = await thread.find(
      (item) => /"id":"vis_[a-z0-9]+"/.test(JSON.stringify(item.state)),
      "the visual in the thread",
    )
    const visualId = /"id":"(vis_[a-z0-9]+)"/.exec(JSON.stringify(drawn.state))![1]!
    const attachmentId = visualAttachmentId(threadId, visualId)!
    expect(attachmentId).toMatch(/^vis_[a-z0-9]+-thread-with-pages$/)

    // The link is signed by the gateway for the page, with the deployment's secret...
    const signed = await (await page.pages())!.link({ _tag: "attachment", attachmentId })
    expect(signed.url).toMatch(/^\/api\/v1\/pages\/visual\/thread-with-pages\/vis_/)
    expect(signed.expiresAt).toBeGreaterThan(Date.now())
    // ...and read by the Worker, which has the same one, as a frame asks: with no cookie.
    const served = await SELF.fetch(`${ORIGIN}${signed.url}`)
    expect(served.status).toBe(200)
    expect(served.headers.get("content-type")).toContain("text/html")
    expect(served.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/)
    expect(await served.text()).toContain("<h1>hello visual</h1>")
    // Only there: the path links had before the pages moved under /api/v1 is no page.
    const before = await SELF.fetch(`${ORIGIN}${signed.url.replace("/api/v1/", "/api/do-code/")}`)
    expect(before.status).toBe(404)
    // A link somebody changed, or one for another thread, is no link.
    const changed = new URL(`${ORIGIN}${signed.url}`)
    changed.searchParams.set("u", "linus")
    expect((await SELF.fetch(changed)).status).toBe(403)
    expect(
      (await SELF.fetch(`${ORIGIN}${signed.url.replace(threadId, "another-thread")}`))
        .status,
    ).toBe(403)

    // A panel beside the thread: listed for its reader over HTTP, each with a link of its own.
    await (await socket.commands()).send(messageInput(threadId, "pin-a-panel", '/tool panel {"action":"open","id":"notes","title":"Notes","html":"<p>pinned beside</p>"}', "queue"))
    const panelsOf = (cookie?: string) =>
      SELF.fetch(`${ORIGIN}/api/v1/pages/panels/${threadId}`, {
        headers: cookie === undefined ? {} : { cookie },
      })
    const listed = await vi.waitFor(
      async () => {
        const answer = await panelsOf("test-user=edsger")
        expect(answer.status).toBe(200)
        const { panels } = await answer.json<{ panels: Frame[] }>()
        expect(panels).toHaveLength(1)
        return panels
      },
      { timeout: 20_000, interval: 100 },
    )
    expect(listed[0]).toMatchObject({ id: "notes", title: "Notes" })
    expect(listed[0]!.url).toMatch(/^\/api\/v1\/pages\/panel\/thread-with-pages\/notes\?/)
    const panel = await SELF.fetch(`${ORIGIN}${listed[0]!.url}`)
    expect(panel.status).toBe(200)
    expect(panel.headers.get("cache-control")).toBe("no-store")
    expect(await panel.text()).toContain("<p>pinned beside</p>")
    expect((await panelsOf()).status).toBe(401)
    expect((await panelsOf("test-user=linus")).status).toBe(404)
    // Only there: the path a tab asked at before the move is no longer answered.
    const asked = await SELF.fetch(`${ORIGIN}/api/do-code/panels/${threadId}`, {
      headers: { cookie: "test-user=edsger" },
    })
    expect(asked.status).toBe(404)

    // The thread's previews, for the preview tab: none here, and nothing for a stranger.
    const previewsOf = (cookie?: string) =>
      SELF.fetch(`${ORIGIN}/api/v1/pages/previews/${threadId}`, {
        headers: cookie === undefined ? {} : { cookie },
      })
    const previews = await previewsOf("test-user=edsger")
    expect(previews.status).toBe(200)
    expect(await previews.json()).toEqual({ previews: [] })
    expect((await previewsOf()).status).toBe(401)
    expect((await previewsOf("test-user=linus")).status).toBe(404)
    socket.close()
  })
})

describe("where a person's threads live, on Workers", () => {
  const as = (user: string, method: string, path: string, body?: unknown) =>
    SELF.fetch(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: `test-user=${user}`,
        origin: ORIGIN,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  it("keeps the choice, launches a thread where its tab said, and opens a teammate's thread in the rows of who asked", async () => {
    expect((await SELF.fetch(`${ORIGIN}/api/v1/users/me/home`)).status).toBe(401)
    const made = await as("linus", "POST", "/api/v1/workspaces", { name: "Kernel" })
    expect(made.status).toBeLessThan(300)
    const team = await made.json<{ id: string }>()
    const invited = await as("linus", "POST", `/api/v1/workspaces/${team.id}/invitations`, {
      who: ["edsger@example.com"],
    })
    const { invitations } = await invited.json<{ invitations: { link: string }[] }>()
    const joined = await as(
      "edsger",
      "POST",
      `/api/v1/workspaces/invitation/${invitations[0]!.link.split("/").at(-1)}/accept`,
    )
    expect(joined.status).toBeLessThan(300)

    // The remembered choice is a row of the front's table: any isolate reads it back.
    expect(await (await as("linus", "GET", "/api/v1/users/me/home")).json()).toEqual({
      home: { workspaceId: null, private: false },
    })
    const kept = await as("linus", "PUT", "/api/v1/users/me/home", {
      workspaceId: team.id,
      private: false,
    })
    expect(kept.status).toBe(200)
    expect(await (await as("linus", "GET", "/api/v1/users/me/home")).json()).toEqual({
      home: { workspaceId: team.id, private: false },
    })
    expect(await (await as("edsger", "GET", "/api/v1/users/me/home")).json()).toEqual({
      home: { workspaceId: null, private: false },
    })

    // A launch nobody spoke for is the person's own, whatever they last chose: the last choice
    // is what a new draft is drawn with, and the tab that shows it says it when it sends.
    const linus = await connect("linus")
    await (await linus.commands()).launch(launchInput("kernel-unsaid", "nobody said where"))
    const unsaid = await (await as("linus", "GET", "/api/v1/threads/kernel-unsaid")).json<Frame>()
    expect(unsaid.workspaceId).not.toBe(team.id)

    // A launch is where its tab said, for the thread and the first message it carries: a row
    // the Worker writes and the front that launches reads.
    const say = (
      threadId: string,
      home: { workspaceId: string | null; private: boolean },
      messageId = `first-${threadId}`,
    ) => as("linus", "PUT", `/api/v1/threads/${threadId}/destination`, { ...home, messageId })
    expect((await say("kernel-shared", { workspaceId: team.id, private: false })).status).toBe(200)
    await (await linus.commands()).launch(launchInput("kernel-shared", "shared with the team"))
    const shared = await (await as("linus", "GET", "/api/v1/threads/kernel-shared")).json<Frame>()
    expect(shared).toMatchObject({ workspaceId: team.id, private: false })

    // Another tab that has the same draft said the whole team, after, for a message of its own:
    // that is not this launch's. And a place said for no message and no command is for nothing.
    expect((await say("kernel-secret", { workspaceId: team.id, private: true })).status).toBe(200)
    expect(
      (await say("kernel-secret", { workspaceId: team.id, private: false }, "first-of-another-tab"))
        .status,
    ).toBe(200)
    expect(
      (
        await as("linus", "PUT", "/api/v1/threads/kernel-own/destination", {
          workspaceId: team.id,
          private: false,
        })
      ).status,
    ).toBe(400)
    await (await linus.commands()).launch(launchInput("kernel-secret", "kept from the team"))
    await (await linus.commands()).launch(launchInput("kernel-own", "nobody else's"))
    expect(
      await (await as("linus", "GET", "/api/v1/threads/kernel-secret")).json<Frame>(),
    ).toMatchObject({ workspaceId: team.id, private: true })
    const own = await (await as("linus", "GET", "/api/v1/threads/kernel-own")).json<Frame>()
    expect(own.workspaceId).not.toBe(team.id)
    expect(await (await as("linus", "GET", "/api/v1/users/me/home")).json()).toEqual({
      home: { workspaceId: team.id, private: false },
    })

    // A teammate's thread is not in the rows until it is opened. Opening, in the page, says
    // whether it may be read; the page then subscribes to the thread, and that puts its row in
    // the page's rows.
    const edsgerPage = pageOf("edsger")
    const edsger = await connect("edsger", edsgerPage)
    const open = async (threadId: string) => (await edsgerPage.threadRows())!.open(threadId)
    const before = [...(await edsger.rows()).keys()]
    expect(before.filter((id: string) => id.startsWith("kernel-"))).toEqual([])
    expect(await open("kernel-shared")).toBe(true)
    const opened = await edsger.thread("kernel-shared")
    await opened.live()
    await edsger.rows((rows) => rows.has("kernel-shared"), "the opened thread's row")
    // A private thread they were not added to is not theirs to open, nor one that is not there.
    expect(await open("kernel-secret")).toBe(false)
    expect(await open("no-such-thread")).toBe(false)
    linus.close()
    edsger.close()
  })
})

describe("a page's front over the Worker", () => {
  it("boots, launches a thread, streams its answer, tells a second socket, and lets go of what it followed when closed", async () => {
    const first = await connect("ada")

    // Boot: the settings with the deployment's models, the sidebar.
    const settings = await first.settings()
    expect(settings.state().catalog?.models.map((model) => model.id)).toContain("echo/echo-1")
    expect(settings.state().settings.newThreadModel).toEqual({ model: "echo/echo-1" })
    expect([...(await first.rows()).keys()]).toEqual([])
    // Settings are kept in D1 (`users.saveAppSettings`) and read back.
    await settings.save({ followUp: "queue" })
    expect(settings.state().settings.followUp).toBe("queue")

    // A second page of the same person: a front and rows of its own.
    const second = await connect("ada")
    await second.rows()

    // Launch a thread with its first message.
    const threadId = "thread-on-workers"
    await (await first.commands()).launch(launchInput(threadId, "hello from workerd"))

    // The page follows the thread itself: its snapshot, then each change until the answer.
    const thread = await first.thread(threadId)
    await thread.live()
    const answered = (text: string) => (item: Frame) => textOf(item).includes(text)
    await thread.find(answered("You said: hello from workerd"), "the first answer")

    // Both pages' sidebars have the row, with the run it names.
    await first.rows(
      (rows) => rows.get(threadId)?.title === "hello from workerd",
      "the titled row on the first page",
    )
    await second.rows((rows) => rows.has(threadId), "the row on the second page")
    await second.rows(
      (rows) => typeof rows.get(threadId)?.facts?.latestRun?.id === "string",
      "the row with its run on the second page",
    )

    // A change made past the front (the gateway's own API, as the command line would) reaches
    // both sockets: each hears the workspace's actor over its own socket to it.
    const renamed = await SELF.fetch(`${ORIGIN}/api/v1/ops/threads.update`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "ada" },
      body: JSON.stringify({ threadId, title: "renamed elsewhere" }),
    })
    expect(renamed.status).toBe(200)
    const renamedRow = (rows: ReadonlyMap<string, Frame>) => rows.get(threadId)?.title === "renamed elsewhere"
    await first.rows(renamedRow, "the renamed row on the first page")
    await second.rows(renamedRow, "the renamed row on the second page")

    // A second message, sent as a command, from the other socket.
    await (await second.commands()).send(messageInput(threadId, "second-message", "and again", "auto"))
    await thread.find(answered("You said: and again"), "the second answer")
    thread.stop()

    // Each page followed the workspace over a socket of its own that the workspace's object
    // holds for hibernation. Closing the pages lets go of both.
    const { workspaces } = await (
      await SELF.fetch(`${ORIGIN}/api/v1/ops/workspaces.list`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": "ada" },
        body: "{}",
      })
    ).json<{ workspaces: { id: string }[] }>()
    const workspace = bindings.WORKSPACE.get(bindings.WORKSPACE.idFromName(workspaces[0]!.id))
    const followers = () => runInDurableObject(workspace, (_instance, state) => state.getWebSockets().length)
    expect(await followers()).toBe(2)
    first.close()
    second.close()
    await vi.waitFor(async () => expect(await followers()).toBe(0), 10_000)

    // A new page is a new front: fresh rows and snapshots, with what happened before in them.
    const again = await connect("ada")
    expect([...(await again.rows()).keys()]).toEqual([threadId])
    const threadAgain = await again.thread(threadId)
    const whole = await threadAgain.live()
    expect(textOf(whole)).toContain("You said: hello from workerd")
    expect(textOf(whole)).toContain("You said: and again")
    // One run or two: a message sent while the first run is still ending steers it.
    expect(whole.runs.length).toBeGreaterThan(0)
    expect(JSON.stringify(whole.messages)).toContain("and again")
    threadAgain.stop()
    expect((await again.settings()).state().settings.followUp).toBe("queue")

    // Another person sees none of it.
    const other = await connect("grace")
    expect([...(await other.rows()).keys()]).toEqual([])
    other.close()
    again.close()
  })
  it("follows a thread over a socket its object holds for hibernation, and is told from a snapshot by the object loaded next", async () => {
    const socket = await connect("linus")
    await socket.rows()
    const threadId = "thread-that-may-sleep"
    await (await socket.commands()).launch(launchInput(threadId, "before the sleep"))
    const thread = await socket.thread(threadId)
    await thread.live()
    await thread.find(
      (item) => JSON.stringify(item).includes("You said: before the sleep"),
      "the first answer",
    )
    const stub = bindings.THREAD.get(bindings.THREAD.idFromName(threadId))
    // The page's front follows the thread by a socket the thread's object accepted for
    // hibernation, and by no stream: nothing of the follower keeps the thread in memory.
    await vi.waitFor(async () => {
      expect(
        await runInDurableObject(stub, (_instance, state) => state.getWebSockets().length),
      ).toBe(1)
    })
    // The thread at rest is let go of, as the runtime lets go of an object nothing is asked of.
    await runInDurableObject(stub, (instance) => {
      ;(instance as unknown as { unload(): void }).unload()
    })
    expect(await runInDurableObject(stub, (_instance, state) => state.getWebSockets().length)).toBe(
      1,
    )
    await (await socket.commands()).send(messageInput(threadId, "after-the-sleep", "after the sleep", "queue"))
    // Heard on the subscription that was open all along: the thread's new object told the same socket.
    await thread.find(
      (item) => JSON.stringify(item).includes("You said: after the sleep"),
      "the answer after the thread was unloaded",
    )
    expect(thread.status()).toBe("live")
    // Letting go of the thread closes the socket, and the thread's object forgets it.
    thread.stop()
    socket.close()
    await vi.waitFor(async () => {
      expect(
        await runInDurableObject(stub, (_instance, state) => state.getWebSockets().length),
      ).toBe(0)
    })
  })

  it("takes messages while a run is at work, and queues them", async () => {
    const socket = await connect("linus")
    await socket.rows()
    const threadId = "thread-with-a-queue"
    await (await socket.commands()).launch(launchInput(threadId, '/tool bash {"command":"sleep 4"}'))
    const thread = await socket.thread(threadId)
    await thread.live()
    await thread.find(
      (item) => JSON.stringify(item.state).includes('"name":"bash"'),
      "the command at work",
    )
    const commands = await socket.commands()
    const queue = (n: number) =>
      commands.send(messageInput(threadId, `queued-${n}`, `queued ${n}`, "queue"))
    const began = Date.now()
    await queue(1)
    await queue(2)
    // Both were taken while the command was still running, not after it.
    expect(Date.now() - began).toBeLessThan(2500)
    await thread.find(
      (item) => JSON.stringify(item).includes("You said: queued 2"),
      "the last answer",
    )
    socket.close()
  })
})
