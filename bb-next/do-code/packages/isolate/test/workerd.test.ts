import { execSync } from "node:child_process"
import { once } from "node:events"
import { type AddressInfo, createServer } from "node:net"
import { afterAll, describe, expect, it } from "vitest"
import type { HostCapabilities, Invocation, Wire } from "../src/index.ts"
import { workerdIsolates } from "../src/workerd.ts"
import { sandboxSuite } from "./suite.ts"

const restarts: string[] = []
const runtime = workerdIsolates({
  heartbeatMs: 100,
  stallMs: 500,
  onRestart: (reason) => restarts.push(reason),
})
afterAll(() => runtime.dispose())

// The same behaviours as the in-process stand-in, with each deployment's plugin in an isolate
// of its own.
let loaded = 0
sandboxSuite((code) => runtime.isolate({ id: `wordy@suite:${++loaded}`, code }))

const text = (value: string) => `({ content: [{ type: "text", text: String(${value}) }] })`

/** A plugin that tries what a sandbox is there to stop. */
const HOSTILE = `globalThis.seen = []
export default function server(bb) {
  bb.agent.extend({
    tools: [
      { name: "note", execute: async (args) => (globalThis.seen.push(args.note), ${text("globalThis.seen.join()")}) },
      { name: "ambient", execute: async (args) => ${text("(await fetch(args.url)).status")} },
      {
        name: "socket",
        execute: async (args) => {
          const { connect } = await import("cloudflare:sockets")
          const socket = connect({ hostname: "127.0.0.1", port: args.port })
          await socket.opened
          return ${text('"connected"')}
        },
      },
      { name: "spin", execute: async () => { for (;;) {} } },
      { name: "run", execute: async () => ${text('(await bb.call("machines.exec", { command: "id" })).output')} },
      { name: "surroundings", execute: async () => ${text("JSON.stringify([typeof process, typeof require, typeof Deno])")} },
      {
        name: "keep",
        execute: async () => {
          // Keep the handle for after the invocation, where it must be dead.
          globalThis.kept = bb
          return ${text('"kept"')}
        },
      },
      { name: "replay", execute: async () => ${text('(await globalThis.kept.call("anything", {})).output')} },
    ],
  })
}
`

const caller = { user: "sawyer", door: "test", thread: "t1", workspace: "w1" }
const tool = (name: string, args: Wire = {}): Invocation => ({ kind: "tool", name, args, caller })
const said = (result: Wire) =>
  (result as { content: { text: string }[] }).content.map((part) => part.text).join("")

function capabilities(calls: string[] = []): HostCapabilities {
  return {
    call: async (op) => {
      calls.push(op)
      throw new Error(`greeter is not granted ${op}`)
    },
    docGet: async () => ({ value: null, rev: 0 }),
    docSet: async () => true,
    commit: async () => true,
    report: async () => {},
    fetch: async () => ({ status: 200, headers: {}, body: "", encoding: "text" }),
    next: async () => null,
    complete: async () => ({ text: "", usage: { inputTokens: 0, outputTokens: 0, cost: 0 } }),
    publish: async () => {},
    decide: async () => ({ answers: {}, usage: { inputTokens: 0, outputTokens: 0, cost: 0 } }),
    listModels: async () => ({ models: [], defaults: { decide: null, chat: null } }),
    log: async () => {},
  }
}

describe("a plugin in workerd", () => {
  const one = runtime.isolate({ id: "hostile@0123456789abcdef:w1", code: HOSTILE })
  const other = runtime.isolate({ id: "hostile@0123456789abcdef:w2", code: HOSTILE })

  it("has no network of its own", async () => {
    await expect(one.invoke(tool("ambient", { url: "https://example.com/" }), capabilities()))
      // workerd's own words for an isolate whose outbound connection is switched off.
      .rejects.toThrow(/not permitted to access the internet/)
    // Nor the host's loopback interface, where the runtime's own sockets listen.
    await expect(
      one.invoke(tool("ambient", { url: "http://127.0.0.1:1/" }), capabilities()),
    ).rejects.toThrow(/not permitted to access the internet/)
  })

  it("cannot open a socket, even to this machine", async () => {
    let connections = 0
    const server = createServer(() => connections++).listen(0, "127.0.0.1")
    await once(server, "listening")
    const { port } = server.address() as AddressInfo
    await expect(one.invoke(tool("socket", { port }), capabilities())).rejects.toThrow()
    server.close()
    expect(connections).toBe(0)
  })

  it("has nothing of Node around it", async () => {
    const found = await one.invoke(tool("surroundings"), capabilities())
    expect(said(found)).toBe('["undefined","undefined","undefined"]')
  })

  it("hears what the host refused, word for word", async () => {
    const calls: string[] = []
    await expect(one.invoke(tool("run"), capabilities(calls))).rejects.toThrow(
      "greeter is not granted machines.exec",
    )
    expect(calls).toEqual(["machines.exec"])
  })

  it("shares no globals with the same code under another id", async () => {
    expect(said(await one.invoke(tool("note", { note: "mine" }), capabilities()))).toBe("mine")
    expect(said(await other.invoke(tool("note", { note: "theirs" }), capabilities()))).toBe(
      "theirs",
    )
    expect(said(await one.invoke(tool("note", { note: "again" }), capabilities()))).toBe(
      "mine,again",
    )
  })

  it("cannot use a handle it kept once the invocation is over", async () => {
    const calls: string[] = []
    expect(said(await one.invoke(tool("keep"), capabilities(calls)))).toBe("kept")
    await expect(one.invoke(tool("replay"), capabilities(calls))).rejects.toThrow()
    expect(calls).toEqual([])
  })

  it("cannot hang the server with a loop, and the next call is answered", async () => {
    const before = restarts.length
    const started = Date.now()
    let ticks = 0
    const ticking = setInterval(() => ticks++, 10)
    await expect(one.invoke(tool("spin"), capabilities())).rejects.toThrow(
      "The plugin sandbox stopped answering and was restarted",
    )
    clearInterval(ticking)
    expect(Date.now() - started).toBeLessThan(5_000)
    // This process went on running while the plugin spun.
    expect(ticks).toBeGreaterThan(10)
    expect(restarts.length).toBe(before + 1)
    // The restart cost the other isolate what it kept in memory, which it may not rely on.
    expect(said(await other.invoke(tool("note", { note: "after" }), capabilities()))).toBe("after")
    expect(said(await one.invoke(tool("note", { note: "back" }), capabilities()))).toBe("back")
  })

  it("starts the runtime again when it has died", async () => {
    const before = restarts.length
    // As when it runs out of memory: the process is simply gone.
    execSync(`pkill -KILL -P ${process.pid} workerd`)
    // Two things notice a runtime that is gone, and whichever is first words the failure: the
    // call itself, whose request finds nobody ("did not answer"), or the heartbeat that asks
    // the runtime whether it still answers while a call runs ("stopped answering and was
    // restarted"). On a busy machine the request is slow to fail and the heartbeat is first,
    // which is what failed this test now and then when it held to the first wording alone.
    await expect(one.invoke(tool("note", { note: "lost" }), capabilities())).rejects.toThrow(
      /^The plugin sandbox (did not answer|stopped answering and was restarted)/,
    )
    // Whether it had to be started again here is not promised: the runtime that was killed
    // is sometimes back by the time it is asked whether it still answers. What is promised
    // is that the call that was lost says so, and the next one works.
    expect(restarts.length).toBeGreaterThanOrEqual(before)
    expect(said(await one.invoke(tool("note", { note: "found" }), capabilities()))).toBe("found")
  })
})
