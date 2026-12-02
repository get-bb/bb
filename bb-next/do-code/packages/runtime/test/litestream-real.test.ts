import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { databaseDigest, litestream, replicaAddress } from "../src/node/index.ts"

/** The Litestream to test with, if there is one: `LITESTREAM`, else `litestream` on the PATH. */
function findLitestream(): string | undefined {
  if (process.env.LITESTREAM) return process.env.LITESTREAM
  try {
    execFileSync("litestream", ["version"], { stdio: "ignore" })
    return "litestream"
  } catch {
    return undefined
  }
}
const LITESTREAM = findLitestream()

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/**
 * A real Litestream beside a data directory, copying to a folder, and the replication that
 * tells it when. `restored` brings a file's copy back to a scratch file and says what it holds.
 */
async function start() {
  const dir = mkdtempSync(join(tmpdir(), "docode-litestream-real-"))
  const socket = join(dir, "ls.sock")
  writeFileSync(join(dir, "ls.yml"), `socket:\n  enabled: true\n  path: ${socket}\n`)
  const daemon: ChildProcess = spawn(LITESTREAM!, ["replicate", "-config", join(dir, "ls.yml")], {
    stdio: "ignore",
  })
  await vi.waitFor(() => expect(existsSync(socket)).toBe(true), { timeout: 5_000 })
  const data = join(dir, "data")
  mkdirSync(join(data, "threads"), { recursive: true })
  const replica = `file://${join(dir, "replica")}`
  const errors: unknown[] = []
  const replication = litestream({
    dataDir: data,
    socket,
    replica,
    bin: LITESTREAM!,
    // Nothing is sent but when the test says.
    syncMs: 600_000,
    settleMs: 0,
    flushGapMs: 0,
    reconcileMs: 0,
    compactEveryMs: 0,
    onError: (error) => errors.push(error),
  })
  cleanups.push(async () => {
    await replication.stop(2_000)
    daemon.kill()
    rmSync(dir, { recursive: true, force: true })
  })
  let scratch = 0
  const restored = async (file: string) => {
    const out = join(dir, `restored-${scratch++}.db`)
    execFileSync(LITESTREAM!, ["restore", "-o", out, replicaAddress(data, replica, file)], {
      stdio: "ignore",
    })
    try {
      return await databaseDigest(out)
    } finally {
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${out}${suffix}`, { force: true })
    }
  }
  const watched = () =>
    (
      JSON.parse(execFileSync(LITESTREAM!, ["list", "-json", "-socket", socket]).toString()) as {
        databases?: { path: string }[]
      }
    ).databases ?? []
  return { data, replication, restored, watched, errors }
}

/** A database written as a server writes one: its own connection, kept open, in WAL mode. */
function application(file: string) {
  let database = new DatabaseSync(file, { timeout: 5_000 })
  const prepare = () => {
    database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL")
    database.exec("CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, v TEXT)")
  }
  prepare()
  return {
    insert(rows: number, bytes = 100) {
      database.exec("BEGIN")
      const statement = database.prepare("INSERT INTO t (v) VALUES (?)")
      for (let i = 0; i < rows; i++) statement.run(randomBytes(bytes).toString("hex"))
      database.exec("COMMIT")
    },
    update(rows: number) {
      database
        .prepare("UPDATE t SET v = ? WHERE id IN (SELECT id FROM t ORDER BY random() LIMIT ?)")
        .run(randomBytes(100).toString("hex"), rows)
    },
    remove(rows: number) {
      database
        .prepare("DELETE FROM t WHERE id IN (SELECT id FROM t ORDER BY random() LIMIT ?)")
        .run(rows)
    },
    checkpoint: (mode: "PASSIVE" | "TRUNCATE") =>
      database.prepare(`PRAGMA wal_checkpoint(${mode})`).get(),
    /** As pi-durable's database closes: without waiting, and with a checkpoint that truncates. */
    close() {
      database.exec("PRAGMA busy_timeout = 0")
      database.exec("PRAGMA wal_checkpoint(TRUNCATE)")
      database.close()
    },
    reopen() {
      database = new DatabaseSync(file, { timeout: 5_000 })
      prepare()
    },
  }
}

describe.skipIf(LITESTREAM === undefined)("a real Litestream, told when to copy", () => {
  it("holds, in its copy, what the application wrote, checkpointed and wrote over while it was not watching", async () => {
    const { data, replication, restored, watched, errors } = await start()
    const file = join(data, "threads", "one.sqlite")
    const app = application(file)
    app.insert(2_000)
    await replication.opened(file)
    await replication.flush(file)
    expect((await restored(file)).digest).toBe((await databaseDigest(file)).digest)
    expect(watched()).toEqual([])

    // What loses data with a Litestream that is merely away (0.5.18): the application writes,
    // folds its whole log into its file, and writes again, which starts the log over. Coming
    // back, Litestream finds the frame it stopped at still there under a new header, takes the
    // log to have been started again by itself, and copies only what is in it now.
    app.insert(100)
    app.insert(100)
    app.checkpoint("PASSIVE")
    app.insert(2)
    replication.wrote(file)
    await replication.flush(file)
    const live = await databaseDigest(file)
    expect(live.rows).toBeGreaterThanOrEqual(2_202)
    expect(await restored(file)).toEqual(live)
    expect(errors).toEqual([])
  })

  it("holds exactly what the file holds after every sending, whatever was done in between", async () => {
    const { data, replication, restored, watched, errors } = await start()
    const file = join(data, "threads", "torture.sqlite")
    const app = application(file)
    app.insert(500)
    await replication.opened(file)
    // The same every run: a failure can be run again.
    let seed = 20261113
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % below
    }
    let open = true
    for (let round = 0; round < 16; round++) {
      const steps = 1 + random(6)
      for (let step = 0; step < steps; step++) {
        if (!open) {
          app.reopen()
          await replication.opened(file)
          open = true
        }
        switch (random(9)) {
          case 0:
            // A long transaction: past the thousand pages at which SQLite checkpoints by
            // itself, and at which Litestream folds the log in and starts it again.
            app.insert(600, 4_000)
            break
          case 1:
            // The log folded into the file, and the next write over its start.
            app.checkpoint("PASSIVE")
            app.insert(1 + random(3))
            break
          case 2:
            app.checkpoint("TRUNCATE")
            break
          case 3:
            app.update(1 + random(50))
            break
          case 4:
            app.remove(1 + random(20))
            break
          case 5:
            // Unloaded: closed, sent to its end, and let go.
            app.close()
            await replication.closed(file)
            open = false
            break
          default:
            app.insert(1 + random(40))
        }
        // Said, or not said, or said to be nothing anyone would miss: it is sent all the same.
        const said = random(3)
        if (said === 0) replication.wrote(file)
        else if (said === 1) replication.wrote(file, "ephemeral")
      }
      if (open) await replication.flush(file)
      const [copy, live] = await Promise.all([restored(file), databaseDigest(file)])
      expect(copy.integrity).toBe("ok")
      expect({ round, ...copy }).toEqual({ round, ...live })
      expect(watched()).toEqual([])
    }
    expect(errors).toEqual([])
  }, 180_000)
})
