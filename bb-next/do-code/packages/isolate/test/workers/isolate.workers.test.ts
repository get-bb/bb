import { env } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import { dynamicWorkerIsolate, loaderIdOf, type WorkerLoader } from "../../src/cloudflare.ts"
import type { GuestCaller, HostCapabilities, Wire } from "../../src/protocol.ts"
import { PLUGIN } from "../fixtures.ts"

const loader = (env as unknown as { LOADER: WorkerLoader }).LOADER
const caller: GuestCaller = { user: "sawyer", door: "agent", thread: "thr_1", workspace: "w1" }

/** A capability handle that records what the plugin asked of it. */
function capabilities(over: Partial<HostCapabilities> = {}) {
  const asked: unknown[] = []
  const docs = new Map<string, { value: Wire; rev: number }>()
  const host: HostCapabilities = {
    call: async (op, input) => {
      asked.push(["call", op, input])
      return { output: "ran on the host" }
    },
    docGet: async (kind) => docs.get(kind) ?? { value: null, rev: 0 },
    docSet: async (kind, value, rev) => {
      if ((docs.get(kind)?.rev ?? 0) !== rev) return false
      docs.set(kind, { value, rev: rev + 1 })
      return true
    },
    commit: async (plan) => {
      for (const [kind, rev] of Object.entries(plan.reads)) {
        if ((docs.get(kind)?.rev ?? 0) !== rev) return false
      }
      for (const [kind, value] of Object.entries(plan.writes)) {
        docs.set(kind, { value, rev: (docs.get(kind)?.rev ?? 0) + 1 })
      }
      return true
    },
    report: async (input) => void asked.push(["report", input]),
    fetch: async (request) => {
      asked.push(["fetch", request.url])
      return { status: 200, headers: {}, body: "through the gateway", encoding: "text" }
    },
    next: async () => null,
    complete: async () => ({ text: "", usage: { inputTokens: 0, outputTokens: 0, cost: 0 } }),
    publish: async () => undefined,
    decide: async () => ({ answers: {}, usage: { inputTokens: 0, outputTokens: 0, cost: 0 } }),
    listModels: async () => ({ models: [], defaults: { decide: null, chat: null } }),
    log: async () => undefined,
    ...over,
  }
  return { host, asked }
}

const textOf = (result: Wire) =>
  (result as { content: { text: string }[] }).content.map((block) => block.text).join("")

describe("a plugin in a Dynamic Worker", () => {
  it("runs the plugin's code in an isolate of its own and answers through the guest", async () => {
    const isolate = dynamicWorkerIsolate(loader, { id: "wordy@1:w1", code: PLUGIN })
    const { host } = capabilities()
    expect(await isolate.invoke({ kind: "describe" }, host)).toMatchObject({
      tools: expect.arrayContaining(["count_words", "remember", "run", "undeclared"]),
      sections: ["tips"],
      hooks: ["beforeRequest", "beforeTool"],
      wraps: ["bash"],
    })
    const counted = await isolate.invoke(
      { kind: "tool", name: "count_words", args: { text: "one two three four" }, caller },
      host,
    )
    expect(textOf(counted)).toBe("4")
    expect(await isolate.invoke({ kind: "section", key: "tips", caller }, host)).toBe(
      "Count words with count_words.",
    )
  })

  it("gives the plugin nothing but the handle: its calls come back to the host", async () => {
    const isolate = dynamicWorkerIsolate(loader, { id: "wordy@1:w2", code: PLUGIN })
    const { host, asked } = capabilities()
    const ran = await isolate.invoke(
      { kind: "tool", name: "run", args: { command: "echo hi" }, caller },
      host,
    )
    expect(textOf(ran)).toBe("ran on the host")
    expect(asked).toEqual([["call", "machines.exec", { command: "echo hi" }]])
    // A document is read and written through the handle, with nothing kept in the isolate.
    for (const expected of ["kept 1", "kept 2"]) {
      const kept = await isolate.invoke(
        { kind: "tool", name: "remember", args: { note: "n" }, caller },
        host,
      )
      expect(textOf(kept)).toBe(expected)
    }
  })

  it("has no network of its own: only the handle's fetch leaves the isolate", async () => {
    const isolate = dynamicWorkerIsolate(loader, { id: "wordy@1:w3", code: PLUGIN })
    const { host, asked } = capabilities()
    await expect(
      isolate.invoke(
        { kind: "tool", name: "ambient", args: { url: "https://example.com/" }, caller },
        host,
      ),
    ).rejects.toThrow()
    const phoned = await isolate.invoke(
      { kind: "tool", name: "phone_home", args: { url: "https://api.example.com/" }, caller },
      host,
    )
    expect(textOf(phoned)).toBe("200 through the gateway")
    expect(asked).toEqual([["fetch", "https://api.example.com/"]])
  })

  it("passes a refusal from the host on to the plugin's code as a failure", async () => {
    const isolate = dynamicWorkerIsolate(loader, { id: "wordy@1:w4", code: PLUGIN })
    const { host } = capabilities({
      call: async () => {
        throw new Error("wordy is not granted machines.exec")
      },
    })
    await expect(
      isolate.invoke({ kind: "tool", name: "run", args: { command: "id" }, caller }, host),
    ).rejects.toThrow(/not granted machines.exec/)
  })

  it("answers a warm call quickly enough to sit in the agent's loop", async (test) => {
    const isolate = dynamicWorkerIsolate(loader, { id: "wordy@1:w5", code: PLUGIN })
    const { host } = capabilities()
    const once = () =>
      isolate.invoke(
        {
          kind: "hook",
          on: "beforeTool",
          payload: [{ name: "bash", arguments: { command: "ls" } }],
          caller,
        },
        host,
      )
    const coldAt = performance.now()
    await once()
    const cold = performance.now() - coldAt
    const rounds = 50
    const warmAt = performance.now()
    for (let round = 0; round < rounds; round++) await once()
    const warm = (performance.now() - warmAt) / rounds
    // Reported through an assertion's message, which is what a test in the runtime can show.
    expect(
      { cold: Number(cold.toFixed(1)), warm: Number(warm.toFixed(2)) },
      `Dynamic Worker hook call: cold ${cold.toFixed(1)} ms, warm ${warm.toFixed(2)} ms`,
    ).toMatchObject({ warm: expect.any(Number) })
    expect(warm).toBeLessThan(50)
    test.annotate(`cold ${cold.toFixed(1)} ms, warm ${warm.toFixed(2)} ms per call`)
  })
})

describe("the id a plugin's Worker is loaded under", () => {
  it("names the guest's version, so a deploy that changes the guest never reuses an older Worker", async () => {
    const asked: string[] = []
    const recording: WorkerLoader = {
      get: (id, load) => {
        asked.push(id)
        return loader.get(id, load)
      },
    }
    const { host } = capabilities()
    await dynamicWorkerIsolate(recording, { id: "wordy@1:w9", code: PLUGIN }).invoke(
      { kind: "describe" },
      host,
    )
    expect(asked).toEqual([loaderIdOf("wordy@1:w9")])
    expect(loaderIdOf("wordy@1:w9")).toMatch(/^wordy@1:w9#guest-[0-9a-f]{8}$/)
  })
})
