import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import type { Context as ModelContext } from "@earendil-works/pi-ai"
import { createModels, type Provider } from "@earendil-works/pi-ai/models"
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux"
import {
  createRegistry,
  defineExtension,
  defineTool as defineDurableTool,
  Harness,
} from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { definePlugin, type ServerApi } from "@do-code/plugin"
import { defineTool, Type } from "@do-code/plugin/agent"
import type { ChannelThread } from "@do-code/plugin"
import type { Channel, ChannelMessage, ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterEach, describe, expect, it } from "vitest"
import { Drain } from "../src/drain.ts"
import { createTestDeployment, type TestDeployment } from "../src/testing.ts"

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
async function until<T>(what: () => T | Promise<T>, done: (value: T) => boolean, ms = 15_000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await what()
    if (done(value)) return value
    if (Date.now() > end) throw new Error(`Waited too long: ${JSON.stringify(value).slice(0, 400)}`)
    await sleep(20)
  }
}

// What pi-durable records of a request or a call that was held at its start when the Harness
// closed, and opened again. The drain depends on it: if an upgrade changes it, these fail.
describe("a request or call held when pi-durable closes", () => {
  const context = BACKGROUND_CONTEXT

  async function heldAt(where: "request" | "tool" | "execute") {
    const file = join(mkdtempSync(join(tmpdir(), "docode-drain-")), "thread.sqlite")
    const drain = new Drain()
    const faux = fauxProvider()
    let requests = 0
    const counting: Provider = {
      ...faux.provider,
      getModels: () => faux.provider.getModels(),
      streamSimple: (model, ctx, options) => {
        requests++
        // The drain begins while the first request is under way: the call it asks for is held.
        if (where === "tool" && requests === 1) void drain.drain(0)
        return faux.provider.streamSimple(model, ctx, options)
      },
    }
    const models = createModels()
    models.setProvider(counting)
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("work", {}), { stopReason: "toolUse" }),
      fauxAssistantMessage("All done."),
    ])
    let executed = 0
    // Held inside the call itself, where the drain does not hold: for the contrast.
    let holdInside = where === "execute"
    const reachedInside = Promise.withResolvers<void>()
    const work = defineDurableTool({
      name: "work",
      description: "Does some work",
      parameters: Type.Object({}),
      execute: async (_args, _api, c) => {
        if (holdInside) {
          holdInside = false
          reachedInside.resolve()
          await new Promise((_, reject) =>
            c.abortSignal?.addEventListener("abort", () => reject(new Error("closed"))),
          )
        }
        executed++
        return { output: [{ type: "text" as const, text: "worked" }] }
      },
    })
    const open = async (drain?: Drain) => {
      const registry = createRegistry()
      const harness = await Harness.open(
        await openNodeSqliteStorage(file),
        { models, registry },
        context,
      )
      if (drain !== undefined) registry.install(drain.join(harness, context).extension)
      registry.install(defineExtension({ name: "work", tools: [work] }))
      return harness
    }

    const first = await open(drain)
    const root = await first.root(context, {
      agent: { model: { provider: "faux", modelId: "faux-1" } },
    })
    if (where === "request") void drain.drain(0)
    await root.submit({ type: "input", content: "Do the work" }, context)
    first.resume()
    if (where === "execute") await reachedInside.promise
    else
      await until(
        async () => (await first.inspect(context)).tasks.length,
        () => (where === "request" ? requests === 0 : requests === 1),
      )
    if (where === "tool") {
      // The answer asking for the call is in; the drain begins as the call is about to start.
      await until(
        async () => (await first.inspect(context)).tasks.map((task) => task.record.kind),
        (kinds) => kinds.includes("pi.tool"),
      )
    }
    await sleep(50)
    const before = { requests, executed }
    await first.close(context)

    const second = await open()
    second.resume()
    await second.waitForIdle(context)
    const page = await (await second.root(context)).entries({}, 50, undefined, context)
    const said = [...page.items]
      .reverse()
      .flatMap((entry) =>
        (
          (entry as { model?: { role: string; content: unknown; stopReason?: string }[] }).model ??
          []
        ).map((message) =>
          `${message.role}${message.stopReason === undefined ? "" : `[${message.stopReason}]`}: ${
            typeof message.content === "string"
              ? message.content
              : (message.content as { type: string; text?: string; name?: string }[])
                  .map((part) =>
                    part.type === "toolCall" ? `call ${part.name}` : (part.text ?? ""),
                  )
                  .join(" ")
          }`.trim(),
        ),
      )
    await second.close(context)
    return { before, after: { requests, executed }, said }
  }

  it("makes a request held at its start once, after, as if it had not begun", async () => {
    const { before, after, said } = await heldAt("request")
    expect(before).toEqual({ requests: 0, executed: 0 })
    expect(after).toEqual({ requests: 2, executed: 1 })
    expect(said.filter((line) => line.startsWith("assistant"))).toEqual([
      "assistant[toolUse]: call work",
      "assistant[stop]: All done.",
    ])
  })

  it("runs a call held at its start once, after, with its own result", async () => {
    const { before, after, said } = await heldAt("tool")
    expect(before).toEqual({ requests: 1, executed: 0 })
    expect(after).toEqual({ requests: 2, executed: 1 })
    expect(said).toContain("toolResult: worked")
  })

  it("calls a call held inside it interrupted, which is why the drain holds before", async () => {
    const { after, said } = await heldAt("execute")
    expect(after.executed).toBe(0)
    expect(said.join("\n")).toContain("Tool work was interrupted and may have partially run")
  })
})

