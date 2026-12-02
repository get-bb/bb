// Pages under a link: how a link is signed and read, how what it names is served, and the pieces
// the `pages` operations are made of. What a deployment reads for a link, and the operations
// themselves, are tested with the built-in plugins (plugins/test/pages-links.test.ts).
import type { Manifest } from "@do-code/plugin"
import { describe, expect, it } from "vitest"
import {
  bytesFile,
  FILE_PIECE_BYTES,
  type StoredFile,
  fileResponse,
  imageAttachmentId,
  imageOfAttachmentId,
  type InstalledPlugin,
  mediaPlaceOf,
  PAGE_LINK_TTL_MS,
  type PageLink,
  type PageReads,
  pageLinkFor,
  PLUGIN_PAGE_BRIDGE,
  pluginPagesOf,
  pluginTabsFollowThread,
  readPageLink,
  servePage,
  signPageLink,
  UPLOAD_LINK_THREAD,
  whenHolds,
  type WhenThread,
} from "../src/pages.ts"

const SECRET = "a secret of the deployment"
const NOW = 1_800_000_000_000
const ORIGIN = "http://do.code"
const POLICY = "sandbox allow-scripts; default-src 'none'"

const link: PageLink = {
  kind: "visual",
  threadId: "thr:1.a",
  id: "vis_abcdefghij",
  userId: "ada",
  expiresAt: NOW + 60_000,
}
const urlOf = (path: string) => new URL(path, ORIGIN)

describe("a signed link to a page", () => {
  it("reads back as what was signed, until it runs out", async () => {
    const path = await signPageLink(SECRET, link)
    expect(path.startsWith("/api/v1/pages/visual/thr%3A1.a/vis_abcdefghij?")).toBe(true)
    expect(await readPageLink(SECRET, urlOf(path), NOW)).toEqual(link)
    expect(await readPageLink(SECRET, urlOf(path), link.expiresAt - 1)).toEqual(link)
    expect(await readPageLink(SECRET, urlOf(path), link.expiresAt)).toBeUndefined()
  })

  it("is no link under any other path", async () => {
    const path = await signPageLink(SECRET, link)
    const before = path.replace("/api/v1/pages/", "/api/do-code/pages/")
    expect(await readPageLink(SECRET, urlOf(before), NOW)).toBeUndefined()
    expect(
      await readPageLink(SECRET, urlOf(path.replace("/api/v1/pages/", "/api/v1/other/")), NOW),
    ).toBeUndefined()
  })

  it("is refused once any part of it was changed", async () => {
    const path = await signPageLink(SECRET, link)
    const changed = (change: (url: URL) => void) => {
      const url = urlOf(path)
      change(url)
      return readPageLink(SECRET, url, NOW)
    }
    // A later expiry, another person, another page, another thread, the other kind.
    expect(
      await changed((url) => url.searchParams.set("e", String(link.expiresAt + 1))),
    ).toBeUndefined()
    expect(await changed((url) => url.searchParams.set("u", "eve"))).toBeUndefined()
    expect(
      await changed(
        (url) => (url.pathname = url.pathname.replace("vis_abcdefghij", "vis_zzzzzzzzzz")),
      ),
    ).toBeUndefined()
    expect(
      await changed((url) => (url.pathname = url.pathname.replace("thr%3A1.a", "thr%3A2.a"))),
    ).toBeUndefined()
    expect(
      await changed((url) => (url.pathname = url.pathname.replace("/visual/", "/panel/"))),
    ).toBeUndefined()
    expect(await changed((url) => url.searchParams.set("s", "AAAA"))).toBeUndefined()
    expect(await changed((url) => url.searchParams.delete("s"))).toBeUndefined()
    expect(await changed((url) => url.searchParams.set("s", "not base64!"))).toBeUndefined()
  })

  it("is refused under another secret, and none is made or read with no secret", async () => {
    const path = await signPageLink(SECRET, link)
    expect(await readPageLink("another secret", urlOf(path), NOW)).toBeUndefined()
    expect(await readPageLink("", urlOf(path), NOW)).toBeUndefined()
    await expect(signPageLink("", link)).rejects.toThrow()
  })

  it("cannot be made for a field that would run into the next", async () => {
    await expect(signPageLink(SECRET, { ...link, id: "a\nb" })).rejects.toThrow()
    await expect(signPageLink(SECRET, { ...link, userId: "" })).rejects.toThrow()
  })
})

