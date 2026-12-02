// An open thread's page hears on the thread's own socket that a panel was pinned: split from
// page.workers.test.ts to run beside it. That the page asks the thread nothing while nothing
// happens is seen with a clock that can be moved, in
// `packages/client/test/page/panels-looks.test.ts`.
import { beforeAll, describe, expect, it } from "vitest"
import { SELF } from "cloudflare:test"
import { connect, launchInput, messageInput, ORIGIN, seedUsers, type Frame } from "./page-of.ts"

beforeAll(seedUsers)

describe("an open thread's page on Workers", () => {
  it("is told on the thread's stream that a panel was pinned, and finds it", async () => {
    const threadId = "pinned-page"
    type Beside = { previews: string | null; panels: string }
    const socket = await connect("grace")
    try {
      await (await socket.commands()).launch(launchInput(threadId, "a page left open"))
      // The page opens: the thread's stream. (Its repository's state is the page's own panels'
      // to follow, over the gateway: packages/client/test/panels.test.ts.)
      const thread = await socket.thread(threadId)
      const snapshot = await thread.live()
      const first = snapshot.beside as Beside
      // No preview is tracked and no panel is pinned, which the snapshot says: the page asks
      // for neither. The panels are asked for here all the same, to see that there are none.
      expect(first).toEqual({ previews: null, panels: "" })
      const panelsOf = async () =>
        (
          await (
            await SELF.fetch(`${ORIGIN}/api/v1/pages/panels/${threadId}`, {
              headers: { cookie: "test-user=grace" },
            })
          ).json<{ panels: Frame[] }>()
        ).panels
      expect(await panelsOf()).toEqual([])
      // The echo's answer ends, and what follows from it has been asked.
      await thread.find(
        (item) =>
          JSON.stringify(item).includes("a page left open") &&
          JSON.stringify(item).includes('"completed"'),
        "the run at rest",
      )

      // The agent pins a page beside the thread. The thread's stream says the panels changed,
      // and the page, which asks because of that and not by the clock, finds the panel.
      await (await socket.commands()).send(messageInput(threadId, "pin-while-idle", '/tool panel {"action":"open","id":"notes","title":"Notes","html":"<p>pinned</p>"}', "queue"))
      const told = await thread.find((item) => {
        const beside = item.beside as Beside | undefined
        return beside !== undefined && beside.panels !== first.panels
      }, "the thread saying its panels changed")
      expect((told.beside as Beside).previews).toBeNull()
      expect(await panelsOf()).toMatchObject([{ id: "notes", title: "Notes" }])
    } finally {
      socket.close()
    }
  })
})
