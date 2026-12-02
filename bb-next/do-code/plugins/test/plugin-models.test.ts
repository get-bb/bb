import type { CheckedDecideRequest, PluginModels } from "@do-code/isolate"
import type {
  ClassifierContext,
  ClassifierModel,
  ClassifierOptions,
  ClassifierResult,
} from "@earendil-works/pi-ai"
import { createProvider, type Provider } from "@earendil-works/pi-ai/models"
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter"
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { createInstalledPlugin } from "../installed/server.ts"
import { askModel, decideWith, parseJson, pluginModelsWith } from "../model-access/ask.ts"
import { createModelAccessPlugin } from "../model-access/server.ts"
import { tierDefaults } from "../model-access/tiers.ts"
import type { Summary } from "../usage/contract.ts"
import { type Bb, deployment, newThread } from "./helpers.ts"

/**
 * A provider that stands in for a real one, with a chat model (pi's faux provider) and a
 * decision model, behind a key. It notes the key each request was made with. Nothing in this
 * file asks a real model.
 */
function acme(id = "acme", keyless = false) {
  const faux = fauxProvider({
    provider: id,
    models: [{ id: "chat-1", name: "Acme Chat" }],
    tokensPerSecond: 100_000,
  })
  const seen = { keys: [] as (string | undefined)[], classified: [] as ClassifierContext[] }
  const respond = (steps: FauxResponseStep[]) => faux.setResponses(steps)
  const decider: ClassifierModel<"acme-decisions"> = {
    type: "classifier",
    id: "decider-1",
    name: "Acme Decider",
    api: "acme-decisions",
    provider: id,
    baseUrl: "https://acme.test",
    input: ["text"],
    cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
  }
  const provider: Provider = createProvider({
    id,
    name: id === "acme" ? "Acme" : id,
    auth: {
      apiKey: {
        name: "API key",
        login: async (ask) => ({
          type: "api_key",
          key: await ask.prompt({ type: "secret", message: "Paste the key" }),
        }),
        resolve: async ({ credential }) =>
          keyless
            ? { auth: {} }
            : credential?.key === undefined
              ? undefined
              : { auth: { apiKey: credential.key } },
      },
    },
    models: [...faux.provider.getModels(), decider],
    api: {
      stream: (model, context, options) => {
        seen.keys.push(options?.apiKey)
        return faux.provider.stream(model as never, context, options as never)
      },
      streamSimple: (model, context, options) => {
        seen.keys.push(options?.apiKey)
        return faux.provider.streamSimple(model as never, context, options as never)
      },
    },
    classifiers: {
      "acme-decisions": {
        classify: async (
          model: ClassifierModel<string>,
          context: ClassifierContext,
          options?: ClassifierOptions,
        ): Promise<ClassifierResult> => {
          seen.keys.push(options?.apiKey)
          seen.classified.push(context)
          return {
            api: model.api,
            provider: model.provider,
            model: model.id,
            answers: Object.fromEntries(
              Object.entries(context.questions).map(([name, question]) => [
                name,
                question.type === "choice"
                  ? {
                      type: "choice",
                      choice: Object.keys(question.criteria)[0]!,
                      probabilities: Object.fromEntries(
                        Object.keys(question.criteria).map((key, n) => [key, n === 0 ? 0.8 : 0.2]),
                      ),
                      confidence: 0.8,
                    }
                  : { type: "bool", probability: 0.9 },
              ]),
            ),
            usage: {
              input: 120,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 120,
              cost: { input: 0.0001, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0001 },
            },
            stopReason: "stop",
            timestamp: Date.now(),
          }
        },
      },
    },
  })
  return { provider, seen, respond }
}

const decision: CheckedDecideRequest = {
  tier: "decide",
  input: "The agent deleted the production database.",
  questions: {
    alarming: { type: "yes-no", instructions: "Should the person be told at once?" },
    kind: { type: "choice", instructions: "What happened?", choices: ["mistake", "plan"] },
  },
}

