import {
  channels,
  definePlugin,
  deny,
  type ServerApi,
  SYSTEM_CALLER,
  threads,
} from "@do-code/plugin"
import {
  type Channel,
  type ChannelEvent,
  type ChannelMessage,
  mentionsAgent,
  type ThreadState,
  type ThreadSummary,
  type WorkspaceEvent,
} from "@do-code/protocol"
import type { ChannelThread } from "@do-code/plugin"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { callActor } from "../src/rpc.ts"
import { createTestDeployment, TEST_USER_HEADER, type TestDeployment } from "../src/testing.ts"
import { firstInput, sessionStatusOf } from "../src/workspace/channels.ts"
import { agentWords, unspoken } from "../src/thread/channel.ts"

/**
 * A session on a place's thread (docs/proposals/channels.md, "A session on a thread, as
 * built"): a team of four (Sawyer, its owner; Maya; Jon; Priya), and an open tab for Sawyer
 * and Jon, which hear what the workspace's socket says.
 */

let bb: TestDeployment
let team: string

type Tab = { frames: WorkspaceEvent[]; told(): ChannelEvent[]; close(): void }

async function tab(deployment: TestDeployment, workspaceId: string, who: string): Promise<Tab> {
  const admitted = await deployment.admitToWorkspace(
    new Request(`http://docode.test/api/v1/workspaces/${workspaceId}/socket`, {
      headers: { [TEST_USER_HEADER]: who, upgrade: "websocket", origin: "http://docode.test" },
    }),
  )
  if (admitted === undefined) throw new Error(`${who} was not let into the workspace`)
  const frames: WorkspaceEvent[] = []
  const listeners: { event: string; listener: (...args: never[]) => void }[] = []
  let state = 1
  await deployment.connectWorkspace(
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
    told: () => frames.filter((frame): frame is ChannelEvent => frame.type.startsWith("channel")),
    close: () => {
      state = 3
      for (const one of listeners)
        if (one.event === "close") one.listener(...([1000, ""] as never[]))
    },
  }
}

/** A team of people on a deployment, each having accepted an invitation. */
async function makeTeam(deployment: TestDeployment, people: string[]): Promise<string> {
  for (const id of people) await deployment.person(id)
  const [owner, ...rest] = people
  const id = (
    await deployment.api<{ id: string }>(owner!, "POST", "/api/v1/workspaces", { name: "Harbor" })
  ).id
  const sent = await deployment.api<{ invitations: { link: string }[] }>(
    owner!,
    "POST",
    `/api/v1/workspaces/${id}/invitations`,
    { who: rest.map((one) => `${one}@example.com`) },
  )
  for (const [index, who] of rest.entries()) {
    const key = sent.invitations[index]!.link.split("/").at(-1)!
    await deployment.api(who, "POST", `/api/v1/workspaces/invitation/${key}/accept`)
  }
  return id
}

const on = (deployment: TestDeployment, workspaceId: () => string) => {
  const call = <T>(who: string, op: string, input: Record<string, unknown> = {}) =>
    deployment.api<T>(who, "POST", `/api/v1/ops/channels.${op}`, {
      workspaceId: workspaceId(),
      ...input,
    })
  const status = async (who: string, op: string, input: Record<string, unknown> = {}) =>
    (
      await deployment.request(who, "POST", `/api/v1/ops/channels.${op}`, {
        workspaceId: workspaceId(),
        ...input,
      })
    ).status
  const post = (who: string, channelId: string, text: string, more: Record<string, unknown> = {}) =>
    call<ChannelMessage>(who, "post", { channelId, text, ...more })
  const thread = (who: string, channelId: string, messageId: string) =>
    call<ChannelThread>(who, "thread", { channelId, messageId })
  /** What the agent wrote in a thread, oldest first. */
  const agentSaid = async (who: string, channelId: string, messageId: string) =>
    (await thread(who, channelId, messageId)).replies.filter((one) =>
      one.author.startsWith("agent:"),
    )
  /** The session on a message, once it has one. */
  const sessionOf = async (who: string, channelId: string, messageId: string) => {
    let id = ""
    await vi.waitFor(async () => {
      const { root } = await thread(who, channelId, messageId)
      expect(root.session).not.toBeNull()
      id = root.session!.id
    })
    return id
  }
  /** The session's state once it is at rest. */
  const rested = (who: string, threadId: string, users: number) =>
    deployment.follow(
      who,
      threadId,
      (state: ThreadState) =>
        !state.busy &&
        state.status !== "working" &&
        state.messages.filter((one) => one.role === "user").length >= users &&
        state.messages.at(-1)?.role === "assistant" &&
        state.messages.at(-1)?.status !== "streaming",
    )
  return { call, status, post, thread, agentSaid, sessionOf, rested }
}

