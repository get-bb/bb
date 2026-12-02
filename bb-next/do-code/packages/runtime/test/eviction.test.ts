import { spawn, execFileSync, type ChildProcess } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  actorFileName,
  databaseDigest,
  fileBlobs,
  litestream,
  NodeActorNamespace,
  NotRetired,
  type Replication,
} from "../src/node/index.ts"
import { conformanceActor } from "../src/testing.ts"

const made: string[] = []
const cleanups: (() => void | Promise<void>)[] = []
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "docode-eviction-"))
  made.push(dir)
  return dir
}
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * A replication that keeps its copies in a folder: `retire` copies the file there and compares,
 * `recall` copies it back after a pause (so that openings can pile up behind it), and both fail
 * while the replica is "down", as R2 out of reach would.
 */
function folderReplication(dir: string) {
  const replica = join(dir, "replica")
  mkdirSync(replica, { recursive: true })
  const state = { down: false, recalls: 0, retires: 0, recallMs: 50, flushed: [] as string[] }
  const copyOf = (file: string) => join(replica, basename(file))
  const replication: Replication = {
    restore: async () => false,
    restoreNow: () => false,
    opened: async () => {},
    wrote: () => {},
    flush: async (file) => void (file === undefined ? undefined : state.flushed.push(file)),
    closed: async () => {},
    stop: async () => {},
    async retire(file) {
      state.retires++
      if (state.down) throw new Error("the replica is down")
      rmSync(copyOf(file), { force: true })
      const source = new DatabaseSync(file, { readOnly: true })
      source.exec(`VACUUM INTO '${copyOf(file)}'`)
      source.close()
      const [copy, live] = await Promise.all([databaseDigest(copyOf(file)), databaseDigest(file)])
      if (copy.digest !== live.digest) throw new NotRetired("replica-differs", "differs")
      return { position: "0000000000000001", digest: live.digest, replica: copyOf(file) }
    },
    async recall(file, retired) {
      state.recalls++
      await new Promise((resolve) => setTimeout(resolve, state.recallMs))
      if (state.down) throw new Error("the replica is down")
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true })
      const read = await databaseDigest(copyOf(file))
      if (read.digest !== retired.digest) throw new Error("not the one that was evicted")
      copyFileSync(copyOf(file), file)
    },
    sidecars: (file) => [join(dirname(file), `.${basename(file)}-litestream`)],
    tally: () => ({ sent: 0, failed: 0, files: 0, owing: 0, owedForS: 0 }),
  }
  return { replication, state }
}

const MARGIN = { alarmMarginMs: 60_000 }

function setup(options: { replication?: Replication; now?: () => number } = {}) {
  const dir = scratch()
  const directory = join(dir, "threads")
  const folder = folderReplication(dir)
  const replication = options.replication ?? folder.replication
  const errors: unknown[] = []
  const open = () =>
    new NodeActorNamespace({
      directory,
      factory: conformanceActor,
      blobs: (name) => fileBlobs(join(dir, "blobs", encodeURIComponent(name))),
      replication,
      ...(options.now === undefined ? {} : { now: options.now }),
      onError: (error) => errors.push(error),
    })
  const actors = open()
  cleanups.push(() => actors.close())
  const call = async (name: string, path: string) => {
    const response = await actors.get(name).fetch(new Request(`http://actor${path}`))
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }
  const file = (name: string) => join(directory, actorFileName(name))
  return { dir, directory, actors, folder, errors, call, file, open }
}

