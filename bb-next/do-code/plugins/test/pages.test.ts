import type { ThreadEvent, ThreadPanel, ThreadState } from "@do-code/protocol"
import { reduceThread } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { MAX_PAGE_BYTES, MAX_PANELS, PAGE_CONTENT_POLICY } from "../pages/contract.ts"
import { pageProblem } from "../pages/server.ts"
import { type Bb, callTool, deployment, newThread } from "./helpers.ts"

const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`
const stateOf = (bb: Bb, threadId: string, as = "sawyer") =>
  bb.api<ThreadState>(as, "GET", `/api/v1/threads/${threadId}/state`)

describe("a visual: a page in the timeline", () => {
  let bb: Bb
  beforeAll(async () => {
    bb = await deployment()
  })
  afterAll(() => bb.close())

  it("keeps the page with the thread and says in the call's details which page it is", async () => {
    const thread = await newThread(bb)
    const html = page("<svg width='10' height='10'></svg>")
    const { call } = await callTool(bb, thread.id, "visual", {
      title: "  Signups\n by week ",
      html,
    })
    expect(call.status).toBe("done")
    const details = call.details as { visual: { id: string; title: string; height: number } }
    expect(details.visual).toMatchObject({ title: "Signups by week", height: 480 })
    expect(details.visual.id).toMatch(/^vis_[a-z0-9]{12}$/)

    // The page is the agent's own document, with the policy to show it under, and it is still
    // there for someone who opens the thread later.
    const kept = await bb.api<{ html: string; title: string; contentSecurityPolicy: string }>(
      "sawyer",
      "GET",
      `/api/v1/visuals/${thread.id}/${details.visual.id}`,
    )
    expect(kept.html).toBe(html)
    expect(kept.title).toBe("Signups by week")
    expect(kept.contentSecurityPolicy).toBe(PAGE_CONTENT_POLICY)
    expect(kept.contentSecurityPolicy).toContain("default-src 'none'")
    expect(kept.contentSecurityPolicy).not.toContain("connect-src")
    expect(kept.contentSecurityPolicy).not.toContain("https:")
    const again = (await stateOf(bb, thread.id)).messages
      .flatMap((message) => message.parts)
      .find((part) => part.type === "tool" && part.name === "visual")
    expect(again).toMatchObject({ details: { visual: { id: details.visual.id } } })
    const { visuals } = await bb.api<{ visuals: { id: string }[] }>(
      "sawyer",
      "GET",
      `/api/v1/visuals/${thread.id}`,
    )
    expect(visuals.map((visual) => visual.id)).toEqual([details.visual.id])
  })

  it("keeps a height the agent names within what a frame can be", async () => {
    const thread = await newThread(bb)
    const tall = await callTool(bb, thread.id, "visual", {
      title: "t",
      html: page("x"),
      height: 9000,
    })
    expect(tall.call.details).toMatchObject({ visual: { height: 2000 } })
  })

  it("refuses an empty page, and one with no title", async () => {
    const thread = await newThread(bb)
    const empty = await callTool(bb, thread.id, "visual", { title: "Empty", html: "  " })
    expect(empty.call.status).toBe("error")
    const untitled = await callTool(bb, thread.id, "visual", { title: " ", html: page("x") })
    expect(untitled.call.status).toBe("error")
    const { visuals } = await bb.api<{ visuals: unknown[] }>(
      "sawyer",
      "GET",
      `/api/v1/visuals/${thread.id}`,
    )
    expect(visuals).toEqual([])
    await expect(
      bb.api("sawyer", "GET", `/api/v1/visuals/${thread.id}/vis_aaaaaaaaaaaa`),
    ).rejects.toThrow()
  })
})

describe("a panel: a page pinned beside the thread", () => {
  let bb: Bb
  beforeAll(async () => {
    bb = await deployment()
  })
  afterAll(() => bb.close())

  const pageOf = (threadId: string, panelId: string, as = "sawyer") =>
    bb.api<{ html: string; media: string[]; title: string; updatedAt: number }>(
      as,
      "GET",
      `/api/v1/panels/${threadId}/${panelId}/page`,
    )

  it("opens, updates and closes a panel, in the thread's state", async () => {
    const thread = await newThread(bb)
    const opened = await callTool(bb, thread.id, "panel", {
      action: "open",
      id: "checklist",
      title: "Release checklist",
      html: page("one"),
    })
    expect(opened.call.status).toBe("done")
    expect(opened.state.panels).toHaveLength(1)
    const first = opened.state.panels[0]!
    expect(first).toMatchObject({
      id: "checklist",
      title: "Release checklist",
      bytes: page("one").length,
      by: { type: "agent", toolCallId: opened.call.toolCallId },
    })
    expect(await pageOf(thread.id, "checklist")).toMatchObject({ html: page("one"), media: [] })

    const updated = await callTool(bb, thread.id, "panel", {
      action: "update",
      id: "checklist",
      html: page("two"),
    })
    const second = updated.state.panels[0]!
    expect(second.title).toBe("Release checklist")
    expect(second.openedAt).toBe(first.openedAt)
    expect(second.updatedAt).toBeGreaterThanOrEqual(first.updatedAt)
    expect(second.by.toolCallId).toBe(updated.call.toolCallId)
    expect((await pageOf(thread.id, "checklist")).html).toBe(page("two"))

    // A reload: the state asked for afresh still has the panel, and its page.
    expect((await stateOf(bb, thread.id)).panels.map((panel) => panel.id)).toEqual(["checklist"])

    const closed = await callTool(bb, thread.id, "panel", { action: "close", id: "checklist" })
    expect(closed.state.panels).toEqual([])
    await expect(pageOf(thread.id, "checklist")).rejects.toThrow()
    const twice = await callTool(bb, thread.id, "panel", { action: "close", id: "checklist" })
    expect(twice.call.status).toBe("error")
  })

  it("reaches someone else who is watching the thread, as it happens", async () => {
    await bb.person("maya")
    const team = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Team",
    })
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
    const thread = await newThread(bb, "sawyer", { workspaceId: team.id })

    // Maya has the thread open before anything is pinned, and is told of each change.
    const seesOpen = bb.follow("maya", thread.id, (state) => state.panels.length === 1)
    await callTool(bb, thread.id, "panel", {
      action: "open",
      id: "board",
      title: "Board",
      html: page("a"),
    })
    const first = (await seesOpen).panels[0]!
    expect(first).toMatchObject({ id: "board", title: "Board" })
    expect((await pageOf(thread.id, "board", "maya")).html).toBe(page("a"))

    const seesUpdate = bb.follow(
      "maya",
      thread.id,
      (state) => state.panels[0]?.title === "Board, done",
    )
    await callTool(bb, thread.id, "panel", {
      action: "update",
      id: "board",
      title: "Board, done",
      html: page("b"),
    })
    await seesUpdate
    // By the time she hears of it, the new page is what she is given.
    expect((await pageOf(thread.id, "board", "maya")).html).toBe(page("b"))

    const seesClose = bb.follow("maya", thread.id, (state) => state.panels.length === 0)
    await bb.api("sawyer", "DELETE", `/api/v1/panels/${thread.id}/board`)
    await seesClose

    // Someone outside the workspace is told nothing.
    await bb.person("jon")
    await expect(pageOf(thread.id, "board", "jon")).rejects.toThrow()
    await expect(bb.api("jon", "GET", `/api/v1/panels/${thread.id}`)).rejects.toThrow()
  })

  it("keeps a panel for the person who asked, as a plugin of their own with the one page", async () => {
    await bb.person("maya")
    const team = await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", {
      name: "Keepers",
    })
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
    const own = async (user: string) =>
      (await stateOf(bb, (await newThread(bb, user)).id, user)).info.workspaceId
    const installedFor = async (user: string) =>
      (
        await bb.api<{
          plugins: {
            id: string
            hash: string
            hasCode: boolean
            frames: string[]
            manifest: { permissions?: object; contributes?: { ui?: object[] } }
          }[]
        }>(user, "GET", `/api/v1/installed?workspaceId=${encodeURIComponent(await own(user))}`)
      ).plugins

    const thread = await newThread(bb, "sawyer", { workspaceId: team.id })
    const html = page("<h1>Tide table</h1>")
    await callTool(bb, thread.id, "panel", {
      action: "open",
      id: "tide-table",
      title: "Tide table",
      html,
    })

    // Maya presses Keep in Sawyer's thread. It is her click, so it is hers, and nobody is asked.
    const kept = await bb.api<{ pluginId: string; hash: string }>(
      "maya",
      "POST",
      `/api/v1/panels/${thread.id}/tide-table/keep`,
      { scope: "me" },
    )
    expect(kept.pluginId).toBe("page-tide-table")
    expect((await stateOf(bb, thread.id)).requests).toEqual([])
    const hers = (await installedFor("maya")).find((one) => one.id === kept.pluginId)!
    expect(hers).toMatchObject({ hash: kept.hash, hasCode: false, frames: ["page.html"] })
    expect(hers.manifest.permissions).toBeUndefined()
    expect(hers.manifest.contributes?.ui).toEqual([
      { slot: "sidePanel.tab", id: "page", label: "Tide table", frame: "./page.html" },
    ])
    const frame = await bb.api<{ html: string }>(
      "maya",
      "GET",
      `/api/v1/installed/${kept.pluginId}/frame?workspaceId=${encodeURIComponent(await own("maya"))}&file=page.html`,
    )
    expect(frame.html).toBe(html)
    // Not the thread's owner's, and the panel is still beside the thread.
    expect((await installedFor("sawyer")).map((one) => one.id)).not.toContain(kept.pluginId)
    expect((await stateOf(bb, thread.id)).panels.map((panel) => panel.id)).toEqual(["tide-table"])

    // A panel that is not there cannot be kept, and no scope but one's own is taken.
    await expect(
      bb.api("maya", "POST", `/api/v1/panels/${thread.id}/nothing/keep`, { scope: "me" }),
    ).rejects.toThrow()
    await expect(
      bb.api("maya", "POST", `/api/v1/panels/${thread.id}/tide-table/keep`, { scope: "workspace" }),
    ).rejects.toThrow()
  })

  it("lets a person close a panel", async () => {
    const thread = await newThread(bb)
    await callTool(bb, thread.id, "panel", {
      action: "open",
      id: "notes",
      title: "Notes",
      html: page("n"),
    })
    const { panels } = await bb.api<{ panels: ThreadPanel[] }>(
      "sawyer",
      "GET",
      `/api/v1/panels/${thread.id}`,
    )
    expect(panels.map((panel) => panel.id)).toEqual(["notes"])
    await bb.api("sawyer", "DELETE", `/api/v1/panels/${thread.id}/notes`)
    expect((await stateOf(bb, thread.id)).panels).toEqual([])
    await expect(bb.api("sawyer", "DELETE", `/api/v1/panels/${thread.id}/notes`)).rejects.toThrow()
  })

  it("holds a thread to eight panels", async () => {
    const thread = await newThread(bb)
    for (let n = 0; n < MAX_PANELS; n++) {
      const { call } = await callTool(bb, thread.id, "panel", {
        action: "open",
        id: `p${n}`,
        title: `Panel ${n}`,
        html: page(String(n)),
      })
      expect(call.status).toBe("done")
    }
    const ninth = await callTool(bb, thread.id, "panel", {
      action: "open",
      id: "one-too-many",
      title: "Nine",
      html: page("9"),
    })
    expect(ninth.call.status).toBe("error")
    expect(ninth.call.output).toContain("at most 8 panels")
    expect(ninth.state.panels).toHaveLength(MAX_PANELS)
    // One that is open can still be written, and a page it refuses changes nothing.
    const empty = await callTool(bb, thread.id, "panel", { action: "update", id: "p0", html: " " })
    expect(empty.call.status).toBe("error")
    expect((await pageOf(thread.id, "p0")).html).toBe(page("0"))
    const ok = await callTool(bb, thread.id, "panel", {
      action: "update",
      id: "p0",
      title: "Renamed",
    })
    expect(ok.state.panels[0]!.title).toBe("Renamed")
  })

  it("refuses an update of a panel that is not open, an open with no page, and a bad id", async () => {
    const thread = await newThread(bb)
    const missing = await callTool(bb, thread.id, "panel", {
      action: "update",
      id: "nope",
      html: page("x"),
    })
    expect(missing.call.status).toBe("error")
    const bare = await callTool(bb, thread.id, "panel", {
      action: "open",
      id: "bare",
      title: "Bare",
    })
    expect(bare.call.status).toBe("error")
    const bad = await callTool(bb, thread.id, "panel", {
      action: "open",
      id: "Bad Id",
      title: "x",
      html: page("x"),
    })
    expect(bad.call.status).toBe("error")
    expect(bad.state.panels).toEqual([])
  })
})

describe("how large a page may be", () => {
  // A message to the echo model is at most 200,000 characters, so the tools' own check is
  // asked here: it is what both of them refuse with.
  it("is half a megabyte, weighed in bytes", () => {
    expect(MAX_PAGE_BYTES).toBe(512 * 1024)
    for (const what of ["visual", "panel"] as const) {
      expect(pageProblem("x".repeat(MAX_PAGE_BYTES), what)).toBeNull()
      expect(pageProblem("x".repeat(MAX_PAGE_BYTES + 1), what)).toContain("up to 512 KB")
      // 180,000 characters of three bytes each are 540,000 bytes.
      expect(pageProblem("€".repeat(180_000), what)).toContain(`a ${what} can be up to`)
      expect(pageProblem("  \n", what)).toContain("was empty")
    }
  })
})

describe("the thread's stream", () => {
  it("carries panels in its reducer", () => {
    const panel: ThreadPanel = {
      id: "a",
      title: "A",
      bytes: 1,
      openedAt: 1,
      updatedAt: 1,
      by: { type: "agent", toolCallId: "call_1" },
    }
    const start = { panels: [] } as unknown as ThreadState
    const event: ThreadEvent = { type: "panels", panels: [panel] }
    const next = reduceThread(start, event)
    expect(next?.panels).toEqual([panel])
    expect(start.panels).toEqual([])
  })
})
