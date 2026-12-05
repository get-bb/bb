/**
 * When a daemon believes it was removed from its owner's account because the server refused
 * its token.
 *
 * A computer that is removed while its daemon is connected is told so on the open socket
 * (`REVOKED_CLOSE_CODE`), and that is believed at once. One removed while its daemon was away
 * is only ever refused: the upgrade is answered 401. But a 401 is also what a server says that
 * does not know the computer yet: one that is being moved to and has not been given its data,
 * or one put in front of the wrong data for a moment. A daemon that forgot its credentials at
 * the first 401 would have to be paired again by hand, on every computer, after a move that
 * went wrong for a second.
 *
 * So a refusal is believed only when it is all the server has said for a while: this many
 * refusals in a row, over at least this long. Anything else in between (a connection that
 * opened, a server that was down, any other answer) starts the count again.
 */
export const REFUSALS_TO_BELIEVE = 6;
export const REFUSED_FOR_MS = 10 * 60_000;

export type Refusals = { count: number; since: number | undefined };

export const noRefusals = (): Refusals => ({ count: 0, since: undefined });

/** The count after one more try: `refused` when the upgrade was answered 401. */
export function afterTry(
  before: Refusals,
  refused: boolean,
  now: number,
): Refusals {
  if (!refused) return noRefusals();
  return { count: before.count + 1, since: before.since ?? now };
}

/** Whether the refusals so far are to be believed: the computer was removed. */
export function believed(refusals: Refusals, now: number): boolean {
  return (
    refusals.since !== undefined &&
    refusals.count >= REFUSALS_TO_BELIEVE &&
    now - refusals.since >= REFUSED_FOR_MS
  );
}
