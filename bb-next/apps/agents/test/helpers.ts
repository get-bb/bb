/**
 * Talking to the Agents API the way a frame does, through a real platform started by the
 * platform's own test helpers.
 */
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { type Events, isOpen, openEvents } from "../../../platform/test/events.ts";
import { appsDir, frameCall, type Person, type Running } from "../../../platform/test/platform.ts";
import type { Message } from "../src/store.ts";

export const agentsApp = fileURLToPath(new URL("..", import.meta.url));
export const callerApp = fileURLToPath(new URL("./fixtures/caller", import.meta.url));
export const agentsApps = () => appsDir(agentsApp, callerApp);
/** Every test uses the echo model, whatever this machine's environment holds. */
export const echoEnv = { ANTHROPIC_API_KEY: "" };

export const requestId = () => `r-${randomBytes(8).toString("hex")}`;

/** One member's frame in the `caller` app, which uses `app.bb.agents`. */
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
      this.token = { value: await this.person.frameToken("caller"), at: Date.now() };
    }
    return this.token.value;
  }

  async call(op: string, input: unknown) {
    return frameCall(
      this.platform.url,
      await this.frameToken(),
      `/api/w/${this.ws}/app.bb.agents/${op}`,
      input,
    );
  }

  /** The answer of a call that must succeed. */
  async ok(op: string, input: unknown) {
    const { status, body } = await this.call(op, input);
    if (status !== 200) throw new Error(`${op} answered ${status}: ${JSON.stringify(body)}`);
    return body;
  }

  createThread(title?: string) {
    return this.ok("threads.create", {
      ...(title === undefined ? {} : { title }),
      requestId: requestId(),
    });
  }

  async send(thread: string, text: string): Promise<Message> {
    return (await this.ok("messages.send", { thread, text, requestId: requestId() })).message;
  }

  async messages(thread: string, before?: number, limit?: number): Promise<Message[]> {
    return (
      await this.ok("messages.list", {
        thread,
        ...(before === undefined ? {} : { before }),
        ...(limit === undefined ? {} : { limit }),
      })
    ).messages;
  }

  /** Waits until the agent has answered everything in the thread. */
  async idle(thread: string, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const header = await this.ok("threads.get", { thread });
      if (header.state === "idle") return header;
      if (Date.now() > deadline) throw new Error(`Thread ${thread} is still working.`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** One event connection, subscribed to these topics of `app.bb.agents`. */
  async subscribe(...topics: string[]): Promise<Events> {
    const events = await openEvents(this.platform.port, this.ws, await this.frameToken());
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    for (const topic of topics) {
      const { status, body } = await frameCall(
        this.platform.url,
        await this.frameToken(),
        `/api/w/${this.ws}/subscribe`,
        { connection: events.connection, topic: `app.bb.agents/${topic}` },
      );
      if (status !== 200) throw new Error(`subscribe ${topic}: ${JSON.stringify(body)}`);
    }
    return events;
  }
}

/** The events on one topic of `app.bb.agents`, in order. */
export const eventsOn = (events: Events, topic: string) =>
  events.messages
    .filter((message) => message["topic"] === `app.bb.agents/${topic}`)
    .map((message) => message["event"] as Record<string, any>);

/**
 * What a reader does with `thread` events on top of a page it read: a `message` replaces what it
 * has when its `rev` is higher (or is added), a `text` is appended when its `rev` is the next one.
 * A gap throws, since the reader would have to read again.
 */
export const apply = (page: Message[], events: Array<Record<string, any>>) => {
  const messages = page.map((message) => ({ ...message }));
  for (const event of events) {
    const at = messages.findIndex(
      (message) => message.id === (event["message"]?.id ?? event["id"]),
    );
    if (event["type"] === "message") {
      const message = event["message"] as Message;
      if (at < 0) messages.push({ ...message });
      else if (message.rev > messages[at]!.rev) messages[at] = { ...message };
    } else if (event["type"] === "text") {
      if (at < 0) throw new Error(`A piece of ${event["id"]}, which the reader does not have.`);
      const message = messages[at]!;
      if (event["rev"] === message.rev + 1) {
        message.text += event["text"];
        message.rev = event["rev"];
      } else if (event["rev"] > message.rev + 1) {
        throw new Error(`A gap in ${message.id}: at ${message.rev}, got ${event["rev"]}.`);
      }
    }
  }
  return messages.sort((a, b) => a.seq - b.seq);
};
