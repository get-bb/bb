import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Telemetry waiting to be sent, kept in its own file in the data directory
// rather than bb.db so analytics never adds load to the main database.
export const TELEMETRY_OUTBOX_FILE_NAME = "telemetry-outbox.json";

const MAX_QUEUED_EVENTS = 1000;
const MAX_BATCH_EVENTS = 500;
const COUNTED_EVENT_NAMES: ReadonlySet<string> = new Set([
  "thread_created",
  "user_message_sent",
]);

export type TelemetryPropertyValue = string | number | boolean | null;

export interface TelemetryWireEvent {
  /** Stable across retries, so a batch resent after a crash is not counted twice. */
  id: string;
  name: string;
  timestamp: string;
  properties: Record<string, TelemetryPropertyValue>;
}

export type TelemetryCountField = "threads_created" | "messages_sent";

interface DailyCount {
  day: string;
  provider: string;
  initiator: string | null;
  threads_created: number;
  messages_sent: number;
}

interface OutboxFile {
  version: 1;
  counts: DailyCount[];
  queue: TelemetryWireEvent[];
  inflight: TelemetryWireEvent[] | null;
}

function countKey(day: string, provider: string, initiator: string | null) {
  return `${day}\u0000${provider}\u0000${initiator ?? ""}`;
}

function isOutboxFile(value: unknown): value is OutboxFile {
  if (typeof value !== "object" || value === null) return false;
  const file = value as Partial<OutboxFile>;
  return (
    file.version === 1 &&
    Array.isArray(file.counts) &&
    Array.isArray(file.queue) &&
    (file.inflight === null || Array.isArray(file.inflight))
  );
}

// The event name and properties do not say how long a bucket is, so the
// bucket can change (to hours, say) without breaking charts: summing
// `messages_sent` per day stays right either way.
function usageCountsEvent(count: DailyCount): TelemetryWireEvent {
  const periodStart = `${count.day}T00:00:00.000Z`;
  return {
    id: randomUUID(),
    name: "usage_counts",
    // The start of the bucket, so the counts land on the period they cover
    // whenever they are sent.
    timestamp: periodStart,
    properties: {
      period: "day",
      period_start: periodStart,
      provider: count.provider,
      ...(count.initiator === null ? {} : { initiator: count.initiator }),
      threads_created: count.threads_created,
      messages_sent: count.messages_sent,
    },
  };
}

/**
 * Discrete events queued for the next batch, plus per-day counts of threads
 * and messages that go out as one `usage_counts` event per day, provider and
 * initiator. Lives in memory; `persist` writes it to disk.
 */
export class TelemetryOutbox {
  private readonly path: string;
  private counts = new Map<string, DailyCount>();
  private queue: TelemetryWireEvent[] = [];
  private inflight: TelemetryWireEvent[] | null = null;
  private dirty = false;

  private constructor(dataDir: string) {
    this.path = join(dataDir, TELEMETRY_OUTBOX_FILE_NAME);
  }

  static async load(dataDir: string): Promise<TelemetryOutbox> {
    const outbox = new TelemetryOutbox(dataDir);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(outbox.path, "utf8"));
    } catch {
      return outbox;
    }
    if (!isOutboxFile(parsed)) return outbox;
    for (const count of parsed.counts) {
      outbox.counts.set(
        countKey(count.day, count.provider, count.initiator),
        count,
      );
    }
    outbox.queue = parsed.queue.slice(-MAX_QUEUED_EVENTS);
    outbox.inflight = parsed.inflight;
    return outbox;
  }

  enqueue(event: TelemetryWireEvent): void {
    this.queue.push(event);
    if (this.queue.length > MAX_QUEUED_EVENTS) {
      const counted = this.queue.findIndex((queued) =>
        COUNTED_EVENT_NAMES.has(queued.name),
      );
      this.queue.splice(counted === -1 ? 0 : counted, 1);
    }
    this.dirty = true;
  }

  count(args: {
    day: string;
    provider: string;
    initiator: string | null;
    field: TelemetryCountField;
  }): void {
    const key = countKey(args.day, args.provider, args.initiator);
    let entry = this.counts.get(key);
    if (entry === undefined) {
      entry = {
        day: args.day,
        provider: args.provider,
        initiator: args.initiator,
        threads_created: 0,
        messages_sent: 0,
      };
      this.counts.set(key, entry);
    }
    entry[args.field] += 1;
    this.dirty = true;
  }

  /**
   * The batch to send next: a previous unacknowledged batch first, unchanged.
   * Otherwise queued events plus the counts of every day before `beforeDay`
   * (all days when null), which leave the outbox here.
   */
  takeBatch(beforeDay: string | null): TelemetryWireEvent[] | null {
    if (this.inflight !== null) return this.inflight;
    const batch = this.queue.splice(0, MAX_BATCH_EVENTS);
    for (const [key, count] of this.counts) {
      if (batch.length >= MAX_BATCH_EVENTS) break;
      if (beforeDay !== null && count.day >= beforeDay) continue;
      batch.push(usageCountsEvent(count));
      this.counts.delete(key);
    }
    if (batch.length === 0) return null;
    this.inflight = batch;
    this.dirty = true;
    return batch;
  }

  /** The batch from `takeBatch` was delivered or rejected for good. */
  settleInflight(): void {
    this.inflight = null;
    this.dirty = true;
  }

  clear(): void {
    this.counts.clear();
    this.queue = [];
    this.inflight = null;
    this.dirty = true;
  }

  async persist(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    if (
      this.counts.size === 0 &&
      this.queue.length === 0 &&
      this.inflight === null
    ) {
      await rm(this.path, { force: true });
      return;
    }
    const file: OutboxFile = {
      version: 1,
      counts: [...this.counts.values()],
      queue: this.queue,
      inflight: this.inflight,
    };
    const temporaryPath = `${this.path}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(file), { mode: 0o600 });
      await rename(temporaryPath, this.path);
    } catch (error) {
      this.dirty = true;
      throw error;
    }
  }
}