describe("evicting an actor to the replica", () => {
  it("deletes its files once the replica holds it, and an opening brings back the same data", async () => {
    const { actors, call, file, folder } = setup()
    for (let i = 0; i < 20; i++) await call("one", `/put?key=k${i}&value=v${i}`)
    // What Litestream keeps beside it goes with it.
    mkdirSync(join(dirname(file("one")), `.${basename(file("one"))}-litestream`, "ltx"), {
      recursive: true,
    })
    expect(await actors.evict("one")).toBe(true)
    const before = await databaseDigest(file("one"))

    const outcome = await actors.evictToReplica("one", MARGIN)
    expect(outcome.evicted).toBe(true)
    expect(existsSync(file("one"))).toBe(false)
    expect(readdirSync(dirname(file("one"))).filter((entry) => entry.includes("one"))).toEqual([])
    expect(actors.evicted().map((record) => record.name)).toEqual(["one"])
    // Listings read the index, not the file: it is still known.
    expect(actors.coldFacts().map((fact) => fact.name)).toEqual([])

    expect((await call("one", "/get?key=k7")).body.value).toBe("v7")
    expect(folder.state.recalls).toBe(1)
    expect(actors.evicted()).toEqual([])
    // That it is back is sent to the copy before anything is written to it: the index and
    // nothing else, and not with the next minute's.
    expect(folder.state.flushed).toEqual([join(dirname(file("one")), "_alarms.sqlite")])
    expect(await actors.evict("one")).toBe(true)
    expect((await databaseDigest(file("one"))).digest).toBe(before.digest)
  })

  it("evicts a file this server never loaded, its idle time read from the file", async () => {
    const { actors, call, file, directory } = setup()
    mkdirSync(directory, { recursive: true })
    // As a server before #243 left one: no `used` row, and a modification time with a fraction
    // of a millisecond, which the index (STRICT, INTEGER) would refuse.
    const database = new DatabaseSync(file("old"))
    database.exec("CREATE TABLE conformance_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT")
    database.exec("INSERT INTO conformance_kv VALUES ('a', 'from before')")
    database.close()
    const [facts] = actors.coldFacts()
    expect(Number.isInteger(facts!.usedAt)).toBe(true)
    expect(await actors.evictToReplica("old", MARGIN)).toMatchObject({ evicted: true })
    expect((await call("old", "/get?key=a")).body.value).toBe("from before")
  })

  it("survives a restart in between: the next server restores it", async () => {
    const { actors, call, file, open } = setup()
    await call("one", "/put?key=a&value=kept")
    await actors.evict("one")
    expect((await actors.evictToReplica("one", MARGIN)).evicted).toBe(true)
    await actors.close()
    const again = open()
    cleanups.push(() => again.close())
    const response = await again.get("one").fetch(new Request("http://actor/get?key=a"))
    expect(await response.json()).toEqual({ value: "kept" })
    expect(existsSync(file("one"))).toBe(true)
  })

  it("restores once for many openings at the same time", async () => {
    const { actors, call, folder } = setup()
    await call("one", "/put?key=a&value=together")
    await actors.evict("one")
    await actors.evictToReplica("one", MARGIN)
    folder.state.recallMs = 200
    const answers = await Promise.all(Array.from({ length: 8 }, () => call("one", "/get?key=a")))
    expect(answers.map((answer) => answer.body.value)).toEqual(Array(8).fill("together"))
    expect(folder.state.recalls).toBe(1)
  })

  it("answers 503 while the replica is out of reach, makes nothing, and restores once it is back", async () => {
    const { actors, call, file, folder, errors } = setup()
    await call("one", "/put?key=a&value=safe")
    await actors.evict("one")
    await actors.evictToReplica("one", MARGIN)
    folder.state.down = true
    const refused = await call("one", "/get?key=a")
    expect(refused.status).toBe(503)
    expect(refused.body.code).toBe("unavailable")
    expect(String(refused.body.error)).toContain("could not be restored from its replica")
    // No empty database was made under its name, and it is still written down as evicted.
    expect(existsSync(file("one"))).toBe(false)
    expect(actors.evicted().map((record) => record.name)).toEqual(["one"])
    expect(String(errors.at(-1))).toContain("the replica is down")
    folder.state.down = false
    expect((await call("one", "/get?key=a")).body.value).toBe("safe")
  })

  it("fires an evicted actor's alarm by restoring it, and tries again while the replica is down", async () => {
    const { actors, call, file, folder } = setup()
    await call("one", "/put?key=a&value=woken")
    await call("one", "/alarm/set?in=400")
    await actors.evict("one")
    // Not with the alarm due within the margin...
    expect(await actors.evictToReplica("one", MARGIN)).toMatchObject({
      evicted: false,
      reason: "alarm-soon",
    })
    // ...and with a margin shorter than the time left, it goes.
    expect((await actors.evictToReplica("one", { alarmMarginMs: 100 })).evicted).toBe(true)
    expect(existsSync(file("one"))).toBe(false)
    folder.state.down = true
    await new Promise((resolve) => setTimeout(resolve, 700))
    // It came due, could not be restored, and is to be tried again: nothing was made.
    expect(existsSync(file("one"))).toBe(false)
    folder.state.down = false
    await vi.waitFor(
      async () => {
        expect(existsSync(file("one"))).toBe(true)
        const fired = (await call("one", "/alarm/fired")).body.fired as unknown[]
        expect(fired.length).toBe(1)
      },
      { timeout: 10_000, interval: 100 },
    )
    expect((await call("one", "/get?key=a")).body.value).toBe("woken")
  })

  it("is called off by an opening that comes while the replica is being shown to hold it", async () => {
    const { actors, call, file, folder } = setup()
    await call("one", "/put?key=a&value=stays")
    await actors.evict("one")
    const retire = folder.replication.retire
    const asked = Promise.withResolvers<void>()
    const go = Promise.withResolvers<void>()
    folder.replication.retire = async (path) => {
      asked.resolve()
      await go.promise
      return retire(path)
    }
    const evicting = actors.evictToReplica("one", MARGIN)
    await asked.promise
    const opening = call("one", "/get?key=a")
    go.resolve()
    expect(await evicting).toMatchObject({ evicted: false, reason: "opened" })
    expect((await opening).body.value).toBe("stays")
    expect(existsSync(file("one"))).toBe(true)
    expect(actors.evicted()).toEqual([])
    expect(folder.state.recalls).toBe(0)
  })

  it("leaves an actor that is loaded, followed by a socket, or whose replica cannot be shown to hold it", async () => {
    const { actors, call, file, folder } = setup()
    await call("one", "/put?key=a&value=1")
    expect(await actors.evictToReplica("one", MARGIN)).toMatchObject({ reason: "loaded" })
    await actors.evict("one")
    folder.state.down = true
    expect(await actors.evictToReplica("one", MARGIN)).toMatchObject({
      evicted: false,
      reason: "replica-error",
    })
    expect(existsSync(file("one"))).toBe(true)
    expect(await actors.evictToReplica("nobody", MARGIN)).toMatchObject({ reason: "missing" })
    // A live alarm (work under way) keeps it whatever its time.
    folder.state.down = false
    const index = new DatabaseSync(join(dirname(file("one")), "_alarms.sqlite"))
    index.exec(`INSERT INTO alarms (name, at, live) VALUES ('one', ${Date.now() + 86_400_000}, 1)`)
    index.close()
    const second = setup()
    await second.call("two", "/put?key=a&value=1")
    await second.actors.evict("two")
    // A socket keeps it.
    const listeners: ((code: number, reason: unknown) => void)[] = []
    await second.actors.connect(
      "two",
      {
        readyState: 1,
        send: () => {},
        close: () => listeners.forEach((listener) => listener(1000, "")),
        on: (event: string, listener: never) => {
          if (event === "close") listeners.push(listener)
          return undefined
        },
      },
      new Request("http://actor/"),
    )
    await second.actors.evict("two")
    expect(await second.actors.evictToReplica("two", MARGIN)).toMatchObject({ reason: "watched" })
  })

  it("restores from the replica whatever a cut-short eviction left on the disk", async () => {
    const { actors, call, file, folder } = setup()
    await call("one", "/put?key=a&value=from-the-copy")
    await actors.evict("one")
    await actors.evictToReplica("one", MARGIN)
    // As if the process had stopped after writing the eviction down and before deleting
    // everything: a stale log that must not be read with the copy.
    writeFileSync(`${file("one")}-wal`, "not a log")
    expect((await call("one", "/get?key=a")).body.value).toBe("from-the-copy")
    expect(folder.state.recalls).toBe(1)
  })

  it("keeps an actor's idle time from its last use, and counts its alarms", async () => {
    let now = 1_000_000
    const { actors, call } = setup({ now: () => now })
    await call("one", "/put?key=a&value=1")
    now += 5_000
    await actors.evict("one")
    const [facts] = actors.coldFacts()
    expect(facts).toMatchObject({ name: "one", usedAt: now, loaded: false, alarmAt: null })
    await call("one", "/alarm/set?in=99999")
    expect(actors.coldFacts()[0]).toMatchObject({ loaded: true, alarmAt: now + 99_999 })
  })
})