/** An upload's id, and what was uploaded: ten bytes. */
const UPLOAD = `u${"0123456789abcdef".repeat(2)}`
const CLIP = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
const PICTURE = imageAttachmentId("thr1", "msg-1", 0)!

/**
 * One thread, `thr1`, that ada reads and eve does not, with a visual, a panel, a picture, a file,
 * a picture on a machine, and an upload of ada's; and a plugin's page in `team1`.
 */
function world() {
  const readers = new Set(["ada"])
  const asked: PageLink[] = []
  const theirs = (named: PageLink) => readers.has(named.userId)
  const reads: PageReads = {
    page: async (named) => {
      asked.push(named)
      if (!theirs(named)) return undefined
      if (named.kind === "plugin") {
        return named.threadId === "team1" && named.id === "word-count/pages/tally.html"
          ? { html: `${PLUGIN_PAGE_BRIDGE}<p>tally</p>`, contentSecurityPolicy: `${POLICY}; img-src https://img.example.com` }
          : undefined
      }
      if (named.threadId !== "thr1") return undefined
      if (named.kind === "visual" && named.id === "vis_abcdefghij") {
        return { html: "<h1>hello visual</h1>", contentSecurityPolicy: POLICY }
      }
      if (named.kind === "panel" && named.id === "p1") {
        return { html: "<ul><li>one</li></ul>", contentSecurityPolicy: POLICY }
      }
      return undefined
    },
    image: async (named) => {
      asked.push(named)
      return theirs(named) && named.id === PICTURE ? bytesFile(CLIP, "image/png") : undefined
    },
    file: async (named) => {
      asked.push(named)
      if (!theirs(named)) return undefined
      if (named.kind === "upload" && named.id === UPLOAD) return bytesFile(CLIP, "video/mp4")
      if (named.kind === "file" && named.threadId === "thr1" && named.id === UPLOAD) {
        return bytesFile(CLIP, "video/mp4", "clip one.mp4")
      }
      return undefined
    },
    media: async (named) => {
      asked.push(named)
      if (named.threadId !== "thr1" || !theirs(named)) return undefined
      return mediaPlaceOf(named.threadId, named.id)?.path === "/tmp/shot.png"
        ? bytesFile(CLIP, "image/png", "shot.png")
        : undefined
    },
  }
  let now = NOW
  const serve = (url: URL | string, init?: RequestInit) =>
    servePage(new Request(new URL(url, ORIGIN), init), {
      secret: SECRET,
      reads,
      decoratePage: (html) => `<!--the app's bootstrap-->${html}`,
      now: () => now,
    }).then((response) => {
      if (response === undefined) throw new Error("not a page's path")
      return response
    })
  /** A link signed for ada, as the `pages` operations make them for the page. */
  const linkFor = async (kind: PageLink["kind"], threadId: string, id: string, userId = "ada") =>
    (await pageLinkFor(SECRET, { kind, threadId, id, userId }, now)).url
  return { readers, asked, serve, linkFor, later: (ms: number) => (now += ms) }
}

