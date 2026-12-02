import type { TranscriptEntry, TranscriptPage } from "@do-code/protocol"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createInstalledPlugin, turnOf } from "../installed/server.ts"
import { type Bb, deployment, newThread, settled } from "./helpers.ts"

/**
 * A plugin that keeps a log of what it hears beside its workspace: each turn, and how much of
 * the thread's transcript it could read from there. It fails the first time it hears of a thread
 * whose title says so, to be tried again.
 */
const CODE = `export default function server(bb) {
  const Log = { kind: "log", initial: () => ({ turns: [], reads: [], failed: [], changed: [] }) }
  bb.on("threads.turn", async (payload) => {
    const threadId = payload.data.thread.id
    if (payload.data.turn.asked.includes("fail once")) {
      const log = await bb.workspace.doc(Log).get()
      if (!log.failed.includes(payload.id)) {
        await bb.workspace.doc(Log).update((log) => { log.failed.push(payload.id) })
        throw new Error("not this time")
      }
    }
    const page = await bb.call("threads.transcript", { threadId, limit: 50 })
    await bb.workspace.doc(Log).update((log) => {
      log.turns.push(payload)
      log.reads.push({ threadId, kinds: page.entries.map((entry) => entry.kind) })
    })
    await bb.ui.publish("log", { turns: 1 })
  })
  bb.on("resources.changed", async (payload) => {
    await bb.workspace.doc(Log).update((log) => { log.changed.push(payload) })
  })
  bb.implement("log", async () => bb.workspace.doc(Log).get())
}
`

const manifest = (id: string, of: "workspace" | "mine") => ({
  id,
  name: "Turn log",
  permissions: { threads: "read", storage: "512KB" },
  contributes: {
    events: [{ name: "threads.turn", of }, "resources.changed"],
    operations: [{ name: "log", kind: "read" }],
  },
})

