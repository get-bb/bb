import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import type { Retired } from "./replication.ts"

/**
 * What a namespace's directory says of its actors' files, read without the namespace: what
 * cold eviction decides from, and what `do-code evict --dry-run` reads beside a running server.
 */

/**
 * The file an actor's database is in, by the actor's name. The name is percent-encoded and its
 * `%` written as `=`, which percent-encoding never leaves in a name, so two names never share a
 * file. Not `%` itself: a program that opens the file by a `file:` address reads `%3A` as `:`
 * and opens another file (Litestream does, and then cannot find the log of the one it was given).
 */
export const actorFileName = (name: string) =>
  `${encodeURIComponent(name).replaceAll("%", "=")}.sqlite`

/** The actor a file is of, by its name on disk; undefined for a file that is not an actor's. */
export function actorNameOf(fileName: string): string | undefined {
  if (!fileName.endsWith(".sqlite") || fileName === INDEX_FILE) return undefined
  try {
    return decodeURIComponent(fileName.slice(0, -".sqlite".length).replaceAll("=", "%"))
  } catch {
    return undefined
  }
}

/** The namespace's own database, beside its actors' files: alarms, evictions, last uses. */
export const INDEX_FILE = "_alarms.sqlite"

/** What a namespace knows of an actor's file that is on the disk, for deciding whether it is cold. */
export type ColdFacts = {
  readonly name: string
  /** Its database and what lies beside it (log, shared memory, the replication's state). */
  readonly bytes: number
  /** When it was last loaded or unloaded, else when its file was last written. */
  readonly usedAt: number
  /** The pending alarm, if any, and whether it keeps work going. */
  readonly alarmAt: number | null
  readonly live: boolean
  /** Loaded in this process now; with a socket open to it. Always false read from outside. */
  readonly loaded: boolean
  readonly watched: boolean
}

/** An actor that was evicted to the replica, as the namespace wrote it down. */
export type EvictedRecord = Retired & {
  readonly name: string
  readonly at: number
  readonly bytes: number
}

/** What came of asking to evict one actor to the replica. */
export type EvictOutcome =
  | { readonly evicted: true; readonly bytes: number }
  | { readonly evicted: false; readonly reason: string; readonly detail?: string }

export const INDEX_TABLES = [
  "CREATE TABLE IF NOT EXISTS alarms (name TEXT PRIMARY KEY, at INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 0) STRICT",
  // An actor whose file was deleted from this disk once the replica was shown to hold it: its
  // next opening restores it, and must.
  "CREATE TABLE IF NOT EXISTS evicted (name TEXT PRIMARY KEY, at INTEGER NOT NULL, position TEXT NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL, replica TEXT NOT NULL) STRICT",
  // When each actor was last loaded or unloaded: what "idle" is counted from.
  "CREATE TABLE IF NOT EXISTS used (name TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT",
]

/** The files that go with an actor's database. */
export const DATABASE_SUFFIXES = ["", "-wal", "-shm", "-journal"]

/** Bytes a file, or a directory and everything in it, takes; 0 for one that is not there. */
export function sizeOf(path: string): number {
  try {
    const stat = statSync(path)
    if (!stat.isDirectory()) return stat.size
    let total = 0
    for (const entry of readdirSync(path)) total += sizeOf(join(path, entry))
    return total
  } catch {
    return 0
  }
}

/** A file's last write, in whole milliseconds (the index keeps times as integers). */
function mtimeOf(path: string): number {
  try {
    return Math.floor(statSync(path).mtimeMs)
  } catch {
    return 0
  }
}

/**
 * The cold facts of every actor's file in a namespace's directory, read from the disk and its
 * index: what a namespace says of itself, less what only it knows (loaded, watched), and what
 * `do-code evict --dry-run` reads beside a running server.
 */
export function readColdFacts(
  directory: string,
  index: DatabaseSync,
  sidecars: (file: string) => readonly string[] = () => [],
): ColdFacts[] {
  const rows = <T>(sql: string): T[] => {
    try {
      return index.prepare(sql).all() as T[]
    } catch (error) {
      // An index from before the table was made.
      if (/no such table/.test((error as Error).message)) return []
      throw error
    }
  }
  const used = new Map(
    rows<{ name: string; at: number }>("SELECT name, at FROM used").map((r) => [r.name, r.at]),
  )
  const alarms = new Map(
    rows<{ name: string; at: number; live: number }>("SELECT name, at, live FROM alarms").map(
      (r) => [r.name, r],
    ),
  )
  const facts: ColdFacts[] = []
  for (const entry of existsSync(directory) ? readdirSync(directory) : []) {
    const name = actorNameOf(entry)
    if (name === undefined) continue
    const file = join(directory, entry)
    const alarm = alarms.get(name)
    facts.push({
      name,
      bytes:
        DATABASE_SUFFIXES.reduce((sum, suffix) => sum + sizeOf(`${file}${suffix}`), 0) +
        sidecars(file).reduce((sum, path) => sum + sizeOf(path), 0),
      usedAt: used.get(name) ?? Math.max(mtimeOf(file), mtimeOf(`${file}-wal`)),
      alarmAt: alarm?.at ?? null,
      live: alarm?.live === 1,
      loaded: false,
      watched: false,
    })
  }
  return facts
}

/** What the namespace wrote down of the actors it evicted to the replica. */
export function readEvicted(index: DatabaseSync): EvictedRecord[] {
  try {
    return index
      .prepare("SELECT name, at, position, digest, bytes, replica FROM evicted ORDER BY at")
      .all() as EvictedRecord[]
  } catch (error) {
    if (/no such table/.test((error as Error).message)) return []
    throw error
  }
}
