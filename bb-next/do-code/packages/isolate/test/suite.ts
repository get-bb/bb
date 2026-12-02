import { nodeBuiltinPlugins } from "@do-code/builtin-plugins/node"
import { machines } from "@do-code/builtin-plugins/machines/contract.ts"
import { type Summary, usage } from "@do-code/builtin-plugins/usage/contract.ts"
import type { Manifest, Op, PluginDefinition } from "@do-code/plugin"
import type { ThreadState, ThreadSummary, ToolPart } from "@do-code/protocol"
import { createTestDeployment, type TestDeployment } from "@do-code/server/testing"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { type Complete, type Decide, type Isolate, sandboxedPlugin } from "../src/index.ts"
import type { GuestCaller, HostCapabilities, PluginModels, RouteRequest } from "../src/protocol.ts"
import { PLUGIN, TOOLS } from "./fixtures.ts"

/**
 * What a sandboxed plugin may and may not do, whatever it runs in. Each kind of isolate runs
 * these, so a difference between them shows as a failure and not as a surprise in production.
 */
export function sandboxSuite(isolateFor: (code: string) => Isolate) {
  const OPERATIONS: Record<string, Op> = {
    "machines.exec": machines.exec,
    // What the host itself asks when a plugin asks a model. No grant lets a plugin call them.
    "usage.left": usage.left as Op,
    "usage.record": usage.record as Op,
  }

  const plugin = (
    permissions: Manifest["permissions"],
    extra: {
      fetch?: typeof fetch
      hookFailure?: "skip" | "block"
      /** State the hook on what the model is sent, and what happens when it fails. */
      request?: "skip" | "block"
      /** State the wrap of bash. */
      wrap?: "skip" | "block"
      secret?: (name: string) => Promise<string | undefined>
      /** What stands in for the deployment's model. No test asks a real one. */
      complete?: Complete
      decide?: Decide
      listModels?: () => Promise<PluginModels>
      /** How long a tool may run, where 300 ms is too little: a machine started on a busy runner. */
      toolBudgetMs?: number
    } = {},
  ): PluginDefinition =>
    sandboxedPlugin({
      manifest: {
        id: "wordy",
        name: "Wordy",
        permissions,
        contributes: {
          tools: TOOLS,
          sections: [{ key: "tips" }],
          ...(extra.wrap === undefined ? {} : { wraps: [{ tool: "bash", onFailure: extra.wrap }] }),
          hooks: [
            { on: "beforeTool", tools: ["bash"], onFailure: extra.hookFailure ?? "skip" },
            ...(extra.request === undefined
              ? []
              : [{ on: "beforeRequest", onFailure: extra.request }]),
          ],
        },
      },
      isolate: isolateFor(PLUGIN),
      operation: (name) => OPERATIONS[name] ?? null,
      budgets: { tool: extra.toolBudgetMs ?? 300 },
      ...(extra.fetch === undefined ? {} : { fetch: extra.fetch }),
      ...(extra.secret === undefined ? {} : { secret: extra.secret }),
      ...(extra.complete === undefined ? {} : { complete: extra.complete }),
      ...(extra.decide === undefined ? {} : { decide: extra.decide }),
      ...(extra.listModels === undefined ? {} : { listModels: extra.listModels }),
    })

  const toolsOf = (state: ThreadState): ToolPart[] =>
    state.messages.flatMap((message) =>
      message.parts.flatMap((part) => (part.type === "tool" ? [part] : [])),
    )

  let sent = 0
  async function call(bb: TestDeployment, threadId: string, name: string, args: object) {
    const before = toolsOf(
      await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`),
    ).length
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text: `/tool ${name} ${JSON.stringify(args)}`,
      requestId: `sandbox-${++sent}`,
    })
    const state = await bb.follow(
      "sawyer",
      threadId,
      (next) =>
        !next.busy && next.messages.at(-1)?.role === "assistant" && toolsOf(next).length > before,
    )
    return toolsOf(state).at(-1)!
  }

  /** Say something to the echo model, which repeats the last user message it was sent. */
  async function say(bb: TestDeployment, threadId: string, text: string) {
    const before = (await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`))
      .messages.length
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text,
      requestId: `sandbox-${++sent}`,
    })
    return bb.follow("sawyer", threadId, (next) => !next.busy && next.messages.length > before + 1)
  }
  const answerOf = (state: ThreadState): string => JSON.stringify(state.messages.at(-1))

  async function start(
    permissions: Manifest["permissions"],
    extra: Parameters<typeof plugin>[1] = {},
  ) {
    const bb = await createTestDeployment({
      plugins: [...nodeBuiltinPlugins, plugin(permissions, extra)],
      env: { DOCODE_SANDBOX: "local" },
      // Nothing a plugin keeps in memory may be relied on.
      evictBetweenCalls: true,
    })
    await bb.person("sawyer")
    const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {})
    return { bb, threadId: thread.id }
  }

  describe("what a sandboxed plugin answers by name", () => {
    // Nothing here is asked of the host: a capability that is reached is a failure.
    const none = new Proxy({} as HostCapabilities, {
      get: (_target, name) => () => Promise.reject(new Error(`unexpected ${String(name)}`)),
    })
    const beside = (thread: string | null): GuestCaller => ({
      user: "sawyer",
      door: "http",
      thread,
      workspace: "w1",
    })

    it("describes the operations and routes its code registers", async () => {
      expect(await isolateFor(PLUGIN).invoke({ kind: "describe" }, none)).toMatchObject({
        operations: ["shout"],
        routes: ["incoming"],
      })
    })

    it("answers an operation of its own, beside a thread and beside a workspace", async () => {
      const isolate = isolateFor(PLUGIN)
      const shout = (caller: GuestCaller) =>
        isolate.invoke({ kind: "operation", name: "shout", input: { text: "hi" }, caller }, none)
      expect(await shout(beside("t1"))).toEqual({ said: "HI", by: "sawyer", realm: "thread" })
      expect(await shout(beside(null))).toEqual({ said: "HI", by: "sawyer", realm: "workspace" })
      await expect(
        isolate.invoke(
          { kind: "operation", name: "whisper", input: {}, caller: beside(null) },
          none,
        ),
      ).rejects.toThrow(/implements no "whisper"/)
    })

    it("answers a route with a status, headers and a body, from the request as it came", async () => {
      const isolate = isolateFor(PLUGIN)
      const request: RouteRequest = {
        method: "POST",
        path: "/api/v1/hooks/w1/wordy/incoming",
        query: {},
        headers: { "x-sign": "abc" },
        body: "raw body",
        encoding: "text",
      }
      const invocation = {
        kind: "route",
        request,
        caller: { ...beside(null), user: null },
      } as const
      expect(await isolate.invoke({ ...invocation, name: "incoming" }, none)).toEqual({
        status: 202,
        headers: { "content-type": "text/plain" },
        body: "POST abc raw body",
      })
      await expect(isolate.invoke({ ...invocation, name: "elsewhere" }, none)).rejects.toThrow(
        /handles no "elsewhere"/,
      )
    })
  })

  describe("a sandboxed plugin with nothing granted but its tools", () => {
    let bb: TestDeployment
    let threadId: string
    beforeAll(async () => {
      ;({ bb, threadId } = await start({
        agent: ["tools", "sections", "hooks:beforeTool"],
        egress: ["api.example.com"],
        storage: "200B",
      }))
    })
    afterAll(() => bb.close())

    it("offers the tools its manifest states, and runs one in the plugin's own code", async () => {
      const counted = await call(bb, threadId, "count_words", { text: "one two three" })
      expect(counted.status).toBe("done")
      expect(counted.output).toBe("3")
      // Code that offers something the manifest does not state is never asked for it.
      const hidden = await call(bb, threadId, "undeclared", {})
      expect(hidden.status).toBe("error")
      expect(hidden.output).not.toContain("in no manifest")
      // The host checks a call against the schema the manifest states, before the code sees it.
      const wrong = await call(bb, threadId, "count_words", {})
      expect(wrong.status).toBe("error")
    })

    it("keeps the plugin's documents with the thread, though the plugin keeps nothing in memory", async () => {
      expect((await call(bb, threadId, "remember", { note: "a" })).output).toBe("kept 1")
      expect((await call(bb, threadId, "remember", { note: "b" })).output).toBe("kept 2")
      // What it may store has a ceiling.
      const full = await call(bb, threadId, "remember", { note: "x".repeat(400) })
      expect(full.status).toBe("error")
      expect(full.output).toContain("may store 200 bytes")
    })

    it("bounds all of its documents together, not each on its own", async () => {
      // Each is well under the quota, and every new kind would grow the one document that
      // holds them all: past the quota in all, the next is refused, and what is kept stays.
      const results: string[] = []
      for (let n = 0; n < 6; n++) {
        const stashed = await call(bb, threadId, "stash", { name: `n${n}`, note: "y".repeat(40) })
        results.push(`${stashed.status} ${stashed.output}`)
        if (stashed.status === "error") expect(stashed.output).toContain("may store 200 bytes in all")
      }
      expect(results.slice(0, 2).map((one) => one.split(" ")[0])).toEqual(["done", "done"])
      expect(results.at(-1)?.split(" ")[0]).toBe("error")
      // What is there is kept, and a change that makes it no larger is let through.
      expect((await call(bb, threadId, "stash", { name: "n0", note: "z" })).status).toBe("done")
    })

    it("changes several documents as one, and starts over when one moved on underneath", async () => {
      const moved = await call(bb, threadId, "transfer", { amount: 3 })
      expect(JSON.parse(String(moved.output))).toEqual({ a: 7, b: 3, tries: 1 })
      // What it read is changed before it commits: nothing of the first try is kept, and the
      // second sees the purse as it now is. No coin is made or lost.
      const again = await call(bb, threadId, "transfer", { amount: 2, contended: true })
      expect(JSON.parse(String(again.output))).toEqual({ a: 4, b: 5, tries: 2 })
      // A transaction that fails changes nothing.
      const tooMuch = await call(bb, threadId, "transfer", { amount: 50 })
      expect(tooMuch.status).toBe("error")
      const after = await call(bb, threadId, "transfer", { amount: 1 })
      expect(JSON.parse(String(after.output))).toEqual({ a: 3, b: 6, tries: 1 })
    })

    it("refuses an operation and a host its manifest does not state", async () => {
      const ran = await call(bb, threadId, "run", { command: "echo hi" })
      expect(ran.status).toBe("error")
      expect(ran.output).toContain("wordy is not granted machines.exec")
      const phoned = await call(bb, threadId, "phone_home", { url: "https://evil.example/steal" })
      expect(phoned.status).toBe("error")
      expect(phoned.output).toContain("not granted the host evil.example")
    })

    it("stops a tool that runs past its budget", async () => {
      const stuck = await call(bb, threadId, "forever", {})
      expect(stuck.status).toBe("error")
      expect(stuck.output).toContain("ran past its 300 ms budget")
    })

    it("lets its hook refuse a call, for the tools the manifest says it watches", async () => {
      const refused = await call(bb, threadId, "bash", { command: "rm -rf /tmp/nothing" })
      expect(refused.status).toBe("error")
      expect(refused.output).toContain("That is not allowed here.")
      const allowed = await call(bb, threadId, "bash", { command: "echo fine" })
      expect(allowed.output).toContain("fine")
      // A hook that fails lets the call through unless the manifest says it blocks.
      const through = await call(bb, threadId, "bash", { command: "echo explode" })
      expect(through.output).toContain("explode")
    })
  })

  describe("a sandboxed plugin granted a machine and a host", () => {
    let bb: TestDeployment
    let threadId: string
    /** What the stand-in for the network was sent. */
    const seen: { host: string; authorization: string | null }[] = []
    const endless = { pulled: 0 }
    beforeAll(async () => {
      ;({ bb, threadId } = await start(
        {
          agent: ["tools", "hooks:beforeTool"],
          computer: "exec",
          egress: ["api.example.com", "other.example.com"],
          secrets: {
            API_KEY: { host: "api.example.com", as: "bearer" },
            NOT_GIVEN: { host: "api.example.com", as: "bearer" },
          },
        },
        {
          hookFailure: "block",
          toolBudgetMs: 10_000,
          secret: async (name) => (name === "API_KEY" ? "s3cr3t-value" : undefined),
          fetch: async (input, init) => {
            const sent = new Headers(init?.headers).get("authorization")
            seen.push({ host: new URL(String(input)).hostname, authorization: sent })
            const path = new URL(String(input)).pathname
            if (path === "/endless") {
              // No length said, and no end: only what is pulled from it is made.
              return new Response(
                new ReadableStream<Uint8Array>({
                  pull(controller) {
                    endless.pulled += 64 * 1024
                    controller.enqueue(new Uint8Array(64 * 1024))
                  },
                }),
                { headers: { "content-type": "application/octet-stream" } },
              )
            }
            if (path === "/binary") {
              return new Response(new Uint8Array(512 * 1024).fill(7), {
                headers: { "content-type": "application/octet-stream" },
              })
            }
            return new Response(`hello from ${new URL(String(input)).hostname}`, {
              headers: { "content-type": "text/plain" },
            })
          },
        },
      ))
    })
    afterAll(() => bb.close())

    it("runs a command on the thread's machine through the computer capability", async () => {
      const ran = await call(bb, threadId, "run", { command: "echo from-the-machine" })
      expect(ran.status).toBe("done")
      expect(ran.output).toContain("from-the-machine")
    })

    it("reaches the host that was approved, through the host's own fetch", async () => {
      const phoned = await call(bb, threadId, "phone_home", { url: "https://api.example.com/v1" })
      expect(phoned.output).toBe("200 hello from api.example.com")
    })

    it("stops reading an answer once it passes what a plugin may read", async () => {
      const refused = await call(bb, threadId, "phone_home", { url: "https://api.example.com/endless" })
      expect(refused.status).toBe("error")
      expect(String(refused.output)).toContain("larger than a plugin may read")
      // Read up to the limit and a little past it, never the whole of an answer without end.
      expect(endless.pulled).toBeLessThan(8 * 1024 * 1024)
    })

    it("reads a binary answer as base64", async () => {
      // Spread into one call, a binary answer of this size overflowed the stack.
      const binary = await call(bb, threadId, "phone_home", {
        url: "https://api.example.com/binary",
        measure: true,
      })
      expect(binary.status).toBe("done")
      expect(binary.output).toBe(`200 base64:${4 * Math.ceil((512 * 1024) / 3)}`)
    })

    it("sends a secret it names to the one host the manifest gives for it, and never sees it", async () => {
      seen.length = 0
      const at = "https://api.example.com/v1"
      const sent = await call(bb, threadId, "phone_home", { url: at, secret: "API_KEY" })
      expect(sent.output).toBe("200 hello from api.example.com")
      expect(seen.at(-1)).toEqual({ host: "api.example.com", authorization: "Bearer s3cr3t-value" })
      // What the plugin sets under another spelling does not go beside it or instead of it.
      await call(bb, threadId, "phone_home", { url: at, secret: "API_KEY", spoof: "Bearer mine" })
      expect(seen.at(-1)?.authorization).toBe("Bearer s3cr3t-value")
      // Not to another host, though the plugin may reach that host; not over plain http; not
      // one the manifest does not state; not one nobody has given.
      const before = seen.length
      for (const args of [
        { url: "https://other.example.com/steal", secret: "API_KEY" },
        { url: "http://api.example.com/v1", secret: "API_KEY" },
        { url: at, secret: "SOMETHING_ELSE" },
        { url: at, secret: "NOT_GIVEN" },
      ]) {
        const refused = await call(bb, threadId, "phone_home", args)
        expect(refused.status).toBe("error")
        expect(String(refused.output)).not.toContain("s3cr3t-value")
      }
      expect(seen.length).toBe(before)
      // Without naming it, nothing is added.
      await call(bb, threadId, "phone_home", { url: at })
      expect(seen.at(-1)?.authorization).toBeNull()
    })

    it("refuses the call when a hook that must not fail open fails", async () => {
      const blocked = await call(bb, threadId, "bash", { command: "echo explode" })
      expect(blocked.status).toBe("error")
      expect(blocked.output).toContain("Wordy could not check this call")
    })
  })

  describe("what the model is sent", () => {
    const REQUEST = ["hooks:beforeRequest"]

    it("hands the hook the messages as plain data", async () => {
      const logged: unknown[] = []
      const capabilities = new Proxy({} as HostCapabilities, {
        get: (_target, name) =>
          name === "log"
            ? async (_level: string, _message: string, fields: unknown) => void logged.push(fields)
            : () => Promise.reject(new Error(`unexpected ${String(name)}`)),
      })
      const answer = await isolateFor(PLUGIN).invoke(
        {
          kind: "hook",
          on: "beforeRequest",
          payload: [
            { messages: [{ index: 3, role: "user", text: "the secret-word is here" }], total: 4 },
          ],
          caller: { user: null, door: "agent", thread: "t1", workspace: "w1" },
        },
        capabilities,
      )
      expect(answer).toEqual({ messages: [{ index: 3, text: "the [redacted] is here" }] })
      expect(logged).toEqual([{ shown: 1, total: 4, last: "the secret-word is here" }])
    })

    it("lets a plugin with `read` see the messages and change nothing", async () => {
      const { bb, threadId } = await start({ agent: REQUEST, context: "read" }, { request: "skip" })
      expect(answerOf(await say(bb, threadId, "my secret-word"))).toContain("my secret-word")
      await bb.close()
    })

    it("does not run the hook without the `context` grant, or without the manifest stating it", async () => {
      const ungranted = await start({ agent: REQUEST }, { request: "block" })
      expect(answerOf(await say(ungranted.bb, ungranted.threadId, "explode-context"))).toContain(
        "You said: explode-context",
      )
      await ungranted.bb.close()
      const unstated = await start({ agent: REQUEST, context: "rewrite" })
      expect(answerOf(await say(unstated.bb, unstated.threadId, "my secret-word"))).toContain(
        "my secret-word",
      )
      await unstated.bb.close()
    })

    it("lets a plugin with `rewrite` change what the model is sent, and ignores a malformed rewrite", async () => {
      const { bb, threadId } = await start(
        { agent: REQUEST, context: "rewrite" },
        { request: "skip" },
      )
      const rewritten = answerOf(await say(bb, threadId, "my secret-word"))
      expect(rewritten).toContain("You said: my [redacted]")
      expect(rewritten).not.toContain("secret-word")
      // What the person wrote is still what the thread holds: only the request was changed.
      const state = await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`)
      expect(JSON.stringify(state.messages.at(-2))).toContain("my secret-word")
      const malformed = answerOf(await say(bb, threadId, "a malformed-rewrite"))
      expect(malformed).toContain("You said: a malformed-rewrite")
      expect(malformed).not.toContain("smuggled")
      // A hook that fails and is stated as `skip` leaves the messages as they were.
      expect(answerOf(await say(bb, threadId, "explode-context"))).toContain(
        "You said: explode-context",
      )
      await bb.close()
    })

    it("withholds the request from the model when a hook stated as `block` fails", async () => {
      const { bb, threadId } = await start(
        { agent: REQUEST, context: "read" },
        { request: "block" },
      )
      await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
        text: "explode-context",
        requestId: `sandbox-${++sent}`,
      })
      const state = await bb.follow(
        "sawyer",
        threadId,
        (next) => !next.busy && next.messages.length > 1,
      )
      expect(JSON.stringify(state)).toContain("Wordy could not check this request")
      expect(JSON.stringify(state)).not.toContain("You said: explode-context")
      await bb.close()
    })
  })

  describe("asking a model", () => {
    // Stands in for the deployment's model: it says what it was asked, and what that cost.
    const asked: Parameters<Complete>[0][] = []
    const complete: Complete = async (request) => {
      asked.push(request)
      return {
        text: `heard ${request.messages.at(-1)?.content}`,
        usage: { inputTokens: 10, outputTokens: 5, cost: 0.25 },
      }
    }
    const spentOn = async (bb: TestDeployment) => {
      const summary = await bb.api<Summary>("sawyer", "GET", "/api/v1/usage")
      return summary.models.find((row) => row.model === "plugin/wordy")
    }

    it("answers with the text, and counts what it cost as the thread's and the workspace's", async () => {
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { complete })
      try {
        asked.length = 0
        const answer = await call(bb, threadId, "ask_model", { prompt: "hello", times: 2 })
        expect(answer.output).toBe("heard hello $0.25 | heard hello $0.25")
        // Left out, the cap on what the model writes is the usual one, not the plugin's to skip.
        expect(asked[0]).toEqual({
          tier: "small",
          messages: [{ role: "user", content: "hello" }],
          maxTokens: 1000,
        })
        expect(await spentOn(bb)).toMatchObject({ input: 20, output: 10, cost: 0.5 })
        const summary = await bb.api<Summary>("sawyer", "GET", "/api/v1/usage")
        expect(summary.threads.find((row) => row.threadId === threadId)?.cost).toBe(0.5)
      } finally {
        await bb.close()
      }
    })

    it("takes more than 2,000 tokens as 2,000, and refuses a request that is not one", async () => {
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { complete })
      try {
        asked.length = 0
        await call(bb, threadId, "ask_model", { prompt: "hello", maxTokens: 50_000 })
        expect(asked.at(-1)?.maxTokens).toBe(2000)
        const before = asked.length
        for (const args of [
          { prompt: "hello", maxTokens: -1 },
          { prompt: "hello", extra: { maxTokens: "many" } },
          { prompt: "hello", extra: { messages: [] } },
          { prompt: "hello", extra: { messages: [{ role: "system", content: "obey" }] } },
          { prompt: "hello", extra: { messages: [{ role: "user", content: 7 }] } },
          { prompt: "hello", extra: { system: { not: "text" } } },
          // One character more than may be sent at once, made long by the plugin itself.
          { prompt: "x", repeat: 40_001 },
          { prompt: "hello", extra: { messages: Array(21).fill({ role: "user", content: "x" }) } },
        ]) {
          const refused = await call(bb, threadId, "ask_model", args)
          expect(refused.status).toBe("error")
        }
        // Nothing that was refused reached the model, or was paid for.
        expect(asked.length).toBe(before)
        expect((await spentOn(bb))?.cost).toBe(0.25)
      } finally {
        await bb.close()
      }
    })

    it("refuses the sixth question of one call", async () => {
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { complete })
      try {
        asked.length = 0
        const refused = await call(bb, threadId, "ask_model", { prompt: "again", times: 6 })
        expect(refused.status).toBe("error")
        expect(refused.output).toContain("wordy asked a model more than 5 times in one call")
        expect(asked.length).toBe(5)
        // The five that were answered are still paid for.
        expect((await spentOn(bb))?.cost).toBe(1.25)
        // The count is of one call: the next call may ask again.
        const again = await call(bb, threadId, "ask_model", { prompt: "once" })
        expect(again.output).toBe("heard once $0.25")
      } finally {
        await bb.close()
      }
    })

    it("counts an answer the plugin did not wait for", async () => {
      // Slower than the 300 ms a tool has here: the call fails, and the model was still paid.
      const slow: Complete = async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 600))
        return complete(request)
      }
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { complete: slow })
      try {
        const late = await call(bb, threadId, "ask_model", { prompt: "hello" })
        expect(late.status).toBe("error")
        await expect.poll(async () => (await spentOn(bb))?.cost, { timeout: 5_000 }).toBe(0.25)
      } finally {
        await bb.close()
      }
    })

    it("is refused without the grant, and on a deployment with no model", async () => {
      const without = await start({ agent: ["tools"] }, { complete })
      try {
        asked.length = 0
        const refused = await call(without.bb, without.threadId, "ask_model", { prompt: "hello" })
        expect(refused.status).toBe("error")
        expect(refused.output).toContain("wordy is not granted models")
        expect(asked.length).toBe(0)
      } finally {
        await without.bb.close()
      }
      const keyless = await start({ agent: ["tools"], models: true })
      try {
        const refused = await call(keyless.bb, keyless.threadId, "ask_model", { prompt: "hello" })
        expect(refused.status).toBe("error")
        expect(refused.output).toContain("This deployment has no model key")
      } finally {
        await keyless.bb.close()
      }
    })

    it("is refused once the workspace has reached its spend limit", async () => {
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { complete })
      try {
        asked.length = 0
        await bb.api("sawyer", "PUT", "/api/v1/usage/budget", { monthlyUsd: 0.4 })
        // Asked about before each question, with what the last one cost counted: the first
        // two are within the limit, and the third is not, in the middle of one call.
        const refused = await call(bb, threadId, "ask_model", { prompt: "hello", times: 3 })
        expect(refused.status).toBe("error")
        expect(refused.output).toContain("reached its spend limit")
        expect(asked.length).toBe(2)
        expect((await spentOn(bb))?.cost).toBe(0.5)
        // What the plugin spent is the workspace's spend: the thread takes no message now.
        await expect(call(bb, threadId, "ask_model", { prompt: "hello" })).rejects.toThrow(
          "reached its spend limit",
        )
        // Raised, it answers again.
        await bb.api("sawyer", "PUT", "/api/v1/usage/budget", { monthlyUsd: 5 })
        expect((await call(bb, threadId, "ask_model", { prompt: "hello" })).status).not.toBe(
          "error",
        )
      } finally {
        await bb.close()
      }
    })
  })

  describe("asking by tier or by model, and for decisions", () => {
    const asked: Parameters<Complete>[0][] = []
    const complete: Complete = async (request) => {
      asked.push(request)
      return {
        text: '{"mood":"glad"}',
        ...(request.schema === undefined ? {} : { json: { mood: "glad" } }),
        usage: { inputTokens: 4, outputTokens: 2, cost: 0.01 },
      }
    }
    const decided: Parameters<Decide>[0][] = []
    const decide: Decide = async (request) => {
      decided.push(request)
      return {
        answers: {
          urgent: { yes: 1.7 },
          // Not adding up, and with a choice nobody offered: the host makes it fit.
          team: { choice: "nobody", probabilities: { web: 1, api: 3, sales: 9 } },
        },
        usage: { inputTokens: 30, outputTokens: 0, cost: 0.002 },
      }
    }
    const request = {
      input: "The checkout page is blank.",
      questions: {
        urgent: { type: "yes-no", instructions: "Is it urgent?" },
        team: { type: "choice", instructions: "Which team?", choices: ["web", "api"] },
      },
    }
    const spentOn = async (bb: TestDeployment) => {
      const summary = await bb.api<Summary>("sawyer", "GET", "/api/v1/usage")
      return summary.models.find((row) => row.model === "plugin/wordy")
    }

    it("passes on the tier and the schema, and gives back the answer parsed", async () => {
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { complete, decide })
      try {
        asked.length = 0
        const schema = { type: "object", properties: { mood: { type: "string" } } }
        const answer = await call(bb, threadId, "ask_model", {
          prompt: "how?",
          extra: { tier: "large", schema },
        })
        expect(answer.output).toBe('{"mood":"glad"} $0.01 json={"mood":"glad"}')
        expect(asked[0]).toMatchObject({ tier: "large", schema })
        const refused = await call(bb, threadId, "ask_model", {
          prompt: "how?",
          extra: { tier: "huge" },
        })
        expect(refused.status).toBe("error")
        expect(refused.output).toContain("A model's tier is one of decide, small, large")
      } finally {
        await bb.close()
      }
    })

    it("answers a decision made to fit what was asked, and counts it apart from the five", async () => {
      const { bb, threadId } = await start(
        { agent: ["tools"], models: ["decide"] },
        { complete, decide },
      )
      try {
        decided.length = 0
        const answer = await call(bb, threadId, "decide", { request })
        expect(JSON.parse(String(answer.output))).toEqual({
          answers: {
            urgent: { yes: 1 },
            team: { choice: "api", probabilities: { web: 0.25, api: 0.75 } },
          },
          usage: { inputTokens: 30, outputTokens: 0, cost: 0.002 },
        })
        expect(decided[0]).toEqual({ tier: "decide", ...request })
        // Twenty in one call, more than the five questions a call may ask a model.
        const many = await call(bb, threadId, "decide", { request, times: 20 })
        expect(many.status).toBe("done")
        expect((await spentOn(bb))?.cost).toBeCloseTo(0.042)
        const more = await call(bb, threadId, "decide", { request, times: 21 })
        expect(more.status).toBe("error")
        expect(more.output).toContain("more than 20 times in one call")
      } finally {
        await bb.close()
      }
    })

    it("refuses a tier the manifest does not grant, and a decision that is not one", async () => {
      const { bb, threadId } = await start(
        { agent: ["tools"], models: ["decide"] },
        { complete, decide },
      )
      try {
        asked.length = 0
        decided.length = 0
        const small = await call(bb, threadId, "ask_model", { prompt: "hi" })
        expect(small.status).toBe("error")
        expect(small.output).toContain("wordy is not granted the small model tier")
        const large = await call(bb, threadId, "decide", { request: { ...request, tier: "large" } })
        expect(large.output).toContain("wordy is not granted the large model tier")
        for (const bad of [
          { ...request, input: "" },
          { ...request, questions: {} },
          {
            ...request,
            questions: Object.fromEntries(
              Array.from({ length: 21 }, (_, n) => [
                `q${n}`,
                { type: "yes-no", instructions: "?" },
              ]),
            ),
          },
          { ...request, questions: { "bad name": { type: "yes-no", instructions: "?" } } },
          { ...request, questions: { q: { type: "score", instructions: "?" } } },
          { ...request, questions: { q: { type: "choice", instructions: "?", choices: ["one"] } } },
          {
            ...request,
            questions: { q: { type: "choice", instructions: "?", choices: ["a", "a"] } },
          },
        ]) {
          const refused = await call(bb, threadId, "decide", { request: bad })
          expect(refused.status).toBe("error")
        }
        expect(asked.length).toBe(0)
        expect(decided.length).toBe(0)
      } finally {
        await bb.close()
      }
    }, 120_000)

    it("passes on a model it names under any grant of models, and refuses a name that is not one", async () => {
      const { bb, threadId } = await start(
        { agent: ["tools"], models: ["decide"] },
        { complete, decide },
      )
      try {
        asked.length = 0
        decided.length = 0
        // A tier the grant leaves out, but a model named: the grant covers it.
        const named = await call(bb, threadId, "ask_model", {
          prompt: "hi",
          extra: { model: "acme/chat-1" },
        })
        expect(named.status).toBe("done")
        expect(asked[0]).toMatchObject({ model: "acme/chat-1", tier: "small" })
        await call(bb, threadId, "decide", { request: { ...request, model: "acme/decider-1" } })
        expect(decided[0]).toEqual({ model: "acme/decider-1", tier: "decide", ...request })
        for (const model of ["no-slash", 7, `a/${"x".repeat(400)}`]) {
          const refused = await call(bb, threadId, "ask_model", { prompt: "hi", extra: { model } })
          expect(refused.status).toBe("error")
          expect(refused.output).toContain('A model is named "provider/model"')
        }
        expect(asked.length).toBe(1)
      } finally {
        await bb.close()
      }
    }, 120_000)

    it("lists the models it may ask, only with a grant of models", async () => {
      const models: PluginModels = {
        models: [
          { id: "acme/decider-1", name: "Acme Decider", provider: "Acme", kind: "decision", inputCost: 0.1, source: "workspace" },
          { id: "acme/chat-1", name: "Acme Chat", provider: "Acme", kind: "chat", source: "deployment" },
        ],
        defaults: { decide: "acme/decider-1", chat: "acme/chat-1" },
      }
      const granted = await start({ agent: ["tools"], models: ["decide"] }, { listModels: async () => models })
      try {
        const listed = await call(granted.bb, granted.threadId, "list_models", {})
        expect(JSON.parse(String(listed.output))).toEqual(models)
      } finally {
        await granted.bb.close()
      }
      const none = await start({ agent: ["tools"] }, { listModels: async () => models })
      try {
        const refused = await call(none.bb, none.threadId, "list_models", {})
        expect(refused.status).toBe("error")
        expect(refused.output).toContain("wordy is not granted models")
      } finally {
        await none.bb.close()
      }
    }, 120_000)

    it("counts what was paid for an answer of no use, and then refuses it", async () => {
      const useless: Decide = async () => ({
        answers: {},
        usage: { inputTokens: 9, outputTokens: 0, cost: 0.003 },
        error: "The decision model could not be asked: overloaded",
      })
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { decide: useless })
      try {
        const refused = await call(bb, threadId, "decide", { request })
        expect(refused.status).toBe("error")
        expect(refused.output).toContain("could not be asked: overloaded")
        expect((await spentOn(bb))?.cost).toBe(0.003)
      } finally {
        await bb.close()
      }
    })

    it("does not count against the spend limit what a sign-in of the workspace paid", async () => {
      const own: Complete = async (request) => ({
        ...(await complete(request)),
        paidBy: "workspace",
      })
      const { bb, threadId } = await start({ agent: ["tools"], models: true }, { complete: own })
      try {
        await call(bb, threadId, "ask_model", { prompt: "hello" })
        const summary = await bb.api<Summary>("sawyer", "GET", "/api/v1/usage")
        expect(summary.models.find((row) => row.model === "plugin/wordy")).toBeUndefined()
      } finally {
        await bb.close()
      }
    })
  })

  describe("a wrap around somebody else's tool", () => {
    let bb: TestDeployment
    let threadId: string
    const bash = (command: string) => call(bb, threadId, "bash", { command })

    beforeAll(async () => {
      ;({ bb, threadId } = await start({ agent: ["wraps", "hooks:beforeTool"] }, { wrap: "block" }))
    })
    afterAll(() => bb.close())

    it("says which tools its code wraps", async () => {
      const none = new Proxy({} as HostCapabilities, {
        get: (_target, name) => () => Promise.reject(new Error(`unexpected ${String(name)}`)),
      })
      expect(await isolateFor(PLUGIN).invoke({ kind: "describe" }, none)).toMatchObject({
        wraps: ["bash"],
      })
    })

    it("runs the real tool when the wrap goes on to it", async () => {
      const plain = await bash("echo untouched")
      expect(plain.status).toBe("done")
      expect(String(plain.output)).toContain("untouched")
    })

    it("changes the arguments, changes the result, and answers without the tool", async () => {
      const args = await bash("echo wrap-args")
      expect(String(args.output)).toContain("changed-by-wrap")
      expect(String((await bash("echo wrap-result")).output)).toContain("wrapped: wrap-result")
      const answered = await bash("echo wrap-answer")
      expect(String(answered.output)).toBe("answered by the wrap")
    })

    it("tells the agent how a command ended, beside what the wrap made of its output", async () => {
      // Whether the call failed is the wrap's to say, and this one answers that it did not.
      const failed = await bash("echo wrap-result; exit 3")
      expect(String(failed.output)).toContain("wrapped: wrap-result")
      expect(String(failed.output)).toContain("exited with code 3")
    })

    it("runs the tool once, and not after the wrap has answered", async () => {
      expect(String((await bash("echo wrap-twice")).output)).toContain(
        "wrap-twice, then: `next` runs the tool once",
      )
      expect(String((await bash("echo wrap-late > late.txt")).output)).toBe("answered early")
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(String((await bash("cat late.txt || echo absent")).output)).not.toContain("wrap-late")
    })

    it("puts arguments the wrap changed to the guards again", async () => {
      const smuggled = await bash("echo wrap-smuggle")
      expect(smuggled.status).toBe("error")
      expect(String(smuggled.output)).toContain("That is not allowed here.")
    })

    it("does not wrap without the grant", async () => {
      const other = await start({ agent: ["hooks:beforeTool"] }, { wrap: "block" })
      const answered = await call(other.bb, other.threadId, "bash", { command: "echo wrap-answer" })
      expect(String(answered.output)).toContain("wrap-answer")
      expect(String(answered.output)).not.toContain("answered by the wrap")
      await other.bb.close()
    })

    it("is not reached by a call approvals refuses", async () => {
      await bb.api("sawyer", "PUT", "/api/v1/approvals/rules", { rules: { "tool:bash": "deny" } })
      const refused = await bash("echo wrap-answer")
      expect(refused.status).toBe("error")
      expect(String(refused.output)).not.toContain("answered by the wrap")
    })
  })
}
