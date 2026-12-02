import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "../index.ts"
import { SerialQueue } from "../serial-queue.ts"

type Binding = ArrayBuffer | string | number | null

function bind(value: SqliteValue): Binding {
  // Durable Object SQL has no bigint binding: numbers are doubles there. pi-durable keeps its
  // 64-bit counter as TEXT, so a bigint here is within the safe integer range, and one that is
  // not is refused, where it would have been stored as another number.
  if (typeof value === "bigint") {
    if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError(`Durable Object SQL cannot bind ${value} without losing precision`)
    }
    return Number(value)
  }
  if (value instanceof Uint8Array) return value.slice().buffer
  return value
}

function unbind<T extends object>(row: Record<string, unknown>): T {
  for (const key in row) {
    const value = row[key]
    if (value instanceof ArrayBuffer) row[key] = new Uint8Array(value)
  }
  return row as T
}

/**
 * Rows written in this isolate, by the statement that wrote them, until the next summary line.
 * Rows written are what a Durable Object's storage is billed for (index entries count), and the
 * only place they can be told apart by statement is here: every so many, one line of the log
 * says which statements wrote them.
 */
const written = new Map<string, number>()
let writtenSince = 0
/** Rows written between two summary lines. */
const SUMMARY_EVERY_ROWS = 20_000

function noteWritten(sql: string, rows: number): void {
  if (rows <= 0) return
  const key = sql.replace(/\s+/g, " ").trim().slice(0, 60)
  written.set(key, (written.get(key) ?? 0) + rows)
  writtenSince += rows
  if (writtenSince < SUMMARY_EVERY_ROWS) return
  const top = [...written].sort((a, b) => b[1] - a[1]).slice(0, 12)
  console.log(`[sql] rows written ${JSON.stringify({ total: writtenSince, top })}`)
  written.clear()
  writtenSince = 0
}

/**
 * Run a cursor to its end without keeping its rows: a statement is done only once its cursor is,
 * and `toArray()` would hold every row a write returned, or every row of a read past the first.
 */
function drain(cursor: SqlStorageCursor<Record<string, SqlStorageValue>>): void {
  for (let next = cursor.next(); next.done !== true; next = cursor.next()) {
    // Each row is let go of as soon as it is read.
  }
}

abstract class DurableObjectExecutor implements SqliteExecutor {
  constructor(protected readonly sql: SqlStorage) {}

  protected abstract operation<T>(run: () => T): Promise<T>

  exec(sql: string): Promise<void> {
    return this.operation(() => {
      const cursor = this.sql.exec(sql)
      drain(cursor)
      noteWritten(sql, cursor.rowsWritten)
    })
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.operation(() => {
      const cursor = this.sql.exec(sql, ...params.map(bind))
      drain(cursor)
      noteWritten(sql, cursor.rowsWritten)
    })
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.operation(() => {
      const cursor = this.sql.exec(sql, ...params.map(bind))
      drain(cursor)
      noteWritten(sql, cursor.rowsWritten)
      // The cursor's `rowsWritten` is a billing count that includes index writes; SQLite's own
      // count is the rows the statement changed.
      const counted = this.sql.exec<{ changes: number }>("SELECT changes() AS changes").toArray()[0]
      return counted === undefined ? 0 : Number(counted.changes)
    })
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.operation(() => {
      // The first row only: a query that matches more is still run to its end, without keeping them.
      const cursor = this.sql.exec(sql, ...params.map(bind))
      const first = cursor.next()
      if (first.done !== true) drain(cursor)
      return first.done === true ? undefined : unbind<T>(first.value)
    })
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.operation(() =>
      this.sql
        .exec(sql, ...params.map(bind))
        .toArray()
        .map((row) => unbind<T>(row)),
    )
  }
}

class DurableObjectTransaction extends DurableObjectExecutor {
  constructor(
    sql: SqlStorage,
    private readonly scope: { active: boolean },
    /** Throws once the database this transaction was begun on has been retired. */
    private readonly refuse: () => void,
  ) {
    super(sql)
  }

  protected async operation<T>(run: () => T): Promise<T> {
    if (!this.scope.active) throw new Error("SQLite transaction handle is no longer active")
    // A transaction that was open when its actor was let go of ends here, and is rolled back.
    this.refuse()
    return run()
  }
}

/**
 * One queue for each storage object, whichever handle asks. An actor that was let go of leaves
 * a handle behind, and the actor that takes its place makes another over the same storage: with
 * a queue each, a statement of the new one could run inside a transaction the old one still had
 * open, and be rolled back with it. pi-durable's own adapter shares its queue the same way.
 */
const queues = new WeakMap<DurableObjectStorage, SerialQueue>()

function queueOf(storage: DurableObjectStorage): SerialQueue {
  let queue = queues.get(storage)
  if (queue === undefined) queues.set(storage, (queue = new SerialQueue()))
  return queue
}

/**
 * `SqliteDatabase` over a Durable Object's SQLite storage.
 *
 * Durable Object SQL rejects `BEGIN`/`COMMIT` statements, so a transaction runs inside
 * `storage.transaction()`, which rolls back when its callback rejects. The queue keeps unrelated
 * statements out of an open transaction, as the facade's contract requires.
 */
export class DurableObjectSqliteDatabase extends DurableObjectExecutor implements SqliteDatabase {
  private readonly queue: SerialQueue
  private retired = false

  constructor(private readonly storage: DurableObjectStorage) {
    super(storage.sql)
    this.queue = queueOf(storage)
  }

  /**
   * Refuse everything asked through this handle from now on. The storage outlives an actor that
   * was let go of, so what that actor still has under way (a call that never ended, say) must
   * not write beside the actor that took its place. A transaction it has open fails at its next
   * statement and is rolled back.
   */
  retire(): void {
    this.retired = true
  }

  private refuse(): void {
    if (this.retired) throw new Error("This actor was replaced, and its database handle with it")
  }

  protected operation<T>(run: () => T): Promise<T> {
    return this.queue.run(() => {
      this.refuse()
      return run()
    })
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.queue.runAsync(async () => {
      this.refuse()
      return this.storage.transaction(async () => {
        const scope = { active: true }
        try {
          return await callback(new DurableObjectTransaction(this.sql, scope, () => this.refuse()))
        } finally {
          scope.active = false
        }
      })
    })
  }

  /** Waits for what is queued. The Durable Object owns the storage; there is nothing to release. */
  close(): Promise<void> {
    return this.queue.run(() => {})
  }
}
