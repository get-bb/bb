import {
  reduceThread,
  type ThreadEvent,
  type ThreadState,
  type ThreadTopicEvent,
} from "@do-code/protocol";

/**
 * The largest event published as it is, in bytes of JSON. The platform takes at most 64 KB a
 * published item (bb next's protocol page 3), and the item also carries its topic and key.
 */
export const MAX_EVENT_BYTES = 60 * 1024;

/**
 * How often a thread at work says `{ type: "alive" }` when it has said nothing else: the platform
 * does not tell a page that the backend stopped, so a page that hears nothing from a busy thread
 * for a few of these knows it is away, without asking.
 */
export const ALIVE_MS = 1_000;

/** Publish one event of a thread on its topic; resolves with the position the platform gave it. */
export type PublishThreadEvent = (event: ThreadTopicEvent & { seq: number }) => Promise<string>;

/**
 * What a page that reads the thread is answered: the state, where on the topic it stands, and
 * the `seq` of the last event in it.
 */
export type PublishedState = { state: ThreadState; position: string | null; seq: number };

/**
 * One thread's events, published on its `thread` topic as they happen, from the one view of the
 * thread its followers share (`ThreadActor.#following`): a page subscribes to the topic and reads
 * `threads.state`, then applies only what came after the position the state was read at.
 *
 * Every event is published in order, one at a time. An event too large for the platform, and the
 * first event after one that could not be published, go out as `{ type: "reread" }`: a page that
 * hears it reads the state again. So does the start of each publisher, because what it publishes
 * next follows the thread as this actor sees it, and a page may hold what an earlier one said.
 *
 * `state` is what a page is answered, always the state as of `position`: it changes only once an
 * event is published (or could not be), together with its position.
 *
 * Every event goes out with a `seq`, larger than the one before it, also across publishers (it
 * starts from the clock), and the state says the `seq` of the last event it holds: a page whose
 * events reach it without their positions (app-kit's handler is given only the event) applies
 * the ones with a larger `seq` than the state it read.
 */
export class ThreadPublisher {
  #publish: PublishThreadEvent;
  #report: (error: unknown) => void;
  #queue: Promise<void> = Promise.resolve();
  /** What has been published, and where. Undefined until the snapshot came. */
  #published: PublishedState | undefined;
  /** The next event goes out as `reread`: one before it did not reach the platform. */
  #behind = false;
  /** The `seq` of the last event said. */
  #seq = Date.now() * 1000;
  /** When the last event was said. */
  #saidAt = 0;
  #alive: ReturnType<typeof setInterval>;
  #stopped = false;
  #first: { promise: Promise<void>; resolve: () => void };

  constructor(publish: PublishThreadEvent, report: (error: unknown) => void) {
    this.#publish = publish;
    this.#report = report;
    let resolve!: () => void;
    const promise = new Promise<void>((done) => (resolve = done));
    this.#first = { promise, resolve };
    this.#alive = setInterval(this.#beat, ALIVE_MS);
    this.#alive.unref?.();
  }

  /** Give it the next value of the thread's follow: its snapshot first, then each event. */
  emit = (value: unknown): Promise<void> => {
    const event = value as ThreadEvent;
    const told = this.#queue.then(() => this.#one(event));
    this.#queue = told.catch(this.#report);
    return this.#queue;
  };

  /** The state a page is answered, once the snapshot has been taken in. */
  async state(): Promise<PublishedState> {
    await this.#first.promise;
    return this.#published!;
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#alive);
    // Whoever waits for a state is answered by the actor that takes over.
    this.#first.resolve();
  }

  async #one(event: ThreadEvent): Promise<void> {
    if (this.#stopped) return;
    const before = this.#published;
    if (before === undefined) {
      if (event.type !== "snapshot" || !("info" in event.state)) return;
      // A new view of the thread: whatever a page holds may be older than it.
      this.#published = { state: event.state, position: null, seq: this.#seq };
      await this.#say({ type: "reread" }, event.state);
      this.#first.resolve();
      return;
    }
    const next = reduceThread(before.state, event) ?? before.state;
    const fits = new TextEncoder().encode(JSON.stringify(event)).length <= MAX_EVENT_BYTES;
    await this.#say(this.#behind || !fits ? { type: "reread" } : (event as ThreadTopicEvent), next);
  }

  /** A thread at work that has said nothing for a while says it is there. */
  #beat = () => {
    const state = this.#published?.state;
    if (this.#stopped || state?.busy !== true || Date.now() - this.#saidAt < ALIVE_MS) return;
    const told = this.#queue.then(() =>
      this.#say({ type: this.#behind ? "reread" : "alive" }, state),
    );
    this.#queue = told.catch(this.#report);
  };

  /** Publish one event; then the state is what was published, at its position. */
  async #say(event: ThreadTopicEvent, state: ThreadState): Promise<void> {
    const seq = ++this.#seq;
    this.#saidAt = Date.now();
    try {
      const position = await this.#publish({ ...event, seq });
      if (this.#stopped) return;
      this.#published = { state, position, seq };
      this.#behind = false;
    } catch (error) {
      // Nobody following heard it. The state has it all the same, and the next event that
      // goes out tells them to read it.
      this.#published = { state, position: this.#published?.position ?? null, seq };
      if (!this.#behind) this.#report(error);
      this.#behind = true;
    }
  }
}
