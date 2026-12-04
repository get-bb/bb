/**
 * Talking to Do Code the way its page does, through a real platform started by the platform's
 * own test helpers: calls with the frame token of Do Code's own frame, and a thread followed on
 * its `thread` topic from a read of `threads.state`.
 */
import { hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type MemberEvent,
  placeThreadItem,
  reduceThread,
  type ThreadEvent,
  type ThreadMark,
  type ThreadState,
  type ThreadStateAt,
  type ThreadTopicEvent,
  type ThreadTopicItem,
  type ToolPart,
} from "@do-code/protocol";
import {
  type Events,
  isOpen,
  openEvents,
} from "../../../platform/test/events.ts";
import {
  appsDir,
  frameCall,
  type Person,
  type Running,
} from "../../../platform/test/platform.ts";

import { doCodeApp } from "./backend.ts";

export { backendPid, doCodeApp } from "./backend.ts";
export const doCodeApps = () => appsDir(doCodeApp);
export const API = "app.bb.docode";

/**
 * The echo model, whatever this machine's environment holds, writing fast: a turn takes as long
 * as its work.
 */
export const echoEnv = {
  OPENROUTER_API_KEY: "",
  DOCODE_ECHO_TOKENS_PER_SECOND: "6000",
};

export const requestId = () => `r-${randomBytes(8).toString("hex")}`;

/** One member's frame of Do Code. */
export class Client {
  private token: { value: string; at: number } | undefined;
  readonly platform: Running;
  readonly person: Person;
  readonly ws: string;

  constructor(platform: Running, person: Person, ws: string) {
    this.platform = platform;
    this.person = person;
    this.ws = ws;
  }

  async frameToken() {
    if (this.token === undefined || Date.now() - this.token.at > 120_000) {
      this.token = {
        value: await this.person.frameToken("do-code"),
        at: Date.now(),
      };
    }
    return this.token.value;
  }

  async call(op: string, input: unknown) {
    return frameCall(
      this.platform.url,
      await this.frameToken(),
      `/api/w/${this.ws}/${API}/${op}`,
      input,
    );
  }

