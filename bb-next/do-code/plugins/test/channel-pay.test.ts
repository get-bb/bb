import type { ChannelThread } from "@do-code/plugin"
import type {
  Channel,
  ChannelMessage,
  ModelOption,
  ThreadState,
  ThreadSummary,
} from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createModelAccessPlugin } from "../model-access/server.ts"
import { type Bb, deployment, settled } from "./helpers.ts"
import { standIn } from "./stand-in.ts"

/**
 * Who pays for a session on a place's thread (docs/proposals/channels.md, "Who pays"): it pauses
 * when its payer's sign-in cannot pay, saying whose and which provider; someone else in the
 * place carries it on with their own ("Continue on mine"); a person with nothing to pay with
 * starts one that waits; the picker of someone else's session is offered what its owner can
 * run; the owner's own stored credentials are asked for there; an owner who leaves a private
 * place has their session paused; and a payer may keep their sessions to themselves.
 *
 * The models are stand-ins signed in to with made-up keys (`stand-in.ts`). The echo model,
 * which needs no sign-in, pays for nothing here (`DOCODE_ECHO_PAYS` off), as on a deployment
 * with no key of its own.
 */
describe("who pays for a session on a place", () => {
  let bb: Bb
  let team = ""
  const one = standIn("standin", "Stand-in")
  const plan = standIn("plan", "Plan")
  const MODEL = "standin/big-1"
  const LIMIT = `402 {"error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_in_seconds":3600}}`

  beforeAll(async () => {
    bb = await deployment({ DOCODE_ECHO_PAYS: "0", DOCODE_TITLE_MODEL: "off" }, [
      createModelAccessPlugin({ providers: () => [one.provider, plan.provider] }),
    ])
    for (const id of ["maya", "jon"]) await bb.person(id)
    team = (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Shop" }))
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
    // Sawyer and Maya each have a key of their own for the stand-in; Jon has none.
    for (const [who, key] of [
      ["sawyer", "sk-sawyer"],
      ["maya", "sk-maya"],
    ] as const) {
      await bb.api(who, "PUT", "/api/v1/model-access/sign-ins/key", {
        scope: "personal",
        provider: "standin",
        key,
      })
    }
  })
  afterAll(() => bb.close())

  const call = <T>(who: string, op: string, input: Record<string, unknown>) =>
    bb.api<T>(who, "POST", `/api/v1/ops/channels.${op}`, { workspaceId: team, ...input })
  const thread = (who: string, channelId: string, messageId: string) =>
    call<ChannelThread>(who, "thread", { channelId, messageId })
  const root = async (who: string, channelId: string, messageId: string) =>
    (await thread(who, channelId, messageId)).root
  const summary = (who: string, threadId: string) =>
    bb.api<ThreadSummary>(who, "GET", `/api/v1/threads/${threadId}`)
  const state = (who: string, threadId: string) =>
    bb.api<ThreadState>(who, "GET", `/api/v1/threads/${threadId}/state`)
  const status = async (who: string, channelId: string, messageId: string) =>
    (await root(who, channelId, messageId)).session?.status
  /** Long enough for a run that is tried again, as one a provider failed for a moment is. */
  const until = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 60_000, interval: 50 })
  let named = 0
  const channel = (who: string, body: Record<string, unknown> = {}) =>
    call<Channel>(who, "create", { name: `place-${++named}`, ...body })

  it("pauses when its payer's sign-in reaches its limit, and runs on a teammate's once they carry it on", async () => {
    const place = await channel("maya")
    const asked = await call<ChannelMessage>("maya", "post", {
      channelId: place.id,
      text: "@Agent bump the browsers",
      model: MODEL,
    })
    const session = asked.session!.id
    await until(async () => expect(await status("maya", place.id, asked.id)).toBe("idle"))
    expect((await summary("maya", session)).ownerId).toBe("maya")

    // Maya's sign-in reaches its limit while Sawyer steers the session.
    one.seen.failing = LIMIT
    const before = Date.now()
    await call("sawyer", "post", { channelId: place.id, parentId: asked.id, text: "and run it" })
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("paused"))
    const paused = (await summary("sawyer", session)).paused!
    expect(paused).toMatchObject({
      kind: "limit",
      reason: "Maya’s Stand-in sign-in reached its limit",
      payerId: "maya",
    })
    // When the provider said it resets.
    expect(paused.resetAt).toBeGreaterThanOrEqual(before + 3_600_000)
    expect(paused.resetAt).toBeLessThan(Date.now() + 3_600_000 + 5_000)

    // While it is paused, what is said in the thread waits for a payer: nothing is asked of a
    // model, by anyone's sign-in.
    one.seen.keys.length = 0
    await call("sawyer", "post", { channelId: place.id, parentId: asked.id, text: "still there?" })
    await until(async () =>
      expect((await state("sawyer", session)).queued.map((one) => one.text)).toEqual([
        "still there?",
      ]),
    )
    expect((await state("sawyer", session)).queued[0]!.held).toBe(true)
    expect(one.seen.keys).toEqual([])
    // Nor can anyone in the place let what waits go by hand: it would run on Maya's sign-in.
    const waiting = (await state("sawyer", session)).queued[0]!.id
    for (const path of ["queue/resume", `queue/${waiting}/promote`]) {
      const let_ = await bb.request("sawyer", "POST", `/api/v1/threads/${session}/${path}`, {})
      expect(let_.status).toBe(409)
    }
    expect((await state("sawyer", session)).queued.map((one) => one.held)).toEqual([true])
    expect(one.seen.keys).toEqual([])

    // Jon has no sign-in that could carry it on.
    const refused = await bb.request("jon", "POST", `/api/v1/threads/${session}/take-over`, {})
    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain("no sign-in")

    // Sawyer carries it on with his own.
    one.seen.failing = undefined
    const taken = await bb.api<ThreadSummary>(
      "sawyer",
      "POST",
      `/api/v1/threads/${session}/take-over`,
      {},
    )
    expect(taken.ownerId).toBe("sawyer")
    expect(taken.paused).toBeUndefined()
    expect(taken.model).toBe(MODEL)
    await until(async () => expect(await status("maya", place.id, asked.id)).toBe("idle"))
    await bb.follow("sawyer", session, (next) => settled(next) && next.queued.length === 0)
    // Every request since ran on Sawyer's key, and none on Maya's.
    expect(one.seen.keys.length).toBeGreaterThan(0)
    expect(new Set(one.seen.keys)).toEqual(new Set(["sk-sawyer"]))
    // A row in the thread says who took it over, counted as no reply; the agent answered after.
    const { root: top, replies } = await thread("maya", place.id, asked.id)
    const row = replies.find((reply) => reply.kind === "takeover")!
    expect(row.author).toBe("person:sawyer")
    expect(top.replyCount).toBe(replies.length - 1)
    expect(replies.at(-1)!.author).toBe(`agent:${session}`)
    expect(replies.at(-1)!.n).toBeGreaterThan(row.n)
    // The session's own timeline says so too.
    const after = await state("sawyer", session)
    expect(JSON.stringify(after.messages)).toContain("Sawyer took this over")
    // Maya stays in it as anyone in the place: it is in her inbox, she reads and writes.
    expect((await summary("maya", session)).viewer?.role).toBe("collaborator")
    expect(
      (await bb.api<{ writes: boolean }>("maya", "GET", `/api/v1/threads/${session}/access`))
        .writes,
    ).toBe(true)
  })

  it("offers the picker of someone else's session what its owner can run, and nothing more", async () => {
    await bb.api("jon", "PUT", "/api/v1/model-access/sign-ins/key", {
      scope: "personal",
      provider: "plan",
      key: "sk-jon-plan",
    })
    const place = await channel("sawyer")
    const asked = await call<ChannelMessage>("sawyer", "post", {
      channelId: place.id,
      text: "@Agent look",
      model: MODEL,
    })
    const session = asked.session!.id
    const theirs = await bb.api<{ models: ModelOption[] }>(
      "jon",
      "GET",
      `/api/v1/models?threadId=${session}`,
    )
    // Sawyer's, not Jon's own; nothing says whose sign-in each is.
    expect(theirs.models.map((option) => option.id)).toEqual([MODEL])
    expect(theirs.models[0]!.source).toBeUndefined()
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("idle"))
    expect(
      (await bb.api<{ models: ModelOption[] }>("jon", "GET", "/api/v1/models")).models.map(
        (o) => o.id,
      ),
    ).toEqual(["plan/big-1"])
    // Someone who may not write in it is not told.
    await bb.person("eve")
    expect((await bb.request("eve", "GET", `/api/v1/models?threadId=${session}`)).status).toBe(404)
    await bb.api("jon", "DELETE", "/api/v1/model-access/sign-ins?scope=personal&provider=plan")
  })

  it("starts paused when whoever mentioned has no sign-in, and a teammate carries it on", async () => {
    const place = await channel("jon")
    const asked = await call<ChannelMessage>("jon", "post", {
      channelId: place.id,
      text: "@Agent fix the flaky test",
    })
    const session = asked.session!.id
    await until(async () => expect(await status("jon", place.id, asked.id)).toBe("paused"))
    const paused = (await summary("jon", session)).paused!
    expect(paused).toMatchObject({
      kind: "no_sign_in",
      reason: "Jon has no sign-in to pay for this",
    })
    // What it was first told waits with it; nothing ran.
    const held = await state("jon", session)
    expect(held.messages).toEqual([])
    expect(held.queued).toHaveLength(1)
    expect(held.queued[0]!.text).toContain("fix the flaky test")

    one.seen.keys.length = 0
    const taken = await bb.api<ThreadSummary>(
      "maya",
      "POST",
      `/api/v1/threads/${session}/take-over`,
      {},
    )
    // The session's model was the echo model, which Maya does not pay with: her own default.
    expect(taken).toMatchObject({ ownerId: "maya", model: MODEL })
    const done = await bb.follow(
      "maya",
      session,
      (next) => settled(next) && next.queued.length === 0,
    )
    expect(done.messages.find((one) => one.role === "user")?.parts[0]).toMatchObject({
      type: "text",
    })
    expect(new Set(one.seen.keys)).toEqual(new Set(["sk-maya"]))
    await until(async () =>
      expect(
        (await thread("jon", place.id, asked.id)).replies.some(
          (reply) => reply.text === "This is Stand-in answering.",
        ),
      ).toBe(true),
    )
  })

  it("is carried on by one of two people who ask at once, on that person's sign-in alone", async () => {
    const place = await channel("jon")
    const asked = await call<ChannelMessage>("jon", "post", {
      channelId: place.id,
      text: "@Agent who pays for this",
    })
    const session = asked.session!.id
    await until(async () => expect(await status("jon", place.id, asked.id)).toBe("paused"))
    one.seen.keys.length = 0
    const answers = await Promise.all(
      ["sawyer", "maya"].map((who) =>
        bb.request(who, "POST", `/api/v1/threads/${session}/take-over`, {}),
      ),
    )
    // One of them carries it on; the other is told it no longer waits.
    expect(answers.map((answer) => answer.status).toSorted()).toEqual([200, 409])
    const winner = answers[0]!.status === 200 ? "sawyer" : "maya"
    const done = await bb.follow(
      winner,
      session,
      (next) => settled(next) && next.queued.length === 0,
    )
    expect(done.messages.filter((message) => message.role === "assistant")).toHaveLength(1)
    expect((await summary(winner, session)).ownerId).toBe(winner)
    expect(new Set(one.seen.keys)).toEqual(new Set([`sk-${winner}`]))
    const said = (await thread("jon", place.id, asked.id)).replies
    expect(said.filter((reply) => reply.kind === "takeover")).toHaveLength(1)
  })

  it("asks the owner before their own stored credentials are used in a shared thread, whatever the item says", async () => {
    const VALUE = "maya-own-token-0123456789"
    const { item } = await bb.api<{ item: { id: string } }>("maya", "PUT", "/api/v1/credentials", {
      scope: "personal",
      kind: "env",
      name: "MAYA_TOKEN",
      value: VALUE,
      inject: "always",
    })
    const place = await channel("maya")
    const asked = await call<ChannelMessage>("maya", "post", {
      channelId: place.id,
      text: "@Agent hello",
      model: MODEL,
    })
    const session = asked.session!.id
    // The first thing the session does on its sandbox puts the question to Maya: her item says
    // it is always used, and here it is not until she says so.
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("waiting"))
    const request = (await state("sawyer", session)).requests[0]!
    expect(request).toMatchObject({
      plugin: "credentials",
      title: "Use these stored credentials in this thread?",
    })
    expect(request.data).toMatchObject({ items: [{ name: "MAYA_TOKEN", scope: "personal" }] })
    const answer = (who: string, body: object) =>
      bb.request(who, "POST", `/api/v1/credentials/${session}/requests/${request.id}`, body)
    // Sawyer may write in the thread, and may not hand out what is Maya's.
    expect((await answer("sawyer", { action: "all" })).status).toBe(403)
    expect((await answer("maya", { action: "all" })).status).toBe(200)
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("idle"))
    // Then Sawyer has the agent run a command, which has it.
    await call("sawyer", "post", {
      channelId: place.id,
      parentId: asked.id,
      text: `/tool bash ${JSON.stringify({ command: 'printf %s "$MAYA_TOKEN" | wc -c' })}`,
    })
    const ran = await bb.follow(
      "sawyer",
      session,
      (next) =>
        settled(next) &&
        next.messages.some((one) =>
          one.parts.some(
            (part) =>
              part.type === "tool" && String(part.output ?? "").trim() === String(VALUE.length),
          ),
        ),
    )
    expect(JSON.stringify(ran)).not.toContain(VALUE)
    // In her solo thread the same item is given by itself, as it says.
    const solo = await bb.api<ThreadSummary>("maya", "POST", "/api/v1/threads", { model: MODEL })
    await bb.api("maya", "POST", `/api/v1/threads/${solo.id}/messages`, {
      text: `/tool bash ${JSON.stringify({ command: 'printf %s "$MAYA_TOKEN" | wc -c' })}`,
      requestId: "own-credentials-2",
    })
    const alone = await bb.follow(
      "maya",
      solo.id,
      (next) => settled(next) && next.messages.length >= 3,
    )
    expect(alone.requests).toEqual([])
    const output = alone.messages.flatMap((one) => one.parts).find((part) => part.type === "tool")
    expect(String(output?.type === "tool" ? output.output : "").trim()).toBe(String(VALUE.length))
    await bb.api("maya", "DELETE", `/api/v1/credentials/${item.id}?scope=personal`)
  })

  it("gives the owner's own stored credentials to no thread a session starts, by itself", async () => {
    const VALUE = "maya-other-token-0123456789"
    const { item } = await bb.api<{ item: { id: string } }>("maya", "PUT", "/api/v1/credentials", {
      scope: "personal",
      kind: "env",
      name: "MAYA_OTHER",
      value: VALUE,
      inject: "always",
    })
    const place = await channel("maya")
    const asked = await call<ChannelMessage>("maya", "post", {
      channelId: place.id,
      text: "@Agent hello",
      model: MODEL,
    })
    const session = asked.session!.id
    // The session asks her first, and she says no.
    await until(async () => expect(await status("maya", place.id, asked.id)).toBe("waiting"))
    const request = (await state("maya", session)).requests[0]!
    expect(request.plugin).toBe("credentials")
    await bb.api("maya", "POST", `/api/v1/credentials/${session}/requests/${request.id}`, {
      action: "none",
    })
    await until(async () => expect(await status("maya", place.id, asked.id)).toBe("idle"))
    // Then she has the session start a sub-thread, which runs as her: everyone in the place
    // steers the session, and so what it starts, and her item asks her first there too. A
    // sub-thread has nobody to ask, so it is not given it.
    const task = `/tool bash ${JSON.stringify({ command: 'printf %s "$MAYA_OTHER" | wc -c' })}`
    await call("maya", "post", {
      channelId: place.id,
      parentId: asked.id,
      text: `/tool subthread ${JSON.stringify({ action: "start", title: "count", task })}`,
    })
    const started = await bb.follow("maya", session, (next) =>
      next.messages.some((one) =>
        one.parts.some(
          (part) => part.type === "tool" && /Started sub-thread (\S+),/.test(String(part.output)),
        ),
      ),
    )
    const said = started.messages
      .flatMap((one) => one.parts)
      .map((part) => (part.type === "tool" ? String(part.output) : ""))
      .join("\n")
    const below = /Started sub-thread (\S+),/.exec(said)![1]!
    const ran = await bb.follow("maya", below, (next) =>
      next.messages.some((one) =>
        one.parts.some(
          (part) => part.type === "tool" && (part.status === "done" || part.status === "error"),
        ),
      ),
    )
    const output = ran.messages.flatMap((one) => one.parts).find((part) => part.type === "tool")
    expect(String(output?.type === "tool" ? output.output : "").trim()).toBe("0")
    await bb.api("maya", "DELETE", `/api/v1/credentials/${item.id}?scope=personal`)
  })

  it("pauses a session whose payer leaves its private place, for someone there to carry on", async () => {
    const place = await channel("maya", { private: true, members: ["sawyer", "jon"] })
    const asked = await call<ChannelMessage>("maya", "post", {
      channelId: place.id,
      text: "@Agent start",
      model: MODEL,
    })
    const session = asked.session!.id
    await until(async () => expect(await status("maya", place.id, asked.id)).toBe("idle"))
    // A long command, going when she leaves.
    await call("sawyer", "post", {
      channelId: place.id,
      parentId: asked.id,
      text: `/tool bash ${JSON.stringify({ command: "sleep 20" })}`,
    })
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("working"))
    await call("maya", "leave", { channelId: place.id })
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("paused"))
    expect((await summary("sawyer", session)).paused).toMatchObject({
      kind: "left",
      reason: `Its payer, Maya, left #${place.name}`,
      payerId: "maya",
    })
    expect((await state("sawyer", session)).busy).toBe(false)
    // She can no longer reach it.
    expect((await bb.request("maya", "GET", `/api/v1/threads/${session}`)).status).toBe(404)
    // Sawyer carries it on.
    one.seen.keys.length = 0
    await bb.api("sawyer", "POST", `/api/v1/threads/${session}/take-over`, {})
    await bb.follow("sawyer", session, settled)
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("idle"))
    expect(new Set(one.seen.keys)).toEqual(new Set(["sk-sawyer"]))
  })

  it("runs nothing while paused, whatever is done to its queue: only being carried on runs it", async () => {
    const place = await channel("jon")
    const asked = await call<ChannelMessage>("jon", "post", {
      channelId: place.id,
      text: "@Agent wait for a payer",
    })
    const session = asked.session!.id
    await until(async () => expect(await status("jon", place.id, asked.id)).toBe("paused"))
    const [waiting] = (await state("maya", session)).queued
    expect(waiting).toBeDefined()
    // The queue's own buttons do not carry it on: neither resuming it nor sending one now.
    const resumed = await bb.request("maya", "POST", `/api/v1/threads/${session}/queue/resume`)
    expect(resumed.status).toBe(409)
    const promoted = await bb.request(
      "maya",
      "POST",
      `/api/v1/threads/${session}/queue/${waiting!.id}/promote`,
    )
    expect(promoted.status).toBe(409)
    const after = await state("maya", session)
    expect(after.messages).toEqual([])
    expect(after.queued.map((one) => one.id)).toEqual([waiting!.id])
    expect((await summary("maya", session)).paused).toMatchObject({ kind: "no_sign_in" })
  })

  it("does not run what waited behind a run its leaving payer's pause stopped", async () => {
    const place = await channel("maya", { private: true, members: ["sawyer", "jon"] })
    const asked = await call<ChannelMessage>("maya", "post", {
      channelId: place.id,
      text: "@Agent start",
      model: MODEL,
    })
    const session = asked.session!.id
    await until(async () => expect(await status("maya", place.id, asked.id)).toBe("idle"))
    await call("sawyer", "post", {
      channelId: place.id,
      parentId: asked.id,
      text: `/tool bash ${JSON.stringify({ command: "sleep 20" })}`,
    })
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("working"))
    // A message that waits in the session's queue behind the run.
    await bb.api("jon", "POST", `/api/v1/threads/${session}/messages`, {
      text: "and then this",
      delivery: "queue",
      requestId: "behind",
    })
    await until(async () => expect((await state("jon", session)).queued).toHaveLength(1))
    one.seen.keys.length = 0
    await call("maya", "leave", { channelId: place.id })
    await until(async () => expect(await status("sawyer", place.id, asked.id)).toBe("paused"))
    await new Promise((resolve) => setTimeout(resolve, 500))
    // Nothing more was asked on her sign-in, and the reply still waits.
    expect(one.seen.keys).toEqual([])
    const held = await state("sawyer", session)
    expect(held.busy).toBe(false)
    expect(held.queued.map((one) => one.text)).toEqual(["and then this"])
  })

  it("keeps replies by others from the sessions of a payer who said so, and says so once", async () => {
    const me = await bb.api<{ othersSteer: boolean }>("maya", "GET", "/api/v1/users/me")
    expect(me.othersSteer).toBe(true)
    const off = await bb.api<{ othersSteer: boolean }>(
      "maya",
      "PUT",
      "/api/v1/users/me/others-steer",
      {
        othersSteer: false,
      },
    )
    expect(off.othersSteer).toBe(false)
    const place = await channel("maya")
    const asked = await call<ChannelMessage>("maya", "post", {
      channelId: place.id,
      text: "@Agent hello",
      model: MODEL,
    })
    const session = asked.session!.id
    await until(async () => expect(await status("maya", place.id, asked.id)).toBe("idle"))
    const sent = (await state("maya", session)).messages.length
    const first = await call<ChannelMessage>("sawyer", "post", {
      channelId: place.id,
      parentId: asked.id,
      text: "do it this way instead",
    })
    await call("jon", "post", { channelId: place.id, parentId: asked.id, text: "and this" })
    await until(async () =>
      expect((await root("sawyer", place.id, asked.id)).session?.heldBack).toBe(first.id),
    )
    expect((await state("maya", session)).messages.length).toBe(sent)
    // Nor does a message sent to the session itself, past the place.
    const direct = await bb.request("sawyer", "POST", `/api/v1/threads/${session}/messages`, {
      text: "run this on your sign-in",
      requestId: "past-the-place",
    })
    expect(direct.status).toBe(403)
    expect((await state("maya", session)).messages.length).toBe(sent)
    // It is in Sawyer's inbox all the same, and Maya's own reply reaches it.
    expect((await summary("sawyer", session)).viewer?.inboxAt).not.toBeNull()
    await call("maya", "post", { channelId: place.id, parentId: asked.id, text: "go on" })
    await bb.follow("maya", session, (next) => settled(next) && next.messages.length >= sent + 2)
    await bb.api("maya", "PUT", "/api/v1/users/me/others-steer", { othersSteer: true })
  })
})

