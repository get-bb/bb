import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Actor, ActorHost } from "../src/index.ts"
import {
  actorFileName,
  fileBlobs,
  NodeActorNamespace,
  type Replication,
} from "../src/node/index.ts"
import { conformanceActor } from "../src/testing.ts"

const made: string[] = []
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "docode-replication-"))
  made.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * A replication that keeps what it was told, and "restores" the files it was given to have.
 * What was written, and what was asked to be sent, are kept apart from the rest.
 */
function recording(has: readonly string[] = []) {
  const told: string[] = []
  const wrote: string[] = []
  const flushed: string[] = []
  const replication: Replication = {
    restore: async (file) => {
      told.push(`restore ${file}`)
      if (!has.includes(file) || existsSync(file)) return false
      new DatabaseSync(file).close()
      return true
    },
    restoreNow: (file) => {
      told.push(`restoreNow ${file}`)
      return false
    },
    opened: async (file) => void told.push(`opened ${file}`),
    wrote: (file, kind) => void wrote.push(`${basename(file)}${kind ? ` ${kind}` : ""}`),
    flush: async (file) => void flushed.push(file === undefined ? "all" : basename(file)),
    closed: async (file) => void told.push(`closed ${file}`),
    stop: async () => {},
    retire: async (file) => {
      told.push(`retire ${file}`)
      throw new Error("not in this test")
    },
    recall: async (file) => void told.push(`recall ${file}`),
    sidecars: () => [],
    tally: () => ({ sent: 0, failed: 0, files: 0, owing: 0, owedForS: 0 }),
  }
  return { replication, told, wrote, flushed }
}

const namespace = (directory: string, replication?: Replication) =>
  new NodeActorNamespace({
    directory,
    factory: conformanceActor,
    blobs: (name) => fileBlobs(join(directory, "..", "blobs", encodeURIComponent(name))),
    ...(replication === undefined ? {} : { replication }),
  })

describe("an actor's file", () => {
  it("is named without the percent sign of its encoding, and no two names share one", () => {
    expect(actorFileName("thr_abc")).toBe("thr_abc.sqlite")
    expect(actorFileName("personal:abc")).toBe("personal=3Aabc.sqlite")
    // A name that looks like another's file is not that file.
    expect(actorFileName("personal=3Aabc")).toBe("personal=3D3Aabc.sqlite")
    expect(actorFileName("a/b c")).toBe("a=2Fb=20c.sqlite")
  })

  it("is found again by a namespace that opens a directory written with the old names", async () => {
    const directory = join(scratch(), "workspaces")
    mkdirSync(directory, { recursive: true })
    const old = new DatabaseSync(join(directory, "personal%3Aabc.sqlite"))
    old.exec("CREATE TABLE kept (v TEXT); INSERT INTO kept VALUES ('here')")
    old.close()
    writeFileSync(join(directory, "notes%20kept.txt"), "not a database")
    const actors = namespace(directory)
    await actors.close()
    expect(readdirSync(directory).sort()).toEqual([
      "_alarms.sqlite",
      "notes%20kept.txt",
      "personal=3Aabc.sqlite",
    ])
  })
})

describe("a namespace whose actors are not woken by the clock", () => {
  it("records an alarm that is set and never fires it, also after a restart", async () => {
    const directory = join(scratch(), "threads")
    const quiet = () =>
      new NodeActorNamespace({
        directory,
        factory: conformanceActor,
        blobs: (name) => fileBlobs(join(directory, "..", "blobs", name)),
        timers: false,
      })
    const actors = quiet()
    await (await actors.get("one").fetch(new Request("http://actor/alarm/set?in=1"))).text()
    await new Promise((resolve) => setTimeout(resolve, 150))
    const fired = async (namespace: NodeActorNamespace) =>
      (
        (await (
          await namespace.get("one").fetch(new Request("http://actor/alarm/fired"))
        ).json()) as {
          fired: unknown[]
        }
      ).fired.length
    expect(await fired(actors)).toBe(0)
    await actors.close()
    const again = quiet()
    again.start()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(await fired(again)).toBe(0)
    await again.close()
    const index = new DatabaseSync(join(directory, "_alarms.sqlite"))
    expect(index.prepare("SELECT name FROM alarms").all()).toEqual([{ name: "one" }])
    index.close()
  })
})