  /** The answer of a call that must succeed. */
  async ok(op: string, input: unknown) {
    const { status, body } = await this.call(op, input);
    if (status !== 200)
      throw new Error(`${op} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  }

  /** One event connection, with nothing subscribed yet. */
  async events(): Promise<Events> {
    const events = await openEvents(
      this.platform.port,
      this.ws,
      await this.frameToken(),
    );
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    return events;
  }

  /** Subscribe on a connection; `from` replays what came after that platform position. */
  async subscribe(events: Events, topic: string, from?: string) {
    return frameCall(
      this.platform.url,
      await this.frameToken(),
      `/api/w/${this.ws}/subscribe`,
      {
        connection: events.connection,
        topic: `${API}/${topic}`,
        ...(from === undefined ? {} : { from }),
      },
    );
  }

  /** Follow a thread as the page does: subscribe first, then read. */
  async follow(threadId: string): Promise<View> {
    const events = await this.events();
    const subscribed = await this.subscribe(events, `thread/${threadId}`);
    if (subscribed.status !== 200) {
      throw new Error(
        `subscribe answered ${subscribed.status}: ${JSON.stringify(subscribed.body)}`,
      );
    }
    const view = new View(this, threadId, events);
    await view.read();
    return view;
  }
}

/**
 * A member's own topic as their page holds it open: every event told to them, in order. Their
 * list follows it without a reload.
 */
export class Told {
  private constructor(
    readonly id: string,
    readonly events: Events,
  ) {}

  static async open(client: Client): Promise<Told> {
    const { id } = (await client.ok("users.current", {})) as { id: string };
    const events = await client.events();
    const subscribed = await client.subscribe(events, `member/${id}`);
    if (subscribed.status !== 200) {
      throw new Error(
        `subscribe answered ${subscribed.status}: ${JSON.stringify(subscribed.body)}`,
      );
    }
    return new Told(id, events);
  }

  all(): MemberEvent[] {
    return eventsOn(this.events, `member/${this.id}`).map(
      ({ item }) => item as MemberEvent,
    );
  }

  /** Waits for an event after the first `after` that `check` takes, and answers it. */
  async next(
    after: number,
    check: (event: MemberEvent) => boolean,
    timeoutMs = 30_000,
  ): Promise<MemberEvent> {
    await this.events.waitFor(() => this.since(after).some(check), timeoutMs);
    return this.since(after).find(check)!;
  }

  /** How many events have come; `since` takes only those after. */
  mark(): number {
    return this.all().length;
  }
  since(mark: number): MemberEvent[] {
    return this.all().slice(mark);
  }
}

/**
 * The items of one topic on a connection, in order: the platform's position, the backend's
 * mark (`at`, on a thread's topic) and the event.
 */
export const eventsOn = (events: Events, topic: string) =>
  events.messages
    .filter((message) => message["topic"] === `${API}/${topic}`)
    .map((message) => {
      const item = message["event"] as ThreadTopicItem;
      const { at, ...event } = item;
      return {
        position: message["position"] as string,
        at: at as ThreadMark | undefined,
        event: event as ThreadTopicEvent,
        item,
      };
    });

/**
 * A thread as a page shows it: the state read with `threads.state`, and each item heard on its
 * topic placed against the mark the state is as of (`placeThreadItem`): skipped if the state has
 * it, applied if it is the next, and the state read again on a `reread`, a gap or a new
 * generation. Platform positions are not compared. Every state it shows is kept.
 */
export class View {
  state: ThreadState | undefined;
  held: ThreadMark | undefined;
  /** How many of the connection's items have been looked at. */
  private next = 0;
  rereads = 0;
  /** Every state the page showed, in order. */
  readonly shown: ThreadState[] = [];
  constructor(
    readonly client: Client,
    readonly threadId: string,
    public events: Events,
  ) {}

  /** Go on on another connection, as a page whose connection dropped does. */
  moveTo(events: Events) {
    this.events = events;
    this.next = 0;
  }

  /** The platform position of the last item heard, to subscribe from again. */
  lastPosition(): string | undefined {
    return eventsOn(this.events, `thread/${this.threadId}`).at(-1)?.position;
  }

  async read() {
    // As a page does: a backend that is starting again answers in a moment.
    let answer = await this.client.call("threads.state", {
      threadId: this.threadId,
    });
    // `Unavailable` while the thread's publisher starts; a 5xx while the backend does.
    const again = () =>
      answer.status >= 500 ||
      (answer.body as { error?: { name?: string } })?.error?.name ===
        "Unavailable";
    for (let tries = 0; again() && tries < 60; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      answer = await this.client.call("threads.state", {
        threadId: this.threadId,
      });
    }
    if (answer.status !== 200) {
      throw new Error(
        `threads.state answered ${answer.status}: ${JSON.stringify(answer.body)}`,
      );
    }
    const { at, ...state } = answer.body as ThreadStateAt;
    if (at === null) throw new Error("threads.state gave a page no mark.");
    this.state = state;
    this.held = at;
    this.shown.push(state);
  }

  /** Place what has arrived; read again where it says so. */
  async catchUp() {
    for (;;) {
      const heard = eventsOn(this.events, `thread/${this.threadId}`);
      if (this.next >= heard.length) return;
      const { item } = heard[this.next++]!;
      const place = placeThreadItem(this.held!, item);
      if (place === "reread") {
        this.rereads++;
        await this.read();
      } else if (place === "apply") {
        this.state = reduceThread(this.state, item as ThreadEvent);
        this.held = item.at;
        this.shown.push(this.state!);
      }
    }
  }

  /** Waits until the state is as `done` says, from what arrives on the topic. */
  async until(
    done: (state: ThreadState) => boolean,
    timeoutMs = 30_000,
  ): Promise<ThreadState> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await this.catchUp();
      if (this.state !== undefined && done(this.state)) return this.state;
      if (Date.now() > deadline) {
        throw new Error(
          `Not there in ${timeoutMs} ms: ${JSON.stringify(this.state)?.slice(0, 1500)}`,
        );
      }
      const seen = this.events.messages.length;
      await this.events
        .waitFor(
          (messages) => messages.length > seen,
          Math.min(1000, deadline - Date.now()),
        )
        .catch(() => undefined);
    }
  }
}

/** Every tool call of a thread, in order. */
export const toolsOf = (state: ThreadState): ToolPart[] =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "tool" ? [part] : [])),
  );

/** A thread that has come to rest with the agent's answer last. */
export const settled = (state: ThreadState) =>
  !state.busy &&
  state.status !== "working" &&
  state.messages.at(-1)?.role === "assistant";

/**
 * The key Do Code seals sign-ins and signs links with, as its backend derives it: from its app's
 * secret, which the platform derives from the key in its data folder (docs/protocol/2-calls.md,
 * "An app's secret").
 */
export function doCodeSecret(platformDataDir: string): string {
  const key = Buffer.from(
    readFileSync(join(platformDataDir, "app-secrets.key"), "utf8").trim(),
    "base64url",
  );
  const app = Buffer.from(
    hkdfSync("sha256", key, Buffer.alloc(0), "bb-box app secret\0do-code", 32),
  ).toString("base64url");
  return Buffer.from(hkdfSync("sha256", app, "", "do-code auth", 32)).toString(
    "base64url",
  );
}