// The drain of a whole server, through the gateway, with a restart after it.
const tool = { release: Promise.withResolvers<void>(), started: 0, finished: 0 }
const plugin = definePlugin({
  manifest: { id: "slow", name: "slow", core: true },
  server(bb: ServerApi) {
    bb.agent.extend({
      tools: [
        defineTool({
          name: "slow",
          description: "Answers when the test lets it",
          parameters: Type.Object({}),
          execute: async () => {
            tool.started++
            await tool.release.promise
            tool.finished++
            return { output: [{ type: "text", text: "slow is done" }] }
          },
        }),
      ],
    })
  },
})

let bb: TestDeployment | undefined
afterEach(async () => {
  tool.release.resolve()
  await bb?.close()
  bb = undefined
  tool.release = Promise.withResolvers<void>()
  tool.started = 0
  tool.finished = 0
})

/** The thread's requests to the model: the first asks for the tool, the next answers. */
const asked = { chat: 0 }
const LONG = "A reply that takes a while to write. ".repeat(24)
async function deployment(dataDir: string): Promise<TestDeployment> {
  // Slow enough that a reply is under way for about a second.
  bb = await createTestDeployment({
    plugins: [plugin],
    dataDir,
    env: { DOCODE_ECHO_TOKENS_PER_SECOND: "200" },
  })
  const faux = bb.platform.models.faux!
  faux.setResponses(
    Array.from({ length: 50 }, () => (context: ModelContext) => {
      // A title has a system prompt of its own.
      if (context.systemPrompt !== undefined) return fauxAssistantMessage("A title")
      asked.chat++
      const last = context.messages.at(-1)
      return last?.role === "toolResult"
        ? fauxAssistantMessage("Done.")
        : fauxAssistantMessage([{ type: "text", text: LONG }, fauxToolCall("slow", {})], {
            stopReason: "toolUse",
          })
    }),
  )
  await bb.person("sawyer")
  return bb
}