describe("replication", () => {
  it("is asked for a file before it is made, told when it is open, and told when it is unloaded", async () => {
    const directory = join(scratch(), "threads")
    const { replication, told } = recording()
    const actors = namespace(directory, replication)
    const file = join(directory, "one.sqlite")
    const index = join(directory, "_alarms.sqlite")
    expect(told).toEqual([`restoreNow ${index}`, `opened ${index}`])
    told.length = 0
    await (await actors.get("one").fetch(new Request("http://actor/"))).text()
    expect(told).toEqual([`restore ${file}`, `opened ${file}`])
    told.length = 0
    expect(await actors.evict("one")).toBe(true)
    expect(told).toEqual([`closed ${file}`])
    // Closing the server leaves what is open to be sent to its end by the replication itself.
    told.length = 0
    await (await actors.get("one").fetch(new Request("http://actor/"))).text()
    await actors.close()
    expect(told).toEqual([`restore ${file}`, `opened ${file}`])
  })

  it("is not held up by a replication that is still reading a file, unloading it or stopping", async () => {
    const directory = join(scratch(), "threads")
    // What Litestream does to a database it watches: a reader that is never done.
    const readers = new Map<string, DatabaseSync>()
    const { replication } = recording()
    replication.opened = async (file) => {
      if (file.endsWith("_alarms.sqlite")) return
      const reader = new DatabaseSync(file)
      reader.exec("BEGIN; SELECT count(*) FROM sqlite_master")
      readers.set(file, reader)
    }
    replication.closed = async (file) => {
      readers.get(file)?.close()
      readers.delete(file)
    }
    const actors = namespace(directory, replication)
    const use = async (name: string) =>
      void (await (await actors.get(name).fetch(new Request("http://actor/"))).text())
    await use("one")
    await use("two")
    const began = performance.now()
    // Unloaded, and then stopped with "two" still open: each is closed while it is being read,
    // and closing does not wait for the reader, which would take five seconds a file.
    expect(await actors.evict("one")).toBe(true)
    await actors.close()
    expect(performance.now() - began).toBeLessThan(2_000)
    for (const reader of readers.values()) reader.close()
  })

  it("carries on when the replication fails, and says so", async () => {
    const directory = join(scratch(), "threads")
    const errors: unknown[] = []
    const { replication } = recording()
    replication.opened = async () => {
      throw new Error("the replication is down")
    }
    const actors = new NodeActorNamespace({
      directory,
      factory: conformanceActor,
      blobs: (name) => fileBlobs(join(directory, "..", "blobs", name)),
      replication,
      onError: (error) => errors.push(error),
    })
    const response = await actors.get("one").fetch(new Request("http://actor/"))
    expect(response.status).toBeLessThan(500)
    expect(String(errors.at(-1))).toContain("the replication is down")
    await actors.close()
  })

  it("is told of what an actor wrote and how soon it is wanted, and not of what it read", async () => {
    const directory = join(scratch(), "threads")
    const { replication, wrote } = recording()
    const actors = new NodeActorNamespace({
      directory,
      factory: conformanceActor,
      blobs: (name) => fileBlobs(join(directory, "..", "blobs", name)),
      replication,
      writes: (sql) =>
        /conformance_types/.test(sql) ? "ephemeral" : /^INSERT/.test(sql) ? "soon" : undefined,
    })
    const call = async (path: string) =>
      void (await (await actors.get("one").fetch(new Request(`http://actor${path}`))).text())
    // Loaded: the namespace writes down that it was used, which nobody would miss, and the
    // actor makes its tables.
    await call("/get?key=a")
    expect(wrote).toEqual(["_alarms.sqlite ephemeral", "one.sqlite"])
    wrote.length = 0
    await call("/get?key=a")
    expect(wrote).toEqual([])
    await call("/put?key=a&value=1")
    expect(wrote).toEqual(["one.sqlite soon"])
    wrote.length = 0
    // Inside a transaction, and one that is rolled back.
    await call("/transaction?key=b")
    await call("/transaction?key=c&fail=1")
    expect(wrote).toEqual(["one.sqlite soon", "one.sqlite soon"])
    wrote.length = 0
    // A table made (not counted by SQLite, so taken to write), a delete that deletes nothing
    // (not a write), an insert.
    await call("/types")
    expect(wrote).toEqual(["one.sqlite ephemeral", "one.sqlite ephemeral"])
    await actors.close()
  })

  it("is told that work began and that it ended, and writes a live alarm down once", async () => {
    const directory = join(scratch(), "threads")
    const { replication, wrote, flushed } = recording()
    // An actor whose alarm keeps work going for as long as it is told to.
    let fired = 0
    let work = 0
    const working = (host: ActorHost): Actor => ({
      async fetch(request) {
        const url = new URL(request.url)
        const live = url.searchParams.get("live") === "1"
        if (url.pathname === "/clear") await host.setAlarm(null)
        else await host.setAlarm(host.now() + Number(url.searchParams.get("in")), { live })
        return new Response("ok")
      },
      async alarm() {
        fired++
        if (work-- > 0) await host.setAlarm(host.now() + 20, { live: true })
      },
    })
    const open = () =>
      new NodeActorNamespace({
        directory,
        factory: working,
        blobs: (name) => fileBlobs(join(directory, "..", "blobs", name)),
        replication,
      })
    const actors = open()
    const call = async (path: string) =>
      void (await (await actors.get("one").fetch(new Request(`http://actor${path}`))).text())
    const recorded = () => {
      const index = new DatabaseSync(join(directory, "_alarms.sqlite"), { readOnly: true })
      try {
        return index.prepare("SELECT at, live FROM alarms WHERE name = 'one'").get() as
          { at: number; live: number } | undefined
      } finally {
        index.close()
      }
    }
    const index = () => wrote.filter((line) => line.startsWith("_alarms.sqlite"))
    // What is sent when work begins: the actor's own file, and the index's word that it did.
    // When it ends: the actor's file.
    const began = ["one.sqlite", "_alarms.sqlite"]
    const ended = ["one.sqlite"]

    // A wake-up that keeps nothing going: written down, and nothing is sent for it.
    await call("/set?in=60000")
    const first = recorded()!
    expect(first.live).toBe(0)
    expect(flushed).toEqual([])
    wrote.length = 0
    // Put off: written, and in no hurry. Brought forward: written as any write.
    await call("/set?in=90000")
    expect(index()).toEqual(["_alarms.sqlite ephemeral"])
    await call("/set?in=30000")
    expect(index()).toEqual(["_alarms.sqlite ephemeral", "_alarms.sqlite"])
    // The same again: nothing to write.
    wrote.length = 0
    const same = recorded()!
    await call(`/set?in=${same.at - Date.now()}`)

    // Work begins: written, and what was written with it is sent now.
    wrote.length = 0
    await call("/set?in=5000&live=1")
    expect(recorded()).toMatchObject({ live: 1 })
    expect(index()).toEqual(["_alarms.sqlite"])
    expect(flushed).toEqual(began)
    // It goes on, its wake-up moved every moment: the index is not written again.
    const written = recorded()!
    wrote.length = 0
    for (let i = 0; i < 5; i++) await call(`/set?in=${5000 + i}&live=1`)
    expect(index()).toEqual([])
    expect(recorded()).toEqual(written)
    expect(flushed).toEqual(began)
    // A server that starts again fires it at once, whatever time it has.
    await actors.close()
    const again = open()
    again.start()
    await vi.waitFor(() => expect(fired).toBe(1))
    // It fired, set nothing, and so its work is over: sent now.
    await vi.waitFor(() => expect(flushed).toEqual([...began, ...ended]))
    expect(recorded()).toBeUndefined()

    // An alarm that fires and keeps its work going is one piece of work, begun and ended once.
    flushed.length = 0
    work = 3
    const next = async (path: string) =>
      void (await (await again.get("one").fetch(new Request(`http://actor${path}`))).text())
    await next("/set?in=10&live=1")
    await vi.waitFor(() => expect(fired).toBe(5))
    await vi.waitFor(() => expect(flushed).toEqual([...began, ...ended]))
    // Cleared by hand while it is live: over, and sent.
    await next("/set?in=5000&live=1")
    await next("/clear")
    expect(flushed).toEqual([...began, ...ended, ...began, ...ended])
    await again.close()
  })
})
