// A page's places to talk (`@do-code/client/channels`) against a deployment: two people's stores,
// each on its own socket to the workspace, see what the other does, and one whose socket drops,
// or who misses an event, catches up from the place's numbers. The server's side is
// packages/server/test/channels.test.ts.
import { type Channels, createChannels } from "@do-code/client/channels"
import { createThreadRows, type FollowWorkspace } from "@do-code/client/threadRows"
import { authorOf, type ThreadState, type WorkspaceEvent } from "@do-code/protocol"
import {
  createTestDeployment,
  TEST_USER_HEADER,
  type TestDeployment,
} from "@do-code/server/testing"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

let bb: TestDeployment
let team: string

class Refused extends Error {
  constructor(readonly status: number) {
    super(`refused ${status}`)
  }
}

/** A person's page: its calls, and its socket, which a test can drop or make deaf to one event. */
function page(who: string) {
  const sockets: { drop(): void }[] = []
  let deafTo: ((event: WorkspaceEvent) => boolean) | undefined
  const follow: FollowWorkspace = async (workspaceId, handlers) => {
    const admitted = await bb.admitToWorkspace(
      new Request(`http://docode.test/api/v1/workspaces/${workspaceId}/socket`, {
        headers: { [TEST_USER_HEADER]: who, upgrade: "websocket", origin: "http://docode.test" },
      }),
    )
    if (admitted === undefined) return undefined
    const listeners: { event: string; listener: (...args: never[]) => void }[] = []
    let state = 1
    const end = () => {
      if (state === 3) return
      state = 3
      for (const one of listeners)
        if (one.event === "close") one.listener(...([1000, ""] as never[]))
    }
    await bb.connectWorkspace(
      admitted.workspaceId,
      {
        get readyState() {
          return state
        },
        send: (data: string) => {
          if (state !== 1) return
          const event = JSON.parse(data) as WorkspaceEvent
          if (deafTo?.(event) === true) {
            deafTo = undefined
            return
          }
          handlers.event(event)
        },
        close: () => {
          state = 3
        },
        on: (event: string, listener: (...args: never[]) => void) =>
          listeners.push({ event, listener }),
      },
      admitted.request,
    )
    sockets.push({
      drop: () => {
        end()
        handlers.closed()
      },
    })
    return end
  }
  const call = async (op: string, input: Record<string, unknown>) => {
    const response = await bb.request(who, "POST", `/api/v1/ops/${op}`, input)
    if (!response.ok) throw new Refused(response.status)
    return response.json()
  }
  const statusOf = (error: unknown) => (error instanceof Refused ? error.status : undefined)
  const store = createChannels({ me: who, workspaceId: team, call, statusOf, follow })
  return {
    store,
    /** The person's sidebar rows, on a socket of their own. */
    rows: () => createThreadRows({ me: who, call, statusOf, follow }),
    /** Drop the open socket, as a network that went away does. */
    drop: () => sockets.at(-1)?.drop(),
    /** Miss the next event the socket says that matches. */
    miss: (match: (event: WorkspaceEvent) => boolean) => {
      deafTo = match
    },
  }
}

let sawyer: ReturnType<typeof page>
let maya: ReturnType<typeof page>

const texts = (view: { state(): { messages: readonly { text: string }[] } }) =>
  view.state().messages.map((one) => one.text)

