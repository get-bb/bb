/**
 * Talking to the Agents API the way a frame does, through a real platform started by the
 * platform's own test helpers.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
 * A `message` marked `cut` is read again (`messages.list` with `before: seq + 1, limit: 1`) and its
 * text taken even if its `rev` is the same. A gap throws, since the reader would have to read again.
 */
export const apply = async (
  page: Message[],
  events: Array<Record<string, any>>,
  readAgain?: (message: Message) => Promise<Message>,
) => {
  const messages = page.map((message) => ({ ...message }));
  for (const event of events) {
    const at = messages.findIndex(
      (message) => message.id === (event["message"]?.id ?? event["id"]),
    );
    if (event["type"] === "message") {
      let message = event["message"] as Message;
      if (event["cut"] === true) {
        if (readAgain === undefined)
          throw new Error(`${message.id} was cut; nothing reads it again.`);
        message = await readAgain(message);
      }
      const rev = at < 0 ? 0 : messages[at]!.rev;
      if (at < 0) messages.push({ ...message });
      else if (message.rev > rev || (event["cut"] === true && message.rev === rev)) {
        messages[at] = { ...message };
      }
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

/** Reads one message again, the way a reader does after a `cut` event. */
export const readAgain = (client: Client) => async (message: Message) => {
  const [again] = await client.messages(message.thread, message.seq + 1, 1);
  if (again?.id !== message.id) throw new Error(`${message.id} is not where it was.`);
  return again;
};

/**
 * Seeds a thread of the platform's Agents backend straight into its store: `count` messages,
 * every one answered (odd seqs from a member, "Seed", even ones the agent's replies). The thread
 * must exist and be empty. pi never sees these, so the model does not either.
 */
export const seedThread = (platform: Pick<Running, "dataDir">, thread: string, count: number) => {
  const db = new DatabaseSync(join(platform.dataDir, "apps", "agents", "agents.sqlite"), {
    timeout: 5000,
  });
  try {
    db.exec("begin immediate");
    const insert = db.prepare(
      `insert into messages (id, thread, seq, author_kind, author_id, author_name, text, state,
         rev, created_at, reply_to, answered) values (?, ?, ?, ?, ?, ?, ?, 'done', 1, ?, ?, 1)`,
    );
    const now = Date.now() - count * 1000;
    for (let seq = 1; seq <= count; seq++) {
      const member = seq % 2 === 1;
      insert.run(
        `m-seed-${thread}-${seq}`,
        thread,
        seq,
        member ? "member" : "agent",
        member ? "seed" : null,
        member ? "Seed" : null,
        member ? `Message ${seq}` : `You said: Message ${seq - 1}`,
        now + seq * 1000,
        member ? null : `m-seed-${thread}-${seq - 1}`,
      );
    }
    db.prepare("update threads set messages = ? where id = ?").run(count, thread);
    db.exec("commit");
  } finally {
    db.close();
  }
};

/**
 * The process id of the Agents backend a platform started: the one process below the platform's
 * own that runs in the app's folder and has no children (the platform's supervisor and its shell
 * sit between them). Read from /proc, so Linux only.
 */
export const backendPid = (platform: Pick<Running, "child">): number => {
  const folder = realpathSync(agentsApp);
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
