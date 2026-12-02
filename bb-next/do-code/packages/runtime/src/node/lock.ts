import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

const LOCK_FILE = "lock.sqlite"
const HOLDER_FILE = "lock.json"

/** Who holds a data directory, as far as the holder wrote it down. */
export type LockHolder = { pid: number; since: string; what: string }

/** A data directory is already in use by another process. */
export class DataDirectoryLocked extends Error {
  readonly directory: string
  readonly holder: LockHolder | undefined

  constructor(directory: string, holder: LockHolder | undefined) {
    super(
      `${directory} is in use by ${
        holder === undefined
          ? "another process"
          : `${holder.what} (process ${holder.pid}, since ${holder.since})`
      }. Two servers on the same data would each run the same threads.`,
    )
    this.name = "DataDirectoryLocked"
    this.directory = directory
    this.holder = holder
  }
}

/**
 * The locks this process holds. A lock nobody kept a reference to must not be let go by the
 * garbage collector closing its database: it is held until it is released or the process ends.
 */
const held = new Set<DatabaseSync>()

export type DataDirectoryLock = {
  /** Let the directory go. A process that ends has let it go without this. */
  release(): void
}

/**
 * Take a data directory for this process alone, or throw `DataDirectoryLocked`.
 *
 * A thread has one writer: pi-durable keeps a conversation in memory and nothing in a thread's
 * file tells two processes apart, so a second server on the same directory runs every thread a
 * second time. The lock is an exclusive transaction held open on a SQLite file of its own.
 * SQLite takes an operating-system lock for it, which the system drops when the process ends,
 * however it ends: there is no stale lock to find and clear, and nothing to compile. Who holds
 * it is written beside it, only so that the refusal can say.
 */
export function lockDataDirectory(directory: string, what = "a Do Code server"): DataDirectoryLock {
  mkdirSync(directory, { recursive: true })
  const database = new DatabaseSync(join(directory, LOCK_FILE))
  try {
    // No busy timeout: a held lock is refused at once.
    database.exec("BEGIN EXCLUSIVE")
  } catch (error) {
    database.close()
    if (!isBusy(error)) throw error
    throw new DataDirectoryLocked(directory, readHolder(directory))
  }
  held.add(database)
  const holder: LockHolder = { pid: process.pid, since: new Date().toISOString(), what }
  writeFileSync(join(directory, HOLDER_FILE), `${JSON.stringify(holder)}\n`)
  let released = false
  return {
    release() {
      if (released) return
      released = true
      held.delete(database)
      rmSync(join(directory, HOLDER_FILE), { force: true })
      try {
        database.exec("ROLLBACK")
      } finally {
        database.close()
      }
    },
  }
}

function readHolder(directory: string): LockHolder | undefined {
  try {
    const read = JSON.parse(readFileSync(join(directory, HOLDER_FILE), "utf8")) as LockHolder
    return typeof read.pid === "number" ? read : undefined
  } catch {
    return undefined
  }
}

function isBusy(error: unknown): boolean {
  const errcode = (error as { errcode?: unknown }).errcode
  // SQLITE_BUSY, and its extended codes, which have it in their low byte.
  return typeof errcode === "number" && (errcode & 0xff) === 5
}
