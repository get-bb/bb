import type { ChannelThread } from "@do-code/plugin"
import type { Channel, ChannelMessage, ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { type Bb, deployment, settled } from "./helpers.ts"

/**
 * A session on a place's thread with the built-in plugins in it: a question the agent asks there
 * is answered by someone of the place who is not the session's owner, and nobody outside the
 * place sees it. The rest is in packages/server/test/session.test.ts.
 */
describe("a session in a direct message", () => {
  let bb: Bb
  let team = ""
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
  })
  afterAll(() => bb.close())

  const call = <T>(who: string, op: string, input: Record<string, unknown>) =>
    bb.api<T>(who, "POST", `/api/v1/ops/channels.${op}`, { workspaceId: team, ...input })
  const root = (who: string, channelId: string, messageId: string) =>
    call<ChannelThread>(who, "thread", { channelId, messageId }).then((thread) => thread.root)

  it("has its questions answered by either of its two people, and by nobody else", async () => {
    const dm = await call<Channel>("maya", "direct", { userId: "jon" })
    const asked = await call<ChannelMessage>("maya", "post", {
      channelId: dm.id,
      text: "@Agent help us pick",
    })
    expect(asked.session).not.toBeNull()
    const session = asked.session!.id
    await bb.follow("maya", session, settled)
    expect((await bb.api<ThreadSummary>("jon", "GET", `/api/v1/threads/${session}`)).ownerId).toBe(
      "maya",
    )
    // Jon has the agent ask, in Maya's session.
    const question = { question: "Which?", choices: ["the red one", "the blue one"] }
    await call("jon", "post", {
      channelId: dm.id,
      parentId: asked.id,
      text: `/tool ask_user ${JSON.stringify(question)}`,
    })
    await vi.waitFor(async () =>
      expect((await root("jon", dm.id, asked.id)).session?.status).toBe("waiting"),
    )
    const state = await bb.api<ThreadState>("jon", "GET", `/api/v1/threads/${session}/state`)
    expect(state.requests).toHaveLength(1)
    const request = state.requests[0]!
    // Sawyer, an owner of the team and not in the direct message, can neither see nor answer it.
    expect((await bb.request("sawyer", "GET", `/api/v1/threads/${session}/state`)).status).toBe(404)
    expect(
      (
        await bb.request("sawyer", "POST", `/api/v1/ask/${session}/requests/${request.id}`, {
          action: "1",
        })
      ).status,
    ).toBe(404)
    // Jon, who is not its owner, answers.
    const answered = await bb.request(
      "jon",
      "POST",
      `/api/v1/ask/${session}/requests/${request.id}`,
      { action: "1" },
    )
    expect(answered.status).toBe(200)
    await vi.waitFor(async () =>
      expect((await root("maya", dm.id, asked.id)).session?.status).toBe("idle"),
    )
    // What the agent said is in the thread; its tool call is not.
    const { replies } = await call<ChannelThread>("maya", "thread", {
      channelId: dm.id,
      messageId: asked.id,
    })
    const agent = replies.filter((one) => one.author === `agent:${session}`)
    expect(agent.length).toBeGreaterThanOrEqual(2)
    expect(agent.some((one) => one.text.includes("ask_user"))).toBe(false)
  })
})
