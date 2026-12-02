import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  closeSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { databaseDigest, litestream, NotRetired } from "../src/node/index.ts"
import type { LitestreamOptions } from "../src/node/index.ts"
import { fakeLitestream } from "./support/fake-litestream.ts"

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A fake Litestream, and a replication that talks to it: quick, and tidied away after. */
async function setup(options: Partial<LitestreamOptions> = {}) {
  const fake = await fakeLitestream()
  const errors: unknown[] = []
  const replication = litestream({
    dataDir: fake.data,
    socket: fake.socket,
    replica: "file:///replica",
    bin: fake.bin,
    syncMs: 60,
    soonMs: 60,
    settleMs: 5,
    flushGapMs: 0,
    pulseMs: 10,
    reconcileMs: 0,
    compactEveryMs: 0,
    onError: (error) => errors.push(error),
    ...options,
  })
  cleanups.push(async () => {
    await replication.stop(200)
    await fake.close()
  })
  return { fake, replication, errors }
}

/** A database as a server has one open: in WAL mode, with a table to write. */
function opened(file: string, options: { write?: boolean } = {}) {
  mkdirSync(dirname(file), { recursive: true })
  const database = new DatabaseSync(file)
  database.exec("PRAGMA journal_mode = WAL")
  if (options.write !== false)
    database.exec("CREATE TABLE IF NOT EXISTS t (v TEXT); INSERT INTO t VALUES ('first')")
  let closed = false
  cleanups.push(() => {
    if (!closed) database.close()
  })
  return {
    write: (value = "more") => database.prepare("INSERT INTO t VALUES (?)").run(value),
    checkpoint: () => database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get(),
    close: () => {
      closed = true
      database.close()
    },
  }
}

/** The two salts in the header of a database's log: new ones each time the log is started again. */
function salts(file: string): string {
  const header = Buffer.alloc(32)
  const descriptor = openSync(`${file}-wal`, "r")
  try {
    readSync(descriptor, header, 0, 32, 0)
  } finally {
    closeSync(descriptor)
  }
  return header.subarray(16, 24).toString("hex")
}

/**
 * Have Litestream's own state say it sent `count` pieces of a file, the last `agoMs` ago: before
 * the file was last written, unless that is negative.
 */
function sentBefore(file: string, count: number, agoMs = 60_000) {
  const level = join(dirname(file), `.${basename(file)}-litestream`, "ltx", "0")
  mkdirSync(level, { recursive: true })
  const at = new Date(Date.now() - agoMs)
  for (let i = 1; i <= count; i++) {
    const id = i.toString(16).padStart(16, "0")
    const piece = join(level, `${id}-${id}.ltx`)
    writeFileSync(piece, "")
    utimesSync(piece, at, at)
  }
}

const sending = (file: string) => [`register ${file}`, `sync ${file}`, `unregister ${file}`]

/** A file that is open, and whose first sending (it was never sent) is over. */
async function kept(options: Partial<LitestreamOptions> = {}) {
  const all = await setup(options)
  const file = join(all.fake.data, "threads", "one.sqlite")
  const database = opened(file)
  await all.replication.opened(file)
  await all.replication.flush(file)
  expect(all.fake.calls()).toEqual(sending(file))
  all.fake.forgetCalls()
  return { ...all, file, database }
}

