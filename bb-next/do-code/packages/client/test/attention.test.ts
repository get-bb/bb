// Whether a page's person is looking at it, said to the gateway (`push.attention`) only when it
// needs writing: their devices are left alone while they look.
import { describe, expect, it } from "vitest"
import { attentionOf } from "../src/attention.ts"

function gateway() {
  let devices = false
  let clock = 0
  const said: Array<{ looking: boolean; holder: string; at: number }> = []
  const tab = attentionOf(
    async (looking, holder) => {
      said.push({ looking, holder, at: clock })
      return { devices }
    },
    "tab-1",
    () => clock,
  )
  return {
    said,
    tab,
    at: (ms: number) => void (clock = ms),
    hasDevice: () => void (devices = true),
  }
}

describe("what a page says of whether its person is looking", () => {
  it("is said when it changes or is about to lapse, and seldom for someone with no device", async () => {
    const { said, tab, at, hasDevice } = gateway()
    // Nobody to leave alone: asked once, then not again for ten minutes however often the tab reports.
    at(1_000)
    await tab(true)
    at(26_000)
    await tab(true)
    await tab(false)
    expect(said).toEqual([{ looking: true, holder: "tab-1", at: 1_000 }])
    // Once they have a device, the first report after that counts.
    hasDevice()
    at(601_001)
    await tab(true)
    expect(said).toHaveLength(2)
    // Said again within a few seconds (a focus, a click): nothing new to say.
    at(605_000)
    await tab(true)
    expect(said).toHaveLength(2)
    // The report 25 seconds on renews it.
    at(626_001)
    await tab(true)
    expect(said).toHaveLength(3)
    // Going to the back is said at once, and once.
    at(627_000)
    await tab(false)
    await tab(false)
    expect(said.slice(3)).toEqual([{ looking: false, holder: "tab-1", at: 627_000 }])
  })

  it("is said again at once when a device is turned on in the page, though it had been told there was none", async () => {
    const { said, tab, at, hasDevice } = gateway()
    at(1_000)
    await tab(true)
    hasDevice()
    at(2_000)
    await tab.again()
    expect(said).toEqual([
      { looking: true, holder: "tab-1", at: 1_000 },
      { looking: true, holder: "tab-1", at: 2_000 },
    ])
  })

  it("has nothing to take back for a page that never said its person was looking", async () => {
    const { said, tab, hasDevice } = gateway()
    hasDevice()
    await tab(false)
    expect(said).toEqual([])
  })
})
