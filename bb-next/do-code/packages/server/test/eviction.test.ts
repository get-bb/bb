import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ThreadState, ThreadSummary } from "@do-code/protocol"
import type { ColdFacts } from "@do-code/runtime/node/cold"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  coldPlan,
  type EvictionSettings,
  evictionSettings,
  sweepCold,
  threadStates,
} from "../src/eviction.ts"
import { createTestDeployment, type TestDeployment } from "../src/testing.ts"

const DAY = 24 * 60 * 60_000
const SETTINGS: EvictionSettings = {
  idleMs: 7 * DAY,
  settledGraceMs: 60 * 60_000,
  alarmMarginMs: 60 * 60_000,
  everyMs: 60 * 60_000,
}
const NOW = 100 * DAY

const fact = (name: string, over: Partial<ColdFacts> = {}): ColdFacts => ({
  name,
  bytes: 1_000,
  usedAt: NOW - 30 * DAY,
  alarmAt: null,
  live: false,
  loaded: false,
  watched: false,
  ...over,
})

describe("the settings", () => {
  it("are off without a replica, whatever is asked, and off where asked to be", () => {
    expect(evictionSettings({ DOCODE_EVICT: "on" }, false)).toBeUndefined()
    expect(evictionSettings({ DOCODE_EVICT: "off" }, true)).toBeUndefined()
    expect(evictionSettings({}, true)).toEqual({
      idleMs: 7 * DAY,
      settledGraceMs: 60 * 60_000,
      alarmMarginMs: 60 * 60_000,
      everyMs: 60 * 60_000,
    })
    expect(
      evictionSettings({ DOCODE_EVICT_IDLE_DAYS: "2", DOCODE_EVICT_IDLE_X: "" }, true),
    ).toMatchObject({
      idleMs: 2 * DAY,
    })
  })
})

describe("which threads are cold", () => {
  it("counts a sub-thread as settled when the thread at its top is", () => {
    const states = threadStates([
      { id: "top", parent_id: null, settled_at: 5, status: "idle" },
      { id: "sub", parent_id: "top", settled_at: null, status: "idle" },
      { id: "subsub", parent_id: "sub", settled_at: null, status: "idle" },
      { id: "open", parent_id: null, settled_at: null, status: "working" },
      { id: "loop", parent_id: "loop", settled_at: null, status: "idle" },
    ])
    expect(states.get("subsub")).toEqual({ settledAt: 5, working: false })
    expect(states.get("open")).toEqual({ settledAt: null, working: true })
    expect(states.get("loop")).toEqual({ settledAt: null, working: false })
  })

  it("takes the settled after the grace, the idle after a week, and says why the rest stay", () => {
    const states = threadStates([
      { id: "settled", parent_id: null, settled_at: NOW - 2 * 60 * 60_000, status: "idle" },
      { id: "just-settled", parent_id: null, settled_at: NOW - 60_000, status: "idle" },
      { id: "settled-looked-at", parent_id: null, settled_at: NOW - DAY, status: "idle" },
      { id: "working", parent_id: null, settled_at: null, status: "working" },
      { id: "recent", parent_id: null, settled_at: null, status: "idle" },
    ])
    const { candidates, kept } = coldPlan(
      [
        fact("settled", { usedAt: NOW - 2 * 60 * 60_000, bytes: 10 }),
        fact("just-settled", { usedAt: NOW - 60_000 }),
        fact("settled-looked-at", { usedAt: NOW - 60_000 }),
        fact("working"),
        fact("recent", { usedAt: NOW - DAY }),
        fact("idle", { bytes: 99 }),
        fact("loaded", { loaded: true }),
        fact("watched", { watched: true }),
        fact("alarm-soon", { alarmAt: NOW + 60_000 }),
        fact("alarm-later", { alarmAt: NOW + DAY }),
        fact("live", { live: true, alarmAt: NOW + DAY }),
      ],
      states,
      SETTINGS,
      NOW,
    )
    // The largest first.
    expect(candidates.map((candidate) => [candidate.name, candidate.why])).toEqual([
      ["alarm-later", "idle"],
      ["idle", "idle"],
      ["settled", "settled"],
    ])
    expect(kept).toEqual({
      "settled-recently": 2,
      working: 1,
      active: 1,
      loaded: 1,
      watched: 1,
      "alarm-soon": 2,
    })
  })

  it("logs what each sweep did, and what stayed and why", async () => {
    const asked: string[] = []
    const report = await sweepCold({
      threads: {
        coldFacts: () => [
          fact("a"),
          fact("b", { bytes: 5 }),
          fact("c", { bytes: 1 }),
          fact("d", { usedAt: NOW }),
        ],
        evicted: () => ["a"],
        evictToReplica: async (name) => {
          asked.push(name)
          if (name === "c") throw new Error("not foreseen")
          return name === "a"
            ? { evicted: true, bytes: 1_000 }
            : { evicted: false, reason: "replica-behind", detail: "the bucket is behind" }
        },
      },
      states: new Map(),
      settings: SETTINGS,
      now: () => NOW,
      log: (line) => asked.push(line),
    })
    // One that fails unforeseen stays, and the sweep goes on.
    expect(asked).toEqual([
      "a",
      "b",
      "[evict] kept b (replica-behind): the bucket is behind",
      "c",
      "[evict] kept c (error): not foreseen",
    ])
    expect(report).toMatchObject({
      evicted: 1,
      bytes: 1_000,
      skipped: 3,
      reasons: { active: 1, "replica-behind": 1, error: 1 },
      settled: 0,
      idle: 1,
      inReplica: 1,
    })
  })
})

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

