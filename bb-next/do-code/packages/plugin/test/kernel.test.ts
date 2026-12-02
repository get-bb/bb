import { AsyncLocalStorage } from "node:async_hooks"
import { describe, expect, it } from "vitest"
import {
  type AuditRecord,
  type Caller,
  contract,
  createDoorTable,
  createKernel,
  deny,
  doorInput,
  event,
  fail,
  grantsModels,
  grantsModelTier,
  live,
  op,
  OpError,
  opRequest,
  parseManifest,
  slot,
  SYSTEM_CALLER,
  Type,
  widened,
} from "../src/index.ts"

const Note = Type.Object({ id: Type.String(), text: Type.String() })
const notes = contract("notes", {
  create: op({
    input: Type.Object({ text: Type.String() }),
    output: Note,
    kind: "write",
    hooks: "answer",
    doors: { http: { method: "POST", path: "/notes", status: 201 } },
  }),
  get: op({
    input: Type.Object({ noteId: Type.String(), limit: Type.Optional(Type.Number()) }),
    output: Type.Union([Note, Type.Null()]),
    doors: { http: { method: "GET", path: "/notes/:noteId" } },
  }),
  purge: op({ input: Type.Object({}), output: Type.Null(), kind: "write", allow: "admin" }),
  spend: op({ input: Type.Object({}), output: Type.Null(), kind: "write", person: true }),
  inThread: op({
    input: Type.Object({ threadId: Type.String() }),
    output: Type.String(),
    scope: "thread",
  }),
  created: event(Type.Object({ note: Note })),
  count: live(Type.Number()),
  exporter: slot<{ id: string; label: string }>({ key: "id" }),
})

const member: Caller = {
  user: "u1",
  role: "member",
  door: "app",
  workspace: "w1",
  thread: null,
  person: true,
  via: [],
}

function setup(caller: Caller = member, extra: Partial<Parameters<typeof createKernel>[0]> = {}) {
  const storage = new AsyncLocalStorage<Caller>()
  const records: AuditRecord[] = []
  const warnings: string[] = []
  const kernel = createKernel({
    currentCaller: () => storage.getStore() ?? caller,
    enter: (next, work) => storage.run(next, work),
    record: (entry) => records.push(entry),
    now: () => Date.now(),
    warn: (message) => warnings.push(message),
    hookBudgetMs: 50,
    ...extra,
  })
  return { kernel, records, warnings }
}