type Logged = {
  turns: {
    id: string
    event: string
    workspaceId: string
    data: {
      thread: { id: string; workspaceId: string; createdBy: string | null }
      status: string
      turn: { asked: string; answer: string; answerEntryId: string | null; tools: unknown[] }
      resources: unknown[]
    }
  }[]
  reads: { threadId: string; kinds: string[] }[]
  failed: string[]
  changed: unknown[]
}

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let tries = 0; tries < 200; tries++) {
    const found = await read()
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

describe("turns, transcripts and a person's own events", () => {
  let bb: Bb
  let team: { id: string }
  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" }, [
      createInstalledPlugin({ eventRetryMs: [100, 100, 100] }),
    ])
    await bb.person("maya")
    team = await bb.api("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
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
    for (const [id, workspaceId, of] of [
      ["team-log", team.id, "workspace"],
      ["my-log", "personal:sawyer", "mine"],
    ] as const) {
      const installed = await bb.request("sawyer", "PUT", `/api/v1/installed/${id}`, {
        workspaceId,
        manifest: manifest(id, of),
        code: CODE,
      })
      expect(installed.status, await installed.clone().text()).toBe(200)
    }
  })
  afterAll(() => bb.close())

  const log = async (plugin: string, workspaceId: string): Promise<Logged> => {
    const response = await bb.request("sawyer", "POST", `/api/v1/installed/${plugin}/queries/log`, {
      workspaceId,
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return ((await response.json()) as { result: Logged }).result
  }
  const say = async (user: string, threadId: string, text: string) => {
    await bb.api(user, "POST", `/api/v1/threads/${threadId}/messages`, {
      text,
      requestId: crypto.randomUUID(),
    })
    return bb.follow(user, threadId, (state) => settled(state) && state.messages.length >= 2)
  }

  it("reads a thread's transcript in pi's own format, backwards and forwards", async () => {
    const thread = await newThread(bb, "sawyer", { workspaceId: team.id })
    await say("sawyer", thread.id, "Hello there")
    const page = await bb.api<TranscriptPage>(
      "sawyer",
      "GET",
      `/api/v1/threads/${thread.id}/transcript`,
    )
    const user = page.entries.find((entry) => (entry.messages[0] as { role?: string })?.role === "user")
    const assistant = page.entries.find(
      (entry) => (entry.messages[0] as { role?: string })?.role === "assistant",
    )
    expect(user?.messages[0]).toMatchObject({ role: "user" })
    expect(JSON.stringify(user?.messages[0])).toContain("Hello there")
    expect(assistant?.messages[0]).toMatchObject({ role: "assistant", content: expect.any(Array) })
    // Oldest first, and what came after an entry is read from it.
    const ids = page.entries.map((entry) => entry.id)
    expect([...ids].sort()).toEqual(ids)
    const after = await bb.api<TranscriptPage>(
      "sawyer",
      "GET",
      `/api/v1/threads/${thread.id}/transcript?after=${encodeURIComponent(ids[0]!)}`,
    )
    expect(after.entries.map((entry) => entry.id)).toEqual(ids.slice(1))
    // Someone who may not read the thread may not read its transcript.
    const outsider = await bb.person("lee")
    void outsider
    const refused = await bb.request("lee", "GET", `/api/v1/threads/${thread.id}/transcript`)
    expect(refused.status).toBeGreaterThanOrEqual(400)
  })

  it("tells a workspace's plugin of each turn, which can then read the thread", async () => {
    const thread = await newThread(bb, "maya", { workspaceId: team.id })
    await say("maya", thread.id, "Summarise the plan please")
    const found = await until(async () => {
      const logged = await log("team-log", team.id)
      return logged.turns.some((turn) => turn.data.thread.id === thread.id) ? logged : undefined
    }, "the turn")
    const turn = found.turns.find((one) => one.data.thread.id === thread.id)!
    expect(turn).toMatchObject({
      event: "threads.turn",
      workspaceId: team.id,
      data: {
        thread: { id: thread.id, workspaceId: team.id, createdBy: "maya" },
        status: "done",
        turn: { asked: "Summarise the plan please" },
        resources: [],
      },
    })
    expect(turn.data.turn.answer).not.toBe("")
    expect(turn.data.turn.answerEntryId).toEqual(expect.any(String))
    const read = found.reads.find((one) => one.threadId === thread.id)!
    expect(read.kinds.length).toBeGreaterThan(1)
  })

  it("tells a person's own plugin of their turns in any workspace, and of nobody else's", async () => {
    const mine = await newThread(bb, "sawyer", { workspaceId: team.id })
    const theirs = await newThread(bb, "maya", { workspaceId: team.id })
    await say("maya", theirs.id, "Maya's question")
    await say("sawyer", mine.id, "Sawyer's question")
    const found = await until(async () => {
      const logged = await log("my-log", "personal:sawyer")
      return logged.turns.some((turn) => turn.data.thread.id === mine.id) ? logged : undefined
    }, "sawyer's turn")
    const turn = found.turns.find((one) => one.data.thread.id === mine.id)!
    expect(turn.workspaceId).toBe(team.id)
    expect(turn.data.turn.asked).toBe("Sawyer's question")
    // It read the thread from its own workspace, though the thread is in the team's.
    expect(found.reads.some((one) => one.threadId === mine.id)).toBe(true)
    expect(found.turns.map((one) => one.data.thread.id)).not.toContain(theirs.id)
  })

  it("tries an event again when the plugin fails on it", async () => {
    const thread = await newThread(bb, "sawyer", { workspaceId: team.id })
    await say("sawyer", thread.id, "fail once, then work")
    const found = await until(async () => {
      const logged = await log("team-log", team.id)
      return logged.turns.some((turn) => turn.data.thread.id === thread.id) ? logged : undefined
    }, "the retried turn")
    const turn = found.turns.find((one) => one.data.thread.id === thread.id)!
    expect(found.failed).toContain(turn.id)
    expect(found.turns.filter((one) => one.data.thread.id === thread.id)).toHaveLength(1)
  })
})

describe("turnOf", () => {
  const entry = (id: string, kind: string, message: Record<string, unknown>): TranscriptEntry => ({
    id,
    kind,
    messages: [message as TranscriptEntry["messages"][number]],
  })
  it("takes the newest turn: what was asked, the tools, and the last words", () => {
    const turn = turnOf([
      entry("1", "pi.user", { role: "user", content: "old" }),
      entry("2", "pi.assistant", { role: "assistant", content: [{ type: "text", text: "old answer" }] }),
      entry("3", "docode.message", { role: "user", content: [{ type: "text", text: "Open a PR" }] }),
      entry("4", "pi.assistant", {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "gh pr create" } }],
      }),
      entry("5", "pi.toolResult", { role: "toolResult", toolCallId: "c1", isError: true, content: [] }),
      entry("6", "pi.assistant", { role: "assistant", content: [{ type: "text", text: "Opened #88" }] }),
    ])
    expect(turn).toEqual({
      firstEntryId: "3",
      lastEntryId: "6",
      asked: "Open a PR",
      askedEntryId: "3",
      answer: "Opened #88",
      answerEntryId: "6",
      tools: [{ name: "bash", args: '{"command":"gh pr create"}', isError: true }],
    })
  })
  it("is null when the agent has said nothing yet", () => {
    expect(turnOf([entry("1", "pi.user", { role: "user", content: "hi" })])).toBeNull()
  })
})
