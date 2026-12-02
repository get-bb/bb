import { fileURLToPath } from "node:url"
import { buildPlugin } from "../../apps/cli/src/main.ts"
import type { CheckedDecideRequest, CheckedModelRequest } from "@do-code/isolate"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { ThreadSummary, TranscriptPage } from "@do-code/protocol"
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux"
import { createInstalledPlugin } from "../installed/server.ts"
import { type Bb, deployment, newThread, settled } from "./helpers.ts"

/**
 * examples/command-center as `docode plugin install` installs it: in a person's own workspace,
 * hearing that person's turns in a team's workspace. The models are stand-ins: the decision says yes to the rule about waiting only when the agent
 * asked for an approval, and the writer answers the schema it was given.
 */
const folder = fileURLToPath(new URL("../../examples/command-center/", import.meta.url))

type Entry = {
  id: string
  kind: string
  title: string
  summary: string
  rules: string[]
  thread: { id: string; workspaceId: string }
  messageId: string | null
  attachments: { type: string; text?: string }[]
  read: boolean
}

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let tries = 0; tries < 200; tries++) {
    const found = await read()
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

describe("examples/command-center", () => {
  let bb: Bb
  let team: { id: string }
  const decided: CheckedDecideRequest[] = []
  const written: CheckedModelRequest[] = []
  const usage = { inputTokens: 10, outputTokens: 5, cost: 0.001 }

  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" }, [
      createInstalledPlugin({
        decide: async (request) => {
          decided.push(request)
          // What develop.sh said for an OpenAI account that may not ask the decisions endpoint.
          if (request.input.includes("explode")) {
            return {
              answers: {},
              usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
              error:
                'The decision model could not be asked: OpenAI Decisions error (401): {"error":{"message":"Unauthorized","type":"rejected_by_access_enforcement","code":"no_matching_rule"}}',
            }
          }
          const asksApproval = request.input.includes("approve")
          return {
            answers: Object.fromEntries(
              Object.keys(request.questions).map((name) => [
                name,
                { yes: name === "waiting" && asksApproval ? 0.93 : 0.04 },
              ]),
            ),
            usage,
          }
        },
        complete: async (request) => {
          written.push(request)
          const json = {
            title: "The deploy waits for your approval",
            summary: "The agent is ready to deploy and needs you to approve it.",
            kind: "needs",
            quote: "Shall I go ahead?",
          }
          return { text: JSON.stringify(json), json, usage }
        },
        listModels: async () => ({
          models: [
            { id: "acme/chat-1", name: "Acme Chat", provider: "Acme", kind: "chat", source: "personal" },
            { id: "acme/decider-1", name: "Acme Decider", provider: "Acme", kind: "decision", inputCost: 0.1, source: "personal" },
          ],
          defaults: { decide: null, chat: null },
        }),
      }),
    ])
    team = await bb.api("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
    // As `docode plugin install` sends it.
    const built = await buildPlugin(folder)
    expect(Object.keys(built.frames)).toEqual(["log.html"])
    const installed = await bb.request("sawyer", "PUT", "/api/v1/installed/command-center", {
      workspaceId: "personal:sawyer",
      manifest: built.manifest,
      code: built.code,
      frames: built.frames,
    })
    expect(installed.status, await installed.clone().text()).toBe(200)
  })
  afterAll(() => bb.close())

  const ask = async <T>(name: string, payload?: unknown): Promise<T> => {
    const response = await bb.request("sawyer", "POST", "/api/v1/installed/command-center/ask", {
      workspaceId: "personal:sawyer",
      name,
      payload,
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return ((await response.json()) as { result: T }).result
  }
  const unread = async () => {
    const response = await bb.request(
      "sawyer",
      "POST",
      "/api/v1/installed/command-center/queries/unread",
      { workspaceId: "personal:sawyer" },
    )
    expect(response.status, await response.clone().text()).toBe(200)
    return ((await response.json()) as { result: { count: number } }).result.count
  }
  const turn = async (text: string) => {
    const { id: threadId } = await newThread(bb, "sawyer", { workspaceId: team.id })
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text,
      requestId: crypto.randomUUID(),
    })
    await bb.follow("sawyer", threadId, (state) => settled(state) && state.messages.length >= 2)
    return threadId
  }

  it("judges each turn by the rules, and writes only the one that matched", async () => {
    const quiet = await turn("Rename the variable in utils.ts")
    await until(
      async () => (decided.some((one) => one.input.includes("Rename the variable")) ? true : undefined),
      "the quiet turn to be judged",
    )
    const asking = await turn("Deploy it, but ask me to approve first")
    const { entries } = await until(async () => {
      const log = await ask<{ entries: Entry[] }>("log")
      return log.entries.length > 0 ? log : undefined
    }, "an entry")

    // One question per rule that is on, all five by default, on the deployment's defaults.
    const judged = decided.find((one) => one.input.includes("approve"))!
    expect(judged.tier).toBe("decide")
    expect(judged.model).toBeUndefined()
    expect(Object.keys(judged.questions).sort()).toEqual(["ci", "failed", "pr", "ships", "waiting"])
    expect(written).toHaveLength(1)
    expect(written[0]!.tier).toBe("small")
    expect(written[0]!.model).toBeUndefined()
    expect(written[0]!.schema).toMatchObject({ required: ["title", "summary", "kind", "quote"] })

    expect(entries).toHaveLength(1)
    const [entry] = entries
    expect(entry).toMatchObject({
      kind: "needs",
      title: "The deploy waits for your approval",
      thread: { id: asking, workspaceId: team.id },
      read: false,
    })
    expect(entry!.rules).toEqual([
      "The agent stopped to wait for me: it asked a question or needs an approval",
    ])
    expect(entry!.messageId).toEqual(expect.any(String))
    expect(entry!.attachments).toContainEqual({ type: "quote", text: "Shall I go ahead?" })
    expect(entries.some((one) => one.thread.id === quiet)).toBe(false)
    expect(await unread()).toBe(1)

    const { stats } = await ask<{
      stats: { checked: number; written: number; spent: number; lastCheckedAt?: number; lastError?: unknown }
    }>("log")
    expect(stats.checked).toBeGreaterThanOrEqual(2)
    expect(stats.written).toBe(1)
    // What the list's status line says: how many were checked, and when last.
    expect(stats.lastCheckedAt).toBeGreaterThan(Date.now() - 60_000)
    expect(stats.lastError ?? null).toBeNull()
  })

  it("keeps why the last check failed, until one works again", async () => {
    await turn("This turn will explode")
    type Failed = { lastError?: string | null; lastErrorAt?: number; lastErrorDetail?: string; lastCheckedAt?: number }
    const failed = await until(async () => {
      const { stats } = await ask<{ stats: Failed }>("log")
      return stats.lastError ? stats : undefined
    }, "the failed check")
    // Said shortly in the list, with the whole of it kept beside.
    expect(failed.lastError).toBe("the triage model refused the request (401 Unauthorized)")
    expect(failed.lastErrorAt).toBeGreaterThan(Date.now() - 60_000)
    expect(failed.lastErrorDetail).toContain("rejected_by_access_enforcement")
    await turn("Rename another variable")
    await until(async () => {
      const { stats } = await ask<{ stats: Failed }>("log")
      return stats.lastError === null && (stats.lastCheckedAt ?? 0) > failed.lastErrorAt! ? true : undefined
    }, "a check that worked")
  })

  it("lets the person choose its models, decision models first, and asks them", async () => {
    const offered = await ask<{ models: { id: string; kind: string }[]; defaults: unknown }>("models")
    expect(offered.models.map((one) => one.id)).toEqual(["acme/decider-1", "acme/chat-1"])
    expect(offered.defaults).toEqual({ decide: null, chat: null })
    // A decision model cannot write, and a model the workspace cannot ask is refused.
    for (const models of [{ writer: "acme/decider-1" }, { triage: "other/model" }]) {
      const refused = await bb.request("sawyer", "POST", "/api/v1/installed/command-center/ask", {
        workspaceId: "personal:sawyer",
        name: "setModels",
        payload: { models },
      })
      expect(refused.status).not.toBe(200)
    }
    await ask("setModels", { models: { triage: "acme/decider-1", writer: "acme/chat-1", agent: "" } })
    const { settings } = await ask<{ settings: { models?: unknown } }>("log")
    expect(settings.models).toEqual({ triage: "acme/decider-1", writer: "acme/chat-1" })
    await turn("Deploy the docs, but ask me to approve first")
    await until(
      async () => (written.length >= 2 ? true : undefined),
      "the entry written with the chosen writer",
    )
    expect(decided.find((one) => one.input.includes("Deploy the docs"))!.model).toBe("acme/decider-1")
    expect(written.at(-1)!.model).toBe("acme/chat-1")
    await ask("setModels", { models: {} })
  })

  it("keeps the list's width where the page cannot", async () => {
    await ask("layout", { listWidth: 420 })
    expect((await ask<{ settings: { listWidth?: number } }>("log")).settings.listWidth).toBe(420)
    await ask("layout", { listWidth: null })
    expect((await ask<{ settings: { listWidth?: number } }>("log")).settings.listWidth).toBeUndefined()
  })

  it("marks entries read, and keeps the rules a person writes", async () => {
    await ask("read", { all: true })
    expect(await unread()).toBe(0)
    await ask("rules", {
      rules: [{ id: "waiting", text: "The agent needs me", on: true }, { text: "  " }],
      threshold: 0.8,
    })
    const { settings } = await ask<{ settings: { rules: unknown[]; threshold: number } }>("log")
    expect(settings).toEqual({
      rules: [{ id: "waiting", text: "The agent needs me", on: true }],
      threshold: 0.8,
    })
  })
})