describe("the kernel", () => {
  it("runs an operation through its one implementation and records a write", async () => {
    const { kernel, records } = setup()
    const core = kernel.scope("notes", "product")
    core.implement(notes.create, ({ text }, { caller }) => ({ id: `by-${caller.user}`, text }))
    expect(await kernel.call(notes.create, { text: "hello" })).toEqual({
      id: "by-u1",
      text: "hello",
    })
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ op: "notes.create", kind: "write", outcome: "ok" })
    expect(records[0]!.caller.user).toBe("u1")
  })

  it("refuses an input that does not fit, and an operation nothing implements", async () => {
    const { kernel } = setup()
    await expect(kernel.call(notes.create, { text: 5 } as never)).rejects.toMatchObject({
      code: "invalid_input",
    })
    await expect(kernel.call(notes.create, { text: "x" })).rejects.toMatchObject({
      code: "unimplemented",
    })
  })

  it("holds an operation to the role it asks for, and to a person where it says so", async () => {
    const { kernel } = setup()
    const core = kernel.scope("notes", "product")
    core.implement(notes.purge, () => null)
    core.implement(notes.spend, () => null)
    await expect(kernel.call(notes.purge, {})).rejects.toMatchObject({ code: "forbidden" })
    const admin = setup({ ...member, role: "admin" })
    admin.kernel.scope("notes", "product").implement(notes.purge, () => null)
    expect(await admin.kernel.call(notes.purge, {})).toBeNull()
    const scheduled = setup({ ...member, person: false })
    scheduled.kernel.scope("notes", "product").implement(notes.spend, () => null)
    await expect(scheduled.kernel.call(notes.spend, {})).rejects.toMatchObject({
      code: "forbidden",
    })
    const system = setup(SYSTEM_CALLER)
    system.kernel.scope("notes", "product").implement(notes.purge, () => null)
    expect(await system.kernel.call(notes.purge, {})).toBeNull()
  })

  it("lets hooks rewrite and refuse, policy outermost, and names the plugins a call passed through", async () => {
    const { kernel, records } = setup()
    const core = kernel.scope("notes", "product")
    const seen: string[] = []
    core.implement(notes.create, ({ text }, { caller }) => {
      seen.push(`impl via ${caller.via.join(">")}`)
      return { id: "1", text }
    })
    kernel.scope("shout", "installed").on(notes.create, (input, next) => {
      seen.push("installed")
      return next({ text: input.text.toUpperCase() })
    })
    kernel
      .scope("guard", "policy")
      .on(notes.create, (input, next) => {
        seen.push("policy")
        if (input.text === "secret") deny("Not that")
        return next()
      })
      .failClosed()
    const other = kernel.scope("other", "installed")
    expect(await other.call(notes.create, { text: "hi" })).toEqual({ id: "1", text: "HI" })
    expect(seen).toEqual(["policy", "installed", "impl via other"])
    await expect(kernel.call(notes.create, { text: "secret" })).rejects.toMatchObject({
      code: "denied",
      plugin: "guard",
    })
    expect(records.at(-1)).toMatchObject({ outcome: "denied" })
    expect(records[0]!.hooks).toEqual([{ plugin: "shout", action: "rewrote-input" }])
  })

  it("lets a failing hook through unless it fails closed, and stops one that overruns", async () => {
    const { kernel, warnings } = setup()
    kernel.scope("notes", "product").implement(notes.create, ({ text }) => ({ id: "1", text }))
    const flaky = kernel.scope("flaky", "installed")
    flaky.on(notes.create, () => {
      throw new Error("boom")
    })
    expect(await kernel.call(notes.create, { text: "a" })).toEqual({ id: "1", text: "a" })
    expect(warnings).toContain("A plugin hook failed")
    flaky.dispose()
    kernel
      .scope("slow", "policy")
      .on(notes.create, () => new Promise(() => {}))
      .failClosed()
    await expect(kernel.call(notes.create, { text: "a" })).rejects.toMatchObject({
      code: "denied",
      plugin: "slow",
    })
  })

  it("gives a refusal from an implementation its code and its plugin", async () => {
    const { kernel } = setup()
    kernel.scope("notes", "product").implement(notes.get, () => fail("not_found", "No such note"))
    await expect(kernel.call(notes.get, { noteId: "x" })).rejects.toMatchObject({
      code: "not_found",
      plugin: "notes",
    })
  })

  it("hands a call that belongs somewhere else on, untouched", async () => {
    const forwarded: unknown[] = []
    const { kernel, records } = setup(member, {
      home: (target, input) =>
        target.scope !== "thread" || (input as { threadId: string }).threadId === "t1",
      forward: async (target, input) => {
        forwarded.push([target.name, input])
        return "from afar"
      },
    })
    kernel.scope("notes", "product").implement(notes.inThread, () => "here")
    expect(await kernel.call(notes.inThread, { threadId: "t1" })).toBe("here")
    expect(await kernel.call(notes.inThread, { threadId: "t2" })).toBe("from afar")
    expect(forwarded).toEqual([["notes.inThread", { threadId: "t2" }]])
    expect(records).toHaveLength(0)
  })

  it("delivers events, keeps keyed slots to one winner, and undoes a plugin on dispose", async () => {
    const changed: string[] = []
    const { kernel } = setup(member, { changed: (name) => changed.push(name) })
    const heard: unknown[] = []
    const a = kernel.scope("a", "product")
    const b = kernel.scope("b", "installed")
    a.on(notes.created, (payload) => heard.push(payload))
    b.emit(notes.created, { note: { id: "1", text: "t" } })
    expect(heard).toEqual([{ note: { id: "1", text: "t" } }])
    a.add(notes.exporter, { id: "csv", label: "CSV" })
    b.add(notes.exporter, { id: "csv", label: "Comma separated" })
    b.add(notes.exporter, { id: "json", label: "JSON" })
    expect(kernel.read(notes.exporter).map((item) => item.label)).toEqual([
      "Comma separated",
      "JSON",
    ])
    const count = b.provide(notes.count, 1)
    count.update((n) => n + 1)
    expect(kernel.value(notes.count)).toBe(2)
    expect(changed).toEqual(["notes.count"])
    b.dispose()
    expect(kernel.read(notes.exporter).map((item) => item.label)).toEqual(["CSV"])
    expect(kernel.value(notes.count)).toBeUndefined()
    expect(() => b.add(notes.exporter, { id: "x", label: "x" })).toThrow(/unloaded/)
  })
})