/** The Litestream to test with, if there is one: `LITESTREAM`, else `litestream` on the PATH. */
function findLitestream(): string | undefined {
  const named = process.env.LITESTREAM
  if (named !== undefined && named !== "") return named
  try {
    execFileSync("litestream", ["version"], { stdio: "ignore" })
    return "litestream"
  } catch {
    return undefined
  }
}
const LITESTREAM = findLitestream()

describe.skipIf(LITESTREAM === undefined)("evicting to a real Litestream's replica", () => {
  const start = async () => {
    const dir = scratch()
    const socket = join(dir, "ls.sock")
    writeFileSync(
      join(dir, "litestream.yml"),
      `socket:\n  enabled: true\n  path: ${socket}\nlevels:\n  - interval: 5m\n  - interval: 1h\nl0-retention: 1m\nl0-retention-check-interval: 5m\n`,
    )
    const daemon: ChildProcess = spawn(
      LITESTREAM!,
      ["replicate", "-config", join(dir, "litestream.yml")],
      {
        stdio: "ignore",
      },
    )
    cleanups.push(() => {
      daemon.kill()
    })
    await vi.waitFor(() => expect(existsSync(socket)).toBe(true), { timeout: 5_000 })
    const data = join(dir, "data")
    const replicaDir = join(dir, "replica")
    const replication = litestream({
      dataDir: data,
      socket,
      replica: `file://${replicaDir}`,
      bin: LITESTREAM!,
      reconcileMs: 0,
    })
    cleanups.push(() => replication.stop())
    const actors = new NodeActorNamespace({
      directory: join(data, "threads"),
      factory: conformanceActor,
      blobs: (name) => fileBlobs(join(dir, "blobs", encodeURIComponent(name))),
      replication,
    })
    cleanups.push(() => actors.close())
    const call = async (name: string, path: string) => {
      const response = await actors.get(name).fetch(new Request(`http://actor${path}`))
      return { status: response.status, body: (await response.json()) as Record<string, unknown> }
    }
    return {
      dir,
      data,
      replicaDir,
      actors,
      call,
      file: (name: string) => join(data, "threads", actorFileName(name)),
    }
  }

  it("evicts, restores the same data, and does it again after more writes", async () => {
    const { actors, call, file } = await start()
    const rows = () => {
      const database = new DatabaseSync(file("one"), { readOnly: true })
      const all = database.prepare("SELECT key, value FROM conformance_kv ORDER BY key").all()
      database.close()
      return all
    }
    for (let i = 0; i < 50; i++) await call("one", `/put?key=k${i}&value=${"x".repeat(i * 10)}`)
    await actors.evict("one")
    const first = rows()
    expect(await actors.evictToReplica("one", MARGIN)).toMatchObject({ evicted: true })
    expect(existsSync(file("one"))).toBe(false)
    expect(existsSync(join(dirname(file("one")), ".one.sqlite-litestream"))).toBe(false)

    expect((await call("one", "/get?key=k49")).body.value).toBe("x".repeat(490))
    await actors.evict("one")
    expect(rows()).toEqual(first)
    await call("one", "/put?key=after&value=the-restore")
    await actors.evict("one")
    const second = rows()
    expect(second.length).toBe(51)
    expect((await actors.evictToReplica("one", MARGIN)).evicted).toBe(true)
    expect((await call("one", "/get?key=after")).body.value).toBe("the-restore")
    await actors.evict("one")
    expect(rows()).toEqual(second)
  })

  it("refuses to open an evicted actor while the replica cannot be read, and opens it after", async () => {
    const { actors, call, file, replicaDir } = await start()
    await call("one", "/put?key=a&value=safe")
    await actors.evict("one")
    expect((await actors.evictToReplica("one", MARGIN)).evicted).toBe(true)
    chmodSync(replicaDir, 0o000)
    cleanups.push(() => chmodSync(replicaDir, 0o755))
    const refused = await call("one", "/get?key=a")
    expect(refused.status).toBe(503)
    expect(existsSync(file("one"))).toBe(false)
    chmodSync(replicaDir, 0o755)
    expect((await call("one", "/get?key=a")).body.value).toBe("safe")
  })

  it("will not retire a file whose replica holds other rows", async () => {
    const { actors, call, file } = await start()
    await call("one", "/put?key=a&value=1")
    await actors.evict("one")
    // Written behind Litestream's back while nothing watched it, which it can't see: the
    // restored copy is compared with the file, and differs.
    const sneaky = new DatabaseSync(file("one"))
    sneaky.exec("PRAGMA journal_mode = DELETE")
    sneaky.exec("INSERT INTO conformance_kv (key, value) VALUES ('b', 'unseen')")
    sneaky.close()
    const outcome = await actors.evictToReplica("one", MARGIN)
    if (outcome.evicted) {
      // Litestream saw the change after all (it took a new snapshot): then the copy has it.
      expect((await call("one", "/get?key=b")).body.value).toBe("unseen")
    } else {
      expect(outcome.reason).toMatch(/replica|synced/)
      expect(existsSync(file("one"))).toBe(true)
    }
  })
})
