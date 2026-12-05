import type { ActorHost } from "@bb-box/agents-runtime";
import type { GenerationHooks } from "@earendil-works/pi-durable";

/** One message of a request to the model, as a `beforeRequest` hook is given it. */
export type SentMessage = Parameters<
  GenerationHooks["beforeRequest"]
>[0]["messages"][number];

/**
 * How much of what a thread has seen as pictures one request to the model carries.
 *
 * A request is built in the thread's actor, in the server's own memory, and building one copies
 * every picture in it a few times over (its stored entry, the request's messages, the body as
 * text and as bytes). A thread that had read 42 screenshots, some 31 MB as base64, once could no
 * longer make a request at all: its memory ran out each time, and the run was taken up again. Providers refuse a request past a
 * size and a number of pictures of their own as well (Anthropic: 32 MB, 100 pictures).
 *
 * So past `highBytes` (or `highCount` pictures), the oldest pictures are left out until what is
 * left is under `lowBytes` (and `lowCount`). What is left out depends only on the order the
 * pictures came in, and grows only: a request starts the same as the one before it until the next
 * time a picture pushes it over, so a provider's prompt cache is only spent then, and not on every
 * request. The words around a picture, and what the model said of it, all stay.
 */
export type ImageLimits = {
  readonly highBytes: number;
  readonly lowBytes: number;
  readonly highCount: number;
  readonly lowCount: number;
};

export const IMAGE_LIMITS: ImageLimits = {
  highBytes: 12_000_000,
  lowBytes: 4_000_000,
  highCount: 80,
  lowCount: 40,
};

type Content = { type: string; data?: unknown; mimeType?: unknown };

/** Where a picture is: which message, which block of it, and how much of the request it is. */
type Picture = { message: number; block: number; size: number };

function pictures(messages: readonly SentMessage[]): Picture[] {
  const found: Picture[] = [];
  messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "toolResult") return;
    const content: unknown = message.content;
    if (!Array.isArray(content)) return;
    content.forEach((block: Content, at) => {
      if (block.type === "image" && typeof block.data === "string") {
        found.push({ message: index, block: at, size: block.data.length });
      }
    });
  });
  return found;
}

/**
 * How many of the oldest pictures are left out. Walked in order, as if each request had been
 * decided when its newest picture came in: the answer for a conversation is the answer for every
 * earlier part of it, or more. The newest picture is never left out.
 */
export function picturesLeftOut(
  sizes: readonly number[],
  limits: ImageLimits = IMAGE_LIMITS,
) {
  let from = 0;
  let bytes = 0;
  for (let index = 0; index < sizes.length; index++) {
    bytes += sizes[index]!;
    if (bytes <= limits.highBytes && index - from + 1 <= limits.highCount)
      continue;
    while (
      from < index &&
      (bytes > limits.lowBytes || index - from + 1 > limits.lowCount)
    ) {
      bytes -= sizes[from]!;
      from++;
    }
  }
  return from;
}

/** What the model reads where a picture was left out. */
export function leftOutText(mimeType: unknown, size: number): string {
  const kind =
    typeof mimeType === "string" && mimeType.length > 0 ? `${mimeType}, ` : "";
  const megabytes = ((size * 3) / 4 / 1_000_000).toFixed(1);
  return (
    `[A picture (${kind}${megabytes} MB) was here. It is left out of this request to keep the ` +
    "request small; what was said about it still stands. Read the file again to see it.]"
  );
}

/** The messages with their oldest pictures left out, or the same array when none need be. */
export function keepPicturesSmall(
  messages: readonly SentMessage[],
  limits: ImageLimits = IMAGE_LIMITS,
): readonly SentMessage[] {
  const found = pictures(messages);
  const leftOut = picturesLeftOut(
    found.map((picture) => picture.size),
    limits,
  );
  if (leftOut === 0) return messages;
  const dropped = new Map<number, Set<number>>();
  for (const picture of found.slice(0, leftOut)) {
    const blocks = dropped.get(picture.message) ?? new Set<number>();
    blocks.add(picture.block);
    dropped.set(picture.message, blocks);
  }
  return messages.map((message, index) => {
    const blocks = dropped.get(index);
    if (blocks === undefined) return message;
    const content = (message.content as Content[]).map((block, at) =>
      blocks.has(at)
        ? {
            type: "text" as const,
            text: leftOutText(block.mimeType, String(block.data).length),
          }
        : block,
    );
    return { ...message, content } as SentMessage;
  });
}