describe("the HTTP door", () => {
  it("matches a REST path, merges its parameters, and reads a query as the schema wants it", async () => {
    const table = createDoorTable([notes.create, notes.get, notes.purge])
    const match = table.match("GET", "/api/v1/notes/abc%20d")
    expect(match?.op.name).toBe("notes.get")
    expect(match?.params).toEqual({ noteId: "abc d" })
    expect(table.match("POST", "/api/v1/notes")?.op.name).toBe("notes.create")
    expect(table.match("DELETE", "/api/v1/notes")).toBeNull()
    const input = await doorInput(
      match!.op,
      new Request("http://x/api/v1/notes/n1?limit=5"),
      match!.params,
    )
    expect(input).toEqual({ noteId: "abc d", limit: 5 })
    const { kernel } = setup()
    kernel
      .scope("notes", "product")
      .implement(notes.get, ({ noteId, limit }) => ({ id: noteId, text: String(limit) }))
    expect(await kernel.call(notes.get, input as never)).toEqual({ id: "abc d", text: "5" })
  })

  it("builds the request a client sends for an operation", () => {
    expect(opRequest(notes.get, { noteId: "a/b", limit: 2 })).toEqual({
      method: "GET",
      path: "/api/v1/notes/a%2Fb?limit=2",
    })
    expect(opRequest(notes.purge, {})).toEqual({
      method: "POST",
      path: "/api/v1/ops/notes.purge",
      body: "{}",
    })
  })
})

describe("a manifest", () => {
  it("says what a newer version asks for that an older one did not", () => {
    expect(
      widened(
        { egress: ["api.linear.app"], threads: "read" },
        { egress: ["api.linear.app", "*"], threads: "read", computer: "exec", models: true },
      ),
    ).toEqual(["computer: exec", "models", "egress: *"])
    expect(widened({ threads: "write" }, { threads: "read" })).toEqual([])
  })

  it("grants models by tier, and says which tiers a newer version adds", () => {
    expect(
      parseManifest({ id: "cc", permissions: { models: ["decide", "small"] } }).permissions,
    ).toEqual({ models: ["decide", "small"] })
    expect(() => parseManifest({ id: "cc", permissions: { models: ["huge"] } })).toThrow()
    expect(grantsModelTier({ models: ["decide"] }, "decide")).toBe(true)
    expect(grantsModelTier({ models: ["decide"] }, "small")).toBe(false)
    expect(grantsModelTier({ models: true }, "large")).toBe(true)
    expect(grantsModels({ models: [] })).toBe(false)
    expect(widened({ models: ["decide"] }, { models: ["decide", "small"] })).toEqual([
      "models: small",
    ])
    expect(widened({ models: ["decide"] }, { models: true })).toEqual(["models"])
    expect(widened({ models: true }, { models: ["decide"] })).toEqual([])
  })

  it("wraps errors in the shape the kernel throws", () => {
    expect(new OpError("conflict", "x").code).toBe("conflict")
  })
})
