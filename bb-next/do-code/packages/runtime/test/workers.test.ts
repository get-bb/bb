import { env, runInDurableObject } from "cloudflare:test"
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import type { JsonValue } from "@earendil-works/chord/json"
import type { ConversationId, TaskId, TaskRecord } from "@earendil-works/pi-durable"
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite"
import { commitWrites, registerStorageConformance } from "@earendil-works/pi-durable/testing"
import { describe, expect, it } from "vitest"
import {
  d1Database,
  DurableObjectSqliteDatabase,
  durableObjectNamespace,
} from "../src/cloudflare/index.ts"
import {
  registerAppDatabaseConformance,
  registerHostConformance,
  registerSocketConformance,
  type TestSocket,
} from "../src/testing.ts"
import { EXPORT_HEADER, exportToken } from "../src/cloudflare/export.ts"
import { EXPORT_SECRET, switches, type Env } from "./worker.ts"

const bindings = env as unknown as Env
let counter = 0

registerHostConformance({ describe, it, expect }, "Durable Object", {
  namespace: () => durableObjectNamespace(bindings.ACTOR),
  uniqueName: () => `agent:${++counter}`,
})

registerSocketConformance({ describe, it, expect }, "Durable Object", {
  namespace: () => durableObjectNamespace(bindings.ACTOR),
  uniqueName: () => `agent:${++counter}`,
  connect: async (name, tag) => {
    const response = await durableObjectNamespace(bindings.ACTOR)
      .get(name)
      .fetch(new Request(`http://actor/connect?tag=${tag}`, { headers: { upgrade: "websocket" } }))
    const socket = response.webSocket
    if (response.status !== 101 || socket === null) throw new Error("The actor did not upgrade")
    const inbox: string[] = []
    const waiting: ((message: string) => void)[] = []
    const closed = Promise.withResolvers<number>()
    socket.addEventListener("message", (event) => {
      const next = waiting.shift()
      if (next) next(String(event.data))
      else inbox.push(String(event.data))
    })
    socket.addEventListener("close", (event) => closed.resolve(event.code))
    socket.accept()
    return {
      send: (data) => socket.send(data),
      close: (code) => socket.close(code),
      next: () => {
        const ready = inbox.shift()
        return ready === undefined
          ? new Promise((resolve) => waiting.push(resolve))
          : Promise.resolve(ready)
      },
      closed: closed.promise,
    } satisfies TestSocket
  },
})

registerAppDatabaseConformance({ describe, it, expect }, "D1", async () => d1Database(bindings.DB))

// pi-durable's own storage suite, run over the Durable Object SQLite facade.
registerStorageConformance({ describe, expect, it }, "Durable Object SQLite", async (use) => {
  const stub = bindings.ACTOR.get(bindings.ACTOR.newUniqueId())
  await runInDurableObject(stub, async (_instance, state) => {
    await use(await SqliteStorage.open(new DurableObjectSqliteDatabase(state.storage)))
  })
})

describe("a D1 query that is never answered", () => {
  it("ends in an error that says so, not in a wait without end", async () => {
    const never = new Promise<never>(() => {})
    const statement = { run: () => never, first: () => never, all: () => never }
    const silent = {
      prepare: () => ({ bind: () => statement }),
      batch: () => never,
    } as unknown as D1Database
    const db = d1Database(silent, 50)
    await expect(db.get("SELECT 1")).rejects.toThrow(/did not answer within/)
    await expect(db.run("SELECT 1")).rejects.toThrow(/did not answer within/)
    await expect(db.batch([{ sql: "SELECT 1" }])).rejects.toThrow(/did not answer within/)
  })
})

