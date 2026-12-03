import { randomBytes } from "node:crypto";
import {
  reduceThread,
  THREAD_ALIVE_MS,
  type ThreadEvent,
  type ThreadMark,
  type ThreadState,
  type ThreadTopicEvent,
  type ThreadTopicItem,
} from "@do-code/protocol";

/**
 * The largest event published as it is, in bytes of JSON. The platform takes at most 64 KB a
 * published item (bb next's protocol page 3), and the item also carries its topic, its key and
 * where it stands.
 */
export const MAX_EVENT_BYTES = 60 * 1024;

/**
 * The most events held for publishing while one is on its way. More than that (the platform is
 * slow to answer, or does not) are folded into the state and said as one `reread`.
 */
export const MAX_PENDING_EVENTS = 256;

/** How long the publisher waits before it tries again after a publish failed, by attempt. */
export const RETRY_MS = [250, 1000, 5000, 15_000];

/** Publish one item of a thread on its topic; resolves once the platform has taken it. */
export type PublishThreadItem = (item: ThreadTopicItem) => Promise<unknown>;

/** What a page that reads the thread is answered: the state, and the topic's item it is as of. */
export type PublishedState = { state: ThreadState; at: ThreadMark };

/** The publisher was stopped (its actor is going): ask the one that takes over. */
export class PublisherStopped extends Error {
  constructor() {
    super("The thread's publisher stopped.");
  }
}

/**
 * One thread's events, published on its `thread` topic as they happen, from the one view of the
 * thread (`ThreadActor.#following`): a page subscribes to the topic and reads `threads.state`,
 * then applies only the items after the one the state is as of (`placeThreadItem`).
 *
 * Each item is numbered here (`ThreadMark`): a generation of this publisher's own, and a sequence
 * that goes up by one for each item, given before the item is sent. The state a page is answered
 * is the state with every item numbered so far, whether or not the platform has answered for
 * them yet: an item the page then hears is one it skips, an item that never reaches it shows as
 * a gap, and an item that reached it though its publish failed (the answer was late) is one it
 * skips too. So a page never applies an event twice and never misses one without reading again.
 *
 * One loop sends the items, one at a time, in order. An event too large for the platform goes
 * out as `{ type: "reread" }`. A publish that fails is followed by a `reread`, tried again on its
 * own until the platform takes it, whatever else happens: a page that missed the last event of a
 * thread at rest is told too. Events that pile up while the platform is slow are folded into the
 * state and said as one `reread`. The first item of each publisher is a `reread`: a page may
 * hold what an earlier one said, of another generation.
 *
 * While the thread is busy and nothing has been sent for `THREAD_ALIVE_MS`, it says
 * `{ type: "alive" }` with the mark of the last item numbered, whatever else is on its way (the
 * promise is the protocol's, `THREAD_ALIVE_MS`). That is not an item of the thread's: it takes
 * no number, nothing waits for it, and a page never places it (`placeThreadItem` skips it).
 *
 * While the thread is held (`held`: who may read it is changing), nothing is sent, not even
 * `alive`: what the thread says meanwhile is folded into its state, and one `reread` follows.
 */
export class ThreadPublisher {
  readonly generation = randomBytes(8).toString("hex");
  #publish: PublishThreadItem;
  #report: (error: unknown) => void;
  /** The thread with every item numbered so far. Undefined until the snapshot came. */
  #state: ThreadState | undefined;
  #seq = 0;
  /** The last item the platform answered for, for tests and logs. */
  acked = 0;
  /** Events given, not yet numbered. */
  #pending: ThreadEvent[] = [];
  /** The next item is a `reread`: one before may not have reached the platform. */
  #owed = false;
  #failures = 0;
  #running = false;
  #stopped = false;
  #first: { promise: Promise<void>; resolve: () => void };
  /** Ends a wait before trying again, when the publisher stops. */
  #wake: (() => void) | undefined;
  /** When the last thing went out, item or `alive`. */
  #saidAt = 0;
  #alive: ReturnType<typeof setInterval>;
  #held: (() => Promise<void> | undefined) | undefined;
  /** Held now: what the thread says goes into the state at once. */
  #holding = false;

  constructor(
    publish: PublishThreadItem,
    report: (error: unknown) => void,
    held?: () => Promise<void> | undefined,
  ) {
    this.#publish = publish;
    this.#report = report;
    this.#held = held;
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    this.#first = { promise, resolve };
    // Looked at four times as often as one is due: never quiet longer than `THREAD_QUIET_MS`.
    this.#alive = setInterval(this.#beat, THREAD_ALIVE_MS / 4);
    this.#alive.unref?.();
  }

