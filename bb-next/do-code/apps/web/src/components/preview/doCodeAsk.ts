// do-code: one question of the server's API about what is beside a thread (`GET /api/v1/pages/...`,
// the `pages` operations). The lists that
// are asked for here are asked for when something says they changed and never by the clock, so
// an answer lost to a server that was restarting would stay lost until the next change: one
// that the server did not give is asked for again, twice at most.
const AGAIN_AFTER_MS = [1_000, 4_000];

/** The answer's JSON; null where the server refused (the thread is gone, or not theirs). */
export async function getDoCodeJson<T>(
  path: string,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(path, { credentials: "include" }).catch(() => null);
    if (response !== null && response.ok) return (await response.json()) as T;
    if (response !== null && response.status < 500) return null;
    const after = AGAIN_AFTER_MS[attempt];
    if (after === undefined) throw new Error(`${path} was not answered`);
    await wait(after);
  }
}