describe("a D1 query that fails for a moment", () => {
  /** A D1 whose statements fail with each of `failures` in turn, and then answer `row`. */
  const flaky = (failures: (string | "never")[], row: object = { n: 1 }) => {
    const asked: string[] = []
    const next = (sql: string) => {
      asked.push(sql)
      const failure = failures.shift()
      if (failure === "never") return new Promise<never>(() => {})
      return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure))
    }
    const database = {
      prepare: (sql: string) => ({
        bind: () => ({
          run: () => next(sql).then(() => ({ success: true })),
          first: () => next(sql).then(() => row),
          all: () => next(sql).then(() => ({ results: [row] })),
        }),
      }),
      batch: () => next("batch").then(() => []),
    } as unknown as D1Database
    return { database, asked }
  }
  const INTERNAL = "D1_ERROR: internal error; reference = 0123456789abcdef0123456789"

  it("is asked again when it only reads, and answers", async () => {
    const { database, asked } = flaky([INTERNAL, "D1_ERROR: Network connection lost."])
    const db = d1Database(database, 1_000, [1, 1, 1])
    expect(await db.get("SELECT n FROM t WHERE id = ?", 1)).toEqual({ n: 1 })
    expect(asked).toHaveLength(3)
    const again = flaky([INTERNAL])
    expect(await d1Database(again.database, 1_000, [1]).all("SELECT n FROM t")).toEqual([{ n: 1 }])
    expect(again.asked).toHaveLength(2)
  })

  it("is given up on after its tries, with D1's own words", async () => {
    const { database, asked } = flaky([INTERNAL, INTERNAL, INTERNAL, INTERNAL, INTERNAL])
    const db = d1Database(database, 1_000, [1, 1, 1])
    await expect(db.get("SELECT 1")).rejects.toThrow(INTERNAL)
    expect(asked).toHaveLength(4)
  })

  it("is not asked again when it writes, or when what failed was the query", async () => {
    const write = flaky([INTERNAL])
    const db = d1Database(write.database, 1_000, [1, 1, 1])
    await expect(db.run("INSERT INTO t (n) VALUES (1)")).rejects.toThrow(INTERNAL)
    expect(write.asked).toHaveLength(1)
    const batch = flaky([INTERNAL])
    await expect(
      d1Database(batch.database, 1_000, [1]).batch([{ sql: "SELECT 1" }]),
    ).rejects.toThrow(INTERNAL)
    expect(batch.asked).toHaveLength(1)
    const returning = flaky([INTERNAL])
    await expect(
      d1Database(returning.database, 1_000, [1]).get("INSERT INTO t (n) VALUES (1) RETURNING n"),
    ).rejects.toThrow(INTERNAL)
    expect(returning.asked).toHaveLength(1)
    const wrong = flaky(["D1_ERROR: no such table: t: SQLITE_ERROR"])
    await expect(d1Database(wrong.database, 1_000, [1]).get("SELECT n FROM t")).rejects.toThrow(
      /no such table/,
    )
    expect(wrong.asked).toHaveLength(1)
  })

  it("is not asked again when it was not answered at all: that wait was long already", async () => {
    const { database, asked } = flaky(["never"])
    const db = d1Database(database, 50, [1, 1, 1])
    await expect(db.get("SELECT 1")).rejects.toThrow(/did not answer within/)
    expect(asked).toHaveLength(1)
  })
})

describe("two handles on one Durable Object's storage", () => {
  const inObject = (run: (storage: DurableObjectStorage) => Promise<void>) =>
    runInDurableObject(bindings.ACTOR.get(bindings.ACTOR.newUniqueId()), (_instance, state) =>
      run(state.storage),
    )

  it("keeps a statement of one out of a transaction the other has open", async () => {
    await inObject(async (storage) => {
      const first = new DurableObjectSqliteDatabase(storage)
      const second = new DurableObjectSqliteDatabase(storage)
      await first.exec("CREATE TABLE t (who TEXT NOT NULL)")
      const hold = Promise.withResolvers<void>()
      const failing = first.transaction(async (tx) => {
        await tx.run("INSERT INTO t (who) VALUES (?)", "first")
        await hold.promise
        throw new Error("rolled back")
      })
      // Asked while the transaction is open: it waits, and is not rolled back with it.
      const written = second.run("INSERT INTO t (who) VALUES (?)", "second")
      hold.resolve()
      await expect(failing).rejects.toThrow("rolled back")
      await written
      expect(await second.all<{ who: string }>("SELECT who FROM t")).toEqual([{ who: "second" }])
    })
  })

  it("rolls back a transaction that was open when its handle was retired", async () => {
    await inObject(async (storage) => {
      const old = new DurableObjectSqliteDatabase(storage)
      const next = new DurableObjectSqliteDatabase(storage)
      await old.exec("CREATE TABLE t (who TEXT NOT NULL)")
      const hold = Promise.withResolvers<void>()
      const open = old.transaction(async (tx) => {
        await tx.run("INSERT INTO t (who) VALUES (?)", "old")
        await hold.promise
        await tx.run("INSERT INTO t (who) VALUES (?)", "old again")
      })
      old.retire()
      hold.resolve()
      await expect(open).rejects.toThrow(/was replaced/)
      await next.run("INSERT INTO t (who) VALUES (?)", "next")
      expect(await next.all<{ who: string }>("SELECT who FROM t")).toEqual([{ who: "next" }])
    })
  })

  it("refuses a bigint a double cannot hold", async () => {
    await inObject(async (storage) => {
      const db = new DurableObjectSqliteDatabase(storage)
      await db.exec("CREATE TABLE n (value INTEGER NOT NULL)")
      await db.run("INSERT INTO n (value) VALUES (?)", 2n ** 40n)
      await expect(db.run("INSERT INTO n (value) VALUES (?)", 2n ** 60n)).rejects.toThrow(
        RangeError,
      )
      expect(await db.all<{ value: number }>("SELECT value FROM n")).toEqual([{ value: 2 ** 40 }])
    })
  })
})

