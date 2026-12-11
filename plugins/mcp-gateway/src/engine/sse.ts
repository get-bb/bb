export const MAX_EVENT_CHARS = 8 * 1024 * 1024;

export class EventTooLargeError extends Error {
  constructor(serverName: string) {
    super(
      `${serverName} sent an event larger than 8 MB, so bb stopped reading its reply`,
    );
    this.name = "EventTooLargeError";
  }
}

export interface StreamEvent {
  text: string;
  end: string;
}

export interface EventSplitter {
  push(text: string): StreamEvent[];
  rest(): string;
}

const LINE_BREAK = /[\r\n]/gu;

export function createEventSplitter(
  serverName: string,
  maxChars: number = MAX_EVENT_CHARS,
): EventSplitter {
  let parts: string[] = [];
  let size = 0;
  let lineEmpty = true;
  let lastBreak = -1;
  let held = "";
  return {
    push(input) {
      let text = held + input;
      held = "";
      if (text.endsWith("\r")) {
        held = "\r";
        text = text.slice(0, -1);
      }
      const events: StreamEvent[] = [];
      let from = 0;
      let at = 0;
      while (at < text.length) {
        LINE_BREAK.lastIndex = at;
        const found = LINE_BREAK.exec(text);
        if (found === null) {
          lineEmpty = false;
          break;
        }
        const index = found.index;
        if (index > at) lineEmpty = false;
        const after =
          text.charCodeAt(index) === 13 && text.charCodeAt(index + 1) === 10
            ? index + 2
            : index + 1;
        const offset = size + index - from;
        if (lineEmpty) {
          const buffer = parts.join("") + text.slice(from, after);
          const cut = lastBreak === -1 ? offset : lastBreak;
          events.push({ text: buffer.slice(0, cut), end: buffer.slice(cut) });
          parts = [];
          size = 0;
          from = after;
          lastBreak = -1;
        } else {
          lastBreak = offset;
        }
        lineEmpty = true;
        at = after;
      }
      if (from < text.length) {
        parts.push(text.slice(from));
        size += text.length - from;
      }
      if (size + held.length > maxChars)
        throw new EventTooLargeError(serverName);
      return events;
    },
    rest() {
      return parts.join("") + held;
    },
  };
}

export function eventData(event: string): string {
  return event
    .split(/\r\n|\r|\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
}

export function normalizedEvents(
  serverName: string,
  maxChars: number = MAX_EVENT_CHARS,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const splitter = createEventSplitter(serverName, maxChars);
  let afterCarriage = false;
  const normalized = (text: string): string => {
    if (text === "") return "";
    const rest = afterCarriage && text.startsWith("\n") ? text.slice(1) : text;
    afterCarriage = text.endsWith("\r");
    return rest.replace(/\r\n?/gu, "\n");
  };
  return new TransformStream({
    transform(chunk, controller) {
      const text = normalized(decoder.decode(chunk, { stream: true }));
      splitter.push(text);
      if (text !== "") controller.enqueue(encoder.encode(text));
    },
    flush(controller) {
      const text = normalized(decoder.decode());
      splitter.push(text);
      const end = splitter.rest() === "" ? "" : "\n\n";
      if (text + end !== "") controller.enqueue(encoder.encode(text + end));
    },
  });
}
