/** Something that was waited for did not come in time. Its message is written to be read. */
export class DeadlineError extends Error {
  override readonly name = "DeadlineError";
}

/**
 * Wait for `work`, but no longer than `ms`: after that the wait ends in a `DeadlineError` whose
 * message is `late`, a sentence a person and an agent can read, and the signal handed to `work`
 * is aborted. What was begun is not undone; only the waiting for it ends, so that one answer
 * that never comes cannot hold everything behind it for good.
 */
export async function within<T>(
  ms: number,
  late: string,
  work: Promise<T> | ((signal: AbortSignal) => Promise<T>),
): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new DeadlineError(late);
      reject(error);
      stop.abort(error);
    }, ms);
  });
  try {
    const waited = typeof work === "function" ? work(stop.signal) : work;
    // What is given up on may still fail later, with nobody waiting for it.
    waited.catch(() => undefined);
    return await Promise.race([waited, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run `work` with a signal that aborts once `ms` have passed, with the `TimeoutError` of
 * `AbortSignal.timeout(ms)`, or as soon as `also` aborts, with its reason. Without `ms` there is
 * no time limit and only `also` ends it.
 *
 * Use this in place of `AbortSignal.timeout()` in anything an actor runs. That timer cannot be
 * cleared: it stays pending for the rest of its time after the answer has come, and a Durable
 * Object with a timer pending cannot hibernate and is billed as awake. A thread that looked in on
 * a pull request for two seconds was billed for twenty. Here the timer is cleared the moment
 * `work` settles, so `work` has to cover everything the limit is for: reading a response's body
 * as well as waiting for its headers.
 */
export async function withTimeout<T>(
  ms: number | undefined,
  work: (signal: AbortSignal) => Promise<T>,
  also?: AbortSignal,
): Promise<T> {
  const stop = new AbortController();
  const forward = () => stop.abort(also?.reason);
  if (also?.aborted === true) forward();
  else also?.addEventListener("abort", forward, { once: true });
  const timer =
    ms === undefined
      ? undefined
      : setTimeout(
          () =>
            stop.abort(
              new DOMException("The operation timed out", "TimeoutError"),
            ),
          ms,
        );
  try {
    return await work(stop.signal);
  } finally {
    clearTimeout(timer);
    also?.removeEventListener("abort", forward);
  }
}
