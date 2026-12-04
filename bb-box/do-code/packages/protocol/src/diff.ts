import type {
  ChatEvent,
  ChatMessage,
  ChatState,
  Json,
  MessagePart,
  ToolPart,
} from "./chat.ts";

/**
 * Structural equality of JSON-shaped values. A key whose value is undefined counts as absent.
 * The server compares every message of a chat with this on each change it streams, so it walks
 * the values without building arrays or closures along the way.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  )
    return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) {
      if (!jsonEqual(a[index], b[index])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let count = 0;
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue;
    const value = left[key];
    if (value === undefined) continue;
    if (!jsonEqual(value, right[key])) return false;
    count++;
  }
  for (const key in right) {
    if (Object.hasOwn(right, key) && right[key] !== undefined) count--;
  }
  return count === 0;
}

const isLive = (id: string) => id.startsWith("live:");

function sameToolCall(a: ToolPart, b: ToolPart): boolean {
  return (
    a.toolCallId === b.toolCallId &&
    a.name === b.name &&
    jsonEqual(a.args, b.args)
  );
}

function diffPart(
  messageId: string,
  index: number,
  before: MessagePart | undefined,
  after: MessagePart,
): ChatEvent[] {
  if (before === undefined)
    return [{ type: "part", messageId, index, part: after }];
  if (jsonEqual(before, after)) return [];
  if (
    (before.type === "text" && after.type === "text") ||
    (before.type === "thinking" && after.type === "thinking")
  ) {
    if (after.text.startsWith(before.text)) {
      return [
        {
          type: "delta",
          messageId,
          index,
          text: after.text.slice(before.text.length),
        },
      ];
    }
  }
  if (
    before.type === "tool" &&
    after.type === "tool" &&
    sameToolCall(before, after)
  ) {
    // A tool event can change output and details but not clear them; replace the part for that.
    const cleared =
      (before.output !== undefined && after.output === undefined) ||
      (before.details !== undefined && after.details === undefined);
    // Nor can it say when the call began and ended, which is known once it has.
    const timed =
      before.startedAt !== after.startedAt ||
      before.endedAt !== after.endedAt ||
      before.aborted !== after.aborted;
    if (!cleared && !timed) {
      const event: Extract<ChatEvent, { type: "tool" }> = {
        type: "tool",
        toolCallId: after.toolCallId,
      };
      if (before.status !== after.status) event.status = after.status;
      if (before.output !== after.output) {
        const previous = before.output ?? "";
        const current = after.output ?? "";
        event.output = current.startsWith(previous)
          ? { append: current.slice(previous.length) }
          : { set: current };
      }
      if (!jsonEqual(before.details, after.details))
        event.details = after.details as Json;
      return [event];
    }
  }
  return [{ type: "part", messageId, index, part: after }];
}

function diffMessage(before: ChatMessage, after: ChatMessage): ChatEvent[] {
  if (jsonEqual(before, after)) return [];
  const sameEnvelope =
    before.role === after.role &&
    before.status === after.status &&
    before.error === after.error &&
    before.createdAt === after.createdAt &&
    before.endedAt === after.endedAt &&
    before.errorClass === after.errorClass &&
    before.clientId === after.clientId &&
    before.intent === after.intent &&
    before.wake === after.wake &&
    before.queuedAt === after.queuedAt &&
    before.model === after.model;
  if (!sameEnvelope || after.parts.length < before.parts.length) {
    return [{ type: "message", message: after }];
  }
  return after.parts.flatMap((part, index) =>
    diffPart(after.id, index, before.parts[index], part),
  );
}

/**
 * Events that turn `before` into `after` under `reduceChat`.
 *
 * Covers what a chat does while it runs: messages change in place, new ones are appended, and a
 * live message gives way to its final entry. Anything else, such as a reset or compaction dropping
 * messages, is sent as one `snapshot`.
 */
export function diffChat(before: ChatState, after: ChatState): ChatEvent[] {
  const events = diffMessages(before.messages, after.messages);
  if (events === undefined) return [{ type: "snapshot", state: after }];
  if (before.busy !== after.busy)
    events.push({ type: "busy", busy: after.busy });
  if (!jsonEqual(before.queued, after.queued))
    events.push({ type: "queued", queued: after.queued });
  if (!jsonEqual(before.usage, after.usage))
    events.push({ type: "usage", usage: after.usage });
  return events;
}

/**
 * The message events of `diffChat`, or undefined where it sends a snapshot.
 *
 * The server hands back the same object for a message that has not changed, and a running chat
 * changes at its end, so the leading run of identical messages is skipped by identity: those are
 * kept, in place, with nothing to say. Only the messages after that run are looked at.
 */
function diffMessages(
  before: readonly ChatMessage[],
  after: readonly ChatMessage[],
): ChatEvent[] | undefined {
  let same = 0;
  const shortest = Math.min(before.length, after.length);
  while (same < shortest && before[same] === after[same]) same++;

  const afterIds = new Set<string>();
  for (let index = same; index < after.length; index++)
    afterIds.add(after[index]!.id);
  // Whether `after` has a message with this id: one after the identical run, else one in it.
  const inAfter = (id: string) => {
    if (afterIds.has(id)) return true;
    for (let index = 0; index < same; index++)
      if (after[index]!.id === id) return true;
    return false;
  };
  const removed: ChatMessage[] = [];
  const kept: ChatMessage[] = [];
  for (let index = same; index < before.length; index++) {
    const message = before[index]!;
    if (inAfter(message.id)) kept.push(message);
    else removed.push(message);
  }
  if (
    removed.length > 1 ||
    (removed[0] !== undefined && !isLive(removed[0].id))
  )
    return undefined;

  const events: ChatEvent[] = [];
  for (let index = 0; index < kept.length; index++) {
    const message = kept[index]!;
    const counterpart = after[same + index];
    // Kept messages must still lead the list, in order; appended ones follow.
    if (counterpart?.id !== message.id) return undefined;
    events.push(...diffMessage(message, counterpart));
  }
  const firstAdded = same + kept.length;
  if (removed[0] !== undefined && firstAdded >= after.length) return undefined;
  for (let index = firstAdded; index < after.length; index++) {
    const message = after[index]!;
    events.push(
      index === firstAdded && removed[0] !== undefined
        ? { type: "message", message, replaces: removed[0].id }
        : { type: "message", message },
    );
  }
  return events;
}
