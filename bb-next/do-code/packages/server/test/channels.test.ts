import {
  channels,
  type ChannelCatchUp,
  type ChannelMention,
  type ChannelPage,
  type ChannelThread,
  SYSTEM_CALLER,
} from "@do-code/plugin"
import type {
  Channel,
  ChannelCounts,
  ChannelEvent,
  ChannelMessage,
  WorkspaceEvent,
} from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { callActor } from "../src/rpc.ts"
import { createTestDeployment, TEST_USER_HEADER, type TestDeployment } from "../src/testing.ts"

/**
 * A team's places to talk, in its workspace's actor: a team of three (Sawyer, its owner; Maya;
 * Jon) and an open tab each, which hears what the workspace's socket says.
 */

let bb: TestDeployment
let team: string

type Tab = {
  frames: WorkspaceEvent[]
  heard(): string
  /** What this tab heard of places. */
  told(): ChannelEvent[]
  close(): void
}

async function tab(who: string): Promise<Tab> {
  const admitted = await bb.admitToWorkspace(
    new Request(`http://docode.test/api/v1/workspaces/${team}/socket`, {
      headers: { [TEST_USER_HEADER]: who, upgrade: "websocket", origin: "http://docode.test" },
    }),
  )
  if (admitted === undefined) throw new Error(`${who} was not let into the workspace`)
  const frames: WorkspaceEvent[] = []
  const listeners: { event: string; listener: (...args: never[]) => void }[] = []
  let state = 1
  await bb.connectWorkspace(
    admitted.workspaceId,
    {
      get readyState() {
        return state
      },
      send: (data: string) => void frames.push(JSON.parse(data) as WorkspaceEvent),
      close: () => {
        state = 3
      },
      on: (event: string, listener: (...args: never[]) => void) =>
        listeners.push({ event, listener }),
    },
    admitted.request,
  )
  return {
    frames,
    heard: () => JSON.stringify(frames),
    told: () => frames.filter((frame): frame is ChannelEvent => frame.type.startsWith("channel")),
    close: () => {
      state = 3
      for (const one of listeners)
        if (one.event === "close") one.listener(...([1000, ""] as never[]))
    },
  }
}

/** Call a `channels` operation as a person. */
const call = <T>(who: string, op: string, input: Record<string, unknown> = {}) =>
  bb.api<T>(who, "POST", `/api/v1/ops/channels.${op}`, { workspaceId: team, ...input })
/** The status a call is answered with. */
const status = async (who: string, op: string, input: Record<string, unknown> = {}) =>
  (await bb.request(who, "POST", `/api/v1/ops/channels.${op}`, { workspaceId: team, ...input }))
    .status
const post = (who: string, channelId: string, text: string, more: Record<string, unknown> = {}) =>
  call<ChannelMessage>(who, "post", { channelId, text, ...more })
const counts = async (who: string, channelId: string) =>
  (await call<{ counts: ChannelCounts | null }>(who, "get", { channelId })).counts

let sawyer: Tab
let maya: Tab
let jon: Tab

