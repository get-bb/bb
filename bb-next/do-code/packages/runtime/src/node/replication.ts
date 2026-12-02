import { execFile, execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { request } from "node:http"
import { basename, dirname, join, relative, sep } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { databaseDigest } from "./digest.ts"

/**
 * Something that keeps a second copy of the SQLite files a server writes, somewhere that
 * outlives the machine. The namespace tells it of each file as it opens and closes one, and of
 * what is written, so that only the files in use are looked after and only what was written is
 * sent: a server has thousands of threads' files and a handful open, and every object sent to a
 * bucket is paid for.
 */
export type Replication = {
  /**
   * Bring a file back from the copy if it is not on this disk and the copy has it, before it
   * is opened. Resolves with whether it was brought back.
   */
  restore(file: string): Promise<boolean>
  /** The same, without yielding: for the files a server opens as it starts. */
  restoreNow(file: string): boolean
  /** The file is open and will be written: what is written to it is copied from now on. */
  opened(file: string): Promise<void>
  /**
   * Something was written to an open file. It is in the copy within the time the replication
   * keeps to (a minute), sooner for `"soon"` (a tool call that began: what must be found again
   * rather than done again), and with whatever is sent next for `"ephemeral"` (who has a socket
   * open, when a file was last used: nothing anyone would miss). Cheap, and never fails: it
   * only notes what is owed.
   */
  wrote(file: string, kind?: WriteKind): void
  /**
   * Send what was written to a file and is not in the copy yet, now (a moment after, for what
   * is being written with the thing it was asked for). For what cannot be made again: a
   * person's message is stored, a turn has ended. Without a file, every file's: the server is
   * about to stop. Resolves once it is sent; rejects when a file's could not be, which stays
   * owed and is tried again.
   */
  flush(file?: string): Promise<void>
  /** The file was closed: send what is left of it, and stop looking after it. */
  closed(file: string): Promise<void>
  /**
   * The server is stopping: send what is owed (within `withinMs`, default eight seconds), and
   * let go of every file. What could not be sent is on the disk, and is sent by the server
   * that starts next.
   */
  stop(withinMs?: number): Promise<void>
  /**
   * Make sure the copy holds a closed file exactly as it is on this disk, and stop watching it,
   * so that the file can be deleted here (cold eviction). Resolves with what the copy holds,
   * to be written down and checked against what `recall` brings back; rejects with
   * `NotRetired` (or another error) when that cannot be shown, and the file must stay.
   */
  retire(file: string): Promise<Retired>
  /**
   * Bring back a file that was retired: the copy must have it, and it must be what was retired.
   * Whatever is left of it on the disk is replaced. Rejects when it cannot, and makes nothing.
   */
  recall(file: string, retired: Retired): Promise<void>
  /** What the replication keeps on the disk beside a file, to be deleted with it. */
  sidecars(file: string): string[]
  /** What it has done since it was last asked, and what it owes now: for a line in the log. */
  tally(): ReplicationTally
}

export type ReplicationTally = {
  /** Sendings that reached the copy, and sendings that failed, since this was last asked. */
  readonly sent: number
  readonly failed: number
  /** The files it looks after now, and how many of them hold what the copy does not. */
  readonly files: number
  readonly owing: number
  /** For how long the one that has waited longest has been owed, in seconds; 0 with none. */
  readonly owedForS: number
}

/** How soon a write has to be in the copy, where it is not the usual minute. */
export type WriteKind = "soon" | "ephemeral"

/** What the copy holds of a file that was retired to it. */
export type Retired = {
  /** Where in the file's history the copy is: Litestream's transaction ID, in hex. */
  readonly position: string
  /** `databaseDigest` of the file as it was retired. */
  readonly digest: string
  /** Where its copy is: the replica's address, without its settings (`?endpoint=…`). */
  readonly replica: string
}

/** A file that cannot be retired, and why: one of a few words, for a sweep to count. */
export class NotRetired extends Error {
  readonly reason: string
  constructor(reason: string, message: string) {
    super(message)
    this.name = "NotRetired"
    this.reason = reason
  }
}

export type LitestreamOptions = {
  /** The data directory: a file's place in the copy is its path under this. */
  readonly dataDir: string
  /** The control socket of the `litestream replicate` that runs beside the server. */
  readonly socket: string
  /**
   * Where the copies go, as Litestream takes a replica: `s3://bucket/prefix?endpoint=...`, or
   * `file:///path`. Each file is copied to its own path under it.
   */
  readonly replica: string
  /** The program, for restores and listings. Default `litestream`, from the PATH. */
  readonly bin?: string
  readonly onError?: (error: unknown) => void
  /** How long what was written may wait to be sent. Default a minute. */
  readonly syncMs?: number
  /** The same for a write that is `"soon"`. Default ten seconds; `syncMs` or more for no sooner. */
  readonly soonMs?: number
  /** How long a file with only `"ephemeral"` writes may wait. Default an hour. */
  readonly staleMs?: number
  /**
   * How long `flush` waits before it sends, for what is being written with the thing it was
   * asked for: a message's rows are stored a moment after its work is said to be live.
   * Default 250 ms.
   */
  readonly settleMs?: number
  /**
   * The least time between two sendings of one file that `flush` asked for: a person's message,
   * the turn it began and the turn's end may all come within a second, and are then two
   * sendings and not three. Default two seconds.
   */
  readonly flushGapMs?: number
  /** How often what is owed is looked at. Default a second; 0 for never (a test looks itself). */
  readonly pulseMs?: number
  /** How often what Litestream watches is compared with what it should. Default 30 s; 0 for never. */
  readonly reconcileMs?: number
  /**
   * How often Litestream compacts (the first of `levels` in its configuration): at each such
   * time, by the clock, the files with `compactAfter` or more sent since they were last
   * compacted are left with it for a moment, and once a day every open file is, for its
   * snapshot. Default an hour; 0 for never.
   */
  readonly compactEveryMs?: number
  /** Default 30. */
  readonly compactAfter?: number
  readonly now?: () => number
}

/** Written into a data directory that was brought back from its copy, and never removed. */
const RESTORED_MARK = "restored-from-replica"
/** Where copies are restored to be compared with the files they are of. Emptied as a server starts. */
export const SCRATCH_DIR = ".replica-check"

/** Litestream's transaction IDs are written as 16 hex digits. */
const hexTxid = (txid: number) => txid.toString(16).padStart(16, "0")

/** Where Litestream keeps its own state of a database: beside it, hidden. */
export const litestreamDir = (file: string) => join(dirname(file), `.${basename(file)}-litestream`)

/** A file's own replica: the copy's address with the file's path under the data directory. */
export function replicaAddress(dataDir: string, replica: string, file: string): string {
  const path = relative(dataDir, file)
    .split(sep)
    // A name on disk may hold `%` (a workspace's id is written percent-encoded): encoded once
    // more, so that the address read back is the name as it is on disk.
    .map((part) => encodeURIComponent(part))
    .join("/")
  const [base, query] = replica.split(/\?(.*)/s)
  return `${base!.replace(/\/+$/, "")}/${path}${query === undefined ? "" : `?${query}`}`
}

/**
 * The last transaction Litestream wrote down for a file on this disk, from the names of its
 * own files (`<min>-<max>.ltx`), or undefined where it has none.
 */
export function localPosition(file: string): string | undefined {
  const ltx = join(litestreamDir(file), "ltx")
  let top: string | undefined
  for (const level of existsSync(ltx) ? readdirSync(ltx) : []) {
    for (const entry of readdirSync(join(ltx, level))) {
      const max = /^[0-9a-f]{16}-([0-9a-f]{16})\.ltx$/.exec(entry)?.[1]
      if (max !== undefined && (top === undefined || max > top)) top = max
    }
  }
  return top
}

/** A file's write-ahead log, as much of it as says whether it was written since it was last seen. */
type Log = { readonly size: number; readonly mtimeMs: number } | undefined
const logOf = (file: string): Log => {
  try {
    const { size, mtimeMs } = statSync(`${file}-wal`)
    return { size, mtimeMs }
  } catch {
    return undefined
  }
}
const sameLog = (a: Log, b: Log) => a?.size === b?.size && a?.mtimeMs === b?.mtimeMs

/** What Litestream has sent of a file and not yet compacted: its own files of the first level. */
function sentFiles(file: string): { count: number; newestMs: number | undefined } {
  const level = join(litestreamDir(file), "ltx", "0")
  let count = 0
  let newestMs: number | undefined
  try {
    for (const entry of readdirSync(level)) {
      if (!entry.endsWith(".ltx")) continue
      count++
      const { mtimeMs } = statSync(join(level, entry))
      if (newestMs === undefined || mtimeMs > newestMs) newestMs = mtimeMs
    }
  } catch {
    // It has no state of this file: nothing of it was ever sent from this disk.
  }
  return { count, newestMs }
}

/**
 * A log at or past this is given to Litestream to fold into its file and start again: its own
 * measure (a thousand pages), which it takes while it has the file.
 */
const LOG_RESET_BYTES = 4 * 1024 * 1024
/**
 * Past this (Litestream's is about 500 MB) Litestream truncates the log before it reads it, and
 * cannot while anything else reads the file. Only a replica out of reach for hours gets a log
 * here.
 */
const LOG_STUCK_BYTES = 256 * 1024 * 1024
/** How long before Litestream compacts the files due for it are given to it, and for how long after. */
const HOLD_LEAD_MS = 3_000
const HOLD_MS = 20_000
const HOLD_DAILY_MS = 90_000
const DAY_MS = 24 * 60 * 60_000
/** How many files are sent at once. */
const SENDING = 6
const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 60_000

/** A file this server looks after. */
type Kept = {
  readonly file: string
  /** An actor (or the server) has it open. */
  open: boolean
  /** Our own reader of it, with a read begun: see `litestream`. Undefined where none could be had. */
  pin: DatabaseSync | undefined
  /** Left with Litestream for good, because no reader of ours could be had. */
  attached: boolean
  /**
   * Its log as it was when what is in the copy was read. `"never"`: this server has not sent it
   * yet, and does not know that the copy is level.
   */
  sent: Log | "never"
  /** Its log as it was when the server last said it had written it. */
  told: Log
  /** Since when it holds what the copy does not, as far as anyone said. */
  owedSince: number | undefined
  /** When what was written has to be in the copy. */
  due: number | undefined
  /** Since when writes nobody would miss wait to be sent. */
  staleSince: number | undefined
  sending: Promise<void> | undefined
  /** When it was last sent, to its end. */
  sentAt: number
  /** Left with Litestream over the time it compacts. */
  held: boolean
  /** Closed, and kept until Litestream has compacted it. */
  lingering: boolean
  failures: number
  retryAt: number
}

/**
 * Litestream, run as `litestream replicate` with its control socket on and no databases of its
 * own, and told when to copy.
 *
 * **Litestream copies a database it watches every second in which it was written, and every
 * copy is an object a bucket bills for.** (It can be told to look less often only for the
 * databases its configuration names: one registered over the socket is looked at every second,
 * in 0.5.18.) So a file is not left with it. It is given to Litestream when there is something
 * to send (`register`, `sync`, `unregister`: two listings and an upload), which is a minute
 * after something was written, sooner when the server says so (`flush`, and `"soon"`), and when
 * the file is closed. What nobody would miss (`"ephemeral"`) goes with whatever is sent next.
 * A file that is open and not written costs nothing.
 *
 * **Between two sendings the log must stay whole.** Litestream copies a database by reading its
 * write-ahead log from where it last stopped. While it watches a database it holds a read of
 * it, which keeps SQLite from starting the log again. Without that, the application checkpoints
 * its log when it is long enough (or when it closes) and writes the next transaction over the
 * start of it, and a Litestream that comes back finds the frame it stopped at still there, a
 * new salt in the header, takes the log to have been started again after its own last reading,
 * and copies from the top: what was written in between is in the database and never in the
 * copy, and `sync` says the two are level (seen with 0.5.18; the copy restores to a database
 * that never was). So this holds the read while Litestream does not: a connection of its own
 * to each open file, read-only, with a read begun (the "pin"). SQLite can fold the log into the
 * file behind it and cannot start the log again. The pin is let go only while Litestream has
 * the file and has read it to its end, which is also when a long log is folded in and started
 * again, by Litestream, which then knows.
 *
 * **Compaction.** Litestream merges what it was sent, and deletes the pieces, only for the
 * databases it is watching at the time it compacts, which is by the clock. A file that has
 * been sent many times since is given to it for that moment, and every open file once a day,
 * for its snapshot.
 *
 * **A file that is not there is looked for in the copy only in a data directory that was itself
 * brought back from the copy.** On a disk that has always been this server's, a missing file is
 * a new thread, and asking the bucket about every new thread would add a round trip to each.
 * The mark is made when `app.sqlite` is restored at start, which is what happens on a new
 * machine, and stays: files come back as they are used.
 */
export function litestream(options: LitestreamOptions): Replication {
  const bin = options.bin ?? "litestream"
  const report = options.onError ?? ((error: unknown) => console.error(error))
  const now = options.now ?? (() => Date.now())
  const syncMs = options.syncMs ?? 60_000
  const soonMs = Math.min(options.soonMs ?? 10_000, syncMs)
  const staleMs = options.staleMs ?? 60 * 60_000
  const settleMs = options.settleMs ?? 250
  const flushGapMs = options.flushGapMs ?? 2_000
  const compactEveryMs = options.compactEveryMs ?? 60 * 60_000
  const compactAfter = options.compactAfter ?? 30
  const mark = join(options.dataDir, RESTORED_MARK)
  const kept = new Map<string, Kept>()
  /** Files not kept that are being sent to their end and let go, by the promise of it. */
  const releasing = new Map<string, Promise<void>>()
  /** Files being retired: watched for a moment by this, not by an actor, and left alone. */
  const retiring = new Set<string>()
  /** Files brought back from the copy by this server: they are what the copy holds. */
  const broughtBack = new Set<string>()
  let restored = existsSync(mark)
  let stopped = false
  const scratch = join(options.dataDir, SCRATCH_DIR)
  // What a server that stopped in the middle of a check left behind.
  rmSync(scratch, { recursive: true, force: true })

  const replicaOf = (file: string) => replicaAddress(options.dataDir, options.replica, file)

  const run = (args: readonly string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(bin, args, { timeout: 120_000 }, (error, stdout, stderr) => {
        if (error === null) resolve(stdout)
        else reject(new Error(`litestream ${args[0]} failed: ${(stderr || error.message).trim()}`))
      })
    })

  /** Ask the Litestream beside the server over its control socket, which speaks HTTP. */
  const ask = <T>(what: string, body?: Record<string, unknown>, timeoutMs = 130_000) =>
    new Promise<T>((resolve, reject) => {
      const failed = (said: string) => new Error(`litestream ${what} failed: ${said}`)
      const payload = body === undefined ? undefined : JSON.stringify(body)
      const asked = request(
        {
          socketPath: options.socket,
          path: `/${what}`,
          method: payload === undefined ? "GET" : "POST",
          headers:
            payload === undefined
              ? {}
              : {
                  "content-type": "application/json",
                  "content-length": Buffer.byteLength(payload),
                },
        },
        (response) => {
          let text = ""
          response.setEncoding("utf8")
          response.on("data", (chunk: string) => (text += chunk))
          response.on("end", () => {
            let answer: unknown
            try {
              answer = JSON.parse(text)
            } catch {
              answer = undefined
            }
            if (response.statusCode === 200 && answer !== null && typeof answer === "object")
              resolve(answer as T)
            else
              reject(
                failed(
                  String(
                    (answer as { error?: unknown } | undefined)?.error ??
                      (text.trim() || `it answered ${response.statusCode}`),
                  ),
                ),
              )
          })
          response.on("error", (error) => reject(failed(error.message)))
        },
      )
      asked.setTimeout(timeoutMs, () => asked.destroy(new Error("it did not answer in time")))
      asked.on("error", (error) => reject(failed(error.message)))
      asked.end(payload)
    })

  const register = (file: string) =>
    ask<{ status: string }>("register", { path: file, replica_url: replicaOf(file) })
  const unregister = (file: string) =>
    ask<{ status: string; txid?: number }>("unregister", { path: file, timeout: 120 })
  /**
   * Have Litestream read the file's log to its end and send it. When it answers, what was in
   * the log as it was asked is in the copy. It also says where the file and the copy are, which
   * are the same only for a file nobody wrote meanwhile: Litestream looks at the file every
   * second by itself while it has it, and one being written is ahead of its copy again before
   * the answer is back (always, where the bucket takes more than a moment to answer).
   */
  const sync = async (file: string) => {
    const synced = await ask<{ txid?: number; replicated_txid?: number }>("sync", {
      path: file,
      wait: true,
      timeout: 120,
    })
    return { txid: synced.txid, replica: synced.replicated_txid }
  }
  const level = (synced: { txid?: number; replica?: number }): synced is { txid: number } =>
    typeof synced.txid === "number" && synced.txid > 0 && synced.txid === synced.replica

  const restoreArgs = (file: string) => [
    "restore",
    "-if-replica-exists",
    "-o",
    file,
    replicaOf(file),
  ]
  /**
   * Before a file is brought back, Litestream is made to forget it. A Litestream that outlived
   * the file (the data directory was emptied under it, as a restore drill on a living machine
   * does) still holds the one that is gone, answers "already registered" for its path, and
   * would go on watching that: nothing written to the restored file would ever be copied. Seen
   * on staging, where a thread made after such a drill was not in the next restore.
   */
  const forgetArgs = (file: string) => ["unregister", "-socket", options.socket, file]

  const watching = async () => {
    const listed = await ask<{ databases?: { path: string }[] }>("list", undefined, 30_000)
    return new Set((listed.databases ?? []).map((database) => database.path))
  }

  /** Our own read of a file, begun: while it is held, the file's log is not started again. */
  const pinned = (file: string): DatabaseSync | undefined => {
    let pin: DatabaseSync | undefined
    try {
      pin = new DatabaseSync(file, { readOnly: true, timeout: 1_000 })
      hold(pin)
      return pin
    } catch (error) {
      try {
        pin?.close()
      } catch {
        // It was never open.
      }
      report(new Error(`${file} could not be read beside its writer`, { cause: error }))
      return undefined
    }
  }
  const hold = (pin: DatabaseSync) => {
    pin.exec("BEGIN")
    // A read is begun by reading: until then the transaction holds nothing.
    pin.prepare("SELECT count(*) FROM sqlite_schema").get()
  }
  const unpin = (entry: Kept) => {
    try {
      entry.pin?.close()
    } catch {
      // Closed already.
    }
    entry.pin = undefined
  }

  /** How many files are being sent now, and who waits for a turn. */
  let sending = 0
  const waiting: (() => void)[] = []
  const turn = async <T>(work: () => Promise<T>): Promise<T> => {
    if (sending >= SENDING) await new Promise<void>((resolve) => waiting.push(resolve))
    sending++
    try {
      return await work()
    } finally {
      sending--
      waiting.shift()?.()
    }
  }

  /**
   * Whether a file has anything the copy may not: its log is not as it was when the copy was
   * last brought level. What `wrote` noted says only when; a statement that was taken to write
   * and wrote nothing (a table made that was there) leaves the log as it was, and nothing owed.
   */
  const owes = (entry: Kept) => {
    if (entry.sent === "never" || !sameLog(logOf(entry.file), entry.sent)) {
      entry.owedSince ??= now()
      return true
    }
    entry.due = undefined
    entry.staleSince = undefined
    entry.owedSince = undefined
    return false
  }
  const tally = { sent: 0, failed: 0 }

  /**
   * Send a file: give it to Litestream, have it read the log to its end and say the copy is
   * level, and take the file back. One at a time a file; what is written meanwhile is owed
   * again by whoever wrote it (`wrote`), and found by its log having moved.
   */
  const send = (entry: Kept): Promise<void> => {
    if (entry.sending !== undefined) return entry.sending
    const { file } = entry
    const work = turn(async () => {
      const owed = { due: entry.due, staleSince: entry.staleSince }
      entry.due = undefined
      entry.staleSince = undefined
      // Gone from under whoever has it open: there is nothing to send.
      if (!existsSync(file)) return
      const before = logOf(file)
      try {
        // Litestream folds a log into its file once the file has not been written for a
        // minute, and marks that with a write of its own, which is one more object sent. A
        // file that looks written now is left for when its log is long.
        try {
          const at = new Date(now())
          utimesSync(file, at, at)
        } catch {
          // Its time is as it was, and Litestream may send one object more.
        }
        await register(file)
        await sync(file).catch(async (error: unknown) => {
          // A log this long Litestream folds into its file before anything else, waiting for
          // every reader to be done, and ours never is. It holds its own read by now (it got
          // as far as the log), so ours is let go while it tries once more.
          if (entry.pin === undefined || (logOf(file)?.size ?? 0) < LOG_STUCK_BYTES) throw error
          entry.pin.exec("ROLLBACK")
          try {
            await sync(file)
          } finally {
            hold(entry.pin)
          }
        })
        if (entry.pin !== undefined) {
          // Litestream has read the log to its end and holds its own read of the file: ours
          // is let go, and begun again where the log now ends. A long log is folded in and
          // started again meanwhile, by Litestream, which cannot while ours is held.
          entry.pin.exec("ROLLBACK")
          try {
            if ((logOf(file)?.size ?? 0) >= LOG_RESET_BYTES) await sync(file)
          } finally {
            hold(entry.pin)
          }
        }
        // Taken back: Litestream sends what was written while it had the file before it
        // answers, and from here on it is ours to send again.
        if (!entry.held && !entry.attached) await unregister(file)
        entry.sent = before
        entry.sentAt = now()
        // Written while it was sent: owed from now. Else nothing is.
        entry.owedSince =
          entry.due === undefined && entry.staleSince === undefined ? undefined : now()
        tally.sent++
        entry.failures = 0
        entry.retryAt = 0
      } catch (error) {
        // What was owed is owed still, and no later than it was.
        const dues = [owed.due, entry.due].filter((due) => due !== undefined)
        entry.due = dues.length === 0 ? now() : Math.min(...dues)
        entry.staleSince = owed.staleSince ?? entry.staleSince
        // Sooner than it would have been sent anyway is soon enough.
        entry.retryAt =
          now() + Math.min(Math.min(RETRY_BASE_MS, syncMs) * 2 ** entry.failures, RETRY_MAX_MS)
        entry.failures++
        tally.failed++
        throw error
      }
    }).finally(() => {
      entry.sending = undefined
    })
    entry.sending = work
    return work
  }

  /**
   * Send a file nobody here has open to its end, and have Litestream let it go: one a server
   * that stopped left with Litestream, or left written and not sent. A file that is gone (a
   * deleted thread) has nothing left to send.
   */
  const release = (file: string): Promise<void> => {
    const already = releasing.get(file)
    if (already !== undefined) return already
    const work = turn(async () => {
      if (existsSync(file)) {
        await register(file)
        await sync(file)
      }
      if (kept.has(file) || retiring.has(file)) return
      await unregister(file)
    }).finally(() => releasing.delete(file))
    releasing.set(file, work)
    return work
  }

  /** Restore the copy of `file` to a scratch file and hand it to `use`; it is deleted after. */
  const restoredCopy = async <T>(
    file: string,
    txid: string | undefined,
    use: (copy: string) => Promise<T>,
  ): Promise<T> => {
    const directory = join(scratch, randomBytes(6).toString("hex"))
    mkdirSync(directory, { recursive: true })
    const copy = join(directory, "copy.db")
    try {
      await run([
        "restore",
        ...(txid === undefined ? [] : ["-txid", txid]),
        "-o",
        copy,
        replicaOf(file),
      ])
      if (!existsSync(copy)) throw new Error(`The replica has no copy of ${file}`)
      return await use(copy)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }

  /** Stop looking after a file that is closed and owes nothing. */
  const forget = (entry: Kept) => {
    if (entry.open || entry.sending !== undefined || entry.held) return
    unpin(entry)
    if (kept.get(entry.file) === entry) kept.delete(entry.file)
  }

  /**
   * Make what Litestream watches what it should: nothing, but for the files being sent or
   * compacted. A server that stopped (or one from before files were taken back) left its files
   * with Litestream, to be sent to their end without it: they are sent and let go here, so that
   * they are not copied every second from then on. And a server that was killed left what it
   * had written last in no copy: a database on the disk whose log is newer than the last piece
   * Litestream sent of it is sent, once, as this server starts.
   */
  let caughtUp = false
  const reconcile = async () => {
    const watched = await watching()
    const under = options.dataDir.endsWith(sep) ? options.dataDir : `${options.dataDir}${sep}`
    for (const file of watched) {
      if (!file.startsWith(under) || retiring.has(file)) continue
      const entry = kept.get(file)
      if (entry === undefined) await release(file).catch(report)
      else if (!entry.held && !entry.attached && entry.sending === undefined)
        await send(entry).catch(report)
    }
    if (caughtUp) return
    caughtUp = true
    for (const file of databasesUnder(options.dataDir)) {
      if (stopped) return
      if (kept.has(file) || retiring.has(file) || !unsent(file)) continue
      await release(file).catch(report)
    }
  }
  /** Whether a database Litestream has sent before was written since: its log is the newer. */
  const unsent = (file: string) => {
    const log = logOf(file)
    if (log === undefined || log.size === 0) return false
    const { newestMs } = sentFiles(file)
    return newestMs !== undefined && log.mtimeMs > newestMs + 2_000
  }

  /** The files given to Litestream over the time it compacts, and when they are taken back. */
  let holding: { until: number } | undefined
  const compact = (at: number) => {
    if (compactEveryMs <= 0) return
    if (holding !== undefined) {
      if (at < holding.until) return
      holding = undefined
      for (const entry of kept.values()) {
        if (!entry.held) continue
        entry.held = false
        entry.lingering = false
        // Sent to its end and taken back, as any file is.
        void send(entry)
          .catch(report)
          .finally(() => forget(entry))
      }
      return
    }
    const next = Math.ceil(at / compactEveryMs) * compactEveryMs
    // (A quarter of the time between at most: for a test that compacts every second.)
    const brief = compactEveryMs / 4
    if (next - at > Math.min(HOLD_LEAD_MS, brief)) return
    const daily = next % DAY_MS === 0
    const due = [...kept.values()].filter(
      (entry) =>
        !entry.attached &&
        existsSync(entry.file) &&
        ((daily && entry.open) || sentFiles(entry.file).count >= compactAfter),
    )
    if (due.length === 0) return
    // Litestream compacts one database after another: a moment more for each.
    holding = {
      until:
        next +
        Math.min(daily ? HOLD_DAILY_MS : HOLD_MS, brief) +
        due.length * Math.min(1_000, brief / 5),
    }
    for (const entry of due) {
      entry.held = true
      void register(entry.file).catch(report)
    }
  }

  /** Look at every file: what was written without a word, what is due, what can be forgotten. */
  const pulse = () => {
    const at = now()
    for (const entry of [...kept.values()]) {
      if (entry.sending !== undefined) continue
      // Written since anyone said so, by something that does not say (a connection that is
      // not the namespace's, or Litestream as it was sent): taken for a write that matters.
      if (entry.due === undefined && entry.sent !== "never") {
        const log = logOf(entry.file)
        if (!sameLog(log, entry.sent) && !sameLog(log, entry.told)) entry.due = at + syncMs
      }
      const stale = entry.staleSince !== undefined && at - entry.staleSince >= staleMs
      const due = (entry.due !== undefined && entry.due <= at) || stale
      if (due && at >= entry.retryAt && owes(entry)) {
        void send(entry)
          .catch(report)
          .finally(() => {
            if (!entry.open && !entry.lingering && !owes(entry)) forget(entry)
          })
      }
    }
    compact(at)
  }

  let pulsing: ReturnType<typeof setInterval> | undefined
  const pulseMs = options.pulseMs ?? 1_000
  if (pulseMs > 0) {
    pulsing = setInterval(() => {
      try {
        pulse()
      } catch (error) {
        report(error)
      }
    }, pulseMs)
    // Looking at what is owed must not keep the process from exiting.
    pulsing.unref?.()
  }
  const every = options.reconcileMs ?? 30_000
  let timer: ReturnType<typeof setTimeout> | undefined
  const again = (after: number) => {
    timer = setTimeout(() => {
      void reconcile()
        .catch(report)
        .finally(() => {
          if (timer !== undefined) again(every)
        })
    }, after)
    timer.unref?.()
  }
  // Soon after the start: the files the server opens as it starts are open by then.
  if (every > 0) again(Math.min(every, 5_000))

  /** Send every file that owes something, or one; rejects with what could not be sent. */
  const sendOwed = async (only?: string) => {
    const entries = only === undefined ? [...kept.values()] : [kept.get(only)].filter((e) => !!e)
    const failed: unknown[] = []
    await Promise.all(
      entries.map(async (entry) => {
        try {
          // One being sent may have been read before what is asked for was written.
          if (entry.sending !== undefined) await entry.sending.catch(() => undefined)
          if (owes(entry)) await send(entry)
          if (!entry.open && !entry.lingering && !owes(entry)) forget(entry)
        } catch (error) {
          failed.push(error)
        }
      }),
    )
    if (failed.length === 1) throw failed[0]
    if (failed.length > 1) throw new AggregateError(failed, "Some files could not be sent")
  }
  /** Every `flush` asked of a file (or of all, under "") within one moment is one sending. */
  const flushing = new Map<string, Promise<void>>()

  return {
    async restore(file) {
      if (!restored || existsSync(file)) return false
      mkdirSync(dirname(file), { recursive: true })
      await unregister(file).catch(() => undefined)
      await run(restoreArgs(file))
      if (!existsSync(file)) return false
      broughtBack.add(file)
      return true
    },
    restoreNow(file) {
      if (existsSync(file)) return false
      // The app's database missing is a data directory that is new: only then is the copy
      // asked, and what it gives back marks the directory as one to fill from the copy.
      if (!restored && !file.endsWith(`${sep}app.sqlite`)) return false
      mkdirSync(dirname(file), { recursive: true })
      try {
        execFileSync(bin, forgetArgs(file), { stdio: "ignore", timeout: 30_000 })
      } catch {
        // It was not watching it, or is not running yet: either way there is nothing to forget.
      }
      try {
        execFileSync(bin, restoreArgs(file), {
          stdio: ["ignore", "ignore", "pipe"],
          timeout: 300_000,
        })
      } catch (error) {
        const said = (error as { stderr?: Buffer }).stderr?.toString().trim()
        throw new Error(`litestream restore failed: ${said || (error as Error).message}`)
      }
      if (!existsSync(file)) return false
      if (!restored) {
        writeFileSync(mark, `${new Date().toISOString()}\n`)
        restored = true
      }
      broughtBack.add(file)
      return true
    },
    async opened(file) {
      let entry = kept.get(file)
      if (entry !== undefined) {
        // Closed and not yet let go (what it owed was being sent): it is open again.
        entry.open = true
        entry.lingering = false
        entry.pin ??= pinned(file)
        return
      }
      entry = {
        file,
        open: true,
        // Before anything is written through the connection that was just made.
        pin: pinned(file),
        attached: false,
        sent: logOf(file),
        told: undefined,
        owedSince: undefined,
        due: undefined,
        staleSince: undefined,
        sending: undefined,
        sentAt: 0,
        held: false,
        lingering: false,
        failures: 0,
        retryAt: 0,
      }
      kept.set(file, entry)
      if (broughtBack.delete(file)) {
        // As the copy holds it: nothing to send until it is written.
      } else if (sentFiles(file).newestMs === undefined) {
        // Never sent from this disk: a new database, or one from before there was a copy.
        entry.sent = "never"
        entry.due = now() + syncMs
      } else if (unsent(file)) {
        // Written by a server that did not live to send it: how much of it, nobody knows.
        entry.sent = "never"
        entry.due = now() + syncMs
      }
      if (entry.pin === undefined) {
        // Nothing of ours keeps its log whole: Litestream does, by watching it as it always
        // did, every second, for as long as it is open.
        entry.attached = true
        await register(file)
      }
    },
    wrote(file, kind) {
      const entry = kept.get(file)
      if (entry === undefined) return
      const at = now()
      entry.told = logOf(file)
      entry.owedSince ??= at
      if (kind === "ephemeral") {
        entry.staleSince ??= at
        return
      }
      const by = at + (kind === "soon" ? soonMs : syncMs)
      if (entry.due === undefined || by < entry.due) entry.due = by
    },
    flush(file) {
      const which = file ?? ""
      let asked = flushing.get(which)
      if (asked === undefined) {
        // Not sooner after its last sending than the gap, and all at once as a server stops.
        const since = file === undefined ? undefined : kept.get(file)?.sentAt
        const wait = since === undefined ? settleMs : Math.max(settleMs, since + flushGapMs - now())
        asked = new Promise<void>((resolve) => setTimeout(resolve, wait)).then(() => {
          // What is written while this one is sent is another's to send.
          flushing.delete(which)
          return sendOwed(file)
        })
        flushing.set(which, asked)
      }
      return asked
    },
    async closed(file) {
      const entry = kept.get(file)
      if (entry === undefined) return
      entry.open = false
      if (!existsSync(file)) {
        // Deleted: nothing to send, and nothing for Litestream to hold.
        if (entry.sending !== undefined) await entry.sending.catch(() => undefined)
        entry.held = false
        entry.due = undefined
        entry.staleSince = undefined
        unpin(entry)
        kept.delete(file)
        await unregister(file).catch(() => undefined)
        return
      }
      if (entry.sending !== undefined) await entry.sending.catch(() => undefined)
      // What it wrote last, as it closed, is sent now. What cannot be stays owed: the file is
      // kept, with its log whole, and tried again.
      if (owes(entry) || entry.attached) {
        // One Litestream kept for want of a reader of ours is taken back as any other is.
        entry.attached = false
        await send(entry)
      }
      if (entry.open) return
      entry.lingering = compactEveryMs > 0 && sentFiles(file).count >= compactAfter
      if (!entry.lingering) forget(entry)
      // Closed, with nothing more to write it: its log needs no keeping.
      else unpin(entry)
    },
    async stop(withinMs = 8_000) {
      stopped = true
      clearTimeout(timer)
      timer = undefined
      clearInterval(pulsing)
      pulsing = undefined
      let late: ReturnType<typeof setTimeout> | undefined
      try {
        // Nothing is left with Litestream: what it was compacting is taken back too.
        const held = [...kept.values()].filter((entry) => entry.held)
        for (const entry of held) entry.held = false
        await Promise.race([
          Promise.all([sendOwed(), ...held.map((entry) => send(entry))]),
          new Promise<never>((_, reject) => {
            late = setTimeout(
              () => reject(new Error(`Not everything was sent to the replica in ${withinMs} ms`)),
              withinMs,
            )
          }),
        ])
      } catch (error) {
        report(error)
      } finally {
        clearTimeout(late)
        for (const entry of kept.values()) unpin(entry)
        kept.clear()
      }
    },
    /**
     * Each step is Litestream's own word, and the last is a restore compared with the file:
     *
     * 1. It is given to Litestream, sent with `sync`, which must say the replica is at the
     *    file's own position, and taken back, which must say it stopped there. Nothing else
     *    has the file open meanwhile: its actor is unloaded and the namespace holds its next
     *    opening back until this is done.
     * 2. The bucket is listed (`litestream ltx`): the newest transaction in it must be that one.
     * 3. The copy is restored to a scratch file at that position, must be whole
     *    (`integrity_check`), and must hold what the file holds, row for row
     *    (`databaseDigest`). That reads the database once from the bucket, which costs no
     *    egress on R2, and is the only check that would see a copy Litestream believes is
     *    whole and is not.
     */
    async retire(file) {
      const entry = kept.get(file)
      if (entry?.open === true) throw new NotRetired("open", `${file} is open`)
      if (retiring.has(file)) throw new NotRetired("retiring", `${file} is being retired already`)
      if (!existsSync(file)) throw new NotRetired("missing", `${file} is not on the disk`)
      retiring.add(file)
      try {
        // Closed, and still owing or waiting to be compacted: it is this that sends it now.
        if (entry !== undefined) {
          if (entry.sending !== undefined) await entry.sending.catch(() => undefined)
          entry.held = false
          entry.lingering = false
          if (entry.open) throw new NotRetired("open", `${file} is open`)
          forget(entry)
        }
        await releasing.get(file)?.catch(() => undefined)
        if (kept.get(file)?.open === true) throw new NotRetired("open", `${file} is open`)
        await register(file)
        const synced = await sync(file)
        if (!level(synced)) {
          throw new NotRetired(
            "not-synced",
            `${file}: Litestream says the replica is at ${synced.replica} and the file at ${synced.txid}`,
          )
        }
        const position = hexTxid(synced.txid)
        if (kept.get(file)?.open === true) throw new NotRetired("open", `${file} was opened`)
        const final = (await unregister(file)).txid
        if (final !== synced.txid) {
          throw new NotRetired(
            "not-synced",
            `${file}: Litestream stopped at ${final ?? "an unknown position"}, not ${synced.txid}`,
          )
        }
        const listed = JSON.parse(await run(["ltx", "-level", "all", "-json", replicaOf(file)])) as
          { max_txid?: string }[] | null
        const top = (listed ?? []).reduce<string | undefined>(
          (top, entry) =>
            entry.max_txid !== undefined && (top === undefined || entry.max_txid > top)
              ? entry.max_txid
              : top,
          undefined,
        )
        if (top !== position) {
          throw new NotRetired(
            top === undefined || top < position ? "replica-behind" : "replica-ahead",
            `${file}: the bucket's newest transaction is ${top ?? "none"}, the file's ${position}`,
          )
        }
        const [copy, live] = await restoredCopy(file, position, (copy) =>
          Promise.all([databaseDigest(copy), databaseDigest(file)]),
        )
        if (copy.integrity !== "ok") {
          throw new NotRetired(
            "replica-damaged",
            `${file}: the copy restored from the replica is not whole: ${copy.integrity}`,
          )
        }
        if (live.integrity !== "ok") {
          throw new NotRetired("damaged", `${file} is not whole: ${live.integrity}`)
        }
        if (copy.digest !== live.digest) {
          throw new NotRetired(
            "replica-differs",
            `${file}: the copy restored from the replica holds other rows (${copy.tables} tables, ${copy.rows} rows; the file ${live.tables}, ${live.rows})`,
          )
        }
        return { position, digest: live.digest, replica: replicaOf(file).split("?")[0]! }
      } finally {
        retiring.delete(file)
      }
    },
    async recall(file, retired) {
      mkdirSync(dirname(file), { recursive: true })
      // What is left of the file is of the time before it was retired, or of a retirement cut
      // short: the copy is what it was, and nothing of what is left may be read with it.
      for (const path of [`${file}-wal`, `${file}-shm`, `${file}-journal`, file])
        rmSync(path, { force: true })
      rmSync(litestreamDir(file), { recursive: true, force: true })
      await unregister(file).catch(() => undefined)
      await restoredCopy(file, undefined, async (copy) => {
        const read = await databaseDigest(copy)
        if (read.integrity !== "ok") {
          throw new Error(`The copy of ${file} in the replica is not whole: ${read.integrity}`)
        }
        if (read.digest !== retired.digest) {
          throw new Error(
            `The copy of ${file} in the replica is not the one that was evicted (at ${retired.position})`,
          )
        }
        renameSync(copy, file)
      })
      broughtBack.add(file)
    },
    sidecars(file) {
      return [litestreamDir(file)]
    },
    tally() {
      const at = now()
      const owing = [...kept.values()].filter((entry) => owes(entry))
      const longest = owing.reduce((most, entry) => Math.max(most, at - (entry.owedSince ?? at)), 0)
      const counted = { ...tally }
      tally.sent = 0
      tally.failed = 0
      return {
        ...counted,
        files: kept.size,
        owing: owing.length,
        owedForS: Math.round(longest / 1000),
      }
    },
  }
}

/** The databases of a data directory: its own, and those of the directories in it. */
function databasesUnder(dataDir: string): string[] {
  const found: string[] = []
  const list = (directory: string) => {
    try {
      return readdirSync(directory, { withFileTypes: true })
    } catch {
      return []
    }
  }
  for (const entry of list(dataDir)) {
    if (entry.isFile() && entry.name.endsWith(".sqlite")) found.push(join(dataDir, entry.name))
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue
    for (const inner of list(join(dataDir, entry.name))) {
      if (inner.isFile() && inner.name.endsWith(".sqlite"))
        found.push(join(dataDir, entry.name, inner.name))
    }
  }
  return found
}
