import { getThreadEventScopeTurnId, type ThreadEvent } from "@bb/domain";

export interface StoredOpenTurnRow {
  type: string;
  itemId: string | null;
  data: string;
}

interface ItemRecord {
  settled: boolean;
  storedText: Map<string, string>;
  replayedText: Map<string, string>;
  storedOutput: string;
  replayedOutput: string;
  outputCaughtUp: boolean;
  progress: Set<string>;
}

export interface ReplayLedger {
  readonly turnId: string;
  readonly clientRequestIds: readonly string[];
  readonly finished: boolean;
  itemIds(): { open: string[]; settled: string[] };
  admit(event: ThreadEvent): ThreadEvent | null;
}

const TEXT_STREAM_TYPES: ReadonlySet<string> = new Set([
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/fileChange/outputDelta",
]);

const PROGRESS_TYPES: ReadonlySet<string> = new Set([
  "item/toolCall/progress",
  "item/mcpToolCall/progress",
]);

function parseRow(row: StoredOpenTurnRow): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(row.data);
    return typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function itemIdOfRow(
  row: StoredOpenTurnRow,
  data: Record<string, unknown>,
): string | null {
  if (row.itemId !== null) {
    return row.itemId;
  }
  const item = data.item;
  if (typeof item === "object" && item !== null && "id" in item) {
    return typeof item.id === "string" ? item.id : null;
  }
  return typeof data.itemId === "string" ? data.itemId : null;
}

export function createReplayLedger(args: {
  turnId: string;
  rows: readonly StoredOpenTurnRow[];
}): ReplayLedger {
  const items = new Map<string, ItemRecord>();
  const clientRequestIds = new Set<string>();
  let finished = false;

  function recordFor(itemId: string): ItemRecord {
    const existing = items.get(itemId);
    if (existing !== undefined) {
      return existing;
    }
    const created: ItemRecord = {
      settled: false,
      storedText: new Map(),
      replayedText: new Map(),
      storedOutput: "",
      replayedOutput: "",
      outputCaughtUp: false,
      progress: new Set(),
    };
    items.set(itemId, created);
    return created;
  }

  for (const row of args.rows) {
    const data = parseRow(row);
    if (row.type === "turn/input/accepted") {
      if (typeof data.clientRequestId === "string") {
        clientRequestIds.add(data.clientRequestId);
      }
      continue;
    }
    const itemId = itemIdOfRow(row, data);
    if (itemId === null) {
      continue;
    }
    if (row.type === "item/started") {
      recordFor(itemId);
      continue;
    }
    if (row.type === "item/completed") {
      recordFor(itemId).settled = true;
      continue;
    }
    if (TEXT_STREAM_TYPES.has(row.type) && typeof data.delta === "string") {
      const record = recordFor(itemId);
      record.storedText.set(
        row.type,
        (record.storedText.get(row.type) ?? "") + data.delta,
      );
      continue;
    }
    if (
      row.type === "item/commandExecution/outputDelta" &&
      typeof data.delta === "string"
    ) {
      const record = recordFor(itemId);
      record.storedOutput =
        data.reset === true ? data.delta : record.storedOutput + data.delta;
      continue;
    }
    if (PROGRESS_TYPES.has(row.type) && typeof data.message === "string") {
      recordFor(itemId).progress.add(data.message);
    }
  }

  function admitText(
    event: Extract<ThreadEvent, { delta: string; itemId: string }>,
    record: ItemRecord,
  ): ThreadEvent | null {
    const stored = record.storedText.get(event.type) ?? "";
    const before = record.replayedText.get(event.type) ?? "";
    const after = before + event.delta;
    record.replayedText.set(event.type, after);
    if (before.length >= stored.length && before.startsWith(stored)) {
      return event;
    }
    if (stored.startsWith(after)) {
      return null;
    }
    if (after.startsWith(stored)) {
      return { ...event, delta: after.slice(stored.length) };
    }
    return null;
  }

  function admitOutput(
    event: Extract<ThreadEvent, { type: "item/commandExecution/outputDelta" }>,
    record: ItemRecord,
  ): ThreadEvent | null {
    const after =
      event.reset === true ? event.delta : record.replayedOutput + event.delta;
    record.replayedOutput = after;
    if (record.outputCaughtUp) {
      return event;
    }
    if (record.storedOutput.startsWith(after)) {
      return null;
    }
    record.outputCaughtUp = true;
    const { reset: _reset, ...rest } = event;
    if (after.startsWith(record.storedOutput)) {
      return { ...rest, delta: after.slice(record.storedOutput.length) };
    }
    return { ...rest, delta: after, reset: true };
  }

  return {
    turnId: args.turnId,
    clientRequestIds: [...clientRequestIds],

    get finished() {
      return finished;
    },

    itemIds() {
      const open: string[] = [];
      const settled: string[] = [];
      for (const [itemId, record] of items) {
        (record.settled ? settled : open).push(itemId);
      }
      return { open, settled };
    },

    admit(event) {
      if (finished) {
        return event;
      }
      const turnId =
        "scope" in event ? getThreadEventScopeTurnId(event.scope) : undefined;
      switch (event.type) {
        case "turn/started":
          return turnId === args.turnId ? null : event;
        case "turn/input/accepted":
          return turnId === args.turnId &&
            clientRequestIds.has(event.clientRequestId)
            ? null
            : event;
        case "turn/completed":
          if (turnId === args.turnId) {
            finished = true;
          }
          return event;
        case "item/started":
          return items.has(event.item.id) ? null : event;
        case "item/completed": {
          const record = items.get(event.item.id);
          if (record === undefined) {
            return event;
          }
          if (record.settled) {
            return null;
          }
          record.settled = true;
          return event;
        }
        case "item/commandExecution/outputDelta": {
          const record = items.get(event.itemId);
          if (record === undefined) {
            return event;
          }
          return record.settled ? null : admitOutput(event, record);
        }
        case "item/toolCall/progress":
        case "item/mcpToolCall/progress": {
          const record = items.get(event.itemId);
          if (record === undefined) {
            return event;
          }
          if (record.settled) {
            return null;
          }
          if (event.message === undefined) {
            return event;
          }
          if (record.progress.has(event.message)) {
            return null;
          }
          record.progress.add(event.message);
          return event;
        }
        case "item/agentMessage/delta":
        case "item/plan/delta":
        case "item/reasoning/summaryTextDelta":
        case "item/reasoning/textDelta":
        case "item/fileChange/outputDelta": {
          const record = items.get(event.itemId);
          if (record === undefined) {
            return event;
          }
          return record.settled ? null : admitText(event, record);
        }
        default:
          return event;
      }
    },
  };
}
