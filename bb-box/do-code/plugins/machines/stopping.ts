/** What a call fails with when the run it is part of was stopped before it had begun its work. */
export class CallStopped extends Error {
  constructor() {
    super("Stopped before it began");
    this.name = "CallStopped";
  }
}

/** Fail a call whose run has been stopped, at a point where nothing has been started for it yet. */
export function stopIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CallStopped();
}

/**
 * What `work` comes to, or `CallStopped` as soon as the call is stopped, whichever is first.
 * The work is not undone and goes on by itself: this is for a wait whose outcome is still
 * wanted afterwards, such as a sandbox being started, which is the thread's own whether or not
 * the call that asked for it is still there. What it fails with after the call has left is
 * dropped: there is no one left to tell.
 */
export function unlessStopped<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) return work;
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(new CallStopped());
  }
  return new Promise<T>((resolve, reject) => {
    const stopped = () => {
      work.catch(() => {});
      reject(new CallStopped());
    };
    signal.addEventListener("abort", stopped, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stopped));
  });
}