// A Durable Object's storage is billed by the row written, and an index entry is a row. A task
// has five indexes, and most writes of one change its record alone: pi-durable is patched
// (patches/@earendil-works__pi-durable.patch) to write only what changed, where its upsert
// rewrote the row and all five. This is what the thread costs most for.
describe("what a write of a task is billed on a Durable Object", () => {
  it("is one row where only its record changed, two where its status did, six where it is new", async () => {
    const stub = bindings.ACTOR.get(bindings.ACTOR.newUniqueId())
    await runInDurableObject(stub, async (_instance, state) => {
      // Every statement's cursor, to read what it was billed once it has run.
      const ran: { sql: string; cursor: { rowsWritten: number } }[] = []
      const sql = state.storage.sql
      const counted = new Proxy(state.storage, {
        get(target, key) {
          if (key === "sql") {
            return {
              exec(text: string, ...params: unknown[]) {
                const cursor = sql.exec(text, ...params)
                ran.push({ sql: text, cursor })
                return cursor
              },
            }
          }
          const value: unknown = Reflect.get(target, key)
          return typeof value === "function" ? value.bind(target) : value
        },
      })
      const storage = await SqliteStorage.open(new DurableObjectSqliteDatabase(counted))
      const conversationId = await storage.mintId<ConversationId>()
      await commitWrites(
        storage,
        [{ type: "conversation", value: { id: conversationId } }],
        BACKGROUND_CONTEXT,
      )
      const id = await storage.mintId<TaskId<JsonValue>>()
      type Task = TaskRecord<JsonValue, JsonValue, JsonValue>
      const pending: Task = {
        id,
        conversationId,
        kind: "test.task",
        version: 1,
        input: {},
        state: { status: "pending", checkpoint: { phase: "ready" } },
        background: false,
        abortRequested: false,
      }
      /** Write the task, read it back, and answer with the rows its table was billed. */
      const billed = async (value: Task) => {
        ran.length = 0
        await commitWrites(storage, [{ type: "task", value }], BACKGROUND_CONTEXT)
        expect(await storage.task(id, BACKGROUND_CONTEXT)).toEqual(value)
        return ran
          .filter((one) => /\b(UPDATE|INTO) tasks\b/.test(one.sql))
          .reduce((sum, one) => sum + one.cursor.rowsWritten, 0)
      }
      // New: its row and its five index entries.
      expect(await billed(pending)).toBe(6)
      // A checkpoint: the row alone.
      expect(
        await billed({ ...pending, state: { status: "pending", checkpoint: { phase: "next" } } }),
      ).toBe(1)
      // A new status: the row and the one index that has it.
      const running: Task = {
        ...pending,
        state: { status: "running", checkpoint: { phase: "go" } },
      }
      expect(await billed(running)).toBe(2)
      // Written again as it is: the row.
      expect(await billed(running)).toBe(1)
      // Anything else that is indexed: everything, as before.
      expect(await billed({ ...running, abortRequested: true })).toBe(6)
    })
  })
})