describe("the deployment's defaults, for a plugin that names no model", () => {
  it("is nothing without an OpenRouter key, so nothing that did not work before does", () => {
    expect(tierDefaults({})).toEqual({ decide: null, small: null, large: null })
  })

  it("is OpenRouter's decision model, a small model and the deployment's own", () => {
    expect(tierDefaults({ OPENROUTER_API_KEY: "sk" })).toEqual({
      decide: "openrouter/typesafe/jev-1.14",
      small: "openrouter/openai/gpt-5-nano",
      large: "openrouter/anthropic/claude-sonnet-5.5",
    })
    // DOCODE_PLUGIN_MODEL names the small one.
    expect(
      tierDefaults({
        OPENROUTER_API_KEY: "sk",
        DOCODE_PLUGIN_MODEL: "some/model",
        DOCODE_DEFAULT_MODEL: "big/model",
      }),
    ).toMatchObject({ small: "openrouter/some/model", large: "openrouter/big/model" })
  })
})

describe("asking a model with pi-ai", () => {
  const one = acme("acme", true)
  const models = pluginModelsWith({ providers: [one.provider], credential: async () => undefined })
  const ask = { tier: "small" as const, maxTokens: 100 }

  it("answers with the text and what it took", async () => {
    one.respond([fauxAssistantMessage("Short and sweet.")])
    const answer = await askModel(models, "acme/chat-1", {
      ...ask,
      system: "Be brief.",
      messages: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello." },
        { role: "user", content: "Summarise." },
      ],
    })
    expect(answer.text).toBe("Short and sweet.")
    expect(answer.error).toBeUndefined()
    expect(answer.usage.inputTokens).toBeGreaterThan(0)
    expect(answer.usage.outputTokens).toBeGreaterThan(0)
  })

  it("answers JSON through the answer tool, or as text where the model wrote it so", async () => {
    const schema = { type: "object", properties: { ok: { type: "boolean" } } } as never
    let offered: string[] = []
    one.respond([
      (context) => {
        offered = context.messages.flatMap((message) =>
          "toolsAdded" in message
            ? ((message as { toolsAdded?: { name: string }[] }).toolsAdded ?? []).map(
                (tool) => tool.name,
              )
            : [],
        )
        return fauxAssistantMessage([fauxToolCall("answer", { ok: true })], {
          stopReason: "toolUse",
        })
      },
      fauxAssistantMessage('Here it is:\n```json\n{"ok": false}\n```'),
      fauxAssistantMessage("I would rather not."),
    ])
    const messages = [{ role: "user" as const, content: "Is it?" }]
    const called = await askModel(models, "acme/chat-1", { ...ask, messages, schema })
    expect(offered).toEqual(["answer"])
    expect(called.json).toEqual({ ok: true })
    expect(called.text).toBe('{"ok":true}')
    expect((await askModel(models, "acme/chat-1", { ...ask, messages, schema })).json).toEqual({
      ok: false,
    })
    expect(
      (await askModel(models, "acme/chat-1", { ...ask, messages, schema })).json,
    ).toBeUndefined()
  })

  it("says why when the provider fails, and what does not exist", async () => {
    one.respond([fauxAssistantMessage("", { stopReason: "error", errorMessage: "no credit" })])
    const messages = [{ role: "user" as const, content: "Hi" }]
    expect((await askModel(models, "acme/chat-1", { ...ask, messages })).error).toBe(
      "The model could not be asked: no credit",
    )
    await expect(askModel(models, "acme/none", { ...ask, messages })).rejects.toThrow(
      "There is no model acme/none to ask",
    )
    await expect(askModel(models, "acme/decider-1", { ...ask, messages })).rejects.toThrow(
      "only answers decisions",
    )
  })

  it("reads JSON out of what a model wrote around it", () => {
    expect(parseJson('{"a":1}')).toEqual({ a: 1 })
    expect(parseJson('Sure! {"a": [1]} Hope that helps')).toEqual({ a: [1] })
    expect(parseJson("nothing")).toBeUndefined()
  })
})

