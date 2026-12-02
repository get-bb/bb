/**
 * Talking to Do Code the way its page does, through a real platform started by the platform's
 * own test helpers: calls with the frame token of Do Code's own frame, and a thread followed on
 * its `thread` topic from a read of `threads.state`.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  reduceThread,
  type ThreadEvent,
  type ThreadState,
  type ThreadStateAt,
  type ThreadTopicEvent,
  type ToolPart,
} from "@do-code/protocol";
import { type Events, isOpen, openEvents } from "../../../platform/test/events.ts";
import { appsDir, frameCall, type Person, type Running } from "../../../platform/test/platform.ts";

export const doCodeApp = fileURLToPath(new URL("..", import.meta.url));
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
      this.token = { value: await this.person.frameToken("do-code"), at: Date.now() };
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
    if (status !== 200) throw new Error(`${op} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  }

  /** One event connection, with nothing subscribed yet. */
  async events(): Promise<Events> {
    const events = await openEvents(this.platform.port, this.ws, await this.frameToken());
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    return events;
  }

  async subscribe(events: Events, topic: string) {
    return frameCall(this.platform.url, await this.frameToken(), `/api/w/${this.ws}/subscribe`, {
      connection: events.connection,
      topic: `${API}/${topic}`,
    });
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

/** The events of one topic on a connection, in order. */
export const eventsOn = (events: Events, topic: string) =>
  events.messages
    .filter((message) => message["topic"] === `${API}/${topic}`)
    .map((message) => ({
      position: message["position"] as string,
      event: message["event"] as ThreadTopicEvent,
    }));

/**
 * A thread as a page shows it: the state read with `threads.state`, and the events heard after
 * the position it was read at, applied in order. `reread` reads it again.
 */
export class View {
  state: ThreadState | undefined;
  /** How many of the topic's events have been looked at. */
  private next = 0;
  rereads = 0;
  constructor(
    readonly client: Client,
    readonly threadId: string,
    readonly events: Events,
  ) {}

  async read() {
    // As a page does: a backend that is starting again answers in a moment.
    let answer = await this.client.call("threads.state", { threadId: this.threadId });
    for (let tries = 0; answer.status >= 500 && tries < 60; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      answer = await this.client.call("threads.state", { threadId: this.threadId });
    }
    if (answer.status !== 200) {
      throw new Error(`threads.state answered ${answer.status}: ${JSON.stringify(answer.body)}`);
    }
    const at = answer.body as ThreadStateAt;
    const { position, ...state } = at;
    this.state = state;
    const heard = eventsOn(this.events, `thread/${this.threadId}`);
    const index = position === null ? -1 : heard.findIndex((one) => one.position === position);
    this.next = Math.max(this.next, index + 1);
  }

  /** Apply what has arrived; read again where it says so. */
  async catchUp() {
    for (;;) {
      const heard = eventsOn(this.events, `thread/${this.threadId}`);
      if (this.next >= heard.length) return;
      const { event } = heard[this.next++]!;
      if (event.type === "reread") {
        this.rereads++;
        await this.read();
      } else {
        this.state = reduceThread(this.state, event as ThreadEvent);
      }
    }
  }

  /** Waits until the state is as `done` says, from what arrives on the topic. */
  async until(done: (state: ThreadState) => boolean, timeoutMs = 30_000): Promise<ThreadState> {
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
        .waitFor((messages) => messages.length > seen, Math.min(1000, deadline - Date.now()))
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
  !state.busy && state.status !== "working" && state.messages.at(-1)?.role === "assistant";

/**
 * The process id of the Do Code backend a platform started: the one process below the
 * platform's own that runs in the app's folder and has no children of its own. Read from /proc,
 * so Linux only.
 */
export const backendPid = (platform: Pick<Running, "child">): number => {
  const folder = realpathSync(doCodeApp);
  const childrenOf = (pid: number) =>
    readdirSync(`/proc/${pid}/task`).flatMap((task) =>
      readFileSync(`/proc/${pid}/task/${task}/children`, "utf8")
        .split(" ")
        .filter((child) => child !== "")
        .map(Number),
    );
  const below: number[] = [];
  const walk = (pid: number) => {
    for (const child of childrenOf(pid)) {
      below.push(child);
      walk(child);
    }
  };
  walk(platform.child.pid!);
  const found = below.filter((pid) => {
    try {
      return realpathSync(`/proc/${pid}/cwd`) === folder && childrenOf(pid).length === 0;
    } catch {
      return false;
    }
  });
  if (found.length !== 1) throw new Error(`Expected one backend process, found ${found.length}.`);
  return found[0]!;
};