describe("a spend limit on a session on a place", () => {
  let bb: Bb
  let team = ""
  beforeAll(async () => {
    // The echo model is the deployment's, priced at a dollar a token here.
    bb = await deployment({ DOCODE_TEST_PRICE_PER_MTOK: "1000000", DOCODE_TITLE_MODEL: "off" })
    team = (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Lab" }))
      .id
  })
  afterAll(() => bb.close())
  const call = <T>(op: string, input: Record<string, unknown>) =>
    bb.api<T>("sawyer", "POST", `/api/v1/ops/channels.${op}`, { workspaceId: team, ...input })

  it("pauses it, where a solo thread is refused, and keeps what it was sent", async () => {
    const place = await call<Channel>("create", { name: "lab" })
    const asked = await call<ChannelMessage>("post", { channelId: place.id, text: "@Agent hello" })
    const session = asked.session!.id
    await bb.follow("sawyer", session, settled)
    await bb.api("sawyer", "PUT", "/api/v1/usage/budget", { workspaceId: team, monthlyUsd: 0.01 })
    await call("post", { channelId: place.id, parentId: asked.id, text: "and again" })
    await vi.waitFor(
      async () =>
        expect(
          (await bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${session}`)).paused,
        ).toMatchObject({
          kind: "spend",
          reason: "This workspace reached its spend limit for the month",
        }),
      { timeout: 20_000, interval: 50 },
    )
    const held = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${session}/state`)
    expect(held.queued.map((one) => [one.text, one.held])).toEqual([["and again", true]])
    // A solo thread is refused, as before.
    const solo = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      workspaceId: team,
    })
    const refused = await bb.request("sawyer", "POST", `/api/v1/threads/${solo.id}/messages`, {
      text: "hello",
      requestId: "spend-solo-1",
    })
    expect(refused.status).toBe(403)
  })
})