describe("asking for a decision", () => {
  const one = acme("acme", true)
  const models = pluginModelsWith({ providers: [one.provider], credential: async () => undefined })

  it("asks a decision model natively", async () => {
    const answer = await decideWith(models, "acme/decider-1", decision)
    expect(one.seen.classified.at(-1)).toEqual({
      state: { input: decision.input },
      questions: {
        alarming: {
          type: "bool",
          instructions: "Should the person be told at once?",
          criteria: { true: "Yes.", false: "No." },
        },
        kind: {
          type: "choice",
          instructions: "What happened?",
          criteria: { mistake: "mistake", plan: "plan" },
        },
      },
    })
    expect(answer).toEqual({
      answers: {
        alarming: { yes: 0.9 },
        kind: { choice: "mistake", probabilities: { mistake: 0.8, plan: 0.2 } },
      },
      usage: { inputTokens: 120, outputTokens: 0, cost: 0.0001 },
    })
  })

  it("has a chat model stand in for one, with a probability for each answer", async () => {
    let schema: unknown
    one.respond([
      (context) => {
        schema = context.messages.flatMap(
          (message) => (message as { toolsAdded?: { parameters: unknown }[] }).toolsAdded ?? [],
        )[0]?.parameters
        return fauxAssistantMessage(
          [
            fauxToolCall("answer", {
              alarming: { yes: 0.97 },
              kind: { probabilities: { mistake: 0.6, plan: 0.4 } },
            }),
          ],
          { stopReason: "toolUse" },
        )
      },
    ])
    const answer = await decideWith(models, "acme/chat-1", decision)
    expect(schema).toMatchObject({
      type: "object",
      required: ["alarming", "kind"],
      properties: {
        alarming: { properties: { yes: { type: "number" } } },
        kind: { properties: { probabilities: { required: ["mistake", "plan"] } } },
      },
    })
    // The host makes it fit what was asked; here it is what the model said.
    expect(answer.answers).toEqual({
      alarming: { yes: 0.97 },
      kind: { probabilities: { mistake: 0.6, plan: 0.4 } },
    })
    one.respond([fauxAssistantMessage("Probably yes.")])
    expect((await decideWith(models, "acme/chat-1", decision)).error).toBe(
      "The model did not answer the decision in the shape asked for",
    )
  })
})

describe("OpenRouter's decision models", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("are asked through OpenRouter's System One endpoint with the key the request is made with", async () => {
    const sent: { url: string; init: RequestInit }[] = []
    vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
      sent.push({ url: String(url), init })
      return Response.json({
        answers: {
          alarming: { type: "noul", noul: 0.96 },
          kind: {
            type: "choice",
            choice: "mistake",
            confidence: 0.75,
            probabilities: { mistake: 0.84, plan: 0.16 },
          },
        },
        model: "typesafe/jev-1.14",
        usage: { input_tokens: 476, output_tokens: 70, cost: 0.00002 },
      })
    })
    const models = pluginModelsWith({
      providers: [openrouterProvider()],
      credential: async () => undefined,
      openrouterApiKey: "sk-deployment",
    })
    const answer = await decideWith(models, "openrouter/typesafe/jev-1.14", decision)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.url).toBe("https://openrouter.ai/api/v1/systemone")
    expect(new Headers(sent[0]!.init.headers).get("authorization")).toBe("Bearer sk-deployment")
    expect(JSON.parse(String(sent[0]!.init.body))).toMatchObject({
      model: "typesafe/jev-1.14",
      state: { input: decision.input },
      questions: {
        alarming: { type: "noul", instructions: "Should the person be told at once?" },
        kind: { type: "choice", criteria: { mistake: "mistake", plan: "plan" } },
      },
    })
    expect(answer.answers).toEqual({
      alarming: { yes: 0.96 },
      kind: { choice: "mistake", probabilities: { mistake: 0.84, plan: 0.16 } },
    })
    expect(answer.usage.inputTokens).toBe(476)
  })
})

/** A plugin that asks a model from beside its workspace, as an event handler would. */
const CODE = `export default function server(bb) {
  bb.implement("ask", async (input) => {
    try {
      if (input.list) return await bb.models.list()
      if (input.hide) {
        return await bb.call("threads.create", { hidden: true, ...(input.model ? { model: input.model } : {}) })
      }
      const named = { ...(input.tier ? { tier: input.tier } : {}), ...(input.model ? { model: input.model } : {}) }
      const shown = input.threadId ? { for: { threadId: input.threadId } } : {}
      if (input.decide) {
        return await bb.models.decide({ ...named, input: input.text, questions: input.questions, ...shown })
      }
      return await bb.models.complete({ ...named, messages: [{ role: "user", content: input.text }], ...shown })
    } catch (error) {
      return { refused: String(error && error.message) }
    }
  })
}
`
const manifest = (id: string, models: unknown) => ({
  id,
  name: "Command Center",
  description: "Watches turns.",
  permissions: { models, threads: "write" },
  contributes: { operations: [{ name: "ask", kind: "write", scope: "workspace" }] },
})