/**
 * The messages with the tools that are switched off for the thread (`withheld`) left out of what
 * each system message adds, or the same array when none are. The conversation still has those
 * tools, so a call to one reaches the tool hooks, where its rule refuses it.
 */
export function withholdTools(
  messages: readonly SentMessage[],
  withheld: readonly string[],
): readonly SentMessage[] {
  if (withheld.length === 0) return messages;
  let changed = false;
  const shaped = messages.map((message) => {
    if (
      message.role !== "system" ||
      message.toolsAdded?.some((tool) => withheld.includes(tool.name)) !== true
    ) {
      return message;
    }
    changed = true;
    return {
      ...message,
      toolsAdded: message.toolsAdded.filter(
        (tool) => !withheld.includes(tool.name),
      ),
    };
  });
  return changed ? shaped : messages;
}

/**
 * What a thread's request to the model carries, from its context: the tools switched off for it
 * left out, then its oldest pictures past the limits. Every change the thread makes to a request
 * belongs here and nowhere else. The summary an idle compaction asks for (`idle-compaction.ts`)
 * is shaped by the same function, so that it starts as the thread's last request did and is read
 * from the provider's cache; a change made anywhere else (another `beforeRequest` hook, a
 * plugin's included) would make the two differ, and that cache would not be read.
 */
export function shapeRequest(
  messages: readonly SentMessage[],
  withheld: readonly string[],
  limits: ImageLimits = IMAGE_LIMITS,
): readonly SentMessage[] {
  return keepPicturesSmall(withholdTools(messages, withheld), limits);
}

/**
 * How many times one request to the model may be started without coming to an answer of any kind
 * (a reply, or a provider's error) before the run is ended instead. A request that is cut off
 * with its actor, by a deploy or a reset, is started again when the run is taken up, and that is
 * right once or twice. A request that takes its actor down each time, as one too large for the
 * server's memory does, would be started again forever, and the thread would say it is working
 * for as long as anybody let it, spending a request's worth of the person's model each time.
 */
export const REQUEST_TRIES = 3;

/** What the run says when it was ended for that. */
export const CUT_OFF_TEXT =
  "This run was ended: its request to the model was cut off several times before it could be " +
  "sent, which happens when what the thread holds is too large for the server. Send a message " +
  "to try again, or start a new thread if it happens again.";

/** Whether a request that is starting should be started, from how many times it has been. */
export function shouldStart(
  starts: number,
  tries: number = REQUEST_TRIES,
): boolean {
  return starts <= tries;
}

/**
 * How many times the request a generation task is making has been started, kept in the thread's
 * own store so that a new actor has it. One row: a thread makes one request at a time, and a
 * request by another task starts the count again.
 */
export class RequestStarts {
  readonly #sql: ActorHost["sql"];
  #ready: Promise<void> | undefined;

  constructor(sql: ActorHost["sql"]) {
    this.#sql = sql;
  }

  #open(): Promise<void> {
    this.#ready ??= this.#sql
      .run(
        `CREATE TABLE IF NOT EXISTS agents_request_starts (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          task_id TEXT NOT NULL,
          starts INTEGER NOT NULL
        ) STRICT`,
      )
      .then(() => undefined);
    this.#ready.catch(() => {
      this.#ready = undefined;
    });
    return this.#ready;
  }

  /** Count a start of the request `taskId` is making, and say how many there have been. */
  async start(taskId: string): Promise<number> {
    await this.#open();
    const row = await this.#sql.get<{ task_id: string; starts: number }>(
      "SELECT task_id, starts FROM agents_request_starts WHERE id = 1",
    );
    const starts = row?.task_id === taskId ? row.starts + 1 : 1;
    await this.#sql.run(
      `INSERT INTO agents_request_starts (id, task_id, starts) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET task_id = excluded.task_id, starts = excluded.starts`,
      taskId,
      starts,
    );
    return starts;
  }

  /** The request came to an answer, or will not be made again: the next one starts from none. */
  async clear(): Promise<void> {
    await this.#open();
    await this.#sql.run("DELETE FROM agents_request_starts WHERE id = 1");
  }
}