  /** Give it the next value of the thread's follow: its snapshot first, then each event. */
  emit = (value: unknown): Promise<void> => {
    if (this.#stopped) return Promise.resolve();
    this.#pending.push(value as ThreadEvent);
    if ((this.#holding || this.#pending.length > MAX_PENDING_EVENTS) && this.#state !== undefined) {
      // Held, or too many wait: they are in the state a page reads from now on, and the next
      // item says to read it. Nothing waits for the platform but that one item.
      this.#fold();
    }
    void this.#run();
    return Promise.resolve();
  };

  /**
   * The state a page is answered, once the snapshot has been taken in. `PublisherStopped` if the
   * publisher stopped first.
   */
  async state(): Promise<PublishedState> {
    await this.#first.promise;
    if (this.#stopped || this.#state === undefined) throw new PublisherStopped();
    return { state: this.#state, at: { generation: this.generation, seq: this.#seq } };
  }

  /** How many events wait to be numbered, for tests. */
  get pending(): number {
    return this.#pending.length;
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#alive);
    this.#pending = [];
    this.#wake?.();
    this.#first.resolve();
  }

  async #run(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      while (!this.#stopped) {
        if (this.#state === undefined) {
          const at = this.#pending.findIndex(
            (event) => event.type === "snapshot" && "info" in event.state,
          );
          if (at === -1) {
            this.#pending = [];
            return;
          }
          this.#state = (this.#pending[at] as Extract<ThreadEvent, { type: "snapshot" }>)
            .state as ThreadState;
          this.#pending.splice(0, at + 1);
          // A new view of the thread: whatever a page holds may be older than it.
          this.#owed = true;
        }
        if (!this.#owed && this.#pending.length === 0) return;
        const hold = this.#held?.();
        if (hold !== undefined) {
          // Who may read the thread is changing: nothing goes until those who lost it are cut
          // off. What it says meanwhile is in the state (a read of it is answered as it is now),
          // and the one reread after says to read it.
          this.#holding = true;
          this.#fold();
          await this.#until(hold);
          this.#holding = false;
          continue;
        }
        let event: ThreadTopicEvent;
        if (this.#owed) {
          // Everything waiting is in the state a page reads again.
          for (const one of this.#pending.splice(0)) this.#state = this.#reduce(one);
          event = { type: "reread" };
          this.#owed = false;
        } else {
          const next = this.#pending.shift();
          if (next === undefined) return;
          this.#state = this.#reduce(next);
          const fits = new TextEncoder().encode(JSON.stringify(next)).length <= MAX_EVENT_BYTES;
          event = fits ? (next as ThreadTopicEvent) : { type: "reread" };
        }
        const at = { generation: this.generation, seq: ++this.#seq };
        this.#first.resolve();
        this.#saidAt = Date.now();
        try {
          await this.#publish({ ...event, at } as ThreadTopicItem);
          this.acked = at.seq;
          this.#failures = 0;
        } catch (error) {
          if (this.#stopped) return;
          // It may have reached the platform all the same (the answer was late): a page that has
          // it skips it, and one that has not hears the gap. Either way the next item says to read
          // again, and is sent after a wait even if nothing else happens.
          if (this.#failures === 0) this.#report(error);
          this.#owed = true;
          const wait = RETRY_MS[Math.min(this.#failures, RETRY_MS.length - 1)]!;
          this.#failures++;
          await this.#until(new Promise((resume) => setTimeout(resume, wait)));
        }
      }
    } finally {
      this.#running = false;
      // An event given in the moment the loop ended is taken up.
      if (!this.#stopped && this.#pending.length > 0) void this.#run();
    }
  }

  /** Everything waiting into the state, and a reread owed for it. */
  #fold(): void {
    for (const one of this.#pending.splice(0)) this.#state = this.#reduce(one);
    this.#owed = true;
  }

  /** Waits for this, or for the publisher to stop. */
  async #until(done: Promise<unknown>): Promise<void> {
    await new Promise<void>((resume) => {
      this.#wake = resume;
      void done.then(
        () => resume(),
        () => resume(),
      );
    });
    this.#wake = undefined;
  }

  /**
   * A thread at work that has sent nothing for `THREAD_ALIVE_MS` says it is there, whether or
   * not an item is on its way: one the platform is slow to take does not hold it back.
   */
  #beat = () => {
    if (this.#stopped || this.#state?.busy !== true || this.#seq === 0) return;
    if (Date.now() - this.#saidAt < THREAD_ALIVE_MS) return;
    if (this.#held?.() !== undefined) return;
    this.#saidAt = Date.now();
    const at = { generation: this.generation, seq: this.#seq };
    // Nothing rests on it: one that does not go is followed by the next, or by an item.
    this.#publish({ type: "alive", at }).catch(() => {});
  };

  #reduce(event: ThreadEvent): ThreadState {
    return reduceThread(this.#state, event) ?? this.#state!;
  }
}