const { call, status, post, thread, agentSaid, sessionOf, rested } = on(
  // The suite's deployment, once it is made.
  new Proxy({} as TestDeployment, { get: (_target, key) => (bb as never)[key] }),
  () => team,
)

let sawyer: Tab
let jon: Tab

beforeAll(async () => {
  bb = await createTestDeployment()
  team = await makeTeam(bb, ["sawyer", "maya", "jon", "priya"])
  sawyer = await tab(bb, team, "sawyer")
  jon = await tab(bb, team, "jon")
})
afterAll(async () => {
  for (const one of [sawyer, jon]) one?.close()
  await bb.close()
})

describe("what counts as a mention", () => {
  it("is @Agent at the start or within, in any case, ending where the name does", () => {
    for (const yes of [
      "@Agent fix it",
      "can you look, @agent?",
      "(@AGENT)",
      "hi @Agent.",
      "@agent",
    ])
      expect(mentionsAgent(yes)).toBe(true)
    for (const no of ["agent, look", "ops@agent.dev", "@agents", "@agent-x", "@Agentur", "@ agent"])
      expect(mentionsAgent(no)).toBe(false)
  })

  it("says how a session stands from its row", () => {
    expect(sessionStatusOf({ status: "working", settledAt: 5 })).toBe("working")
    expect(sessionStatusOf({ status: "waiting", settledAt: null })).toBe("waiting")
    expect(sessionStatusOf({ status: "error", settledAt: null })).toBe("failed")
    expect(sessionStatusOf({ status: "idle", settledAt: null })).toBe("idle")
    expect(sessionStatusOf({ status: "idle", settledAt: 5 })).toBe("settled")
  })

  it("gives a session the thread plainly, bounded, the mention last", () => {
    const long = "x".repeat(5_000)
    const text = firstInput({
      place: "#storefront, a channel of this team",
      recent: [{ who: "Jon", text: long }],
      thread: [
        { who: "Maya", text: "checkout is slow" },
        ...Array.from({ length: 30 }, (_, n) => ({ who: "Jon", text: `${n} ${long}` })),
        { who: "Sawyer", text: "@Agent look" },
      ],
      mentioner: "Sawyer",
    })
    expect(text.length).toBeLessThan(20_000)
    expect(text).toContain("Maya: checkout is slow")
    expect(text).toMatch(/\(\d+ more replies left out\)/)
    expect(text.indexOf("Sawyer: @Agent look")).toBeGreaterThan(text.indexOf("Maya:"))
  })

  it("writes only the words of finished replies, after the last written", () => {
    const reply = (id: string, status: "done" | "streaming" | "error", ...texts: string[]) => ({
      id,
      role: "assistant" as const,
      status,
      parts: [
        { type: "thinking" as const, text: "hmm" },
        ...texts.map((text) => ({ type: "text" as const, text })),
        { type: "tool" as const, toolCallId: "c", name: "bash", args: {}, status: "done" as never },
      ],
    })
    expect(agentWords(reply("a", "done", "Looking.", " ", "Found it."))).toBe(
      "Looking.\n\nFound it.",
    )
    const messages = [
      { id: "u", role: "user" as const, status: "done" as const, parts: [] },
      reply("a", "done", "one"),
      reply("b", "error", "broke"),
      reply("c", "done", "three"),
      reply("live:1", "streaming", "fou"),
    ]
    expect(unspoken(messages, undefined).map((one) => [one.message.id, one.words])).toEqual([
      ["a", "one"],
      ["b", ""],
      ["c", "three"],
    ])
    expect(unspoken(messages, "b").map((one) => one.message.id)).toEqual(["c"])
  })
})

