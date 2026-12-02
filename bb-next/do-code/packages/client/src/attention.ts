// Whether the person is looking at this page, said to the gateway (`push.attention`) so their
// other devices are left alone while they look. The web app reports it every 25 seconds and
// whenever the tab comes to the front or leaves it; the page goes away saying it is not. See
// docs/backend-for-front.md, "Push notifications".

/** How long a tab saying it is still in front waits to be written again (`push.attention`). */
const RENEW_MS = 20_000
/** How long a page whose person had no device waits before it asks again. */
const NO_DEVICE_MS = 10 * 60_000

/**
 * What one page says of whether its person is looking at it (`push.attention`), kept down to
 * what needs writing: a change, or what was said before it lapses (45 seconds on the server;
 * the client reports every 25). Nothing is written for someone with no device to leave alone,
 * and a page told so asks again only ten minutes on: a page left open asks nothing by the clock.
 */
export function attentionOf(
  say: (looking: boolean, holder: string) => Promise<{ devices: boolean }>,
  holder: string = crypto.randomUUID(),
  now: () => number = Date.now,
): ((looking: boolean) => Promise<void>) & { again(): Promise<void> } {
  let said: { looking: boolean; at: number } | undefined
  let noDevicesUntil = 0
  /** What the tab last reported. */
  let last: boolean | undefined
  const attend = async (looking: boolean) => {
    last = looking
    const at = now()
    if (at < noDevicesUntil) return
    if (said?.looking === looking && (!looking || at - said.at < RENEW_MS)) return
    // A page that never said its person was looking has nothing to take back.
    if (said === undefined && !looking) return
    const { devices } = await say(looking, holder)
    said = devices ? { looking, at } : undefined
    if (!devices) noDevicesUntil = at + NO_DEVICE_MS
  }
  return Object.assign(attend, {
    /** The person's devices changed (one was turned on here): say what the tab last said, now. */
    async again() {
      noDevicesUntil = 0
      said = undefined
      if (last === true) await attend(true)
    },
  })
}
