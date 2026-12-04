import type { Location } from "./backends.js";
import type { TelemetryBatch } from "./batch.js";

const INSERT_QUERY = "INSERT INTO telemetry.events FORMAT JSONEachRow";
const INSERT_TIMEOUT_MS = 10_000;
const MAX_RETRY_MESSAGE_BYTES = 96 * 1024;
const MAX_RETRY_SEND_BYTES = 192 * 1024;
const MAX_RETRY_SEND_MESSAGES = 100;

type Log = (message: string, details: Record<string, unknown>) => void;

export interface EventStore {
  insert(rows: string): Promise<void>;
}

export interface EventMirror {
  write(batch: TelemetryBatch, location: Location): Promise<void>;
}

export interface RetryQueue {
  sendBatch(messages: Iterable<{ body: string }>): Promise<unknown>;
}

export interface RetryBatch {
  messages: readonly { body: string }[];
  ackAll(): void;
  retryAll(): void;
}

export interface ClickHouseStoreOptions {
  url: string;
  user: string;
  password: string;
  fetch: typeof fetch;
}

export function clickHouseRows(
  batch: TelemetryBatch,
  location: Location,
): string[] {
  const common = JSON.stringify(batch.common);
  return batch.events.map((event) =>
    JSON.stringify({
      id: event.id,
      install_id: batch.installId,
      event: event.name,
      timestamp: event.timestamp,
      common,
      properties: JSON.stringify(event.properties),
      country_code: location.countryCode ?? "",
      region_code: location.regionCode ?? "",
      region: location.region ?? "",
      city: location.city ?? "",
      continent: location.continent ?? "",
      timezone: location.timezone ?? "",
    }),
  );
}

export function createClickHouseStore(
  options: ClickHouseStoreOptions,
): EventStore {
  const url = new URL(options.url);
  url.searchParams.set("query", INSERT_QUERY);
  return {
    async insert(rows) {
      const response = await options.fetch(url.toString(), {
        method: "POST",
        headers: {
          "content-type": "application/x-ndjson",
          "x-clickhouse-user": options.user,
          "x-clickhouse-key": options.password,
        },
        body: rows,
        signal: AbortSignal.timeout(INSERT_TIMEOUT_MS),
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(
          `ClickHouse answered ${response.status}: ${text.slice(0, 300)}`,
        );
      }
    },
  };
}

interface RetryMessage {
  body: string;
  bytes: number;
}

function packRows(rows: string[]): RetryMessage[] {
  const encoder = new TextEncoder();
  const messages: RetryMessage[] = [];
  let lines: string[] = [];
  let bytes = 0;
  for (const row of rows) {
    const rowBytes = encoder.encode(row).length + 1;
    if (lines.length > 0 && bytes + rowBytes > MAX_RETRY_MESSAGE_BYTES) {
      messages.push({ body: lines.join("\n"), bytes });
      lines = [];
      bytes = 0;
    }
    lines.push(row);
    bytes += rowBytes;
  }
  if (lines.length > 0) messages.push({ body: lines.join("\n"), bytes });
  return messages;
}

async function queueRows(queue: RetryQueue, rows: string[]): Promise<void> {
  let group: { body: string }[] = [];
  let bytes = 0;
  for (const message of packRows(rows)) {
    if (
      group.length > 0 &&
      (group.length >= MAX_RETRY_SEND_MESSAGES ||
        bytes + message.bytes > MAX_RETRY_SEND_BYTES)
    ) {
      await queue.sendBatch(group);
      group = [];
      bytes = 0;
    }
    group.push({ body: message.body });
    bytes += message.bytes;
  }
  if (group.length > 0) await queue.sendBatch(group);
}

export function createClickHouseMirror(deps: {
  store: EventStore;
  retryQueue: RetryQueue | null;
  log: Log;
}): EventMirror {
  return {
    async write(batch, location) {
      const rows = clickHouseRows(batch, location);
      if (rows.length === 0) return;
      try {
        await deps.store.insert(rows.join("\n"));
        return;
      } catch (error) {
        if (deps.retryQueue === null) {
          deps.log("dropped events ClickHouse did not take", {
            events: rows.length,
            error: String(error),
          });
          return;
        }
        try {
          await queueRows(deps.retryQueue, rows);
          deps.log("queued events ClickHouse did not take", {
            events: rows.length,
            error: String(error),
          });
        } catch (queueError) {
          deps.log("dropped events ClickHouse did not take", {
            events: rows.length,
            error: String(error),
            queueError: String(queueError),
          });
        }
      }
    },
  };
}

export async function drainRetryBatch(
  batch: RetryBatch,
  deps: { store: EventStore; log: Log },
): Promise<void> {
  try {
    await deps.store.insert(
      batch.messages.map((message) => message.body).join("\n"),
    );
    batch.ackAll();
  } catch (error) {
    deps.log("ClickHouse is still not taking queued events", {
      messages: batch.messages.length,
      error: String(error),
    });
    batch.retryAll();
  }
}
