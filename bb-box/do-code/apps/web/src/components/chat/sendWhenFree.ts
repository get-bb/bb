// do-code: a send pressed while the page cannot take one is made once it can, not dropped.
//
// ChatView's `onSend` refuses a send while an earlier one is unanswered (`threads.send` not back:
// `sendInFlight`) or unacknowledged (answered, but the thread has not yet shown the run it
// started: the page's local dispatch). The run is shown, with Stop, from the moment it is sent,
// so a person sees a thread at work and queues or steers a message, and on a loaded machine both
// waits last seconds. The press was dropped, its words left in the composer and nothing said.

/** A flag that says whether something is so, with a promise for when it is next not. */
export type Flag = { current: boolean; cleared(): Promise<void> };

export function flag(initial = false): Flag {
  let current = initial;
  let waiting: Array<() => void> = [];
  return {
    get current() {
      return current;
    },
    set current(value: boolean) {
      current = value;
      if (value) return;
      const cleared = waiting;
      waiting = [];
      for (const resolve of cleared) resolve();
    },
    cleared: () =>
      current ? new Promise<void>((resolve) => void waiting.push(resolve)) : Promise.resolve(),
  };
}

/**
 * Send with `send` once nothing holds it: not while `inFlight` (a send unanswered) or `busy` (as
 * the page last drew itself, a send not yet acknowledged). `busy` is set where the page is drawn,
 * so the send that follows sees the page as drawn after it cleared. A send that had to wait is
 * made only if `stillHere()` (the person has not gone to another thread meanwhile: the words stay
 * in this one's draft), and without the press's event, which is long over.
 */
export async function sendWhenFree<Event extends { preventDefault(): void }, Result>(input: {
  inFlight: Flag;
  busy: Flag;
  event: Event | undefined;
  stillHere: () => boolean;
  send: (event: Event | undefined) => Result | Promise<Result>;
}): Promise<Result | undefined> {
  const { inFlight, busy } = input;
  if (!inFlight.current && !busy.current) return input.send(input.event);
  input.event?.preventDefault();
  while (inFlight.current || busy.current)
    await (inFlight.current ? inFlight.cleared() : busy.cleared());
  if (!input.stillHere()) return undefined;
  return input.send(undefined);
}
