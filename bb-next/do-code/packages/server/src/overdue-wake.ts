/**
 * How long an actor waits before waking a plugin that was just woken and wants to be woken
 * again at once.
 */
export const OVERDUE_WAKE_MS = 30_000

/**
 * The time a plugin asked to be woken at, as an actor that has just woken that plugin should
 * use it. A plugin that was just woken (its `tick` ran) and names a time already passed did
 * not deal with whatever it was woken for: a stop that failed, or a record of a machine that
 * is no longer there. Taken as given, the actor would be woken again the moment it set its
 * alarm, several times a second, and kept in memory for as long as that went on. On
 * Cloudflare that is billed. The actor waits a while before it tries again.
 */
export function afterTick(next: number | null, now: number): number | null {
  return next !== null && next <= now ? now + OVERDUE_WAKE_MS : next
}