describe("examples/command-center's writing agent", () => {
  let bb: Bb
  let team: { id: string }
  const usage = { inputTokens: 10, outputTokens: 5, cost: 0.001 }
  /** What each agent model call was last asked, by its thread's first words. */
  const asked: string[] = []
  const NOTIFICATION = {
    title: "The deploy is waiting for your approval",
    description: "The build is green; approve it to run deploy.sh.",
    kind: "update",
    body_html: '<div style="color:var(--success)">3 checks passed</div>',
    actions: [
      { label: "Deploy it", reply: "Yes, go ahead and deploy.", primary: true },
      { label: "Not now", reply: "Hold off for now." },
      { label: "The run", url: "https://github.com/acme/app/actions/runs/1" },
      { label: "Nowhere", url: "javascript:alert(1)" },
    ],
  }

  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" }, [
      createInstalledPlugin({
        decide: async (request) => ({
          answers: Object.fromEntries(
            Object.keys(request.questions).map((name) => [
              name,
              { yes: name === "waiting" && request.input.includes("approve") ? 0.93 : 0.04 },
            ]),
          ),
          usage,
        }),
        complete: async () => ({ text: "{}", json: { title: "plain", summary: "plain" }, usage }),
        // The agent runs on the deployment's echo model, scripted below.
        agentModel: async () => "echo/echo-1",
        hiddenIdleMs: 5_000,
      }),
    ])
    type Block = { type: string; text?: string }
    const textOf = (content: string | Block[] | undefined) =>
      typeof content === "string"
        ? content
        : (content ?? []).map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("")
    const model = (context: { messages: { role: string; content: string | Block[] }[] }) => {
      const first = textOf(context.messages.find((message) => message.role === "user")?.content)
      const last = context.messages.at(-1)
      if (!first.includes("You are Command Center's writer")) {
        return fauxAssistantMessage(`You said: ${textOf(context.messages.findLast((m) => m.role === "user")?.content)}`)
      }
      asked.push(first)
      if (last?.role === "toolResult") return fauxAssistantMessage("")
      return fauxAssistantMessage([fauxToolCall("add_notification", NOTIFICATION as never)], { stopReason: "toolUse" })
    }
    bb.platform.models.faux!.setResponses(Array.from({ length: 64 }, () => model as never))
    team = await bb.api("sawyer", "POST", "/api/v1/workspaces", { name: "Tidewater" })
    const built = await buildPlugin(folder)
    const installed = await bb.request("sawyer", "PUT", "/api/v1/installed/command-center", {
      workspaceId: "personal:sawyer",
      manifest: built.manifest,
      code: built.code,
      frames: built.frames,
    })
    expect(installed.status, await installed.clone().text()).toBe(200)
  })
  afterAll(() => bb.close())

  const ask = async <T>(name: string, payload?: unknown): Promise<T> => {
    const response = await bb.request("sawyer", "POST", "/api/v1/installed/command-center/ask", {
      workspaceId: "personal:sawyer",
      name,
      payload,
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return ((await response.json()) as { result: T }).result
  }

  let agentThreadId = ""
  let sourceThreadId = ""

  it("has an agent out of sight write the entry, with a page and replies", async () => {
    const { id: threadId } = await newThread(bb, "sawyer", { workspaceId: team.id })
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text: "Deploy it, but ask me to approve first",
      requestId: crypto.randomUUID(),
    })
    const entry = await until(async () => {
      const log = await ask<{ entries: (Entry & { writing?: boolean; body?: string; actions?: unknown[]; agentThreadId?: string })[] }>("log")
      const found = log.entries.find((one) => one.thread.id === threadId)
      return found !== undefined && found.writing === false ? found : undefined
    }, "the agent's entry")

    expect(asked[0]).toContain("Deploy it, but ask me to approve first")
    expect(asked[0]).toContain("The agent stopped to wait for me")
    expect(entry).toMatchObject({
      title: NOTIFICATION.title,
      summary: NOTIFICATION.description,
      actions: [
        { label: "Deploy it", reply: "Yes, go ahead and deploy.", primary: true },
        { label: "Not now", reply: "Hold off for now." },
        { label: "The run", url: "https://github.com/acme/app/actions/runs/1" },
      ],
    })
    const { html } = await ask<{ html: string }>("body", { key: entry.body })
    expect(html).toBe(NOTIFICATION.body_html)

    // Its thread is the plugin's, out of sight: in no list, but its owner may open it.
    const agentThread = await bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${entry.agentThreadId}`)
    expect(agentThread).toMatchObject({ kind: "plugin", hiddenBy: "command-center", ownerId: "sawyer" })
    for (const scope of ["workspace", "inbox"]) {
      const listed = await bb.api<{ threads: ThreadSummary[] }>(
        "sawyer",
        "GET",
        `/api/v1/threads?scope=${scope}&workspaceId=${encodeURIComponent("personal:sawyer")}`,
      )
      expect(listed.threads.map((one) => one.id)).not.toContain(entry.agentThreadId)
    }
    // A list that asks for them has them.
    const hidden = await bb.api<{ threads: ThreadSummary[] }>("sawyer", "GET", "/api/v1/threads?hidden=true")
    expect(hidden.threads.map((one) => one.id)).toEqual([entry.agentThreadId])
    agentThreadId = entry.agentThreadId!
    sourceThreadId = threadId

    // Its tools are offered in its own hidden threads and nowhere else, and its own operations
    // answer only those.
    const state = await bb.follow("sawyer", threadId, (next) => settled(next))
    expect(JSON.stringify(state)).not.toContain("add_notification")
    const refused = await bb.request("sawyer", "POST", "/api/v1/installed/command-center/ops/notify", {
      workspaceId: "personal:sawyer",
      input: { title: "forged" },
    })
    expect((await refused.json()) as object).toMatchObject({ error: expect.anything() })
  })

  it("shows a message a page sent as sent from its plugin, and tells the model so", async () => {
    await bb.api("sawyer", "POST", `/api/v1/threads/${sourceThreadId}/messages`, {
      text: "Yes, go ahead and deploy.",
      requestId: crypto.randomUUID(),
      via: { id: "command-center", name: "Command Center" },
    })
    const state = await bb.follow("sawyer", sourceThreadId, (next) =>
      next.messages.some((message) => message.role === "user" && message.via !== undefined),
    )
    const sent = state.messages.find((message) => message.via !== undefined)!
    expect(sent.via).toEqual({ id: "command-center", name: "Command Center" })
    const page = await bb.api<TranscriptPage>("sawyer", "GET", `/api/v1/threads/${sourceThreadId}/transcript`)
    expect(JSON.stringify(page)).toContain('via=\\"Command Center\\"')
  })

  it("clears its hidden threads away once nothing has happened in them for a while", async () => {
    await until(async () => {
      const response = await bb.request("sawyer", "GET", `/api/v1/threads/${agentThreadId}`)
      return response.status === 404 ? true : undefined
    }, "the hidden thread to be cleared away")
    const hidden = await bb.api<{ threads: ThreadSummary[] }>("sawyer", "GET", "/api/v1/threads?hidden=true")
    expect(hidden.threads.map((one) => one.id)).not.toContain(agentThreadId)
  })
})
