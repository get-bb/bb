import {
  listStoredEventRowsAtSequences,
  type DbConnection,
  type InlineOutputCharLimit,
} from "@bb/db";
import type { ThreadEvent, ThreadEventItem } from "@bb/domain";
import { parseStoredEvent } from "./thread-data.js";

type FinishedCall = Extract<
  ThreadEventItem,
  { type: "commandExecution" | "toolCall" }
>;

export function finishedCall(event: ThreadEvent): FinishedCall | null {
  if (event.type !== "item/completed") return null;
  const { item } = event;
  return item.type === "commandExecution" || item.type === "toolCall"
    ? item
    : null;
}

export function finishedCallOutput(item: FinishedCall): string | undefined {
  const output =
    item.type === "commandExecution" ? item.aggregatedOutput : item.result;
  return output === undefined || typeof output === "string"
    ? output
    : JSON.stringify(output);
}

export function readFinishedCallOutputs(
  db: DbConnection,
  args: {
    maxInlineOutputChars: InlineOutputCharLimit;
    sequences: readonly number[];
    threadId: string;
  },
): Map<number, string> {
  const outputs = new Map<number, string>();
  if (args.sequences.length === 0) return outputs;
  for (const row of listStoredEventRowsAtSequences(db, args)) {
    const item = finishedCall(parseStoredEvent(row));
    const output = item === null ? undefined : finishedCallOutput(item);
    if (output !== undefined) outputs.set(row.sequence, output);
  }
  return outputs;
}
