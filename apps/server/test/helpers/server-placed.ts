import { eq } from "drizzle-orm";
import { events } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { textInput } from "./prompt-input.js";
import type { TestAppHarness } from "./test-app.js";

export interface ThreadBody {
  id: string;
  status: string;
  environmentId: string | null;
  projectId: string;
  providerId: string;
}

export interface StoredRow {
  type: string;
  turnId: string | null;
  itemId: string | null;
  data: Record<string, unknown>;
}

export function storedRows(
  harness: TestAppHarness,
  threadId: string,
): StoredRow[] {
  return harness.db
    .select({
      type: events.type,
      turnId: events.turnId,
      itemId: events.itemId,
      data: events.data,
    })
    .from(events)
    .where(eq(events.threadId, threadId))
    .orderBy(events.sequence)
    .all()
    .map((row) => ({
      type: row.type,
      turnId: row.turnId,
      itemId: row.itemId,
      data: JSON.parse(row.data) as Record<string, unknown>,
    }));
}

export function storedTypes(
  harness: TestAppHarness,
  threadId: string,
): string[] {
  return storedRows(harness, threadId).map((row) => row.type);
}

export async function waitFor<T>(
  what: string,
  read: () =>
    | T
    | null
    | undefined
    | false
    | Promise<T | null | undefined | false>,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((done) => setTimeout(done, 10));
  }
}

export async function api<T>(
  harness: TestAppHarness,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await harness.app.request(`/api/v1${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status}: ${text}`);
  }
  return JSON.parse(text) as T;
}

export function getThread(harness: TestAppHarness, threadId: string) {
  return api<ThreadBody>(harness, "GET", `/threads/${threadId}`);
}

export async function timelineText(
  harness: TestAppHarness,
  threadId: string,
): Promise<string> {
  return JSON.stringify(
    await api<unknown>(harness, "GET", `/threads/${threadId}/timeline`),
  );
}

export function createServerPlacedThread(
  harness: TestAppHarness,
  providerId: string,
  prompt: string,
  extra: Record<string, unknown> = {},
) {
  return api<ThreadBody>(harness, "POST", "/threads", {
    origin: "app",
    projectId: PERSONAL_PROJECT_ID,
    providerId,
    input: textInput(prompt),
    environment: { type: "project-default" },
    ...extra,
  });
}

export function send(
  harness: TestAppHarness,
  threadId: string,
  prompt: string,
) {
  return api<{ delivery: string }>(
    harness,
    "POST",
    `/threads/${threadId}/send`,
    {
      input: textInput(prompt),
      mode: "auto",
    },
  );
}

export function sendClearCommand(harness: TestAppHarness, threadId: string) {
  return api<{ delivery: string; messageSequence: number | null }>(
    harness,
    "POST",
    `/threads/${threadId}/send`,
    {
      input: [
        {
          type: "text",
          text: "/clear",
          mentions: [
            {
              start: 0,
              end: "/clear".length,
              resource: {
                kind: "command",
                trigger: "/",
                name: "clear",
                source: "command",
                origin: "builtin",
                label: "clear",
                argumentHint: null,
              },
            },
          ],
        },
      ],
      mode: "auto",
    },
  );
}

export function contextClears(
  harness: TestAppHarness,
  threadId: string,
): number {
  return storedRows(harness, threadId).filter(
    (row) =>
      row.type === "system/operation" &&
      row.data.operation === "context_clear" &&
      row.data.status === "completed",
  ).length;
}

export function waitForStatus(
  harness: TestAppHarness,
  threadId: string,
  status: string,
  timeoutMs?: number,
) {
  return waitFor(
    `thread ${threadId} to be ${status}`,
    async () => {
      const thread = await getThread(harness, threadId);
      return thread.status === status ? thread : null;
    },
    timeoutMs,
  );
}

export function waitForTimeline(
  harness: TestAppHarness,
  threadId: string,
  text: string,
  timeoutMs?: number,
) {
  return waitFor(
    `"${text}" in the timeline`,
    async () => (await timelineText(harness, threadId)).includes(text),
    timeoutMs,
  );
}

export function completedTurns(
  harness: TestAppHarness,
  threadId: string,
): string[] {
  return storedRows(harness, threadId)
    .filter((row) => row.type === "turn/completed")
    .map((row) => String(row.data.status));
}
