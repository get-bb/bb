import type { ChannelThread } from "@do-code/plugin"
import type {
  Channel,
  ChannelMessage,
  RowPart,
  ThreadState,
  ThreadSummary,
} from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { ScheduleSummary } from "../schedules/contract.ts"
import { type Bb, callTool, deployment, newThread, settled } from "./helpers.ts"

/**
 * A schedule made by a session on a place reports into that place: into the session's thread,
 * or as a message of its own at the place's top level, with its run on it. A run that answers
 * `[SILENT]` posts nothing. Its runs are its maker's. docs/proposals/channels.md, section 8.
 */
describe("schedules in a place", () => {
  let bb: Bb
  let team = ""
  let storefront: Channel
  let ops: Channel
  /** The session on #storefront, started by Sawyer. */
  let session = ""
  /** The message it is on. */
  let root = ""

  const call = <T>(who: string, op: string, input: Record<string, unknown>) =>
    bb.api<T>(who, "POST", `/api/v1/ops/channels.${op}`, { workspaceId: team, ...input })
  const listOf = async (who = "sawyer") =>
    (
      await bb.api<{ schedules: ScheduleSummary[] }>(
        who,
        "GET",
        `/api/v1/schedules?workspaceId=${team}`,
      )
    ).schedules
  const until = async (id: string, done: (schedule: ScheduleSummary) => boolean) => {
    let schedule: ScheduleSummary | undefined
    await vi.waitFor(
      async () => {
        schedule = (await listOf()).find((one) => one.id === id)
        expect(schedule !== undefined && done(schedule)).toBe(true)
      },
      { timeout: 20_000, interval: 50 },
    )
    return schedule!
  }
  /** Have the session make a schedule, as `who`, and say which it is. */
  const make = async (args: Record<string, unknown>, who = "maya", threadId = session) => {
    const before = new Set((await listOf()).map((one) => one.id))
    const { call: made } = await callTool(
      bb,
      threadId,
      "schedule",
      { action: "create", schedule: "every 1d", ...args },
      who,
    )
    expect(made.status, made.output).toBe("done")
    return (await listOf()).find((one) => !before.has(one.id))!
  }
  const run = (id: string) =>
    bb.api<ScheduleSummary>("sawyer", "POST", `/api/v1/schedules/${id}/run`, { workspaceId: team })
  const replies = async () =>
    (await call<ChannelThread>("sawyer", "thread", { channelId: storefront.id, messageId: root }))
      .replies
  const top = async () =>
    (await call<{ messages: ChannelMessage[] }>("sawyer", "messages", { channelId: storefront.id }))
      .messages
  const reports = (state: ThreadState): RowPart[] =>
    state.messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "row" && part.kind === "schedules.reported" ? [part] : [],
      ),
    )

  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" })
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
    ops = await call<Channel>("sawyer", "create", {
      name: "ops",
      private: true,
      members: ["maya"],
    })
    const posted = await call<ChannelMessage>("sawyer", "post", {
      channelId: storefront.id,
      text: "@Agent keep an eye on the orders",
    })
    session = posted.session!.id
    root = posted.id
    await bb.follow("sawyer", session, settled)
  })
  afterAll(() => bb.close())

  it("reports into the session's thread, on its maker's sign-in", async () => {
    const made = await make({ prompt: "Count the open orders" })
    expect(made).toMatchObject({
      createdBy: "maya",
      threadId: session,
      place: { channelId: storefront.id, name: "storefront", topLevel: false },
    })
    const before = (await replies()).length
    await run(made.id)
    const done = await until(made.id, (one) => !one.running && one.lastRun !== null)
    expect(done.lastRun?.outcome).toBe("delivered")
    // The run is Maya's, though the session is Sawyer's, and is read by the channel.
    const ran = await bb.api<ThreadSummary>(
      "jon",
      "GET",
      `/api/v1/threads/${done.lastRun!.threadId}`,
    )
    expect(ran).toMatchObject({ kind: "schedule", parentId: session, ownerId: "maya" })
    // It arrives in the session, which passes it on: its reply is in the thread.
    await vi.waitFor(
      async () => {
        const state = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${session}/state`)
        expect(JSON.stringify(reports(state))).toContain("Count the open orders")
        expect((await replies()).length).toBeGreaterThan(before)
      },
      { timeout: 20_000, interval: 100 },
    )
    const said = (await replies()).slice(before)
    expect(said.every((one) => one.author === `agent:${session}`)).toBe(true)
    expect(said.length).toBeGreaterThan(0)
  })

  it("posts nothing when a run has nothing to say", async () => {
    const made = await make({ prompt: "Look for refunds\n/reply [SILENT]" })
    await bb.follow("sawyer", session, settled)
    const before = (await replies()).length
    const state = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${session}/state`)
    const rows = reports(state).length
    await run(made.id)
    const done = await until(made.id, (one) => !one.running && one.lastRun !== null)
    expect(done.lastRun?.outcome).toBe("silent")
    await bb.follow("sawyer", session, settled)
    expect((await replies()).length).toBe(before)
    const after = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${session}/state`)
    expect(reports(after)).toHaveLength(rows)
  })

  it("reports at the place's top level, with the run on its message, which replies reach", async () => {
    const made = await make({ prompt: "Sum up the day's orders", report_to: "channel" })
    expect(made.place?.topLevel).toBe(true)
    await run(made.id)
    const done = await until(made.id, (one) => !one.running && one.lastRun !== null)
    expect(done.lastRun?.outcome, done.lastRun?.reason).toBe("delivered")
    const runId = done.lastRun!.threadId!
    const message = (await top()).find((one) => one.session?.id === runId)!
    expect(message).toBeDefined()
    expect(message.author).toBe(`agent:${runId}`)
    expect(message.parentId).toBeNull()
    expect(message.text).toContain("Sum up the day's orders")
    // Nothing of the run was written into the session's thread meanwhile.
    expect((await replies()).some((one) => one.author === `agent:${runId}`)).toBe(false)
    // Jon replies under it, and the run answers him there, on Maya's sign-in.
    await call("jon", "post", {
      channelId: storefront.id,
      parentId: message.id,
      text: "Which order was largest?",
    })
    await vi.waitFor(
      async () => {
        const thread = await call<ChannelThread>("jon", "thread", {
          channelId: storefront.id,
          messageId: message.id,
        })
        expect(thread.replies.map((one) => one.author)).toContain(`agent:${runId}`)
        expect(thread.replies.at(-1)?.text).toContain("Which order was largest?")
      },
      { timeout: 20_000, interval: 100 },
    )
    const ran = await bb.api<ThreadSummary>("jon", "GET", `/api/v1/threads/${runId}`)
    expect(ran.ownerId).toBe("maya")
    expect(ran.channel).toMatchObject({ id: storefront.id, messageId: message.id })
  })

  it("posts no message at the top level when a run has nothing to say", async () => {
    const made = await make({ prompt: "Any fraud?\n/reply [SILENT]", report_to: "channel" })
    const before = (await top()).length
    await run(made.id)
    const done = await until(made.id, (one) => !one.running && one.lastRun !== null)
    expect(done.lastRun?.outcome).toBe("silent")
    expect((await top()).length).toBe(before)
  })

  it("lists what is scheduled in the place, which anyone there can stop through it", async () => {
    const listed = await callTool(bb, session, "schedule", { action: "list" }, "jon")
    expect(listed.call.output).toContain("Scheduled in #storefront:")
    expect(listed.call.output).toContain("Count the open orders")
    expect(listed.call.output).toContain("as a message of its own")
    expect(listed.call.output).toContain('Stop one with action "remove"')
    const [first] = (await listOf()).filter((one) => one.place?.channelId === storefront.id)
    const stopped = await callTool(
      bb,
      session,
      "schedule",
      { action: "remove", id: first!.id },
      "jon",
    )
    expect(stopped.call.status).toBe("done")
    expect((await listOf()).some((one) => one.id === first!.id)).toBe(false)
    // Settings shows each with its place.
    for (const one of await listOf("jon")) {
      if (one.threadId === session) expect(one.place?.name).toBe("storefront")
    }
    // A session on another place lists its own, and none of #storefront's.
    const other = await call<ChannelMessage>("sawyer", "post", {
      channelId: ops.id,
      text: "@Agent hello",
    })
    await bb.follow("sawyer", other.session!.id, settled)
    const theirs = await callTool(bb, other.session!.id, "schedule", { action: "list" })
    expect(theirs.call.output).toContain("Nothing is scheduled in #ops.")
  })

  it("does and runs only what its maker says, on their sign-in: anyone there may stop it", async () => {
    const made = await make({ prompt: "Tidy the stock list" })
    expect(made.createdBy).toBe("maya")
    const ask = (who: string, method: string, path: string, body: object = {}) =>
      method === "DELETE"
        ? bb.request(who, method, `/api/v1/schedules/${made.id}?workspaceId=${team}`)
        : bb.request(who, method, `/api/v1/schedules/${made.id}${path}`, {
            workspaceId: team,
            ...body,
          })
    // Jon reads the channel, and Maya pays for the schedule's runs: he may not have one run now,
    // nor say what it does, where or when, which would be steering what runs on her sign-in (and
    // a check is a command on the session's computer whose output whoever tries it reads).
    expect((await ask("jon", "POST", "/run")).status).toBe(403)
    for (const change of [
      { prompt: "Mine now" },
      { schedule: "every 1m" },
      { timezone: "Asia/Tokyo" },
      { check: "true" },
      { computer: "shell" },
    ]) {
      expect((await ask("jon", "PATCH", "", change)).status).toBe(403)
    }
    expect((await listOf()).find((one) => one.id === made.id)?.prompt).toBe("Tidy the stock list")
    // He may hold it, and Maya may start it again; and anyone there may remove it.
    expect((await ask("jon", "PATCH", "", { enabled: false })).status).toBe(200)
    expect((await ask("jon", "PATCH", "", { enabled: true })).status).toBe(403)
    expect((await ask("maya", "PATCH", "", { enabled: true, prompt: "Tidy it" })).status).toBe(200)
    expect((await ask("jon", "DELETE", "")).status).toBe(200)

    // The same of a schedule in a thread of Sawyer's that the whole team reads: Jon may not have
    // its check run his command on Sawyer's thread's computer, and read what it printed.
    const solo = await newThread(bb, "sawyer", { workspaceId: team })
    const his = await make({ prompt: "Look at the queue" }, "sawyer", solo.id)
    const patch = (who: string, body: object) =>
      bb.request(who, "PATCH", `/api/v1/schedules/${his.id}`, { workspaceId: team, ...body })
    expect((await patch("jon", { check: "cat ~/.ssh/id_ed25519" })).status).toBe(403)
    expect((await patch("sawyer", { check: "true" })).status).toBe(200)
  })

  it("reports at a place's top level only from a session on one", async () => {
    const solo = await newThread(bb, "sawyer", { workspaceId: team })
    const { call: refused } = await callTool(bb, solo.id, "schedule", {
      action: "create",
      schedule: "every 1d",
      prompt: "Nowhere to post",
      report_to: "channel",
    })
    expect(refused.status).toBe("error")
    expect(refused.output).toContain("Only a session on a channel")
  })
})