const settled = (state: ThreadState) =>
  !state.busy && state.status === "idle" && state.messages.at(-1)?.role === "assistant"

describe.skipIf(LITESTREAM === undefined)("a server with a replica", () => {
  let bb: TestDeployment | undefined
  let daemon: ChildProcess | undefined
  let dir = ""
  afterEach(async () => {
    await bb?.close()
    daemon?.kill()
    rmSync(dir, { recursive: true, force: true })
  })

  it("moves a settled thread to the replica and brings it back whole when it is opened", async () => {
    dir = mkdtempSync(join(tmpdir(), "docode-evict-"))
    const socket = join(dir, "ls.sock")
    writeFileSync(join(dir, "ls.yml"), `socket:\n  enabled: true\n  path: ${socket}\n`)
    daemon = spawn(LITESTREAM!, ["replicate", "-config", join(dir, "ls.yml")], { stdio: "ignore" })
    await vi.waitFor(() => expect(existsSync(socket)).toBe(true), { timeout: 5_000 })
    const dataDir = join(dir, "data")
    bb = await createTestDeployment({
      dataDir,
      env: {
        DOCODE_LITESTREAM_SOCKET: socket,
        DOCODE_LITESTREAM_BIN: LITESTREAM,
        DOCODE_REPLICA_URL: `file://${join(dir, "replica")}`,
        // A settled thread goes at once, and the sweep is only the one asked for.
        DOCODE_EVICT_SETTLED_GRACE_MINUTES: "0.0001",
        DOCODE_EVICT_EVERY_MINUTES: "1000",
      },
    })
    await bb.person("sawyer")
    const cold = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "remember the tide tables",
    })
    const before = await bb.follow("sawyer", cold.id, settled)
    const warm = await bb.api<ThreadSummary>("sawyer", "POST", "/api/v1/threads", {
      text: "still going",
    })
    await bb.follow("sawyer", warm.id, settled)
    await bb.api("sawyer", "POST", `/api/v1/threads/${cold.id}/settle`, { settled: true })
    await vi.waitFor(async () => expect(await bb!.evictThread(cold.id)).toBe(true))
    await bb.evictThread(warm.id)
    await new Promise((resolve) => setTimeout(resolve, 50))

    const dry = await bb.evictCold({ dryRun: true })
    expect(dry).toMatchObject({ dryRun: true, evicted: 1, settled: 1 })
    const file = join(dataDir, "threads", `${cold.id}.sqlite`)
    expect(existsSync(file)).toBe(true)

    const report = await bb.evictCold()
    expect(report).toMatchObject({ evicted: 1, settled: 1, inReplica: 1 })
    expect(report!.reasons).toMatchObject({ active: 1 })
    expect(existsSync(file)).toBe(false)
    expect(existsSync(join(dataDir, "threads", `${warm.id}.sqlite`))).toBe(true)

    // Listed as it was, without touching it.
    const summary = await bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${cold.id}`)
    expect(summary).toMatchObject({ id: cold.id, title: "remember the tide tables" })
    expect(summary.settledAt).not.toBeNull()
    expect(existsSync(file)).toBe(false)

    // Opened: restored, the same conversation, and it carries on.
    const after = await bb.follow("sawyer", cold.id, settled)
    expect(existsSync(file)).toBe(true)
    expect(after.messages).toEqual(before.messages)
    await bb.api("sawyer", "POST", `/api/v1/threads/${cold.id}/messages`, {
      text: "and the moon",
      requestId: "again",
    })
    const more = await bb.follow(
      "sawyer",
      cold.id,
      (state) => settled(state) && state.messages.length === 4,
    )
    expect(more.messages.slice(0, 2)).toEqual(before.messages)
  })
})