describe("a page under its link", () => {
  it("serves a visual as the app frames it, under the backend's policy, with no cookie", async () => {
    const { serve, linkFor, asked } = world()
    const response = await serve(await linkFor("visual", "thr1", "vis_abcdefghij"))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(response.headers.get("content-security-policy")).toBe(POLICY)
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(response.headers.get("cache-control")).toBe(`private, max-age=${PAGE_LINK_TTL_MS / 1000}`)
    expect(await response.text()).toBe("<!--the app's bootstrap--><h1>hello visual</h1>")
    // It was read as the person who asked for the link.
    expect(asked).toEqual([
      { kind: "visual", threadId: "thr1", id: "vis_abcdefghij", userId: "ada", expiresAt: NOW + PAGE_LINK_TTL_MS },
    ])
  })

  it("serves a panel's page, which the browser never keeps, and a plugin's page with its bridge", async () => {
    const { serve, linkFor } = world()
    const panel = await serve(await linkFor("panel", "thr1", "p1"))
    expect(panel.headers.get("cache-control")).toBe("no-store")
    expect(await panel.text()).toContain("<li>one</li>")
    const plugin = await serve(await linkFor("plugin", "team1", "word-count/pages/tally.html"))
    expect(plugin.headers.get("content-security-policy")).toContain("https://img.example.com")
    expect(plugin.headers.get("cache-control")).toBe("no-store")
    const html = await plugin.text()
    expect(html).toContain('window.bb = { request: ask("request"), host: ask("host"), subscribe }')
    expect(html).toContain("<p>tally</p>")
    // A link to another page of the plugin is not one that was signed.
    const other = new URL(await linkFor("plugin", "team1", "word-count/pages/tally.html"), ORIGIN)
    other.pathname = other.pathname.replace("tally.html", "other.html")
    expect((await serve(other)).status).toBe(403)
  })

  it("is refused when the link is not ours or has run out, and nothing is read for it", async () => {
    const { serve, linkFor, asked, later } = world()
    const url = new URL(await linkFor("visual", "thr1", "vis_abcdefghij"), ORIGIN)
    const forged = new URL(url)
    forged.searchParams.set("u", "eve")
    expect((await serve(forged)).status).toBe(403)
    expect((await serve("/api/v1/pages/visual/thr1/vis_abcdefghij")).status).toBe(403)
    expect((await serve(url, { method: "POST" })).status).toBe(405)
    later(PAGE_LINK_TTL_MS)
    expect((await serve(url)).status).toBe(403)
    expect(asked).toEqual([])
  })

  it("is gone for a person who may no longer read the thread, though the link is still good", async () => {
    const { serve, linkFor, readers } = world()
    const url = await linkFor("visual", "thr1", "vis_abcdefghij")
    readers.delete("ada")
    const response = await serve(url)
    expect(response.status).toBe(404)
    expect(response.headers.get("content-type")).toContain("text/plain")
  })

  it("is no page for any other path", async () => {
    const response = await servePage(new Request(`${ORIGIN}/api/v1/pages/panels/thr1`), {
      secret: SECRET,
      reads: world() as never,
    })
    expect(response).toBeUndefined()
  })
})

