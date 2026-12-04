// do-code: a send pressed while the page cannot take one is held, as it was pressed, and made
// once the page can; it is not dropped, and it is not whatever the composer says by then.
//
// ChatView's `onSend` refuses a send while an earlier one is unanswered (`threads.send` not back:
// `sendInFlight`) or unacknowledged (answered, but the thread has not yet shown the run it
// started: the page's local dispatch). The run is shown, with Stop, from the moment it is sent,
// so a person sees a thread at work and queues or steers a message, and on a loaded machine both
// waits last seconds. So the message is taken from the composer at the press (its words, its
// attachments, the thread, one id) and waits in a line: in the order pressed, each once nothing
// holds it and every one pressed before it has gone. Stop, leaving the thread, or the thread going
// away cancels what waits and gives its words back to the composer.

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
      current
        ? new Promise<void>((resolve) => void waiting.push(resolve))
        : Promise.resolve(),
  };
}

/** A message as it was when its send was pressed, waiting for the page to take it. */
export type Pressed<Message> = {
  /** The message's id, from the press on: it is the id it is sent with. */
  readonly id: string;
  readonly message: Message;
  /** Cancelled (Stop, the thread left or gone): it must not be sent. */
  readonly cancelled: boolean;
  /** Set by the sender once the message is on its way: from then on it is no longer given back. */
  taken: boolean;
};

type Held<Message> = Pressed<Message> & { cancelled: boolean; handed: boolean };

export type SendLine<Message> = {
  /** Whether a press now has to wait: something holds, or presses before it still wait. */
  mustWait(holds: ReadonlyArray<Flag>): boolean;
  /**
   * Hold a pressed message, and send it with `send` once none of `holds` holds and every one
   * pressed before it has gone. A message `send` does not take (`taken` unset when it is done:
   * refused, or cancelled meanwhile) is given back with `giveBack`.
   */
  hold(input: {
    id: string;
    message: Message;
    holds: ReadonlyArray<Flag>;
    send: (pressed: Pressed<Message>) => unknown;
    giveBack: (message: Message) => void;
  }): Promise<void>;
  /**
   * Cancel all that waits, and say what was waiting, in the order pressed, to be given back. One
   * already handed to `send` is cancelled too, and is given back by `hold` if not taken.
   */
  cancel(): Message[];
  /** What waits, in the order pressed (a new array each time it changes). */
  waiting(): ReadonlyArray<Pressed<Message>>;
  subscribe(listener: () => void): () => void;
};

export function sendLine<Message>(): SendLine<Message> {
  let line: Array<Held<Message>> = [];
  let shown: ReadonlyArray<Pressed<Message>> = [];
  let tail: Promise<void> = Promise.resolve();
  let wake: () => void = () => {};
  let woken = new Promise<void>((resolve) => (wake = resolve));
  const listeners = new Set<() => void>();
  const changed = () => {
    shown = line.filter((one) => !one.handed);
    for (const listener of listeners) listener();
  };
  const leave = (one: Held<Message>) => {
    line = line.filter((other) => other !== one);
    changed();
  };
  const run = async (
    one: Held<Message>,
    holds: ReadonlyArray<Flag>,
    send: (pressed: Pressed<Message>) => unknown,
    giveBack: (message: Message) => void,
  ) => {
    for (;;) {
      if (one.cancelled) return;
      const holding = holds.find((hold) => hold.current);
      if (holding === undefined) break;
      await Promise.race([holding.cleared(), woken]);
    }
    one.handed = true;
    changed();
    try {
      await send(one);
    } finally {
      leave(one);
      if (!one.taken) giveBack(one.message);
    }
  };
  return {
    mustWait: (holds) => line.length > 0 || holds.some((hold) => hold.current),
    hold({ id, message, holds, send, giveBack }) {
      const one: Held<Message> = {
        id,
        message,
        cancelled: false,
        taken: false,
        handed: false,
      };
      line = [...line, one];
      changed();
      const done = tail.then(() => run(one, holds, send, giveBack));
      tail = done.catch(() => {});
      return done;
    },
    cancel() {
      const back: Message[] = [];
      for (const one of line) {
        one.cancelled = true;
        if (!one.handed) back.push(one.message);
      }
      line = line.filter((one) => one.handed);
      wake();
      woken = new Promise<void>((resolve) => (wake = resolve));
      changed();
      return back;
    },
    waiting: () => shown,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/**
 * The composer's words once messages that waited are given back: theirs first, in the order
 * pressed, then whatever was written since, a blank line between each.
 */
export function wordsGivenBack(
  given: ReadonlyArray<string>,
  now: string,
): string {
  return [...given, now].filter((words) => words.trim() !== "").join("\n\n");
}