describe("litestream", () => {
  it("gives a file to Litestream only to send what was written, a while after it was", async () => {
    const { fake, replication, file, database } = await kept()
    // Open and not written: nothing is asked of Litestream, and it watches nothing.
    await pause(150)
    expect(fake.calls()).toEqual([])
    expect(fake.registered()).toEqual([])

    database.write()
    replication.wrote(file)
    database.write()
    replication.wrote(file)
    expect(fake.calls()).toEqual([])
    // Both writes are one sending: given, read to its end, and taken back.
    await vi.waitFor(() => expect(fake.calls()).toEqual(sending(file)))
    expect(fake.registered()).toEqual([])
    await pause(150)
    expect(fake.calls()).toEqual(sending(file))
  })

  it("sends nothing for a statement that was taken to write and did not", async () => {
    const { fake, replication, file } = await kept()
    replication.wrote(file)
    await pause(150)
    expect(fake.calls()).toEqual([])
  })

  it("sends a write that is soon sooner, and one nobody would miss with the next", async () => {
    const { fake, replication, file, database } = await kept({
      syncMs: 400,
      soonMs: 30,
      staleMs: 10_000,
    })
    database.write()
    replication.wrote(file, "soon")
    await pause(200)
    expect(fake.calls()).toEqual(sending(file))
    fake.forgetCalls()

    database.write()
    replication.wrote(file, "ephemeral")
    await pause(600)
    expect(fake.calls()).toEqual([])
    database.write()
    replication.wrote(file)
    await vi.waitFor(() => expect(fake.calls()).toEqual(sending(file)))
  })

  it("sends what nobody would miss once it has waited long enough", async () => {
    const { fake, replication, file, database } = await kept({ syncMs: 5_000, staleMs: 80 })
    database.write()
    replication.wrote(file, "ephemeral")
    await pause(40)
    expect(fake.calls()).toEqual([])
    await vi.waitFor(() => expect(fake.calls()).toEqual(sending(file)))
  })

  it("notices what was written without a word, and sends it as any write", async () => {
    const { fake, replication, file, database } = await kept({ staleMs: 60_000 })
    database.write()
    await vi.waitFor(() => expect(fake.calls()).toEqual(sending(file)))
    // Also while something nobody would miss waits, which by itself would wait on.
    fake.forgetCalls()
    database.write()
    replication.wrote(file, "ephemeral")
    await pause(200)
    expect(fake.calls()).toEqual([])
    database.write()
    await vi.waitFor(() => expect(fake.calls()).toEqual(sending(file)))
  })

  it("flushes now, once for all who ask in the same moment, and nothing when nothing was written", async () => {
    const { fake, replication, file, database } = await kept({ syncMs: 60_000, soonMs: 60_000 })
    database.write()
    replication.wrote(file)
    await Promise.all([replication.flush(), replication.flush(), replication.flush(file)])
    expect(fake.calls()).toEqual(sending(file))
    await replication.flush()
    expect(fake.calls()).toEqual(sending(file))
    // What was only noted as nothing anyone would miss goes with a flush too.
    database.write()
    replication.wrote(file, "ephemeral")
    await replication.flush()
    expect(fake.calls()).toEqual([...sending(file), ...sending(file)])
  })

  it("leaves a moment between two sendings of a file that were asked for", async () => {
    const { fake, replication, file, database } = await kept({
      syncMs: 60_000,
      soonMs: 60_000,
      flushGapMs: 300,
    })
    database.write()
    replication.wrote(file)
    // (Its first sending was a moment ago: this one waits for the gap too.)
    await replication.flush(file)
    const first = Date.now()
    expect(fake.calls()).toEqual(sending(file))
    // A message, the turn it began, and the turn's end, all at once: one sending more.
    for (let i = 0; i < 3; i++) {
      database.write()
      replication.wrote(file)
      void replication.flush(file)
      await pause(30)
    }
    expect(fake.calls()).toEqual(sending(file))
    await replication.flush(file)
    expect(Date.now() - first).toBeGreaterThanOrEqual(290)
    expect(fake.calls()).toEqual([...sending(file), ...sending(file)])
    // As it stops, nothing waits.
    database.write()
    const began = Date.now()
    await replication.stop()
    expect(Date.now() - began).toBeLessThan(200)
    expect(fake.calls().length).toBe(9)
  })

  it("sends again what was written while a file was being sent", async () => {
    const { fake, replication, file, database } = await kept({ syncMs: 60_000, soonMs: 60_000 })
    fake.state.syncMs = 80
    database.write()
    replication.wrote(file)
    const first = replication.flush()
    await pause(40)
    database.write("during")
    replication.wrote(file)
    await Promise.all([first, replication.flush()])
    expect(fake.calls()).toEqual([...sending(file), ...sending(file)])
  })

  it("keeps owing what could not be sent, and tries again until it is", async () => {
    const { fake, replication, file, database, errors } = await kept()
    fake.state.down = true
    database.write()
    replication.wrote(file)
    await expect(replication.flush()).rejects.toThrow("the replica is down")
    await vi.waitFor(() => expect(String(errors.at(-1))).toContain("the replica is down"))
    // Owed, and said to be: what failed is counted, and for how long it has waited.
    await pause(1_100)
    const owed = replication.tally()
    expect(owed).toMatchObject({ files: 1, owing: 1 })
    expect(owed.failed).toBeGreaterThan(0)
    expect(owed.owedForS).toBeGreaterThanOrEqual(1)
    fake.state.down = false
    fake.forgetCalls()
    await vi.waitFor(() => expect(fake.calls().at(-1)).toBe(`unregister ${file}`), {
      timeout: 5_000,
    })
    expect(replication.tally()).toMatchObject({ sent: 1, files: 1, owing: 0, owedForS: 0 })
    expect(fake.registered()).toEqual([])
    const calls = fake.calls()
    fake.forgetCalls()
    await pause(150)
    expect(fake.calls()).toEqual([])
    expect(calls.slice(-3)).toEqual(sending(file))
  })

  it("takes a file back that was written as it was sent: Litestream sends the rest as it lets go", async () => {
    const { fake, replication, file, database } = await kept()
    // Litestream looked at the file again while its last piece was on its way: the file is
    // ahead of its copy when `sync` answers, which is an answer and not a failure.
    fake.says({ txid: 3, replica_txid: 2 }, 3, "0000000000000002")
    database.write()
    replication.wrote(file)
    await replication.flush()
    expect(fake.calls()).toEqual(sending(file))
    expect(fake.registered()).toEqual([])
    expect(replication.tally()).toMatchObject({ failed: 0, owing: 0 })
  })

  it("sends what a closed file wrote last, and lets it go only once it is sent", async () => {
    const { fake, replication, file, database } = await kept()
    database.write()
    replication.wrote(file)
    database.close()
    fake.state.down = true
    await expect(replication.closed(file)).rejects.toThrow("the replica is down")
    fake.state.down = false
    fake.forgetCalls()
    await vi.waitFor(() => expect(fake.calls().slice(-3)).toEqual(sending(file)), {
      timeout: 5_000,
    })
    expect(fake.registered()).toEqual([])
    // Let go: what is written to it now is nobody's to send.
    fake.forgetCalls()
    replication.wrote(file)
    await replication.flush()
    expect(fake.calls()).toEqual([])
  })

  it("asks nothing of Litestream for a file that was opened, read and closed", async () => {
    const { fake, replication, file, database } = await kept()
    database.close()
    await replication.closed(file)
    expect(fake.calls()).toEqual([])
  })

  it("keeps a file that was opened again while it was being let go", async () => {
    const { fake, replication, file, database } = await kept({ syncMs: 60_000, soonMs: 60_000 })
    fake.state.syncMs = 50
    database.write()
    const closing = replication.closed(file)
    await replication.opened(file)
    await closing
    fake.state.syncMs = 0
    fake.forgetCalls()
    database.write()
    replication.wrote(file)
    await replication.flush()
    expect(fake.calls()).toEqual(sending(file))
  })

  it("lets a deleted file go without sending it", async () => {
    const { fake, replication, file, database } = await kept()
    database.write()
    replication.wrote(file)
    database.close()
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true })
    fake.state.down = true
    await replication.closed(file)
    expect(fake.calls()).toEqual([`unregister ${file}`])
    await pause(150)
    expect(fake.calls()).toEqual([`unregister ${file}`])
  })

  it("keeps a file's log from being started again for as long as it is open", async () => {
    const { fake, replication } = await setup({ syncMs: 60_000, soonMs: 60_000 })
    // Without it: a log that was folded into its file is written over from its start, with
    // new salts, and what was in it is in no log for Litestream to read.
    const free = join(fake.data, "free.sqlite")
    const freed = opened(free)
    const before = salts(free)
    freed.checkpoint()
    freed.write()
    expect(salts(free)).not.toBe(before)

    const file = join(fake.data, "held.sqlite")
    const database = opened(file)
    await replication.opened(file)
    const held = salts(file)
    for (let i = 0; i < 3; i++) {
      database.write()
      expect(database.checkpoint()).toMatchObject({ busy: 0 })
      database.write()
    }
    expect(salts(file)).toBe(held)
    // Sent, and still open: the log is as whole after as before.
    replication.wrote(file)
    await replication.flush()
    database.checkpoint()
    database.write()
    expect(salts(file)).toBe(held)
    // Closed and sent to its end: it is Litestream's word that the copy has all of it, and
    // the log may start again.
    database.close()
    await replication.closed(file)
    const again = opened(file)
    again.checkpoint()
    again.write()
    expect(salts(file)).not.toBe(held)
  })

  it("lets go of what a server that stopped left with Litestream", async () => {
    const fake = await fakeLitestream()
    const stray = join(fake.data, "threads", "stray.sqlite")
    opened(stray).close()
    const gone = join(fake.data, "threads", "gone.sqlite")
    const elsewhere = "/somewhere/else.sqlite"
    for (const file of [stray, gone, elsewhere]) fake.register(file)
    const replication = litestream({
      dataDir: fake.data,
      socket: fake.socket,
      replica: "file:///replica",
      bin: fake.bin,
      reconcileMs: 20,
      pulseMs: 10,
    })
    cleanups.push(async () => {
      await replication.stop(200)
      await fake.close()
    })
    await vi.waitFor(() => expect(fake.registered()).toEqual([elsewhere]))
    const calls = fake.calls().filter((call) => call !== "list")
    // Sent to its end first; one that is gone has nothing to send.
    expect(calls).toEqual([...sending(stray), `unregister ${gone}`])
  })

  it("sends, as it starts, what a server that was killed had written and not sent", async () => {
    const fake = await fakeLitestream()
    // Their logs are on the disk as a killed server leaves them: not folded into their files.
    const unsent = join(fake.data, "threads", "unsent.sqlite")
    opened(unsent)
    sentBefore(unsent, 1)
    const level = join(fake.data, "threads", "level.sqlite")
    opened(level)
    sentBefore(level, 1, -60_000)
    const never = join(fake.data, "workspaces", "never.sqlite")
    opened(never)
    const replication = litestream({
      dataDir: fake.data,
      socket: fake.socket,
      replica: "file:///replica",
      bin: fake.bin,
      reconcileMs: 20,
      pulseMs: 10,
    })
    cleanups.push(async () => {
      await replication.stop(200)
      await fake.close()
    })
    const asked = () => fake.calls().filter((call) => call !== "list")
    await vi.waitFor(() => expect(asked()).toEqual(sending(unsent)))
    await pause(100)
    expect(asked()).toEqual(sending(unsent))
  })

  it("owes, when it is opened, what a server that was killed had written and not sent", async () => {
    const { fake, replication } = await setup()
    const file = join(fake.data, "threads", "one.sqlite")
    const database = opened(file)
    sentBefore(file, 1)
    await replication.opened(file)
    await vi.waitFor(() => expect(fake.calls()).toEqual(sending(file)))
    database.close()
  })

  it("leaves a file that was sent many times with Litestream over the time it compacts", async () => {
    const every = 600
    const { fake, replication } = await setup({
      syncMs: 60_000,
      soonMs: 60_000,
      compactEveryMs: every,
      compactAfter: 3,
    })
    const busy = join(fake.data, "threads", "busy.sqlite")
    const quiet = join(fake.data, "threads", "quiet.sqlite")
    for (const file of [busy, quiet]) {
      opened(file)
      sentBefore(file, file === busy ? 3 : 2, -60_000)
      await replication.opened(file)
    }
    await vi.waitFor(() => expect(fake.registered()).toEqual([busy]), { timeout: 2_000 })
    const givenAt = Date.now()
    // Given a moment before the time (seen here a moment later, which may be past it), and
    // still Litestream's when the time comes.
    const tick = Math.round(givenAt / every) * every
    expect(Math.abs(tick - givenAt)).toBeLessThanOrEqual(every / 4 + 50)
    await vi.waitFor(() => expect(fake.registered()).toEqual([]), { timeout: 2_000 })
    expect(Date.now()).toBeGreaterThanOrEqual(tick)
    // Given, and then sent to its end and taken back as any file is.
    expect(fake.calls()).toEqual([`register ${busy}`, ...sending(busy)])
  })

  it("sends what is owed as it stops, and no longer than it is given", async () => {
    const { fake, replication, file, database } = await kept({ syncMs: 60_000, soonMs: 60_000 })
    database.write()
    replication.wrote(file)
    await replication.stop()
    expect(fake.calls()).toEqual(sending(file))

    const slow = await kept({ syncMs: 60_000, soonMs: 60_000 })
    slow.fake.state.syncMs = 2_000
    slow.database.write()
    slow.replication.wrote(slow.file)
    const began = Date.now()
    await slow.replication.stop(100)
    expect(Date.now() - began).toBeLessThan(1_000)
    expect(String(slow.errors.at(-1))).toContain("Not everything was sent")
  })

  describe("retiring a file", () => {
    const retiring = async () => {
      const { fake, replication } = await setup()
      const file = join(fake.data, "threads", "one.sqlite")
      mkdirSync(join(fake.data, "threads"))
      const database = new DatabaseSync(file)
      database.exec(
        "PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('a')",
      )
      database.close()
      fake.replicaHolds(file)
      return { fake, replication, file }
    }
    const reason = (promise: Promise<unknown>) =>
      promise.then(
        () => "retired",
        (error: unknown) => (error instanceof NotRetired ? error.reason : String(error)),
      )

    it("syncs, lets go, lists the bucket, restores a copy and compares it, in that order", async () => {
      const { fake, replication, file } = await retiring()
      const retired = await replication.retire(file)
      expect(retired.position).toBe("0000000000000002")
      expect(retired.digest).toBe((await databaseDigest(file)).digest)
      expect(fake.registered()).toEqual([])
      const said = fake.calls().map((call) => call.split(" ")[0])
      expect(said).toEqual(["register", "sync", "unregister", "ltx", "restore"])
      expect(fake.calls().find((call) => call.startsWith("restore"))).toContain(
        "-txid 0000000000000002",
      )
      // The copy that was compared is gone, and the file is as it was.
      expect(readdirSync(join(fake.data, ".replica-check"))).toEqual([])
      expect((await databaseDigest(file)).digest).toBe(retired.digest)
    })

    it("will not retire a file that is open, and retires one that was closed still owing", async () => {
      const { fake, replication, file } = await retiring()
      const database = opened(file)
      await replication.opened(file)
      expect(await reason(replication.retire(file))).toBe("open")
      database.write()
      replication.wrote(file)
      database.close()
      fake.state.down = true
      await expect(replication.closed(file)).rejects.toThrow("the replica is down")
      fake.state.down = false
      // The copy holds what the file and its log hold.
      const whole = join(fake.data, "whole.db")
      const reader = new DatabaseSync(file, { readOnly: true })
      reader.exec(`VACUUM INTO '${whole}'`)
      reader.close()
      fake.replicaHolds(whole)
      expect(await reason(replication.retire(file))).toBe("retired")
      expect(fake.registered()).toEqual([])
    })

    it("refuses when Litestream's word or the bucket's does not match the file", async () => {
      const { fake, replication, file } = await retiring()
      fake.says({ txid: 3, replica_txid: 2 }, 3, "0000000000000002")
      expect(await reason(replication.retire(file))).toBe("not-synced")
      fake.says({ txid: 2, replica_txid: 2 }, 3, "0000000000000002")
      expect(await reason(replication.retire(file))).toBe("not-synced")
      fake.says({ txid: 2, replica_txid: 2 }, 2, "0000000000000001")
      expect(await reason(replication.retire(file))).toBe("replica-behind")
      fake.says({ txid: 2, replica_txid: 2 }, 2, "0000000000000002")
      fake.state.down = true
      expect(await reason(replication.retire(file))).toContain("the replica is down")
      fake.state.down = false
      fake.replicaHolds(undefined)
      expect(await reason(replication.retire(file))).toContain("no backups found")
    })

    it("refuses when the restored copy holds other rows than the file", async () => {
      const { fake, replication, file } = await retiring()
      const other = join(fake.data, "other.db")
      const database = new DatabaseSync(other)
      database.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('b')")
      database.close()
      fake.replicaHolds(other)
      expect(await reason(replication.retire(file))).toBe("replica-differs")
      expect(existsSync(file)).toBe(true)
    })

    it("brings a file back only as it was retired, and makes nothing otherwise", async () => {
      const { fake, replication, file } = await retiring()
      const retired = await replication.retire(file)
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true })
      await expect(
        replication.recall(file, { ...retired, digest: "something else" }),
      ).rejects.toThrow("not the one that was evicted")
      expect(existsSync(file)).toBe(false)
      const copy = join(fake.data, "kept.db")
      copyFileSync(fake.replica, copy)
      fake.replicaHolds(undefined)
      await expect(replication.recall(file, retired)).rejects.toThrow("no backups found")
      expect(existsSync(file)).toBe(false)
      fake.replicaHolds(copy)
      // Left over from before: replaced, not read with the copy.
      writeFileSync(`${file}-wal`, "stale")
      await replication.recall(file, retired)
      expect(existsSync(`${file}-wal`)).toBe(false)
      expect((await databaseDigest(file)).digest).toBe(retired.digest)
      // As the copy holds it: opened, it owes nothing until it is written.
      fake.forgetCalls()
      opened(file, { write: false })
      await replication.opened(file)
      await replication.flush(file)
      expect(fake.calls()).toEqual([])
    })
  })
})
