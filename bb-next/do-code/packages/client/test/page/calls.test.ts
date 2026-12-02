// A call on the gateway from the page: sent again when its network dropped it, only where the
// backend takes it once by its id.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { runCall } from "../../src/page/calls.ts"
import type { Viewer } from "../../src/page/viewer.ts"

/** A gateway whose first `drops` answers the page's network loses. */
function gateway(drops: number) {
  const asked: string[] = []
  let left = drops
  const viewer = {
    user: { id: "ada", name: "Ada", email: "ada@example.com" },
    origin: "http://do.code",
    call: async (path: string) => {
      asked.push(path)
      if (left > 0) {
        left--
        throw new TypeError("Failed to fetch")
      }
      return Response.json({ ok: true })
    },
  } satisfies Viewer
  return { viewer, asked }
}

describe("a call whose answer never came", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  /** Run a call to its end, the clock moved along as it waits. */
  const settle = async <T>(work: Promise<T>) => {
    const done = work.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    )
    await vi.runAllTimersAsync()
    const result = await done
    if ("error" in result) throw result.error
    return result.value
  }

  it("is sent again where it lands once by its id, a message or a new thread", async () => {
    const { viewer, asked } = gateway(2)
    expect(await settle(runCall(viewer, { op: "threads.send", input: { threadId: "t", text: "hi", requestId: "cmd_1" } }))).toEqual({ ok: true })
    expect(asked).toEqual(Array(3).fill("/api/v1/ops/threads.send"))
  })

  it("is not sent again where it may have been done, nor once the tries are spent", async () => {
    const once = gateway(1)
    await expect(settle(runCall(once.viewer, { op: "threads.delete", input: { threadId: "t" } }))).rejects.toThrow("Failed to fetch")
    expect(once.asked).toHaveLength(1)
    const noId = gateway(1)
    await expect(settle(runCall(noId.viewer, { op: "threads.send", input: { threadId: "t", text: "hi" } }))).rejects.toThrow()
    expect(noId.asked).toHaveLength(1)
    const down = gateway(10)
    await expect(settle(runCall(down.viewer, { op: "threads.create", input: { requestId: "cmd_2" } }))).rejects.toThrow()
    expect(down.asked).toHaveLength(5)
  })
})
