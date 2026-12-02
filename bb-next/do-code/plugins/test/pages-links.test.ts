// What an app frames, read from a deployment with the built-in plugins: the `pages` operations
// (panels, plugins' pages, previews, each with a link) and what a link serves, with no cookie,
// at `/api/v1/pages/...` and at the paths these had before they moved under /api/v1.
import { personalWorkspaceId, type ThreadState } from "@do-code/protocol"
import { imageAttachmentId, linkSecret, pageLinkFor, UPLOAD_LINK_THREAD, uploadKey } from "@do-code/server"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { PAGE_CONTENT_POLICY } from "../pages/contract.ts"
import { type Bb, callTool, deployment, newThread, settled } from "./helpers.ts"

const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`
type Row = { id: string; url: string | null; expiresAt: number }
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

let bb: Bb
let threadId: string
beforeAll(async () => {
  bb = await deployment()
  await bb.person("eve")
  threadId = (await newThread(bb)).id
})
afterAll(() => bb.close())

/** What a link serves, asked with no session at all, as a frame or an `<img>` asks. */
const open = (url: string, init?: RequestInit) =>
  bb.fetch(new Request(new URL(url, "http://docode.test"), init))
const linkFor = async (kind: Parameters<typeof pageLinkFor>[1]["kind"], thread: string, id: string, userId = "sawyer") =>
  (await pageLinkFor(linkSecret(bb.platform), { kind, threadId: thread, id, userId })).url

describe("the panels beside a thread", () => {
  it("are listed with a link each, which serves the panel's page with no cookie and is never kept", async () => {
    await callTool(bb, threadId, "panel", { action: "open", id: "checklist", title: "Checklist", html: page("<li>one</li>") })
    const { panels } = await bb.api<{ panels: (Row & { title: string })[] }>(
      "sawyer",
      "GET",
      `/api/v1/pages/panels/${threadId}`,
    )
    expect(panels).toHaveLength(1)
    expect(panels[0]).toMatchObject({ id: "checklist", title: "Checklist" })
    expect(panels[0]!.url).toMatch(new RegExp(`^/api/v1/pages/panel/${threadId}/checklist\\?u=sawyer&e=\\d+&s=`))
    const served = await open(panels[0]!.url!)
    expect(served.status).toBe(200)
    expect(served.headers.get("content-security-policy")).toBe(PAGE_CONTENT_POLICY)
    expect(served.headers.get("cache-control")).toBe("no-store")
    expect(await served.text()).toContain("<li>one</li>")
  })

  it("are not told to someone who may not read the thread, and not answered where a tab asked before", async () => {
    expect((await bb.request("eve", "GET", `/api/v1/pages/panels/${threadId}`)).status).toBe(404)
    expect((await bb.request(null, "GET", `/api/v1/pages/panels/${threadId}`)).status).toBe(401)
    expect((await bb.request("sawyer", "GET", `/api/do-code/panels/${threadId}`)).status).toBe(404)
  })
})

describe("a page under its link", () => {
  it("serves a visual as the person the link names", async () => {
    const { call } = await callTool(bb, threadId, "visual", { title: "Chart", html: page("<h1>chart</h1>") })
    const id = (call.details as { visual: { id: string } }).visual.id
    const url = await linkFor("visual", threadId, id)
    const served = await open(url)
    expect(served.status).toBe(200)
    expect(served.headers.get("cache-control")).toMatch(/^private, max-age=\d+$/)
    expect(await served.text()).toContain("<h1>chart</h1>")
    // Signed for somebody who may not read the thread, a good link serves nothing.
    expect((await open(await linkFor("visual", threadId, id, "eve"))).status).toBe(404)
    const forged = new URL(url, "http://docode.test")
    forged.searchParams.set("u", "eve")
    expect((await open(forged.pathname + forged.search)).status).toBe(403)
  })

  it("serves a picture of a message and an upload that waits for its message", async () => {
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text: "look",
      requestId: "picture-message",
      messageId: "msg-picture",
      images: [{ mimeType: "image/png", data: PNG }],
    })
    await bb.follow("sawyer", threadId, (state: ThreadState) =>
      settled(state) && state.messages.some((one) => one.clientId === "msg-picture" || one.id === "msg-picture"),
    )
    const picture = await open(await linkFor("image", threadId, imageAttachmentId(threadId, "msg-picture", 0)!))
    expect(picture.status).toBe(200)
    expect(picture.headers.get("content-type")).toBe("image/png")
    expect(Buffer.from(await picture.arrayBuffer()).toString("base64")).toBe(PNG)

    const upload = `u${"ab".repeat(16)}`
    await bb.platform.uploads.put(uploadKey("sawyer", upload), new Uint8Array([1, 2, 3]), { contentType: "video/mp4" })
    const waiting = await open(await linkFor("upload", UPLOAD_LINK_THREAD, upload))
    expect(waiting.status).toBe(200)
    expect([...new Uint8Array(await waiting.arrayBuffer())]).toEqual([1, 2, 3])
    expect((await open(await linkFor("upload", UPLOAD_LINK_THREAD, upload, "eve"))).status).toBe(404)
  })
})

describe("a large file under its link", () => {
  it("is served whole and by range from a thread and from an upload, read a piece at a time", async () => {
    const size = 3 * 1024 * 1024 + 4321
    const bytes = Uint8Array.from({ length: size }, (_, at) => at % 253)
    const id = `u${"cd".repeat(16)}`
    await bb.platform.uploads.put(uploadKey("sawyer", id), bytes, { contentType: "video/mp4" })
    const waiting = await open(await linkFor("upload", UPLOAD_LINK_THREAD, id))
    expect(waiting.headers.get("content-length")).toBe(String(size))
    expect(new Uint8Array(await waiting.arrayBuffer())).toEqual(bytes)

    const thread = await newThread(bb)
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "a clip",
      requestId: "large-file",
      files: [{ id, name: "clip.mp4", mimeType: "video/mp4", size }],
    })
    await bb.follow("sawyer", thread.id, settled)
    const url = await linkFor("file", thread.id, id)
    const whole = await open(url)
    expect(whole.status).toBe(200)
    expect(whole.headers.get("content-length")).toBe(String(size))
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes)
    const start = 1024 * 1024 - 10
    const end = 2 * 1024 * 1024 + 10
    const piece = await open(url, { headers: { range: `bytes=${start}-${end}` } })
    expect(piece.status).toBe(206)
    expect(piece.headers.get("content-range")).toBe(`bytes ${start}-${end}/${size}`)
    expect(new Uint8Array(await piece.arrayBuffer())).toEqual(bytes.slice(start, end + 1))
    // HEAD says what it is, as a player asks first.
    const head = await open(url, { method: "HEAD" })
    expect(head.headers.get("content-length")).toBe(String(size))
  })
})

describe("the pages of installed plugins", () => {
  it("are listed for the sidebar and for a thread's tabs, each with a link that serves it with its bridge", async () => {
    const workspaceId = personalWorkspaceId("sawyer")
    const installed = await bb.request("sawyer", "PUT", "/api/v1/installed/tally", {
      workspaceId,
      manifest: {
        id: "tally",
        name: "Tally",
        permissions: { egress: ["img.example.com"] },
        contributes: {
          ui: [
            { slot: "sidePanel.tab", id: "tab", label: "Tally tab", frame: "./panel.html" },
            { slot: "nav.item", id: "nav", label: "Tally", icon: "ChartColumn", frame: "./panel.html" },
          ],
        },
      },
      frames: { "panel.html": page("<p>tally</p>") },
    })
    expect(installed.status).toBe(200)
    const sidebar = await bb.api<{ pages: (Row & { workspaceId: string; pluginId: string; title: string })[] }>(
      "sawyer",
      "GET",
      "/api/v1/pages/plugins",
    )
    expect(sidebar.pages).toMatchObject([{ workspaceId, pluginId: "tally", id: "nav", title: "Tally", icon: "ChartColumn" }])
    const tabs = await bb.api<{ pages: Row[] }>("sawyer", "GET", `/api/v1/pages/plugins?threadId=${threadId}`)
    expect(tabs.pages.map((one) => one.id)).toEqual(["tab"])
    const served = await open(tabs.pages[0]!.url!)
    expect(served.status).toBe(200)
    expect(served.headers.get("content-security-policy")).toContain("img-src data: blob: https://img.example.com")
    const html = await served.text()
    expect(html).toContain('window.bb = { request: ask("request"), host: ask("host"), subscribe }')
    expect(html).toContain("<p>tally</p>")

    // Somebody else has none of sawyer's own, and no tabs of a thread they may not read.
    expect((await bb.api<{ pages: Row[] }>("eve", "GET", "/api/v1/pages/plugins")).pages).toEqual([])
    expect((await bb.request("eve", "GET", `/api/v1/pages/plugins?threadId=${threadId}`)).status).toBe(404)
    // Nor does a link signed for them serve sawyer's plugin's page.
    expect((await open(await linkFor("plugin", workspaceId, "tally/panel.html", "eve"))).status).toBe(404)
  })
})

describe("a thread's previews", () => {
  it("are none where it tracked none, and nobody else's to ask for", async () => {
    expect(await bb.api("sawyer", "GET", `/api/v1/pages/previews/${threadId}`)).toEqual({ previews: [] })
    expect((await bb.request("eve", "GET", `/api/v1/pages/previews/${threadId}`)).status).toBe(404)
  })
})