describe("a session on a public channel's thread", () => {
  let place: Channel
  let root: ChannelMessage
  let session: string

  it("is started by a mention, owned by whoever mentioned, and given the thread so far", async () => {
    place = await call<Channel>("sawyer", "create", { name: "storefront" })
    await post("jon", place.id, "deploying at noon")
    root = await post("maya", place.id, "checkout is slow")
    await post("jon", place.id, "since yesterday?", { parentId: root.id })
    // No mention, no session.
    expect((await thread("maya", place.id, root.id)).root.session).toBeNull()
    await post("sawyer", place.id, "@Agent can you look?", { parentId: root.id })
    session = await sessionOf("maya", place.id, root.id)
    const row = await bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${session}`)
    expect(row).toMatchObject({
      ownerId: "sawyer",
      createdBy: "sawyer",
      private: false,
      channel: { id: place.id, kind: "channel", name: "storefront", messageId: root.id },
    })
    const state = await rested("sawyer", session, 1)
    const first = state.messages.find((one) => one.role === "user")!
    expect(first.author).toMatchObject({ id: "sawyer" })
    const said = first.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
    expect(said).toContain("#storefront")
    expect(said).toContain("Jon: deploying at noon")
    expect(said).toMatch(
      /Maya: checkout is slow\nJon: since yesterday\?\nSawyer: @Agent can you look\?/,
    )
  })

  it("writes the agent's answer into the thread as a reply, once", async () => {
    await vi.waitFor(async () => {
      const replies = await agentSaid("jon", place.id, root.id)
      expect(replies).toHaveLength(1)
      expect(replies[0]).toMatchObject({ author: `agent:${session}`, parentId: root.id })
      expect(replies[0]!.text).toMatch(/^You said: You were mentioned in #storefront/)
    })
  })

  it("sends a later reply to the session as its writer's, and its answer comes back", async () => {
    await post("maya", place.id, '/saw from="Maya"', { parentId: root.id })
    const state = await rested("maya", session, 2)
    const users = state.messages.filter((one) => one.role === "user")
    // The agent's own reply in the thread was never sent back to it.
    expect(users).toHaveLength(2)
    expect(users[1]).toMatchObject({ author: { id: "maya" } })
    await vi.waitFor(async () => {
      const replies = await agentSaid("jon", place.id, root.id)
      expect(replies.map((one) => one.text)).toEqual([expect.any(String), "Seen."])
    })
  })

  it("goes in the inbox of everyone who wrote in the thread, with where it lives", async () => {
    for (const who of ["sawyer", "maya", "jon"]) {
      const { threads } = await bb.api<{ threads: ThreadSummary[] }>(
        who,
        "GET",
        "/api/v1/threads?scope=inbox",
      )
      expect(threads.find((one) => one.id === session)?.channel).toEqual({
        id: place.id,
        kind: "channel",
        name: "storefront",
        messageId: root.id,
      })
    }
    // Priya wrote nothing there: she may read it, and it is not in her inbox.
    const { threads } = await bb.api<{ threads: ThreadSummary[] }>(
      "priya",
      "GET",
      "/api/v1/threads?scope=inbox",
    )
    expect(threads.map((one) => one.id)).not.toContain(session)
    expect((await bb.request("priya", "GET", `/api/v1/threads/${session}`)).status).toBe(200)
  })

  it("is steered by anyone in the team, as it is their place too", async () => {
    // Priya is neither its owner nor invited to it, and may write in it as the channel's.
    expect((await bb.request("priya", "GET", `/api/v1/threads/${session}/access`)).status).toBe(200)
    expect(
      await bb.api<{ writes: boolean }>("priya", "GET", `/api/v1/threads/${session}/access`),
    ).toEqual({ writes: true })
    // Who may see it is the place's, not its owner's to change.
    expect(
      (await bb.request("sawyer", "PATCH", `/api/v1/threads/${session}`, { private: true })).status,
    ).toBe(400)
  })

  it("says on the message how the session stands, as it works and rests", async () => {
    const heard = () =>
      jon
        .told()
        .flatMap((event) =>
          event.type === "channel.message" &&
          event.change === "session" &&
          event.message.id === root.id
            ? [event.message.session!.status]
            : [],
        )
    await vi.waitFor(() => expect(heard()).toContain("idle"))
    const before = heard().length
    await post("jon", place.id, "/fail the provider broke", { parentId: root.id })
    await vi.waitFor(() =>
      expect(heard().slice(before)).toEqual(expect.arrayContaining(["working", "failed"])),
    )
    const told = heard().slice(before)
    expect(told.indexOf("working")).toBeLessThan(told.lastIndexOf("failed"))
    expect((await thread("jon", place.id, root.id)).root.session).toMatchObject({
      id: session,
      status: "failed",
    })
    // A failed reply is not written into the thread.
    expect(await agentSaid("jon", place.id, root.id)).toHaveLength(2)
  })

  it("can be made quiet, so that only mentions reach it", async () => {
    const quiet = await call<ChannelMessage>("jon", "setQuiet", {
      channelId: place.id,
      messageId: root.id,
      quiet: true,
    })
    expect(quiet.session).toMatchObject({ id: session, quiet: true })
    const users = async () =>
      (
        await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${session}/state`)
      ).messages.filter((one) => one.role === "user").length
    const before = await users()
    await post("priya", place.id, "just a note for the people here", { parentId: root.id })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await users()).toBe(before)
    // Not for the agent, but she wrote in its thread: it is in her inbox now.
    const { threads } = await bb.api<{ threads: ThreadSummary[] }>(
      "priya",
      "GET",
      "/api/v1/threads?scope=inbox",
    )
    expect(threads.map((one) => one.id)).toContain(session)
    await post("priya", place.id, "@agent this one is for you", { parentId: root.id })
    await rested("priya", session, before + 1)
    expect(await users()).toBe(before + 1)
    // A thread with no session has nothing to be quiet about.
    const plain = await post("jon", place.id, "lunch?")
    expect(
      await status("jon", "setQuiet", { channelId: place.id, messageId: plain.id, quiet: true }),
    ).toBe(400)
  })

  it("keeps its link when it settles, and says so", async () => {
    await bb.api("sawyer", "POST", `/api/v1/threads/${session}/settle`, { settled: true })
    await vi.waitFor(async () =>
      expect((await thread("jon", place.id, root.id)).root.session).toMatchObject({
        id: session,
        status: "settled",
      }),
    )
  })

  it("starts in a message's own thread, on the model and effort the post names", async () => {
    const { models } = await bb.api<{ models: { id: string }[] }>("sawyer", "GET", "/api/v1/models")
    const asked = await post("jon", place.id, "@Agent what is 2 + 2?", {
      model: models[0]!.id,
      thinking: "high",
    })
    // The answer is the message with its session on it.
    expect(asked.session).toMatchObject({ status: expect.any(String), quiet: false })
    const row = await bb.api<ThreadSummary>("jon", "GET", `/api/v1/threads/${asked.session!.id}`)
    expect(row).toMatchObject({ ownerId: "jon", model: models[0]!.id, thinking: "high" })
    expect(row.channel?.messageId).toBe(asked.id)
  })

  it("shows the session the pictures a thread's messages carry", async () => {
    const dot = { mimeType: "image/png", data: "iVBORw0KGgo=" }
    const asked = await post("jon", place.id, "@Agent what is this?", { images: [dot] })
    const started = await sessionOf("jon", place.id, asked.id)
    const state = await rested("jon", started, 1)
    const first = state.messages.find((one) => one.role === "user")!
    const said = first.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
    expect(said).toContain("Jon: @Agent what is this? [a picture]")
    // A reply that is only a picture is sent as one, with words that say so.
    await post("jon", place.id, "", { parentId: asked.id, images: [dot, dot] })
    const later = await rested("jon", started, 2)
    const reply = later.messages.filter((one) => one.role === "user")[1]!
    expect(reply.parts).toContainEqual({ type: "text", text: "(2 pictures)" })
  })

  it("mentions nobody in the agent's replies, though they repeat people's names", async () => {
    const asked = await post("jon", place.id, "@maya can you check this? @Agent too")
    const session = await sessionOf("jon", place.id, asked.id)
    await rested("jon", session, 1)
    let replies: ChannelMessage[] = []
    await vi.waitFor(async () => {
      replies = await agentSaid("maya", place.id, asked.id)
      expect(replies).toHaveLength(1)
    })
    // The echo model repeats the thread, Jon's mention of Maya included.
    expect(replies[0]!.text).toContain("@maya")
    expect(replies[0]!.mentions).toEqual([])
    const { mentions } = await call<{ mentions: { message: ChannelMessage }[] }>("maya", "mentions")
    const ids = mentions.map((one) => one.message.id)
    expect(ids).toContain(asked.id)
    expect(ids).not.toContain(replies[0]!.id)
  })

  it("says on the message why a session could not start, and starts it when posted again", async () => {
    const asked = await post("maya", place.id, "@Agent use a model nobody has", {
      model: "nobody/nothing",
    })
    expect(asked.session).toBeNull()
    expect(asked.startError).toEqual(expect.any(String))
    expect(asked.startError).not.toBe("")
    // Everyone in the place is told.
    await vi.waitFor(() =>
      expect(
        jon
          .told()
          .some(
            (event) =>
              event.type === "channel.message" &&
              event.message.id === asked.id &&
              event.message.startError !== undefined,
          ),
      ).toBe(true),
    )
    // Posted again under its own id (the page's "Try again"), on a model Maya has.
    const again = await post("maya", place.id, asked.text, { id: asked.id })
    expect(again.id).toBe(asked.id)
    expect(again.session).not.toBeNull()
    expect(again.startError).toBeUndefined()
    // Still one message.
    const { messages } = await call<{ messages: ChannelMessage[] }>("maya", "messages", {
      channelId: place.id,
    })
    expect(messages.filter((one) => one.id === asked.id)).toHaveLength(1)
    // Posted again once it started, it is the message it was, and nothing more starts.
    const twice = await post("maya", place.id, asked.text, { id: asked.id })
    expect(twice.session?.id).toBe(again.session!.id)
  })

  it("leaves a solo session as it was", async () => {
    const solo = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      workspaceId: team,
      text: "@Agent just me",
    })
    expect(solo.channel).toBeUndefined()
    await bb.follow("sawyer", solo.id, (state) => !state.busy && state.status === "idle")
    expect(
      (await bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${solo.id}`)).channel,
    ).toBeUndefined()
  })
})

describe("a session on a private place", () => {
  it("is its members' alone, and is lost with the place", async () => {
    const place = await call<Channel>("sawyer", "create", {
      name: "hush",
      private: true,
      members: ["maya", "jon"],
    })
    const root = await post("maya", place.id, "@Agent keep this between us")
    const session = await sessionOf("maya", place.id, root.id)
    const row = await bb.api<ThreadSummary>("maya", "GET", `/api/v1/threads/${session}`)
    expect(row).toMatchObject({ private: true, ownerId: "maya" })
    // Priya is in the team, not in the place: neither is there for her.
    expect(await status("priya", "thread", { channelId: place.id, messageId: root.id })).toBe(404)
    for (const path of ["", "/state", "/access"]) {
      expect((await bb.request("priya", "GET", `/api/v1/threads/${session}${path}`)).status).toBe(
        404,
      )
    }
    const priyas = await bb.api<{ threads: ThreadSummary[] }>(
      "priya",
      "GET",
      `/api/v1/threads?workspaceId=${team}`,
    )
    expect(priyas.threads.map((one) => one.id)).not.toContain(session)
    // A member who is not its owner reads it and writes in it, as the place's.
    expect(
      await bb.api<{ writes: boolean }>("jon", "GET", `/api/v1/threads/${session}/access`),
    ).toEqual({ writes: true })
    const jons = await bb.api<{ threads: ThreadSummary[] }>(
      "jon",
      "GET",
      `/api/v1/threads?workspaceId=${team}`,
    )
    expect(jons.threads.map((one) => one.id)).toContain(session)
    await rested("maya", session, 1)
    // Jon leaves the place: the session goes with it.
    await call("jon", "leave", { channelId: place.id })
    await vi.waitFor(async () =>
      expect((await bb.request("jon", "GET", `/api/v1/threads/${session}`)).status).toBe(404),
    )
    await vi.waitFor(() =>
      expect(
        jon.frames.some((frame) => frame.type === "thread.deleted" && frame.threadId === session),
      ).toBe(true),
    )
    // Put back in, it is theirs again.
    await call("maya", "addMember", { channelId: place.id, userId: "jon" })
    await vi.waitFor(async () =>
      expect((await bb.request("jon", "GET", `/api/v1/threads/${session}`)).status).toBe(200),
    )
  })

  it("in a direct message is the two people's, either of whom steers it", async () => {
    const dm = await call<Channel>("maya", "direct", { userId: "jon" })
    const root = await post("maya", dm.id, "@Agent remember the deadline")
    const session = await sessionOf("jon", dm.id, root.id)
    const row = await bb.api<ThreadSummary>("jon", "GET", `/api/v1/threads/${session}`)
    expect(row.channel).toMatchObject({ id: dm.id, kind: "direct", name: "" })
    expect(row.private).toBe(true)
    await rested("maya", session, 1)
    await post("jon", dm.id, "it is Friday", { parentId: root.id })
    const state = await rested("jon", session, 2)
    expect(state.messages.filter((one) => one.role === "user").at(-1)).toMatchObject({
      author: { id: "jon" },
    })
    expect(await status("priya", "thread", { channelId: dm.id, messageId: root.id })).toBe(404)
    expect((await bb.request("priya", "GET", `/api/v1/threads/${session}`)).status).toBe(404)
  })
})

describe("a session whose actors are unloaded between calls", () => {
  let other: TestDeployment
  let otherTeam = ""
  const there = on(
    new Proxy({} as TestDeployment, { get: (_target, key) => (other as never)[key] }),
    () => otherTeam,
  )
  beforeAll(async () => {
    other = await createTestDeployment({ evictBetweenCalls: true })
    otherTeam = await makeTeam(other, ["sawyer", "maya"])
  })
  afterAll(async () => {
    await other.close()
  })

  it("writes each of the agent's replies once", async () => {
    const place = await there.call<Channel>("sawyer", "create", { name: "durable" })
    const root = await there.post("sawyer", place.id, "@Agent first")
    const session = await there.sessionOf("maya", place.id, root.id)
    await vi.waitFor(async () =>
      expect(await there.agentSaid("maya", place.id, root.id)).toHaveLength(1),
    )
    await there.post("maya", place.id, "second", { parentId: root.id })
    await vi.waitFor(async () =>
      expect(await there.agentSaid("maya", place.id, root.id)).toHaveLength(2),
    )
    // Loaded again and again, nothing is written twice.
    for (let n = 0; n < 3; n++) {
      await there.rested("sawyer", session, 2)
      await other.evict()
    }
    const said = await there.agentSaid("sawyer", place.id, root.id)
    expect(said.map((one) => one.text)).toEqual([
      expect.stringMatching(/^You said: You were mentioned/),
      expect.stringMatching(/^You said: second/),
    ])
    // A reply written again under its id is the reply it was.
    const inside = (input: Record<string, unknown>) =>
      callActor(
        other.platform.workspaces.get(otherTeam),
        channels.postAsAgent,
        {
          workspaceId: otherTeam,
          channelId: place.id,
          parentId: root.id,
          threadId: session,
          ...input,
        } as never,
        {
          caller: { ...SYSTEM_CALLER, workspace: otherTeam },
          signal: new AbortController().signal,
        },
      ) as Promise<ChannelMessage>
    const again = await inside({ text: "something else", id: said[0]!.id })
    expect(again).toMatchObject({ id: said[0]!.id, text: said[0]!.text })
    expect(await there.agentSaid("sawyer", place.id, root.id)).toHaveLength(2)
  })
})

describe("a session whose first message could not be sent", () => {
  // Refuses the first message sent to a thread that says FAIL-ONCE, once: what a plugin's hook, a
  // spend limit or a thread that could not be reached does to a start that got as far as a thread.
  const refused = { done: false }
  const refuser = definePlugin({
    manifest: { id: "refuse-once", name: "Refuse once", enabledByDefault: true },
    server(api: ServerApi) {
      if (api.realm !== "thread") return
      api.on(threads.send, async (input, next) => {
        if (input.text.includes("FAIL-ONCE") && !refused.done) {
          refused.done = true
          deny("Not this time")
        }
        return next(input)
      })
    },
  })
  let other: TestDeployment
  let otherTeam = ""
  const there = on(
    new Proxy({} as TestDeployment, { get: (_target, key) => (other as never)[key] }),
    () => otherTeam,
  )
  beforeAll(async () => {
    other = await createTestDeployment({ plugins: [refuser] })
    otherTeam = await makeTeam(other, ["sawyer", "maya"])
  })
  afterAll(async () => {
    await other.close()
  })

  it("does not say the agent is working, and when posted again is given the thread and starts", async () => {
    const place = await there.call<Channel>("sawyer", "create", { name: "retry" })
    await there.post("sawyer", place.id, "the build is red")
    const asked = await there.post("maya", place.id, "@Agent FAIL-ONCE why?")
    expect(refused.done).toBe(true)
    expect(asked.startError).toEqual(expect.any(String))
    // A session that was never told anything is not working.
    expect(asked.session?.status).not.toBe("working")

    // "Try again": posted again under its own id.
    const again = await there.post("maya", place.id, asked.text, { id: asked.id })
    expect(again.startError).toBeUndefined()
    const session = await there.sessionOf("maya", place.id, asked.id)
    expect(asked.session === null || asked.session.id === session).toBe(true)
    const state = await there.rested("maya", session, 1)
    const users = state.messages.filter((one) => one.role === "user")
    expect(users).toHaveLength(1)
    const said = users[0]!.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
    // Given the place and what was said there, as a session that started the first time is.
    expect(said.join("")).toContain("You were mentioned in #retry")
    expect(said.join("")).toContain("Sawyer: the build is red")
    const { root } = await there.thread("maya", place.id, asked.id)
    expect(root.startError).toBeUndefined()
  })
})
