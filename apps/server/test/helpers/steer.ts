import { textInput } from "./prompt-input.js";
import { api, storedRows, type StoredRow } from "./server-placed.js";
import type { TestAppHarness } from "./test-app.js";

export interface TimelineRow {
  kind: string;
  role?: string;
  text?: string;
  initiator?: string;
  systemMessageKind?: string;
  turnRequest?: { kind: string; status: string };
}

export interface NestedRow extends TimelineRow {
  children?: NestedRow[] | null;
}

export interface Timeline {
  rows: TimelineRow[];
  pendingSteers: TimelineRow[];
}

export interface QueuedMessage {
  id: string;
  updatedAt: number;
  content: { type: string; text?: string }[];
  state: string;
  waitingOn: { kind: string } | null;
}

export type SendResult =
  | { delivery: "sent"; messageSequence: number | null }
  | { delivery: "queued"; queuedMessage: QueuedMessage };

export function timeline(harness: TestAppHarness, threadId: string) {
  return api<Timeline>(harness, "GET", `/threads/${threadId}/timeline`);
}

export function sendAs(
  harness: TestAppHarness,
  threadId: string,
  mode: string,
  text: string,
) {
  return api<SendResult>(harness, "POST", `/threads/${threadId}/send`, {
    input: textInput(text),
    mode,
  });
}

export function queued(harness: TestAppHarness, threadId: string) {
  return api<QueuedMessage[]>(
    harness,
    "GET",
    `/threads/${threadId}/queued-messages`,
  );
}

export function textOf(message: QueuedMessage): string {
  return message.content.map((item) => item.text ?? "").join("");
}

export function requestOf(rows: StoredRow[], text: string): StoredRow {
  const row = rows.find(
    (candidate) =>
      candidate.type === "client/turn/requested" &&
      JSON.stringify(candidate.data.input).includes(text),
  );
  if (row === undefined) {
    throw new Error(`no request for "${text}" was stored`);
  }
  return row;
}

export function acceptedAt(rows: StoredRow[], requestId: unknown): number[] {
  return rows.flatMap((row, index) =>
    row.type === "turn/input/accepted" && row.data.clientRequestId === requestId
      ? [index]
      : [],
  );
}

export function completedAt(
  rows: StoredRow[],
  matches: (item: Record<string, unknown>) => boolean,
): number {
  return rows.findIndex(
    (row) =>
      row.type === "item/completed" &&
      matches(row.data.item as Record<string, unknown>),
  );
}

export function userTexts(view: Timeline): string[] {
  return view.rows
    .filter((row) => row.kind === "conversation" && row.role === "user")
    .map((row) => String(row.text));
}

export function toolRunning(
  harness: TestAppHarness,
  threadId: string,
): boolean {
  return storedRows(harness, threadId).some(
    (row) =>
      row.type === "item/toolCall/progress" &&
      String(row.data.message).startsWith("waited 1s"),
  );
}
