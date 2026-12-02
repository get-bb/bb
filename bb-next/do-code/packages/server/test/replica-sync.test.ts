import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadState, ThreadSummary } from "@do-code/protocol"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type FakeLitestream, fakeLitestream } from "../../runtime/test/support/fake-litestream.ts"
import { writeKind } from "../src/platform.node.ts"
import { createTestDeployment, type TestDeployment } from "../src/testing.ts"

let bb: TestDeployment | undefined
let fake: FakeLitestream | undefined
let dir = ""
afterEach(async () => {
  await bb?.close()
  bb = undefined
  await fake?.close()
  fake = undefined
  rmSync(dir, { recursive: true, force: true })
})

const settled = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant"

/** A server whose second copy is a Litestream that only says what it was asked. */
async function start(env: Record<string, string> = {}) {
  dir = mkdtempSync(join(tmpdir(), "docode-replica-sync-"))
  fake = await fakeLitestream()
  bb = await createTestDeployment({
    dataDir: join(dir, "data"),
    env: {
      DOCODE_LITESTREAM_SOCKET: fake.socket,
      DOCODE_LITESTREAM_BIN: fake.bin,
      DOCODE_REPLICA_URL: "file:///replica",
      DOCODE_EVICT: "off",
      // Nothing is sent for the time alone: only what the server asks for at once.
      DOCODE_REPLICA_SYNC_S: "3600",
      DOCODE_REPLICA_TOOL_SYNC_S: "3600",
      ...env,
    },
  })
  await bb.person("sawyer")
  const data = join(dir, "data")
  /** The databases sent since `forget`, by their place in the data directory. */
  const sent = () =>
    fake!
      .calls()
      .filter((call) => call.startsWith("sync "))
      .map((call) => call.slice("sync ".length).replace(`${data}/`, ""))
  /** Once what is being sent has been: nothing sent so far counts from here on. */
  const forget = async () => {
    await new Promise((resolve) => setTimeout(resolve, 2_500))
    fake!.forgetCalls()
  }
  return { bb, fake, sent, forget }
}

describe("what a statement's writing is to a server's second copy", () => {
  it("is nothing anyone would miss for who has a socket or a stream open, and soon for a task that began", () => {
    for (const sql of [
      "INSERT INTO docode_thread_sockets (socket, user_id) VALUES (?, ?) ON CONFLICT (socket) DO UPDATE SET user_id = excluded.user_id",
      "DELETE FROM docode_thread_sockets WHERE socket = ?",
      "UPDATE docode_here SET thread_id = ?, typing = ? WHERE socket = ?",
      "INSERT INTO docode_thread_streams (thread_id, user_id, opened_at) VALUES (?, ?, ?) ON CONFLICT (thread_id, user_id) DO NOTHING",
      "  delete from docode_thread_streams WHERE thread_id = ? AND user_id = ?",
    ])
      expect(writeKind(sql), sql).toBe("ephemeral")
    expect(
      writeKind(
        "INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) SELECT json_extract(item.value, '$[0]')",
      ),
    ).toBe("soon")
    for (const sql of [
      "UPDATE tasks SET record = ? WHERE id = ?",
      "INSERT INTO entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, ?, ?)",
      "UPDATE docode_threads SET title = ? WHERE id = ?",
      // Not a write to one of those tables: one that reads them.
      "DELETE FROM docode_threads WHERE id IN (SELECT thread_id FROM docode_thread_streams)",
      "CREATE TABLE IF NOT EXISTS docode_here (socket TEXT PRIMARY KEY)",
    ])
      expect(writeKind(sql), sql).toBeUndefined()
  })
})

describe("a server with a second copy", () => {
  it("sends what a person's request wrote as it is answered, and what a turn left as it ends", async () => {
    // A reply that takes two seconds to write: the message is sent long before it is done.
    const { bb, sent, forget } = await start({ DOCODE_ECHO_TOKENS_PER_SECOND: "60" })
    const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: `remember the tide tables. ${"and the moon ".repeat(40)}`,
    })
    const file = `threads/${thread.id}.sqlite`
    // The message is in the thread's database and the directory: both are sent, at once.
    await vi.waitFor(() => expect(sent()).toEqual(expect.arrayContaining([file, "app.sqlite"])))
    expect(
      (await bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${thread.id}/state`)).busy,
    ).toBe(true)
    await bb.follow("sawyer", thread.id, settled)
    // The turn is over: the thread again, and the index that says nothing more is under way.
    // (A moment after the first sending, and not on its heels.)
    await vi.waitFor(
      () => {
        expect(sent().filter((each) => each === file).length).toBeGreaterThanOrEqual(2)
        expect(sent()).toContain("threads/_alarms.sqlite")
      },
      { timeout: 6_000 },
    )
    await forget()

    // A reading sends nothing, and neither does time, here.
    await bb.api("sawyer", "GET", `/api/v1/threads/${thread.id}/state`)
    await bb.api("sawyer", "GET", "/api/v1/threads")
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(sent()).toEqual([])

    // The next message: sent as it is answered.
    await bb.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: "and the moon",
      requestId: "again",
    })
    await vi.waitFor(() => expect(sent()).toContain(file), { timeout: 6_000 })
  })

  it("sends what is left as it stops", async () => {
    const { bb, fake, sent, forget } = await start()
    const thread = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "one last thing",
    })
    await bb.follow("sawyer", thread.id, settled)
    await forget()
    // Written by no request and no turn, and nothing anyone would miss: that the thread was
    // unloaded, in the index. Owed, and not sent.
    await vi.waitFor(async () => expect(await bb.evictThread(thread.id)).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(sent()).toEqual([])
    await bb.close()
    expect(sent()).toContain("threads/_alarms.sqlite")
    // Nothing is left with Litestream.
    expect(fake.registered()).toEqual([])
  })
})
