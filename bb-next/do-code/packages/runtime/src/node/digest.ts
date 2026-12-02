import { Worker } from "node:worker_threads"

/** What a database holds, as one hash, and whether SQLite finds it whole. */
export type DatabaseDigest = {
  /** sha256 over its schema and every row of every table, in key order. */
  readonly digest: string
  /** `PRAGMA integrity_check`'s word: "ok" for a whole database. */
  readonly integrity: string
  readonly tables: number
  readonly rows: number
}

/**
 * Read in a thread of its own, so that hashing a large database does not hold up the server.
 * Plain JavaScript: it is evaluated as it is, in the source and in the bundle alike.
 *
 * The hash is of what the database says, not of its pages: a copy restored from a replica holds
 * the same rows in pages that may be laid out otherwise, and a live file keeps some of its
 * writes in its log. A table is read in its key order (a scan of a b-tree is), and each value
 * with its type, so that 1, 1.0, "1" and a blob of "1" are four things.
 */
const SOURCE = `
const { parentPort, workerData } = require("node:worker_threads")
const { DatabaseSync } = require("node:sqlite")
const { createHash } = require("node:crypto")
try {
  const database = new DatabaseSync(workerData.file, { readOnly: true })
  try {
    const hash = createHash("sha256")
    const integrity = database
      .prepare("PRAGMA integrity_check")
      .all()
      .map((row) => String(Object.values(row)[0]))
      .join("; ")
    const schema = database
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name")
      .all()
    for (const entry of schema) hash.update("schema\\0" + JSON.stringify([entry.type, entry.name, entry.tbl_name, entry.sql]) + "\\n")
    let rows = 0
    const tables = schema.filter((entry) => entry.type === "table" && !entry.name.startsWith("sqlite_"))
    for (const table of tables) {
      hash.update("table\\0" + table.name + "\\n")
      const statement = database.prepare('SELECT * FROM "' + table.name.replaceAll('"', '""') + '"')
      statement.setReturnArrays(true)
      statement.setReadBigInts(true)
      for (const row of statement.iterate()) {
        rows++
        for (const value of row) {
          if (value === null) hash.update("n;")
          else if (typeof value === "bigint") hash.update("i" + value.toString() + ";")
          else if (typeof value === "number") hash.update("r" + value.toString() + ";")
          else if (typeof value === "string") hash.update("t" + Buffer.byteLength(value) + ":" + value + ";")
          else hash.update("b" + value.byteLength + ":").update(value).update(";")
        }
        hash.update("\\n")
      }
    }
    parentPort.postMessage({ digest: hash.digest("hex"), integrity, tables: tables.length, rows })
  } finally {
    database.close()
  }
} catch (error) {
  parentPort.postMessage({ error: String(error && error.message || error) })
}
`

/** Read a database (opened read-only, its log included) and hash what it holds. */
export function databaseDigest(file: string): Promise<DatabaseDigest> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(SOURCE, { eval: true, workerData: { file } })
    let settled = false
    worker.once("message", (message: DatabaseDigest | { error: string }) => {
      settled = true
      if ("error" in message) reject(new Error(`Could not read ${file}: ${message.error}`))
      else resolve(message)
    })
    worker.once("error", (error) => {
      settled = true
      reject(error)
    })
    worker.once("exit", (code) => {
      if (!settled) reject(new Error(`Reading ${file} ended without an answer (exit ${code})`))
    })
  })
}