describe("the export door of a Durable Object", () => {
  const stub = (name: string) => bindings.ACTOR.get(bindings.ACTOR.idFromName(name))
  const ask = async (name: string, path: string, token?: string) =>
    stub(name).fetch(
      new Request(`http://export/${path}`, {
        headers: { [EXPORT_HEADER]: token ?? (await exportToken(EXPORT_SECRET)) },
      }),
    )

  it("reads out the schema, the rows a page at a time, and the alarm", async () => {
    const name = `export:${++counter}`
    await runInDurableObject(stub(name), async (_instance, state) => {
      state.storage.sql.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT, raw BLOB)")
      state.storage.sql.exec("CREATE INDEX notes_body ON notes (body)")
      for (let n = 1; n <= 2_500; n++) {
        state.storage.sql.exec(
          "INSERT INTO notes (id, body, raw) VALUES (?, ?, ?)",
          n,
          `note ${n}`,
          n === 1 ? new Uint8Array([1, 2, 255]).buffer : null,
        )
      }
      await state.storage.setAlarm(1_900_000_000_000)
    })
    const schema = (await (await ask(name, "schema")).json()) as {
      objects: { type: string; name: string; sql: string }[]
      counts: Record<string, number>
      alarm: number | null
    }
    expect(schema.counts).toEqual({ notes: 2_500 })
    expect(schema.objects.map((object) => `${object.type} ${object.name}`)).toEqual([
      "table notes",
      "index notes_body",
    ])
    expect(schema.objects[0]!.sql).toContain("CREATE TABLE notes")
    expect(schema.alarm).toBe(1_900_000_000_000)

    const rows: unknown[][] = []
    let after: number | null = 0
    let pages = 0
    while (after !== null) {
      const page = (await (await ask(name, `rows?table=notes&after=${after}`)).json()) as {
        columns: string[]
        rows: unknown[][]
        next: number | null
      }
      expect(page.columns).toEqual(["id", "body", "raw"])
      rows.push(...page.rows)
      after = page.next
      pages++
    }
    expect(pages).toBeGreaterThan(1)
    expect(rows).toHaveLength(2_500)
    // The rowid first, then the columns; a blob as base64.
    expect(rows[0]).toEqual([1, 1, "note 1", { $bytes: "AQL/" }])
    expect(rows.at(-1)).toEqual([2_500, 2_500, "note 2500", null])
    expect((await ask(name, "rows?table=nothing")).status).toBe(404)
    expect((await ask(name, "rows?table=sqlite_master")).status).toBe(404)
  })

  it("is not there for anyone without the deployment's secret", async () => {
    const name = `export:${++counter}`
    expect((await ask(name, "schema", "not-the-token")).status).toBe(404)
    expect((await ask(name, "schema", await exportToken("another-secret"))).status).toBe(404)
  })

  it("does not make an object that was never used by asking it", async () => {
    const name = `export:${++counter}`
    const schema = (await (await ask(name, "schema")).json()) as { objects: unknown[]; alarm: null }
    expect(schema).toEqual({ objects: [], counts: {}, alarm: null })
    await runInDurableObject(stub(name), async (_instance, state) => {
      expect((await state.storage.list()).size).toBe(0)
    })
  })
})

describe("a frozen deployment's Durable Object", () => {
  it("runs nothing of its actor, puts its wake-up off, and still answers the export door", async () => {
    const name = `frozen:${++counter}`
    const actors = durableObjectNamespace(bindings.ACTOR)
    // Used once, so that it has a name and an actor to wake.
    await actors.get(name).fetch(new Request("http://actor/"))
    const stub = bindings.ACTOR.get(bindings.ACTOR.idFromName(name))
    switches.frozen = true
    try {
      const refused = await actors.get(name).fetch(new Request("http://actor/"))
      expect(refused.status).toBe(503)
      expect(refused.headers.get("retry-after")).toBe("30")
      await runInDurableObject(stub, async (instance, state) => {
        await state.storage.deleteAlarm()
        await (instance as unknown as { alarm(): Promise<void> }).alarm()
        // Not spent: it is there to be exported, and to fire once the freeze is lifted.
        expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now())
      })
      const door = await stub.fetch(
        new Request("http://export/schema", {
          headers: { [EXPORT_HEADER]: await exportToken(EXPORT_SECRET) },
        }),
      )
      expect(door.status).toBe(200)
    } finally {
      switches.frozen = false
    }
    expect((await actors.get(name).fetch(new Request("http://actor/"))).status).toBeLessThan(500)
  })
})