describe("a picture, a file and an upload under a link", () => {
  it("serves a picture of a message, kept by the browser for as long as the link lasts", async () => {
    const { serve, linkFor } = world()
    const response = await serve(await linkFor("image", "thr1", PICTURE))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("image/png")
    expect(response.headers.get("cache-control")).toBe(`private, max-age=${PAGE_LINK_TTL_MS / 1000}`)
    expect(imageOfAttachmentId(PICTURE)).toEqual({ threadId: "thr1", messageId: "msg-1", index: 0 })
  })

  it("serves a thread's file as it is to whoever may read the thread, a piece at a time when asked", async () => {
    const { serve, linkFor, readers } = world()
    const url = await linkFor("file", "thr1", UPLOAD)
    const whole = await serve(url)
    expect(whole.status).toBe(200)
    expect(whole.headers.get("content-type")).toBe("video/mp4")
    expect(whole.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''clip%20one.mp4")
    expect(whole.headers.get("accept-ranges")).toBe("bytes")
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(CLIP)

    const piece = await serve(url, { headers: { range: "bytes=2-5" } })
    expect(piece.status).toBe(206)
    expect(piece.headers.get("content-range")).toBe("bytes 2-5/10")
    expect(new Uint8Array(await piece.arrayBuffer())).toEqual(CLIP.subarray(2, 6))
    expect((await serve(url, { headers: { range: "bytes=-3" } })).headers.get("content-range")).toBe("bytes 7-9/10")
    expect((await serve(url, { headers: { range: "bytes=8-" } })).headers.get("content-range")).toBe("bytes 8-9/10")
    expect((await serve(url, { headers: { range: "bytes=10-" } })).status).toBe(416)

    readers.delete("ada")
    expect((await serve(url)).status).toBe(404)
  })

  it("serves an upload that waits for its message to its uploader", async () => {
    const { serve, linkFor } = world()
    const response = await serve(await linkFor("upload", UPLOAD_LINK_THREAD, UPLOAD))
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(CLIP)
  })

  it("serves a picture on a machine, kept only for a moment, and not once the reader may not read", async () => {
    const { serve, linkFor, readers } = world()
    const url = await linkFor("media", "thr1", "/tmp/shot.png")
    const response = await serve(url)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("image/png")
    expect(response.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''shot.png")
    // The file may be written again under the same name.
    expect(response.headers.get("cache-control")).toBe("private, max-age=60")
    expect((await serve(await linkFor("media", "thr1", "/tmp/none.png"))).status).toBe(404)
    const forged = url.replace("shot.png", "other.png")
    expect((await serve(forged)).status).toBe(403)
    readers.delete("ada")
    expect((await serve(url)).status).toBe(404)
  })

  it("reads a path the client joined to the thread's place on the machine the place names", () => {
    expect(mediaPlaceOf("thr1", "/tmp/shot.png")).toEqual({ path: "/tmp/shot.png" })
    expect(mediaPlaceOf("thr1", "dc://thr1/bee/home/ada/app/shots/one.PNG")).toEqual({
      machine: "bee",
      path: "/home/ada/app/shots/one.PNG",
    })
    // A place that is the machine's home.
    expect(mediaPlaceOf("thr1", "dc://thr1/my%20box/~/shot.jpg")).toEqual({
      machine: "my box",
      path: "~/shot.jpg",
    })
    expect(mediaPlaceOf("thr1", "dc://thr2/bee/tmp/shot.png")).toBeUndefined()
  })

  it("reads a large file a piece at a time as it is sent, and none of it for HEAD", async () => {
    const size = 3 * FILE_PIECE_BYTES + 12_345
    const pieces: number[] = []
    const file: StoredFile = {
      size,
      read: async (start, end) => {
        pieces.push(end - start + 1)
        const bytes = new Uint8Array(end - start + 1)
        for (let at = 0; at < bytes.length; at++) bytes[at] = (start + at) % 251
        return bytes
      },
      mimeType: "video/mp4",
    }
    const whole = fileResponse(file, null, 60)
    expect(pieces).toEqual([])
    expect(whole.headers.get("content-length")).toBe(String(size))
    const body = new Uint8Array(await whole.arrayBuffer())
    expect(body.length).toBe(size)
    expect(body.every((byte, at) => byte === at % 251)).toBe(true)
    expect(Math.max(...pieces)).toBeLessThanOrEqual(FILE_PIECE_BYTES)
    pieces.length = 0
    const range = fileResponse(file, `bytes=1000-${2 * FILE_PIECE_BYTES + 999}`, 60)
    expect(range.status).toBe(206)
    const ranged = new Uint8Array(await range.arrayBuffer())
    expect(ranged.length).toBe(2 * FILE_PIECE_BYTES)
    expect(ranged[0]).toBe(1000 % 251)
    expect(pieces).toEqual([FILE_PIECE_BYTES, FILE_PIECE_BYTES])
  })

  it("only ever hands over as a download what could run in the app's origin", () => {
    const page = fileResponse(bytesFile(CLIP, "text/html; charset=utf-8", "a.html"), null, 60)
    expect(page.headers.get("content-type")).toBe("application/octet-stream")
    expect(page.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''a.html")
    expect(page.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox")
    expect(page.headers.get("x-content-type-options")).toBe("nosniff")
    const drawing = fileResponse(bytesFile(CLIP, "image/svg+xml"), null, 60)
    expect(drawing.headers.get("content-disposition")).toBe("attachment")
    expect(fileResponse(bytesFile(CLIP, "image/png"), null, 60).headers.get("content-disposition")).toBe("inline")
  })
})

/** An installed plugin with a tab, a sidebar entry that is a page, and one that is a request. */
const wordCount: InstalledPlugin = {
  id: "word-count",
  hash: "h1",
  hasCode: true,
  frames: ["pages/tally.html"],
  manifest: {
    id: "word-count",
    name: "Word count",
    contributes: {
      ui: [
        { slot: "sidePanel.tab", id: "tally", label: "Word tally", frame: "./pages/tally.html" },
        { slot: "sidePanel.tab", id: "lost", label: "Lost", frame: "./not-installed.html" },
        { slot: "nav.item", id: "all", label: "Tally", icon: "ChartColumn", frame: "./pages/tally.html", badge: "unread" },
        { slot: "nav.item", id: "reset", label: "Reset", run: "reset" },
        { slot: "thread.action", id: "reset", label: "Reset tally", run: "reset" },
      ],
    },
  } as unknown as Manifest,
}

describe("the pages of installed plugins", () => {
  it("are the manifest's pages for the slot asked for, and only those whose file was installed", () => {
    expect(pluginPagesOf(wordCount, "team1", "sidePanel.tab")).toEqual([
      {
        workspaceId: "team1",
        pluginId: "word-count",
        plugin: "Word count",
        id: "tally",
        title: "Word tally",
        icon: null,
        file: "pages/tally.html",
        hash: "h1",
        hasCode: true,
      },
    ])
    // A sidebar entry that sends a request has no page to open. One that has a page carries
    // its badge, the operation the app asks for its count.
    expect(pluginPagesOf(wordCount, "team1", "nav.item")).toEqual([
      expect.objectContaining({ id: "all", icon: "ChartColumn", badge: "unread" }),
    ])
  })

  it("leave out a tab whose `when` does not hold for the thread, and list a sidebar entry whatever its `when`", () => {
    const entry = (slot: string, id: string, when: object) => ({
      slot,
      id,
      label: id,
      frame: "./pages/tally.html",
      when,
    })
    const plugin = {
      ...wordCount,
      manifest: {
        id: "word-count",
        contributes: {
          ui: [
            { slot: "sidePanel.tab", id: "always", frame: "./pages/tally.html" },
            entry("sidePanel.tab", "chats", { threadKind: "chat" }),
            entry("sidePanel.tab", "subs", { threadKind: ["sub", "schedule"] }),
            entry("sidePanel.tab", "resting", { status: ["idle", "error"] }),
            entry("sidePanel.tab", "shared", { threadKind: "chat", private: false }),
            entry("nav.item", "nav", { threadKind: "sub" }),
          ],
        },
      } as unknown as Manifest,
    }
    const tabs = (thread: WhenThread) =>
      pluginPagesOf(plugin, "team1", "sidePanel.tab", thread).map((page) => page.id)
    expect(tabs({ kind: "chat", status: "idle", private: false })).toEqual([
      "always",
      "chats",
      "resting",
      "shared",
    ])
    expect(tabs({ kind: "chat", status: "working", private: true })).toEqual(["always", "chats"])
    expect(tabs({ kind: "schedule", status: "error", private: false })).toEqual([
      "always",
      "subs",
      "resting",
    ])
    // The sidebar's list is made beside no thread, so there is nothing to compare with.
    expect(pluginPagesOf(plugin, "team1", "nav.item").map((page) => page.id)).toEqual(["nav"])
    // A tab with a `when` makes the list one of the thread's; a `nav.item`'s does not.
    expect(pluginTabsFollowThread(plugin)).toBe(true)
    expect(pluginTabsFollowThread(wordCount)).toBe(false)
    const navOnly = { ...plugin, manifest: { ...plugin.manifest, contributes: { ui: [entry("nav.item", "nav", { threadKind: "sub" })] } } as unknown as Manifest }
    expect(pluginTabsFollowThread(navOnly)).toBe(false)
  })

  it("a `when` holds when every field given matches, a list matching any of its values", () => {
    const thread: WhenThread = { kind: "chat", status: "waiting", private: true }
    expect(whenHolds(undefined, thread)).toBe(true)
    expect(whenHolds({}, thread)).toBe(true)
    expect(whenHolds({ threadKind: "chat", status: "waiting", private: true }, thread)).toBe(true)
    expect(whenHolds({ status: ["idle", "waiting"] }, thread)).toBe(true)
    expect(whenHolds({ status: ["idle", "working"] }, thread)).toBe(false)
    expect(whenHolds({ threadKind: "chat", private: false }, thread)).toBe(false)
    expect(whenHolds({ threadKind: "plugin" }, thread)).toBe(false)
  })
})