describe("the plugin models of a workspace", () => {
  const paid = acme("acme")
  const free = acme("free", true)
  const providers = () => [paid.provider, free.provider]
  let bb: Bb
  let team: string
  const mine = "personal:sawyer"

  beforeAll(async () => {
    bb = await deployment({ DOCODE_SANDBOX: "local" }, [
      createModelAccessPlugin({ providers }),
      createInstalledPlugin({ providers }),
    ])
    await bb.person("maya")
    team = (await bb.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Team" }))
      .id
    const invited = await bb.api<{ invitations: { link: string }[] }>(
      "sawyer",
      "POST",
      `/api/v1/workspaces/${team}/invitations`,
      { who: ["maya@example.com"] },
    )
    await bb.api(
      "maya",
      "POST",
      `/api/v1/workspaces/invitation/${invited.invitations[0]!.link.split("/").at(-1)}/accept`,
    )
    for (const [workspaceId, id, models] of [
      [team, "cc", ["decide", "small"]],
      [mine, "mine", true],
      [team, "none", false],
    ] as const) {
      const installed = await bb.request("sawyer", "PUT", `/api/v1/installed/${id}`, {
        workspaceId,
        manifest: manifest(id, models),
        code: CODE,
      })
      expect(installed.status, await installed.clone().text()).toBe(200)
    }
  })
  afterAll(() => bb.close())

  const ask = async (workspaceId: string, plugin: string, input: object) => {
    const response = await bb.request("sawyer", "POST", `/api/v1/installed/${plugin}/ops/ask`, {
      workspaceId,
      input,
    })
    expect(response.status, await response.clone().text()).toBe(200)
    return ((await response.json()) as { result: Record<string, unknown> }).result
  }
  const list = async (workspaceId: string, plugin: string) =>
    (await ask(workspaceId, plugin, { list: true })) as unknown as PluginModels

  it("lists what the plugin can ask: here only a provider that needs no sign-in", async () => {
    expect(await list(team, "cc")).toEqual({
      models: [
        { id: "free/chat-1", name: "Acme Chat", provider: "free", kind: "chat", inputCost: 0, outputCost: 0, source: "deployment" },
        { id: "free/decider-1", name: "Acme Decider", provider: "free", kind: "decision", inputCost: 0.1, outputCost: 0, source: "deployment" },
      ],
      // No OpenRouter key: the deployment has no default.
      defaults: { decide: null, chat: null },
    })
    expect(await ask(team, "none", { list: true })).toEqual({ refused: "none is not granted models" })
  })

  it("has no default to fall back on without OpenRouter, and says to name a model", async () => {
    expect(await ask(team, "cc", { text: "hi" })).toEqual({
      refused:
        "This deployment has no default model for plugins: name one of bb.models.list() as `model`",
    })
  })

  it("asks the model it names beside the workspace, and counts what it cost against the workspace, under a thread it names", async () => {
    free.respond([fauxAssistantMessage("Turn summarised.")])
    const thread = await newThread(bb, "sawyer", { workspaceId: team })
    const answer = await ask(team, "cc", {
      text: "Summarise the turn",
      model: "free/chat-1",
      threadId: thread.id,
    })
    expect(answer).toMatchObject({ text: "Turn summarised." })
    // Nobody signed in to it: it is the deployment's, as the echo model of a thread would be.
    expect(free.seen.keys.at(-1)).toBeUndefined()
    const summary = await bb.api<Summary>(
      "sawyer",
      "GET",
      `/api/v1/usage?workspaceId=${encodeURIComponent(team)}`,
    )
    const row = summary.models.find((one) => one.model === "plugin/cc")
    expect(row?.input).toBeGreaterThan(0)
    expect(summary.threads.find((one) => one.threadId === thread.id)?.input).toBe(row?.input)
    // A thread of another workspace is not one to name.
    const elsewhere = await newThread(bb, "sawyer")
    expect(await ask(team, "cc", { text: "x", model: "free/chat-1", threadId: elsewhere.id })).toEqual({
      refused: "cc can reach no such thread",
    })
  })

  it("refuses a model it cannot ask, a name that is not one, and writing with a decision model", async () => {
    expect(await ask(team, "cc", { text: "hi", model: "acme/chat-1" })).toEqual({
      refused: "acme/chat-1 is not one of the models this plugin may ask: bb.models.list() says which are",
    })
    expect(await ask(team, "cc", { text: "hi", model: "nothing" })).toEqual({
      refused: 'A model is named "provider/model", as `bb.models.list()` gives it',
    })
    expect(await ask(team, "cc", { text: "hi", model: "free/decider-1" })).toEqual({
      refused:
        "free/decider-1 only answers decisions: ask it with bb.models.decide, or name a chat model",
    })
  })

  it("asks a decision model with the workspace's sign-in once there is one", async () => {
    const signedOut = await ask(team, "cc", {
      decide: true,
      model: "acme/decider-1",
      text: decision.input,
      questions: decision.questions,
    })
    expect(String(signedOut.refused)).toContain("acme/decider-1 is not one of the models")
    await bb.api("sawyer", "PUT", "/api/v1/model-access/sign-ins/key", {
      scope: "workspace",
      workspaceId: team,
      provider: "acme",
      key: "team-key",
    })
    const listed = await list(team, "cc")
    expect(listed.models.filter((one) => one.id.startsWith("acme/"))).toEqual([
      { id: "acme/chat-1", name: "Acme Chat", provider: "Acme", kind: "chat", inputCost: 0, outputCost: 0, source: "workspace" },
      { id: "acme/decider-1", name: "Acme Decider", provider: "Acme", kind: "decision", inputCost: 0.1, outputCost: 0, source: "workspace" },
    ])
    const decided = await ask(team, "cc", {
      decide: true,
      model: "acme/decider-1",
      text: decision.input,
      questions: decision.questions,
    })
    expect(decided).toMatchObject({
      answers: {
        alarming: { yes: 0.9 },
        kind: { choice: "mistake", probabilities: { mistake: 0.8, plan: 0.2 } },
      },
    })
    expect(paid.seen.keys.at(-1)).toBe("team-key")
    // Paid by the team's own key: it is in no total a limit is held against.
    const summary = await bb.api<Summary>(
      "sawyer",
      "GET",
      `/api/v1/usage?workspaceId=${encodeURIComponent(team)}`,
    )
    expect(summary.signIns.workspace.input).toBe(120)
    // A default asked for by a tier the manifest leaves out is still refused.
    expect(await ask(team, "cc", { text: "hi", tier: "large" })).toEqual({
      refused: "cc is not granted the large model tier: its manifest grants decide, small",
    })
  })

  it("starts a thread out of sight only on a chat model it may ask", async () => {
    expect(await ask(team, "cc", { hide: true, model: "acme/decider-1" })).toEqual({
      refused: "acme/decider-1 only answers decisions: an agent needs a chat model",
    })
    expect(await ask(team, "cc", { hide: true, model: "other/chat-9" })).toEqual({
      refused: "other/chat-9 is not one of the models this plugin may ask: bb.models.list() says which are",
    })
    expect(String((await ask(team, "cc", { hide: true })).refused)).toContain(
      "This deployment has no default model",
    )
    const made = await ask(team, "cc", { hide: true, model: "acme/chat-1" })
    expect(made.threadId).toEqual(expect.any(String))
    const thread = await bb.api<{ hiddenBy?: string; model?: string }>(
      "sawyer",
      "GET",
      `/api/v1/threads/${made.threadId}`,
    )
    expect(thread.hiddenBy).toBe("cc")
  })

  it("asks a person's own plugin on their own sign-ins, and the team's stay the team's", async () => {
    expect((await list(mine, "mine")).models.some((one) => one.id.startsWith("acme/"))).toBe(false)
    await bb.api("sawyer", "PUT", "/api/v1/model-access/sign-ins/key", {
      scope: "personal",
      provider: "acme",
      key: "sawyer-key",
    })
    const listed = await list(mine, "mine")
    expect(listed.models.find((one) => one.id === "acme/chat-1")?.source).toBe("personal")
    paid.respond([fauxAssistantMessage("Mine.")])
    expect(await ask(mine, "mine", { text: "hi", model: "acme/chat-1" })).toMatchObject({
      text: "Mine.",
    })
    expect(paid.seen.keys.at(-1)).toBe("sawyer-key")
  })
})