const state = (threadId: string) =>
  bb!.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`)
const atRest = (found: ThreadState) => !found.busy && found.status !== "working"
const toolParts = (found: ThreadState) =>
  found.messages.flatMap((message) => message.parts).filter((part) => part.type === "tool")

async function restartAndFinish(dataDir: string, threadId: string): Promise<ThreadState> {
  await bb!.close()
  await deployment(dataDir)
  // Taken up again by its wake-up; woken here so as not to wait for it.
  await bb!.wakeThread(threadId)
  return until(
    () => state(threadId),
    (found) =>
      atRest(found) &&
      found.messages.some((message) =>
        message.parts.some((part) => part.type === "text" && part.text === "Done."),
      ),
  )
}

describe("a server's drain", () => {
  it("lets a reply being written finish, holds the call it asks for, and makes it after", async () => {
    asked.chat = 0
    const dataDir = mkdtempSync(join(tmpdir(), "docode-drain-"))
    await deployment(dataDir)
    const thread = await bb!.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "Do the slow thing",
    })
    await until(
      () => asked.chat,
      (count) => count === 1,
    )
    await sleep(200)
    const drained = await bb!.drain(10_000)
    expect(drained).toMatchObject({ inFlight: 1, cut: 0, held: 1, threads: 1 })
    expect(tool.started).toBe(0)
    tool.release.resolve()

    const found = await restartAndFinish(dataDir, thread.id)
    // Asked twice in all: the reply that was being written was not asked again.
    expect(asked.chat).toBe(2)
    expect(tool.finished).toBe(1)
    expect(toolParts(found)).toMatchObject([
      { name: "slow", status: "done", output: "slow is done" },
    ])
    expect(found.messages.filter((message) => message.role === "assistant")).not.toContainEqual(
      expect.objectContaining({ status: "aborted" }),
    )
  }, 60_000)

  it("lets a call under way finish and holds the request after it", async () => {
    asked.chat = 0
    const dataDir = mkdtempSync(join(tmpdir(), "docode-drain-"))
    await deployment(dataDir)
    const thread = await bb!.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "Do the slow thing",
    })
    await until(
      () => tool.started,
      (count) => count === 1,
    )
    setTimeout(() => tool.release.resolve(), 300)
    const drained = await bb!.drain(10_000)
    expect(drained).toMatchObject({ inFlight: 1, cut: 0, held: 1, threads: 1 })
    expect(drained.ms).toBeGreaterThanOrEqual(250)
    expect(asked.chat).toBe(1)

    const found = await restartAndFinish(dataDir, thread.id)
    expect(asked.chat).toBe(2)
    expect(tool.started).toBe(1)
    expect(toolParts(found)).toMatchObject([
      { name: "slow", status: "done", output: "slow is done" },
    ])
  }, 60_000)

  it("stops waiting at its bound and says what it cut", async () => {
    asked.chat = 0
    const dataDir = mkdtempSync(join(tmpdir(), "docode-drain-"))
    await deployment(dataDir)
    await bb!.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", { text: "Do the slow thing" })
    await until(
      () => tool.started,
      (count) => count === 1,
    )
    const drained = await bb!.drain(300)
    expect(drained).toMatchObject({ inFlight: 1, cut: 1, held: 0, threads: 1 })
    expect(drained.ms).toBeLessThan(2_000)
  }, 60_000)

  it("does the same for a session on a channel's thread, whose words reach the thread once", async () => {
    asked.chat = 0
    const dataDir = mkdtempSync(join(tmpdir(), "docode-drain-"))
    await deployment(dataDir)
    const workspaceId = (
      await bb!.api<{ id: string }>("sawyer", "POST", "/api/v1/workspaces", { name: "Harbor" })
    ).id
    const call = <T>(op: string, input: Record<string, unknown>) =>
      bb!.api<T>("sawyer", "POST", `/api/v1/ops/channels.${op}`, { workspaceId, ...input })
    const place = await call<Channel>("create", { name: "general" })
    const asking = await call<ChannelMessage>("post", {
      channelId: place.id,
      text: "@Agent do the slow thing",
    })
    await until(
      () => asked.chat,
      (count) => count === 1,
    )
    const threadId = (
      await call<ChannelThread>("thread", { channelId: place.id, messageId: asking.id })
    ).root.session!.id
    await sleep(200)
    const drained = await bb!.drain(10_000)
    expect(drained).toMatchObject({ inFlight: 1, cut: 0, held: 1, threads: 1 })
    expect(tool.started).toBe(0)
    tool.release.resolve()

    const found = await restartAndFinish(dataDir, threadId)
    expect(asked.chat).toBe(2)
    expect(toolParts(found)).toMatchObject([
      { name: "slow", status: "done", output: "slow is done" },
    ])
    // What the agent said before its call and after it, in the thread, each once.
    const said = await until(
      async () =>
        (await call<ChannelThread>("thread", { channelId: place.id, messageId: asking.id })).replies
          .filter((one) => one.author.startsWith("agent:"))
          .map((one) => one.text),
      (texts) => texts.includes("Done."),
    )
    expect(said).toEqual([LONG.trim(), "Done."])
    const root = (
      await call<ChannelThread>("thread", { channelId: place.id, messageId: asking.id })
    ).root
    expect(root.session).toMatchObject({ id: threadId, status: "idle" })
  }, 60_000)

  it("does not wait when nothing is under way", async () => {
    await deployment(mkdtempSync(join(tmpdir(), "docode-drain-")))
    const drained = await bb!.drain(10_000)
    expect(drained).toMatchObject({ inFlight: 0, cut: 0, held: 0 })
    expect(drained.ms).toBeLessThan(500)
  })
})