beforeAll(async () => {
  bb = await createTestDeployment()
  for (const id of ["sawyer", "maya", "jon"]) await bb.person(id)
  team = (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Harbor" }))
    .id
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
  sawyer = await tab("sawyer")
  maya = await tab("maya")
  jon = await tab("jon")
})
afterAll(async () => {
  for (const one of [sawyer, maya, jon]) one?.close()
  await bb.close()
})

describe("places", () => {
  it("makes a public channel that everyone in the team sees, joins and writes in", async () => {
    const general = await call<Channel>("sawyer", "create", {
      name: "  General Chat ",
      description: "Anything",
    })
    expect(general).toMatchObject({
      kind: "channel",
      name: "general-chat",
      description: "Anything",
      private: false,
      createdBy: "sawyer",
      members: ["sawyer"],
      seq: 1,
    })
    expect(await status("maya", "create", { name: "general chat" })).toBe(409)
    for (const who of ["maya", "jon"]) {
      const { channels: seen } = await call<{ channels: Channel[] }>(who, "list")
      expect(seen.map((one) => one.id)).toContain(general.id)
    }
    // Every tab hears of a public channel.
    await vi.waitFor(() => expect(jon.heard()).toContain(general.id))
    // Anyone in the team may write in it before joining; only members have counts.
    expect((await post("jon", general.id, "hello from outside")).author).toBe("person:jon")
    expect(await counts("jon", general.id)).toBeNull()
    const joined = await call<Channel>("jon", "join", { channelId: general.id })
    expect(joined.members).toEqual(["sawyer", "jon"])
    // What was said before joining is not theirs to catch up on.
    expect(await counts("jon", general.id)).toEqual({ read: joined.seq, unread: 0, mentions: 0 })
    await call("jon", "leave", { channelId: general.id })
    expect(
      (await call<{ channel: Channel }>("jon", "get", { channelId: general.id })).channel.members,
    ).toEqual(["sawyer"])
    const renamed = await call<Channel>("sawyer", "update", {
      channelId: general.id,
      name: "general",
    })
    expect(renamed.name).toBe("general")
    // Renaming is its members' and an admin's.
    expect(await status("jon", "update", { channelId: general.id, name: "mine" })).toBe(403)
  })

  it("keeps a private channel from everyone not in it, whatever they ask", async () => {
    const plans = await call<Channel>("sawyer", "create", {
      name: "plans",
      private: true,
      members: ["maya"],
    })
    expect(plans.members).toEqual(["sawyer", "maya"])
    await post("sawyer", plans.id, "the offsite is in March")
    await vi.waitFor(() => expect(maya.heard()).toContain("the offsite is in March"))
    const { channels: seen } = await call<{ channels: Channel[] }>("jon", "list")
    expect(seen.map((one) => one.id)).not.toContain(plans.id)
    for (const [op, input] of [
      ["get", {}],
      ["messages", {}],
      ["since", { after: 0 }],
      ["post", { text: "let me in" }],
      ["join", {}],
      ["update", { name: "mine" }],
      ["addMember", { userId: "jon" }],
      ["markRead", { seq: 1 }],
    ] as const) {
      expect(await status("jon", op, { channelId: plans.id, ...input }), op).toBe(404)
    }
    expect(jon.heard()).not.toContain(plans.id)
    expect(jon.heard()).not.toContain("offsite")
    // Nor is what was said in it kept in the audit log.
    const { records } = await bb.api<{ records: { op: string; input: string | null }[] }>(
      "sawyer",
      "GET",
      `/api/v1/audit?workspaceId=${team}`,
    )
    const posted = records.filter((record) => record.op === "channels.post")
    expect(posted.length).toBeGreaterThan(0)
    expect(JSON.stringify(posted)).not.toContain("offsite")
    // Someone outside the team is told of no place in it.
    await bb.person("ola")
    expect(await status("ola", "list")).toBe(404)
  })

  it("opens one direct message between two people, made the first time it is asked for", async () => {
    const first = await call<Channel>("sawyer", "direct", { userId: "maya" })
    expect(first).toMatchObject({
      kind: "direct",
      name: "",
      private: true,
      members: ["maya", "sawyer"],
    })
    expect((await call<Channel>("maya", "direct", { userId: "sawyer" })).id).toBe(first.id)
    expect(await status("jon", "messages", { channelId: first.id })).toBe(404)
    expect(await status("sawyer", "direct", { userId: "ola" })).toBe(404)
    expect(await status("sawyer", "leave", { channelId: first.id })).toBe(400)
    expect(await status("sawyer", "addMember", { channelId: first.id, userId: "jon" })).toBe(400)
  })
})

describe("messages", () => {
  let room: Channel

  beforeAll(async () => {
    room = await call<Channel>("maya", "create", { name: "room", members: ["sawyer", "jon"] })
  })

  it("posts, replies one level deep, and reads a thread", async () => {
    const root = await post("maya", room.id, "who has the keys?", { id: "msg-keys" })
    expect(root).toMatchObject({ id: "msg-keys", parentId: null, n: room.seq + 1, replyCount: 0 })
    // The same id sent again is the message it was, not a second one.
    expect((await post("maya", room.id, "who has the keys?", { id: "msg-keys" })).n).toBe(root.n)
    expect(await status("jon", "post", { channelId: room.id, text: "me", id: "msg-keys" })).toBe(
      409,
    )

    const reply = await post("jon", room.id, "I do", { parentId: root.id })
    await post("sawyer", room.id, "so do I", { parentId: root.id })
    await post("jon", room.id, "spare ones", { parentId: root.id })
    expect(
      await status("maya", "post", { channelId: room.id, text: "x", parentId: reply.id }),
    ).toBe(400)

    const thread = await call<ChannelThread>("sawyer", "thread", {
      channelId: room.id,
      messageId: root.id,
    })
    expect(thread.root).toMatchObject({ replyCount: 3, repliers: ["person:sawyer", "person:jon"] })
    expect(thread.replies.map((one) => one.text)).toEqual(["I do", "so do I", "spare ones"])
    // A place's pages hold its messages, not their replies.
    const page = await call<ChannelPage>("sawyer", "messages", { channelId: room.id })
    expect(page.messages.map((one) => one.id)).toEqual([root.id])
  })

  it("reads a place in pages from a point, and catches up after a number", async () => {
    const place = await call<Channel>("sawyer", "create", { name: "pages", members: ["maya"] })
    const posted: ChannelMessage[] = []
    for (let index = 1; index <= 7; index++)
      posted.push(await post("sawyer", place.id, `m${index}`))
    const texts = (page: ChannelPage) => page.messages.map((one) => one.text)

    const newest = await call<ChannelPage>("maya", "messages", { channelId: place.id, limit: 3 })
    expect(texts(newest)).toEqual(["m7", "m6", "m5"])
    expect(newest.more).toBe(true)
    const older = await call<ChannelPage>("maya", "messages", {
      channelId: place.id,
      limit: 3,
      before: newest.messages.at(-1)!.n,
    })
    expect(texts(older)).toEqual(["m4", "m3", "m2"])
    const down = await call<ChannelPage>("maya", "messages", {
      channelId: place.id,
      after: posted[1]!.n,
      limit: 10,
    })
    expect(texts(down)).toEqual(["m3", "m4", "m5", "m6", "m7"])
    expect(down.more).toBe(false)

    // A page saw up to `seq`; then things changed.
    const seen = newest.seq
    await call("sawyer", "edit", {
      channelId: place.id,
      messageId: posted[0]!.id,
      text: "m1, again",
    })
    await call("maya", "react", { channelId: place.id, messageId: posted[2]!.id, emoji: "eyes" })
    await call("sawyer", "delete", { channelId: place.id, messageId: posted[3]!.id })
    await call("sawyer", "update", { channelId: place.id, description: "for paging" })
    await post("sawyer", place.id, "m8")

    const caught = await call<ChannelCatchUp>("maya", "since", { channelId: place.id, after: seen })
    expect(caught.channel?.description).toBe("for paging")
    expect(caught.messages.map((one) => [one.text, one.seq - seen])).toEqual([
      ["m1, again", 1],
      ["m3", 2],
      ["", 3],
      ["m8", 5],
    ])
    expect(caught.messages[2]!.deletedAt).not.toBeNull()
    expect(caught.seq).toBe(seen + 5)
    expect(caught.more).toBe(false)
    // In pieces, it is the same, each piece saying where the next starts.
    const first = await call<ChannelCatchUp>("maya", "since", {
      channelId: place.id,
      after: seen,
      limit: 2,
    })
    expect(first).toMatchObject({ more: true, seq: seen + 2 })
    const rest = await call<ChannelCatchUp>("maya", "since", {
      channelId: place.id,
      after: first.seq,
    })
    expect([...first.messages, ...rest.messages].map((one) => one.id)).toEqual(
      caught.messages.map((one) => one.id),
    )
    expect(rest.channel).not.toBeNull()
    // Nothing after the last number: nothing to catch up on.
    const none = await call<ChannelCatchUp>("maya", "since", {
      channelId: place.id,
      after: caught.seq,
    })
    expect(none).toMatchObject({ channel: null, messages: [], more: false, seq: caught.seq })
    // A deleted message without replies leaves the place's pages.
    const now = await call<ChannelPage>("maya", "messages", { channelId: place.id })
    expect(texts(now)).toEqual(["m8", "m7", "m6", "m5", "m3", "m2", "m1, again"])
    expect(now.messages.find((one) => one.text === "m1, again")?.editedAt).not.toBeNull()
  })

  it("carries pictures, with or without words, and drops them with the message", async () => {
    const dot = { mimeType: "image/png", data: "iVBORw0KGgo=" }
    const shown = await post("maya", room.id, "", { images: [dot] })
    expect(shown).toMatchObject({ text: "", images: [dot] })
    const page = await call<ChannelPage>("jon", "messages", { channelId: room.id })
    expect(page.messages.find((one) => one.id === shown.id)?.images).toEqual([dot])
    // Words or a picture: a message has one or the other.
    expect(await status("maya", "post", { channelId: room.id, text: " " })).toBe(400)
    // A picture is one a model is shown, in base64, and a message carries four at most.
    const bad = [
      [{ mimeType: "image/svg+xml", data: "PHN2Zz4=" }],
      [{ mimeType: "image/png", data: "not base64!" }],
      Array.from({ length: 5 }, () => dot),
    ]
    for (const images of bad)
      expect(await status("maya", "post", { channelId: room.id, text: "x", images })).toBe(400)
    await call("maya", "delete", { channelId: room.id, messageId: shown.id })
    const gone = await call<ChannelPage>("jon", "messages", { channelId: room.id })
    expect(gone.messages.find((one) => one.id === shown.id)?.images).toBeUndefined()
  })

  it("lets only its author edit or delete a message", async () => {
    const mine = await post("jon", room.id, "tpyo")
    expect(
      await status("maya", "edit", { channelId: room.id, messageId: mine.id, text: "x" }),
    ).toBe(403)
    expect(await status("maya", "delete", { channelId: room.id, messageId: mine.id })).toBe(403)
    const edited = await call<ChannelMessage>("jon", "edit", {
      channelId: room.id,
      messageId: mine.id,
      text: "typo",
    })
    expect(edited).toMatchObject({ text: "typo", n: mine.n })
    expect(edited.seq).toBeGreaterThan(mine.seq)
    await call("jon", "delete", { channelId: room.id, messageId: mine.id })
    expect(
      await status("jon", "edit", { channelId: room.id, messageId: mine.id, text: "back" }),
    ).toBe(400)
  })

  it("keeps who reacted with what, once each", async () => {
    const message = await post("sawyer", room.id, "ship it?")
    const once = await call<ChannelMessage>("maya", "react", {
      channelId: room.id,
      messageId: message.id,
      emoji: "👍",
    })
    const twice = await call<ChannelMessage>("maya", "react", {
      channelId: room.id,
      messageId: message.id,
      emoji: "👍",
    })
    expect(twice.seq).toBe(once.seq)
    await call("jon", "react", { channelId: room.id, messageId: message.id, emoji: "👍" })
    const both = await call<ChannelMessage>("jon", "react", {
      channelId: room.id,
      messageId: message.id,
      emoji: "tada",
    })
    expect(both.reactions).toEqual([
      { emoji: "👍", by: ["person:maya", "person:jon"] },
      { emoji: "tada", by: ["person:jon"] },
    ])
    const after = await call<ChannelMessage>("maya", "unreact", {
      channelId: room.id,
      messageId: message.id,
      emoji: "👍",
    })
    expect(after.reactions).toEqual([
      { emoji: "👍", by: ["person:jon"] },
      { emoji: "tada", by: ["person:jon"] },
    ])
  })
})

describe("read marks and mentions", () => {
  it("counts what is unread, and mentions apart, until each is read", async () => {
    const place = await call<Channel>("sawyer", "create", {
      name: "marks",
      members: ["maya", "jon"],
    })
    expect(await counts("maya", place.id)).toEqual({ read: place.seq, unread: 0, mentions: 0 })
    await post("sawyer", place.id, "standup at ten")
    const asked = await post("sawyer", place.id, "@Maya can you run it? cc @jon")
    expect(asked.mentions).toEqual(["maya", "jon"])
    await post("maya", place.id, "my own words are not unread to me")
    expect(await counts("maya", place.id)).toMatchObject({ unread: 2, mentions: 1 })
    const reply = await post("jon", place.id, "@maya I can, if you cannot", { parentId: asked.id })
    expect(await counts("maya", place.id)).toMatchObject({ unread: 2, mentions: 2 })
    // A mention by name, by address or first name; never one's own; not of who cannot read it.
    expect((await post("maya", place.id, "@maya @Sawyer @nobody")).mentions).toEqual(["sawyer"])

    // Reading the place reads its messages, not the threads under them.
    const { seq } = (await call<{ channel: Channel }>("maya", "get", { channelId: place.id }))
      .channel
    const read = await call<ChannelCounts>("maya", "markRead", { channelId: place.id, seq })
    expect(read).toEqual({ read: seq, unread: 0, mentions: 1 })
    // A mark goes only forward.
    await call("maya", "markRead", { channelId: place.id, seq: 1 })
    expect((await counts("maya", place.id))?.read).toBe(seq)

    const { mentions } = await call<{ mentions: ChannelMention[] }>("maya", "mentions")
    expect(mentions.map((one) => [one.message.id, one.unread])).toEqual([
      [reply.id, true],
      [asked.id, false],
    ])
    const thread = await call<ChannelCounts>("maya", "markRead", {
      channelId: place.id,
      seq,
      rootId: asked.id,
    })
    expect(thread).toEqual({ read: seq, unread: 0, mentions: 0 })
    // The marks moved on Maya's tabs, and only there.
    await vi.waitFor(() =>
      expect(maya.told().filter((one) => one.type === "channel.read")).toHaveLength(2),
    )
    expect(jon.heard()).not.toContain('"channel.read"')
    // A deleted mention is no longer waiting.
    const again = await post("jon", place.id, "@maya one more")
    expect((await counts("maya", place.id))?.mentions).toBe(1)
    await call("jon", "delete", { channelId: place.id, messageId: again.id })
    expect(await counts("maya", place.id)).toMatchObject({ unread: 0, mentions: 0 })
  })

  it("mentions in a private place only its members", async () => {
    const quiet = await call<Channel>("maya", "create", { name: "quiet", private: true })
    expect((await post("maya", quiet.id, "@jon will never know")).mentions).toEqual([])
  })
})

describe("what another person's tab hears", () => {
  it("hears each change to a message in a place they may see, with the place's number", async () => {
    const place = await call<Channel>("sawyer", "create", {
      name: "live",
      private: true,
      members: ["maya"],
    })
    await vi.waitFor(() => expect(maya.heard()).toContain(place.id))
    const start = maya.frames.length
    const message = await post("sawyer", place.id, "first")
    await call("sawyer", "edit", { channelId: place.id, messageId: message.id, text: "first!" })
    await call("sawyer", "react", { channelId: place.id, messageId: message.id, emoji: "fire" })
    const reply = await post("sawyer", place.id, "and a reply", { parentId: message.id })
    await call("sawyer", "delete", { channelId: place.id, messageId: reply.id })
    await call("sawyer", "update", { channelId: place.id, name: "live-wire" })

    const heard = () =>
      maya.frames
        .slice(start)
        .filter((one): one is ChannelEvent => one.type.startsWith("channel"))
        .map((one) =>
          one.type === "channel.message"
            ? [one.change, one.message.id, one.message.seq]
            : one.type === "channel"
              ? ["channel", one.channel.name, one.channel.seq]
              : [one.type],
        )
    const base = place.seq
    await vi.waitFor(() => expect(heard()).toHaveLength(8))
    expect(heard()).toEqual([
      ["posted", message.id, base + 1],
      ["edited", message.id, base + 2],
      ["reacted", message.id, base + 3],
      ["posted", reply.id, base + 4],
      ["replied", message.id, base + 5],
      ["deleted", reply.id, base + 6],
      ["replied", message.id, base + 7],
      ["channel", "live-wire", base + 8],
    ])
    expect(jon.heard()).not.toContain(place.id)
  })
})

describe("losing a place", () => {
  it("ends what a member taken out of a private channel has of it", async () => {
    const place = await call<Channel>("sawyer", "create", {
      name: "core",
      private: true,
      members: ["maya", "jon"],
    })
    // Taking someone out is the maker's and an admin's.
    expect(await status("jon", "removeMember", { channelId: place.id, userId: "maya" })).toBe(403)
    await post("sawyer", place.id, "before")
    await vi.waitFor(() => expect(maya.heard()).toContain("before"))
    await call("sawyer", "removeMember", { channelId: place.id, userId: "maya" })
    await vi.waitFor(() =>
      expect(maya.told().at(-1)).toEqual({ type: "channel.gone", channelId: place.id }),
    )
    const heardUntil = maya.frames.length
    await post("sawyer", place.id, "after she left")
    await vi.waitFor(() => expect(jon.heard()).toContain("after she left"))
    expect(JSON.stringify(maya.frames.slice(heardUntil))).not.toContain(place.id)
    expect(await status("maya", "messages", { channelId: place.id })).toBe(404)
    expect(await status("maya", "since", { channelId: place.id, after: 0 })).toBe(404)
    // The rest were told who is in it now.
    const told = jon.told().findLast((one) => one.type === "channel" && one.channel.id === place.id)
    expect(told).toMatchObject({ channel: { members: ["sawyer", "jon"] } })
  })

  it("takes someone who leaves the team out of every place", async () => {
    await bb.person("lee")
    const sent = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team}/invitations`,
      { who: ["lee@example.com"] },
    )
    await bb.api(
      "lee",
      "POST",
      `/api/v1/workspaces/invitation/${sent.invitations[0]!.link.split("/").at(-1)}/accept`,
    )
    const place = await call<Channel>("sawyer", "create", {
      name: "lees",
      private: true,
      members: ["lee"],
    })
    expect(place.members).toEqual(["sawyer", "lee"])
    await bb.api("sawyer", "DELETE", `/api/v1/workspaces/${team}/members/lee`)
    await vi.waitFor(async () =>
      expect(
        (await call<{ channel: Channel }>("sawyer", "get", { channelId: place.id })).channel
          .members,
      ).toEqual(["sawyer"]),
    )
    expect(await status("lee", "messages", { channelId: place.id })).toBe(404)
  })
})

describe("a session on a message", () => {
  it("is set and written in only from inside the server", async () => {
    const place = await call<Channel>("sawyer", "create", { name: "agentic", members: ["maya"] })
    // No mention: the session is set by hand here (`session.test.ts` has a mention start one).
    const root = await post("sawyer", place.id, "fix the build")
    expect(
      await status("sawyer", "attachSession", {
        channelId: place.id,
        messageId: root.id,
        threadId: "thr_x",
      }),
    ).toBe(404)
    expect(
      await status("sawyer", "postAsAgent", {
        channelId: place.id,
        parentId: root.id,
        threadId: "thr_x",
        text: "hi",
      }),
    ).toBe(404)

    const inside = <T>(
      op: (typeof channels)[keyof typeof channels],
      input: Record<string, unknown>,
    ) =>
      callActor(
        bb.platform.workspaces.get(team),
        op,
        { workspaceId: team, ...input },
        {
          caller: { ...SYSTEM_CALLER, workspace: team },
          signal: new AbortController().signal,
        },
      ) as Promise<T>
    // An agent may not write where its session is not.
    await expect(
      inside(channels.postAsAgent, {
        channelId: place.id,
        parentId: root.id,
        threadId: "thr_x",
        text: "hi",
      }),
    ).rejects.toThrow(/session/)
    const attached = await inside<ChannelMessage>(channels.attachSession, {
      channelId: place.id,
      messageId: root.id,
      threadId: "thr_x",
    })
    expect(attached.session).toEqual({ id: "thr_x", status: "idle", quiet: false })
    const said = await inside<ChannelMessage>(channels.postAsAgent, {
      channelId: place.id,
      parentId: root.id,
      threadId: "thr_x",
      text: "On it, @maya",
    })
    // The agent mentions nobody, though its words name someone.
    expect(said).toMatchObject({ author: "agent:thr_x", parentId: root.id, mentions: [] })
    expect(await inside(channels.bySession, { threadId: "thr_x" })).toMatchObject({
      channel: { id: place.id },
      message: { id: root.id, session: { id: "thr_x" }, replyCount: 1, repliers: ["agent:thr_x"] },
    })
    await vi.waitFor(() => expect(maya.heard()).toContain("On it, @maya"))
  })

  it("keeps the ids the agent's words are written under from a person's message", async () => {
    const place = await call<Channel>("sawyer", "create", { name: "reserved", members: ["maya"] })
    const root = await post("sawyer", place.id, "a schedule's thread")
    // A person who took one first would have the agent's reply, or a schedule's report, refused
    // as a message that is there already, and so never written.
    for (const id of ["agent_0123456789abcdef", "sched_ab12cd34_1794700000000"]) {
      expect(await status("maya", "post", { channelId: place.id, text: "mine now", id })).toBe(400)
      expect(
        await status("maya", "post", { channelId: place.id, parentId: root.id, text: "x", id }),
      ).toBe(400)
    }
    expect((await post("maya", place.id, "a page's own", { id: "msg_0123456789abcdef" })).id).toBe(
      "msg_0123456789abcdef",
    )
  })
})

describe("what is kept", () => {
  it("is still there when the workspace's actor is loaded again", async () => {
    const place = await call<Channel>("jon", "create", { name: "durable" })
    await post("jon", place.id, "still here")
    await bb.evict()
    const page = await call<ChannelPage>("jon", "messages", { channelId: place.id })
    expect(page.messages.map((one) => one.text)).toEqual(["still here"])
    // The numbers go on from where they were.
    expect((await post("jon", place.id, "and again")).n).toBe(page.seq + 1)
  })
})
