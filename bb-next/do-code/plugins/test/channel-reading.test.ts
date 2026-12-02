import type { Channel, ChannelMessage, ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type Bb, callTool, deployment, newThread, settled } from "./helpers.ts"

/**
 * What a session on a place may read: only what everyone who can read the session can read,
 * whoever it is answering. Its tools are refused with a reason, never answered with parts left
 * out. A solo session reads as its owner, as before. docs/proposals/channels.md, section 7.
 */
describe("what a session on a place may read", () => {
  let bb: Bb
  let team = ""
  let storefront: Channel
  let secret: Channel
  let dm: Channel
  /** Sawyer's own private thread in the team. */
  let mine: ThreadSummary
  /** A thread of Jon's every member of the team reads. */
  let shared: ThreadSummary
  /** Sawyer's thread in his personal workspace. */
  let personal: ThreadSummary
  /** The session on #storefront, started by Sawyer. */
  let session = ""
  /** The session on the private #secret, started by Sawyer. */
  let hidden = ""

  const call = <T>(who: string, op: string, input: Record<string, unknown>) =>
    bb.api<T>(who, "POST", `/api/v1/ops/channels.${op}`, { workspaceId: team, ...input })

  /** A thread that has been told something and has answered. */
  async function said(user: string, body: object): Promise<ThreadSummary> {
    const thread = await newThread(bb, user, body)
    await bb.follow(user, thread.id, settled)
    return bb.api<ThreadSummary>(user, "GET", `/api/v1/threads/${thread.id}`)
  }

  /** The memory section as a session's agent is shown it. Slow: the echo model says it at pace. */
  async function prompt(threadId: string, user: string): Promise<string> {
    const before = (await bb.api<ThreadState>(user, "GET", `/api/v1/threads/${threadId}/state`))
      .messages.length
    await bb.api(user, "POST", `/api/v1/threads/${threadId}/messages`, {
      text: "/prompt memory",
      requestId: crypto.randomUUID(),
    })
    const state = await bb.follow(
      user,
      threadId,
      (next) => settled(next) && next.messages.length >= before + 2,
    )
    return JSON.stringify(state.messages.at(-1))
  }

  /** Start a session with a mention, and wait until it has answered. */
  async function mention(who: string, channelId: string, text: string): Promise<string> {
    const posted = await call<ChannelMessage>(who, "post", { channelId, text })
    expect(posted.session).not.toBeNull()
    await bb.follow(who, posted.session!.id, settled)
    return posted.session!.id
  }

  beforeAll(async () => {
    bb = await deployment()
    for (const id of ["maya", "jon"]) await bb.person(id)
    team = (
      await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Harbor" })
    ).id
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team}/invitations`,
      { who: ["maya@example.com", "jon@example.com"] },
    )
    for (const [index, who] of ["maya", "jon"].entries()) {
      const key = sent.invitations[index]!.link.split("/").at(-1)!
      await bb.api(who, "POST", `/api/v1/workspaces/invitation/${key}/accept`)
    }
    storefront = await call<Channel>("sawyer", "create", { name: "storefront" })
    secret = await call<Channel>("sawyer", "create", {
      name: "secret",
      private: true,
      members: ["maya", "jon"],
    })
    dm = await call<Channel>("sawyer", "direct", { userId: "maya" })
    await call("jon", "post", { channelId: storefront.id, text: "The kestrel launch is Friday." })
    await call("maya", "post", { channelId: secret.id, text: "The kestrel price is 40 dollars." })
    await call("maya", "post", { channelId: dm.id, text: "Kestrel gossip, between us." })
    mine = await said("sawyer", {
      workspaceId: team,
      text: "My own kestrel notes, not for the team.",
      private: true,
    })
    shared = await said("jon", { workspaceId: team, text: "The kestrel figures for the team." })
    personal = await said("sawyer", { text: "Kestrel, at home." })
    hidden = await mention("sawyer", secret.id, "@Agent keep the kestrel price in mind")
    session = await mention("sawyer", storefront.id, "@Agent what do we know about kestrel?")
  })
  afterAll(() => bb.close())

  it("searches only what everyone in a public channel can read, whoever asks", async () => {
    const { call: found } = await callTool(bb, session, "search_history", { query: "kestrel" })
    expect(found.status).toBe("done")
    // The team's thread and the public channel are found.
    expect(found.output).toContain(`thread ${shared.id}`)
    expect(found.output).toContain("#storefront")
    expect(found.output).toContain("launch is Friday")
    // Sawyer's private thread, his personal one, the private channel, its session and his
    // direct message are not, though he is the one asking.
    for (const kept of [mine.id, personal.id, hidden, "not for the team", "40 dollars", "gossip"]) {
      expect(found.output).not.toContain(kept)
    }
  })

  it("refuses another member's private thread and a private place with a reason, and allows a team thread", async () => {
    const own = await callTool(bb, session, "search_history", {
      query: "kestrel",
      thread: mine.id,
    })
    expect(own.call.status).toBe("error")
    expect(own.call.output).toContain(
      "That thread is not something everyone in #storefront can read.",
    )
    const place = await callTool(bb, session, "search_history", {
      query: "kestrel",
      thread: hidden,
    })
    expect(place.call.output).toContain(
      "That thread is not something everyone in #storefront can read.",
    )
    const team = await callTool(bb, session, "search_history", {
      query: "kestrel",
      thread: shared.id,
    })
    expect(team.call.status).toBe("done")
    expect(team.call.output).toContain("kestrel figures")
    // As Maya, who is in #secret too: the session still reads as its channel. By its name the
    // place is not found; by its id it says why.
    const named = await callTool(bb, session, "read_channel", { channel: "#secret" }, "maya")
    expect(named.call.status).toBe("error")
    expect(named.call.output).toContain(
      "There is no channel called #secret that everyone in #storefront can read.",
    )
    const read = await callTool(bb, session, "read_channel", { channel: secret.id }, "maya")
    expect(read.call.status).toBe("error")
    expect(read.call.output).toContain(
      "That place is not something everyone in #storefront can read.",
    )
    const direct = await callTool(bb, session, "read_channel", { channel: dm.id })
    expect(direct.call.output).toContain(
      "That place is not something everyone in #storefront can read.",
    )
  })

  it("lists and reads the places it may, in pages", async () => {
    const listed = await callTool(bb, session, "list_channels", {})
    expect(listed.call.output).toContain(`#storefront (${storefront.id}), this thread is in it`)
    expect(listed.call.output).not.toContain("#secret")
    expect(listed.call.output).not.toContain("direct message")
    for (let index = 0; index < 3; index++) {
      await call("jon", "post", { channelId: storefront.id, text: `Note ${index}` })
    }
    const page = await callTool(bb, session, "read_channel", { limit: 2 })
    expect(page.call.output).toContain("#storefront, newest first:")
    expect(page.call.output).toContain("Note 2")
    expect(page.call.output).toContain("Note 1")
    expect(page.call.output).not.toContain("Note 0")
    const before = /before=(\d+)/.exec(String(page.call.output))![1]!
    const older = await callTool(bb, session, "read_channel", {
      before: Number(before),
      limit: 1,
    })
    expect(older.call.output).toContain("Note 0")
    // The thread the session is on, with its replies.
    const root = (
      await call<{ messages: ChannelMessage[] }>("sawyer", "messages", {
        channelId: storefront.id,
      })
    ).messages.find((one) => one.session?.id === session)!
    const thread = await callTool(bb, session, "read_channel", { thread: root.id })
    expect(thread.call.output).toContain("A thread in #storefront, oldest first:")
    expect(thread.call.output).toContain("what do we know about kestrel?")
  })

  it("on a private place reads that place and what the whole team may", async () => {
    const found = await callTool(bb, hidden, "search_history", { query: "kestrel" })
    expect(found.call.output).toContain("40 dollars")
    expect(found.call.output).toContain("launch is Friday")
    expect(found.call.output).toContain(`thread ${shared.id}`)
    expect(found.call.output).not.toContain("not for the team")
    // A direct message between two of its three people is not the place's to read.
    expect(found.call.output).not.toContain("gossip")
    const listed = await callTool(bb, hidden, "list_channels", {})
    expect(listed.call.output).toContain("#secret")
    expect(listed.call.output).toContain("#storefront")
    expect(listed.call.output).not.toContain("direct message")
    const own = await callTool(bb, hidden, "search_history", { query: "kestrel", thread: mine.id })
    expect(own.call.output).toContain("That thread is not something everyone in #secret can read.")
  })

  it("reads and writes a public channel's notes and the workspace's, and never its starter's", async () => {
    // Sawyer's own notes, which a session on a channel must not be told.
    const solo = await newThread(bb, "sawyer", { workspaceId: team })
    await callTool(bb, solo.id, "memory", {
      action: "add",
      scope: "person",
      content: "Sawyer's own: the vault code is 7781.",
    })
    const added = await callTool(bb, session, "memory", {
      action: "add",
      content: "Storefront ships on Fridays.",
    })
    expect(added.call.status).toBe("done")
    expect(added.call.output).toContain("Saved to #storefront's notes")
    const everywhere = await callTool(bb, session, "memory", {
      action: "add",
      scope: "workspace",
      content: "The team's repo is harbor/web.",
    })
    expect(everywhere.call.output).toContain("Saved to the workspace's memory")
    const person = await callTool(bb, session, "memory", {
      action: "add",
      scope: "person",
      content: "Not for anyone's own memory.",
    })
    expect(person.call.status).toBe("error")
    expect(person.call.output).toContain(
      "not told, and writes nothing to, the memory of the person",
    )
    // Anyone in the team reads and corrects the channel's notes.
    const notes = await bb.api<{ notes: string }>(
      "jon",
      "GET",
      `/api/v1/memory/channels/${storefront.id}?workspaceId=${team}`,
    )
    expect(notes.notes).toBe("Storefront ships on Fridays.")
    await bb.api("jon", "PUT", `/api/v1/memory/channels/${storefront.id}`, {
      workspaceId: team,
      notes: "Storefront ships on Thursdays.",
    })
    // What the agent writes next lands on what Jon corrected.
    const next = await callTool(bb, session, "memory", {
      action: "add",
      scope: "channel",
      content: "Ask Jon about the date.",
    })
    expect(next.call.status).toBe("done")
    // The next turn is told the channel's notes and the workspace's, and not Sawyer's.
    const shown = await prompt(session, "jon")
    expect(shown).toContain("Ask Jon about the date.")
    expect(shown).toContain("#storefront's notes")
    expect(shown).toContain("Storefront ships on Thursdays.")
    expect(shown).toContain("The team's repo is harbor/web.")
    expect(shown).not.toContain("vault code")
  }, 120_000)

  it("writes only its own notes from a private place", async () => {
    const own = await callTool(bb, hidden, "memory", {
      action: "add",
      content: "Price stays at 40.",
    })
    expect(own.call.status).toBe("done")
    expect(own.call.output).toContain("Saved to #secret's notes")
    const everywhere = await callTool(bb, hidden, "memory", {
      action: "add",
      scope: "workspace",
      content: "The price is 40.",
    })
    expect(everywhere.call.status).toBe("error")
    expect(everywhere.call.output).toContain("nothing is written from it to the workspace's memory")
    const place = await callTool(bb, hidden, "places", {
      action: "save",
      name: "pricing",
      path: "~/pricing",
    })
    expect(place.call.status).toBe("error")
    const workspace = await bb.api<{ notes: string; places: unknown[] }>(
      "sawyer",
      "GET",
      `/api/v1/memory?workspaceId=${team}`,
    )
    expect(workspace.notes).not.toContain("40")
    expect(workspace.places).toEqual([])
    // Its notes are its people's: someone outside the place is not let in.
    expect(
      (
        await bb.request(
          "sawyer",
          "GET",
          `/api/v1/memory/channels/${secret.id}?workspaceId=${team}`,
        )
      ).status,
    ).toBe(200)
    await bb.person("lee")
    expect(
      (await bb.request("lee", "GET", `/api/v1/memory/channels/${secret.id}?workspaceId=${team}`))
        .status,
    ).not.toBe(200)
    // Anyone in it corrects its notes.
    await bb.api("maya", "PUT", `/api/v1/memory/channels/${secret.id}`, {
      workspaceId: team,
      notes: "Price stays at 40, says Maya.",
    })
  })

  it("leaves a solo session reading as its owner", async () => {
    const solo = await said("sawyer", { workspaceId: team, text: "Where were we?", private: true })
    const own = await callTool(bb, solo.id, "search_history", { query: "kestrel", thread: mine.id })
    expect(own.call.status).toBe("done")
    expect(own.call.output).toContain("not for the team")
    // A thread its owner cannot read is not there at all, as for a person.
    const jons = await said("jon", { workspaceId: team, text: "Jon's own.", private: true })
    const theirs = await callTool(bb, solo.id, "search_history", {
      query: "own",
      thread: jons.id,
    })
    expect(theirs.call.output).toContain("There is no such thread")
  })
})