beforeAll(async () => {
  bb = await createTestDeployment()
  for (const id of ["sawyer", "maya"]) await bb.person(id)
  team = (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Harbor" }))
    .id
  const sent = await bb.api<{ invitations: { link: string }[] }>(
    "sawyer",
    "POST",
    `/api/v1/workspaces/${team}/invitations`,
    { who: ["maya@example.com"] },
  )
  await bb.api(
    "maya",
    "POST",
    `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)}/accept`,
  )
  sawyer = page("sawyer")
  maya = page("maya")
  await vi.waitFor(() => {
    expect(sawyer.store.state().status).toBe("live")
    expect(maya.store.state().status).toBe("live")
  })
})
afterAll(async () => {
  sawyer?.store.close()
  maya?.store.close()
  await bb.close()
})

const live = (store: Channels) => store.state()

describe("a page's places", () => {
  it("lists a place another person made, follows its messages and threads, and counts what is unread", async () => {
    const place = await sawyer.store.create({ name: "general", members: ["maya"] })
    await vi.waitFor(() => expect(live(maya.store).channels.get(place.id)?.name).toBe("general"))
    expect(live(maya.store).counts.get(place.id)).toMatchObject({ unread: 0, mentions: 0 })

    const mine = sawyer.store.channel(place.id)
    const hers = maya.store.channel(place.id)
    await vi.waitFor(() => expect(hers.state().status).toBe("live"))
    const root = await sawyer.store.post(place.id, "@maya the deploy is at five")
    await vi.waitFor(() => expect(texts(hers)).toEqual(["@maya the deploy is at five"]))
    expect(live(maya.store).counts.get(place.id)).toMatchObject({ unread: 1, mentions: 1 })

    const thread = maya.store.thread(place.id, root.id)
    await vi.waitFor(() => expect(thread.state().status).toBe("live"))
    await maya.store.reply(place.id, root.id, "I will be there")
    await sawyer.store.react(place.id, root.id, "👍")
    await vi.waitFor(() => {
      expect(thread.state().replies.map((one) => one.text)).toEqual(["I will be there"])
      expect(thread.state().root?.reactions).toEqual([{ emoji: "👍", by: ["person:sawyer"] }])
      expect(mine.state().messages[0]).toMatchObject({ replyCount: 1, repliers: ["person:maya"] })
    })

    await maya.store.markRead(place.id)
    expect(live(maya.store).counts.get(place.id)).toMatchObject({ unread: 0, mentions: 0 })
    mine.close()
    hers.close()
    thread.close()
  })

  it("tells a listener each message its socket says changed, once", async () => {
    const place = await sawyer.store.create({ name: "heard", members: ["maya"] })
    await vi.waitFor(() => expect(live(maya.store).channels.has(place.id)).toBe(true))
    const heard: string[] = []
    const stop = maya.store.onMessage((change, message) => heard.push(`${change} ${message.text}`))
    const said = await sawyer.store.post(place.id, "@maya look")
    await sawyer.store.edit(place.id, said.id, "@maya look here")
    await vi.waitFor(() => expect(heard).toEqual(["posted @maya look", "edited @maya look here"]))
    stop()
    await sawyer.store.post(place.id, "not heard")
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(heard).toHaveLength(2)
  })

  it("catches up on what was said while its socket was gone, and on an event it missed", async () => {
    const place = await sawyer.store.create({ name: "catch-up", members: ["maya"] })
    await vi.waitFor(() => expect(live(maya.store).channels.has(place.id)).toBe(true))
    const hers = maya.store.channel(place.id)
    await vi.waitFor(() => expect(hers.state().status).toBe("live"))
    await sawyer.store.post(place.id, "one")
    await vi.waitFor(() => expect(texts(hers)).toEqual(["one"]))

    maya.drop()
    const two = await sawyer.store.post(place.id, "two")
    await sawyer.store.edit(place.id, two.id, "two, edited")
    await sawyer.store.post(place.id, "three")
    // Back on a new socket, the place is read again from the last number it heard.
    await vi.waitFor(() => expect(texts(hers)).toEqual(["one", "two, edited", "three"]), {
      timeout: 5000,
    })
    expect(live(maya.store).status).toBe("live")

    // An event that never arrives shows as a gap at the next one, which is filled.
    maya.miss((event) => event.type === "channel.message" && event.message.text === "four")
    await sawyer.store.post(place.id, "four")
    await sawyer.store.post(place.id, "five")
    await vi.waitFor(() =>
      expect(texts(hers)).toEqual(["one", "two, edited", "three", "four", "five"]),
    )
    hers.close()
  })

  it("ends a place's view for someone taken out of it", async () => {
    const place = await sawyer.store.create({ name: "inner", private: true, members: ["maya"] })
    await vi.waitFor(() => expect(live(maya.store).channels.has(place.id)).toBe(true))
    const hers = maya.store.channel(place.id)
    await vi.waitFor(() => expect(hers.state().status).toBe("live"))
    await sawyer.store.removeMember(place.id, "maya")
    await vi.waitFor(() => expect(hers.state().status).toBe("gone"))
    expect(live(maya.store).channels.has(place.id)).toBe(false)
    expect(live(maya.store).counts.has(place.id)).toBe(false)
    hers.close()
  })

  it("opens a direct message, and shows a message sent from here before the gateway answers", async () => {
    const direct = await maya.store.direct("sawyer")
    const view = maya.store.channel(direct.id)
    await vi.waitFor(() => expect(view.state().status).toBe("live"))
    const sending = maya.store.post(direct.id, "hi")
    expect(texts(view)).toEqual(["hi"])
    expect(view.state().pending.size).toBe(1)
    const sent = await sending
    expect(view.state().messages.map((one) => one.id)).toEqual([sent.id])
    expect(view.state().pending.size).toBe(0)
    view.close()
  })

  it("reads up to a message it sent before its socket says it, and marks nothing new twice", async () => {
    const place = await sawyer.store.create({ name: "ahead", members: ["maya"] })
    const mine = sawyer.store.channel(place.id)
    await vi.waitFor(() => expect(mine.state().status).toBe("live"))
    // The answer to a post can come before the socket's word of it: here the word never comes.
    sawyer.miss((event) => event.type === "channel.message" && event.message.text === "ahead")
    const sent = await sawyer.store.post(place.id, "ahead")
    expect(mine.state().messages.map((one) => one.id)).toEqual([sent.id])

    // The page marks the place read while what it shows is past its mark (Channels.tsx): the
    // mark has to reach the message, or the page marks again on every change, without end.
    await sawyer.store.markRead(place.id)
    expect(live(sawyer.store).counts.get(place.id)!.read).toBeGreaterThanOrEqual(sent.seq)
    const before = live(sawyer.store)
    await sawyer.store.markRead(place.id)
    expect(live(sawyer.store)).toBe(before)
    mine.close()
  })
})

describe("a page's thread with a session", () => {
  it("knows a message's session and how it stands, follows its replies, and lists it with its place", async () => {
    const place = await sawyer.store.create({ name: "storefront", members: ["maya"] })
    await vi.waitFor(() => expect(live(maya.store).channels.has(place.id)).toBe(true))
    const rows = maya.rows()
    const root = await sawyer.store.post(place.id, "checkout is slow")
    expect(await maya.store.session(place.id, root.id)).toBeNull()
    const thread = maya.store.thread(place.id, root.id)
    await vi.waitFor(() => expect(thread.state().status).toBe("live"))
    await maya.store.reply(place.id, root.id, "@Agent can you look?")
    // Heard by Maya's page with no view of the place open: the message's session and its status.
    await vi.waitFor(() => expect(live(maya.store).sessions.get(root.id)?.status).toBe("idle"))
    const session = live(maya.store).sessions.get(root.id)!
    expect(await sawyer.store.session(place.id, root.id)).toMatchObject({ id: session.id })
    // The agent's answer is a reply in the thread, by the session.
    await vi.waitFor(() =>
      expect(thread.state().replies.map((one) => [authorOf(one.author).kind, one.author])).toEqual([
        ["person", "person:maya"],
        ["agent", `agent:${session.id}`],
      ]),
    )
    expect(thread.state().root?.session).toMatchObject({ id: session.id, status: "idle" })
    // The session itself is a thread like any other, followed by its id.
    const state = await bb.api<ThreadState>("maya", "GET", `/api/v1/threads/${session.id}/state`)
    expect(state.messages.at(-1)?.role).toBe("assistant")
    // It is in her inbox, with where it lives.
    await vi.waitFor(() =>
      expect(rows.state().rows.get(session.id)?.channel).toEqual({
        id: place.id,
        kind: "channel",
        name: "storefront",
        messageId: root.id,
      }),
    )
    // Renamed, the place is said under its new name.
    await sawyer.store.update(place.id, { name: "checkout" })
    await vi.waitFor(() =>
      expect(rows.state().rows.get(session.id)?.channel?.name).toBe("checkout"),
    )
    // Made quiet, which every page hears.
    await maya.store.setQuiet(place.id, root.id, true)
    await vi.waitFor(() => expect(live(sawyer.store).sessions.get(root.id)?.quiet).toBe(true))
    rows.close()
    thread.close()
  })

  it("hears why a session could not start, and starts it again from the message", async () => {
    const place = await sawyer.store.create({ name: "pricing", members: ["maya"] })
    await vi.waitFor(() => expect(live(maya.store).channels.has(place.id)).toBe(true))
    const view = maya.store.channel(place.id)
    await vi.waitFor(() => expect(view.state().status).toBe("live"))
    const asked = await sawyer.store.post(place.id, "@Agent price the cart", {
      model: "nobody/no-model",
    })
    expect(asked.session).toBeNull()
    expect(asked.startError).toContain("nobody/no-model")
    // Every page in the place hears it; the page says it to its writer alone.
    await vi.waitFor(() =>
      expect(view.state().messages.find((one) => one.id === asked.id)?.startError).toBeDefined(),
    )
    const again = await sawyer.store.startAgain(asked)
    expect(again.id).toBe(asked.id)
    expect(again.session).not.toBeNull()
    expect(again.startError).toBeUndefined()
    await vi.waitFor(() => {
      const heard = view.state().messages.find((one) => one.id === asked.id)
      expect(heard?.session?.id).toBe(again.session!.id)
      expect(heard?.startError).toBeUndefined()
    })
    view.close()
  })
})
