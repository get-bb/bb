import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MAX_NAME_LENGTH, clip } from "./engine/activity.js";
import type {
  CatalogListKind,
  ExposureChoice,
  ToolCallRecord,
} from "./engine/activity.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const USAGE_DAYS_SHOWN = 30;
export const USAGE_DAYS_KEPT = 90;
export const THREAD_DAYS_KEPT = 30;
export const AUTO_ON_DEMAND_ABOVE = 40;
export const THREAD_TOOLS_KEPT = 64;
export const LATENCY_BOUNDS_MS = [
  10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 60_000,
  120_000, 300_000, 600_000, 3_600_000,
] as const;
const FLUSH_AFTER_MS = 60_000;
const FLUSH_AFTER_CALLS = 100;
const THREAD_TOUCH_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export const USAGE_MIGRATIONS = [
  `CREATE TABLE usage_days (
    connection_id TEXT NOT NULL,
    day INTEGER NOT NULL,
    tool TEXT NOT NULL,
    calls INTEGER NOT NULL,
    ok INTEGER NOT NULL,
    error INTEGER NOT NULL,
    failed INTEGER NOT NULL,
    timed_out INTEGER NOT NULL,
    stopped INTEGER NOT NULL,
    task INTEGER NOT NULL,
    latency TEXT NOT NULL,
    request_bytes INTEGER NOT NULL,
    result_bytes INTEGER NOT NULL,
    PRIMARY KEY (connection_id, day, tool)
  ) STRICT`,
  `CREATE TABLE usage_sign_in_failures (
    connection_id TEXT NOT NULL,
    day INTEGER NOT NULL,
    kind TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (connection_id, day, kind)
  ) STRICT`,
  `CREATE TABLE usage_lists (
    connection_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    count INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (connection_id, kind)
  ) STRICT`,
  `CREATE TABLE connection_exposure (
    connection_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE thread_connections (
    thread_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    exposure TEXT,
    listed INTEGER,
    used TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, connection_id)
  ) STRICT`,
  "CREATE INDEX thread_connections_connection ON thread_connections (connection_id)",
  "CREATE INDEX thread_connections_at ON thread_connections (at)",
];

export const exposureModeSchema = z.enum(["auto", "listed", "on_demand"]);
export type ExposureMode = z.infer<typeof exposureModeSchema>;

export const signInFailureSchema = z.enum([
  "refused",
  "denied",
  "issuer_mismatch",
  "exchange_failed",
  "refresh_failed",
]);
export type SignInFailure = z.infer<typeof signInFailureSchema>;

const OUTCOMES = [
  "ok",
  "error",
  "failed",
  "timed_out",
  "stopped",
  "task",
] as const;
type Outcome = (typeof OUTCOMES)[number];

const USAGE_TABLES = [
  "usage_days",
  "usage_sign_in_failures",
  "usage_lists",
  "connection_exposure",
  "thread_connections",
] as const;

const countSchema = z.number().int().nonnegative();
const listSizeSchema = z.strictObject({
  count: countSchema,
  bytes: countSchema,
});

export const connectionUsageSchema = z.strictObject({
  days: z.number(),
  calls: countSchema,
  outcomes: z.strictObject({
    ok: countSchema,
    error: countSchema,
    failed: countSchema,
    timed_out: countSchema,
    stopped: countSchema,
    task: countSchema,
  }),
  p50Ms: z.number().nullable(),
  p95Ms: z.number().nullable(),
  requestBytes: countSchema,
  resultBytes: countSchema,
  signInFailures: z.array(
    z.strictObject({ kind: signInFailureSchema, count: countSchema }),
  ),
  toolsUsed: countSchema,
  lists: z.strictObject({
    tools: listSizeSchema.nullable(),
    resources: listSizeSchema.nullable(),
    prompts: listSizeSchema.nullable(),
  }),
  threads: z.strictObject({
    listed: countSchema,
    onDemand: countSchema,
    called: countSchema,
    onDemandCalled: countSchema,
  }),
});
export type ConnectionUsage = z.infer<typeof connectionUsageSchema>;

export const usageLineSchema = z.strictObject({
  connectionId: z.string(),
  calls: countSchema,
  errors: countSchema,
});
export type UsageLine = z.infer<typeof usageLineSchema>;

export interface Usage {
  recordCall(call: ToolCallRecord): void;
  recordSignInFailure(connectionId: string, kind: SignInFailure): void;
  recordList(
    connectionId: string,
    kind: CatalogListKind,
    count: number,
    bytes: number,
  ): void;
  summary(connectionId: string): ConnectionUsage;
  summaries(): UsageLine[];
  exposureMode(connectionId: string): ExposureMode;
  setExposureMode(connectionId: string, mode: ExposureMode): void;
  exposureFor(
    threadId: string | null,
    connections: readonly { id: string; tools: number }[],
  ): Map<string, ExposureChoice>;
  forget(connectionId: string): void;
  forgetThread(threadId: string): void;
  flush(): void;
  close(): void;
}

interface DayTotals {
  connectionId: string;
  day: number;
  tool: string;
  calls: number;
  outcomes: Record<Outcome, number>;
  latency: number[];
  requestBytes: number;
  resultBytes: number;
}

const dayRowSchema = z.object({
  tool: z.string(),
  calls: z.number(),
  ok: z.number(),
  error: z.number(),
  failed: z.number(),
  timed_out: z.number(),
  stopped: z.number(),
  task: z.number(),
  latency: z.string(),
  request_bytes: z.number(),
  result_bytes: z.number(),
});

const latencySchema = z.array(z.number().int().nonnegative());

function noOutcomes(): Record<Outcome, number> {
  return { ok: 0, error: 0, failed: 0, timed_out: 0, stopped: 0, task: 0 };
}

function emptyLatency(): number[] {
  return LATENCY_BOUNDS_MS.map(() => 0);
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function latencyOf(text: string): number[] {
  const parsed = latencySchema.safeParse(parsedJson(text));
  return parsed.success && parsed.data.length === LATENCY_BOUNDS_MS.length
    ? parsed.data
    : emptyLatency();
}

function usedOf(text: string): string[] {
  const parsed = z.array(z.string()).safeParse(parsedJson(text));
  return parsed.success ? parsed.data : [];
}

function exposureOf(value: unknown): ExposureChoice | null {
  return value === "listed" || value === "on_demand" ? value : null;
}

export function bucketOf(durationMs: number): number {
  const index = LATENCY_BOUNDS_MS.findIndex((bound) => durationMs <= bound);
  return index === -1 ? LATENCY_BOUNDS_MS.length - 1 : index;
}

export function percentile(
  latency: readonly number[],
  share: number,
): number | null {
  const total = latency.reduce((sum, count) => sum + count, 0);
  if (total === 0) return null;
  const wanted = Math.max(1, Math.ceil(share * total));
  let seen = 0;
  for (const [index, count] of latency.entries()) {
    seen += count;
    if (seen >= wanted) return LATENCY_BOUNDS_MS[index] ?? null;
  }
  return LATENCY_BOUNDS_MS.at(-1) ?? null;
}

export function resolveExposure(
  mode: ExposureMode,
  tools: number,
): ExposureChoice {
  if (mode === "auto") {
    return tools > AUTO_ON_DEMAND_ABOVE ? "on_demand" : "listed";
  }
  return mode;
}

export function createUsage(
  db: Database,
  options: { now?: () => number; flushAfterMs?: number } = {},
): Usage {
  const now = options.now ?? Date.now;
  const flushAfterMs = options.flushAfterMs ?? FLUSH_AFTER_MS;
  const dayOf = (at: number): number => Math.floor(at / DAY_MS);
  const days = new Map<string, DayTotals>();
  const threadTools = new Map<
    string,
    { threadId: string; connectionId: string; tools: Set<string> }
  >();
  const touched = new Map<string, number>();
  let pendingCalls = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const selectDay = db.prepare(
    "SELECT tool, calls, ok, error, failed, timed_out, stopped, task, latency, request_bytes, result_bytes FROM usage_days WHERE connection_id = ? AND day = ? AND tool = ?",
  );
  const writeDay = db.prepare(
    "INSERT OR REPLACE INTO usage_days (connection_id, day, tool, calls, ok, error, failed, timed_out, stopped, task, latency, request_bytes, result_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const selectThread = db.prepare(
    "SELECT exposure, used FROM thread_connections WHERE thread_id = ? AND connection_id = ?",
  );
  const insertThread = db.prepare(
    "INSERT INTO thread_connections (thread_id, connection_id, exposure, listed, used, at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const updateUsed = db.prepare(
    "UPDATE thread_connections SET used = ?, at = ? WHERE thread_id = ? AND connection_id = ?",
  );
  const fixThread = db.prepare(
    "UPDATE thread_connections SET exposure = ?, listed = ?, at = ? WHERE thread_id = ? AND connection_id = ?",
  );
  const touchThread = db.prepare(
    "UPDATE thread_connections SET at = ? WHERE thread_id = ?",
  );
  const selectMode = db.prepare(
    "SELECT mode FROM connection_exposure WHERE connection_id = ?",
  );

  const threadRow = (
    threadId: string,
    connectionId: string,
  ): { exposure: string | null; used: string } | null => {
    const parsed = z
      .object({ exposure: z.string().nullable(), used: z.string() })
      .safeParse(selectThread.get(threadId, connectionId));
    return parsed.success ? parsed.data : null;
  };

  const writeDays = (entries: readonly DayTotals[]): void => {
    for (const entry of entries) {
      const existing = dayRowSchema.safeParse(
        selectDay.get(entry.connectionId, entry.day, entry.tool),
      );
      const base = existing.success ? existing.data : null;
      const latency = base === null ? emptyLatency() : latencyOf(base.latency);
      for (const [index, count] of entry.latency.entries()) {
        latency[index] = (latency[index] ?? 0) + count;
      }
      writeDay.run(
        entry.connectionId,
        entry.day,
        entry.tool,
        (base?.calls ?? 0) + entry.calls,
        ...OUTCOMES.map(
          (outcome) => (base?.[outcome] ?? 0) + entry.outcomes[outcome],
        ),
        JSON.stringify(latency),
        (base?.request_bytes ?? 0) + entry.requestBytes,
        (base?.result_bytes ?? 0) + entry.resultBytes,
      );
    }
  };

  const writeThreads = (
    entries: readonly {
      threadId: string;
      connectionId: string;
      tools: Set<string>;
    }[],
    at: number,
  ): void => {
    for (const entry of entries) {
      const row = threadRow(entry.threadId, entry.connectionId);
      const used = new Set(row === null ? [] : usedOf(row.used));
      for (const tool of entry.tools) {
        if (used.size >= THREAD_TOOLS_KEPT) break;
        used.add(tool);
      }
      if (row === null) {
        insertThread.run(
          entry.threadId,
          entry.connectionId,
          null,
          null,
          JSON.stringify([...used]),
          at,
        );
      } else {
        updateUsed.run(
          JSON.stringify([...used]),
          at,
          entry.threadId,
          entry.connectionId,
        );
      }
    }
  };

  const write = (): void => {
    const dayEntries = [...days.values()];
    const threadEntries = [...threadTools.values()];
    days.clear();
    threadTools.clear();
    pendingCalls = 0;
    const at = now();
    const oldest = dayOf(at) - USAGE_DAYS_KEPT + 1;
    db.transaction(() => {
      writeDays(dayEntries);
      writeThreads(threadEntries, at);
      db.prepare("DELETE FROM usage_days WHERE day < ?").run(oldest);
      db.prepare("DELETE FROM usage_sign_in_failures WHERE day < ?").run(
        oldest,
      );
      db.prepare("DELETE FROM thread_connections WHERE at < ?").run(
        at - THREAD_DAYS_KEPT * DAY_MS,
      );
    })();
  };

  const flush = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    write();
  };

  const later = (): void => {
    if (closed) return;
    if (pendingCalls >= FLUSH_AFTER_CALLS) {
      flush();
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        write();
      } catch {
        days.clear();
        threadTools.clear();
      }
    }, flushAfterMs);
    timer.unref?.();
  };

  const mode = (connectionId: string): ExposureMode => {
    const row = z
      .object({ mode: z.string() })
      .safeParse(selectMode.get(connectionId));
    const parsed = exposureModeSchema.safeParse(
      row.success ? row.data.mode : "auto",
    );
    return parsed.success ? parsed.data : "auto";
  };

  const summary = (connectionId: string): ConnectionUsage => {
    flush();
    const from = dayOf(now()) - USAGE_DAYS_SHOWN + 1;
    const outcomes = noOutcomes();
    const latency = emptyLatency();
    const tools = new Set<string>();
    let calls = 0;
    let requestBytes = 0;
    let resultBytes = 0;
    for (const raw of db
      .prepare(
        "SELECT tool, calls, ok, error, failed, timed_out, stopped, task, latency, request_bytes, result_bytes FROM usage_days WHERE connection_id = ? AND day >= ?",
      )
      .all(connectionId, from)) {
      const row = dayRowSchema.parse(raw);
      calls += row.calls;
      for (const outcome of OUTCOMES) outcomes[outcome] += row[outcome];
      for (const [index, count] of latencyOf(row.latency).entries()) {
        latency[index] = (latency[index] ?? 0) + count;
      }
      requestBytes += row.request_bytes;
      resultBytes += row.result_bytes;
      if (row.calls > 0) tools.add(row.tool);
    }
    const signInFailures = db
      .prepare(
        "SELECT kind, SUM(count) AS count FROM usage_sign_in_failures WHERE connection_id = ? AND day >= ? GROUP BY kind ORDER BY kind",
      )
      .all(connectionId, from)
      .flatMap((row) => {
        const parsed = z
          .object({ kind: signInFailureSchema, count: z.number() })
          .safeParse(row);
        return parsed.success ? [parsed.data] : [];
      });
    const lists: ConnectionUsage["lists"] = {
      tools: null,
      resources: null,
      prompts: null,
    };
    for (const raw of db
      .prepare(
        "SELECT kind, count, bytes FROM usage_lists WHERE connection_id = ?",
      )
      .all(connectionId)) {
      const parsed = z
        .object({
          kind: z.enum(["tools", "resources", "prompts"]),
          count: z.number(),
          bytes: z.number(),
        })
        .safeParse(raw);
      if (parsed.success) {
        lists[parsed.data.kind] = {
          count: parsed.data.count,
          bytes: parsed.data.bytes,
        };
      }
    }
    const threads = { listed: 0, onDemand: 0, called: 0, onDemandCalled: 0 };
    for (const raw of db
      .prepare(
        "SELECT exposure, used FROM thread_connections WHERE connection_id = ? AND at >= ?",
      )
      .all(connectionId, now() - USAGE_DAYS_SHOWN * DAY_MS)) {
      const parsed = z
        .object({ exposure: z.string().nullable(), used: z.string() })
        .safeParse(raw);
      if (!parsed.success) continue;
      const fixed = exposureOf(parsed.data.exposure);
      if (fixed === "listed") threads.listed += 1;
      if (fixed === "on_demand") threads.onDemand += 1;
      if (usedOf(parsed.data.used).length > 0) {
        threads.called += 1;
        if (fixed === "on_demand") threads.onDemandCalled += 1;
      }
    }
    return {
      days: USAGE_DAYS_SHOWN,
      calls,
      outcomes,
      p50Ms: percentile(latency, 0.5),
      p95Ms: percentile(latency, 0.95),
      requestBytes,
      resultBytes,
      signInFailures,
      toolsUsed: tools.size,
      lists,
      threads,
    };
  };

  const exposureFor = (
    threadId: string | null,
    connections: readonly { id: string; tools: number }[],
  ): Map<string, ExposureChoice> => {
    const fixed = new Map<string, ExposureChoice>();
    if (threadId === null) {
      for (const { id, tools } of connections) {
        fixed.set(id, resolveExposure(mode(id), tools));
      }
      return fixed;
    }
    const at = now();
    db.transaction(() => {
      for (const { id, tools } of connections) {
        const row = threadRow(threadId, id);
        const kept = row === null ? null : exposureOf(row.exposure);
        if (kept !== null) {
          fixed.set(id, kept);
          continue;
        }
        const choice = resolveExposure(mode(id), tools);
        const listed = choice === "listed" ? tools : 0;
        if (row === null)
          insertThread.run(threadId, id, choice, listed, "[]", at);
        else fixThread.run(choice, listed, at, threadId, id);
        fixed.set(id, choice);
      }
      if (at - (touched.get(threadId) ?? 0) >= THREAD_TOUCH_MS) {
        touched.set(threadId, at);
        touchThread.run(at, threadId);
      }
    })();
    return fixed;
  };

  return {
    recordCall(call) {
      const tool = clip(call.tool, MAX_NAME_LENGTH);
      const day = dayOf(call.at);
      const key = JSON.stringify([call.connectionId, day, tool]);
      const entry = days.get(key) ?? {
        connectionId: call.connectionId,
        day,
        tool,
        calls: 0,
        outcomes: noOutcomes(),
        latency: emptyLatency(),
        requestBytes: 0,
        resultBytes: 0,
      };
      entry.calls += 1;
      entry.outcomes[call.outcome] += 1;
      const bucket = bucketOf(call.durationMs);
      entry.latency[bucket] = (entry.latency[bucket] ?? 0) + 1;
      entry.requestBytes += Math.max(0, Math.round(call.requestBytes));
      entry.resultBytes += Math.max(0, Math.round(call.resultBytes));
      days.set(key, entry);
      if (call.threadId !== null) {
        const threadKey = JSON.stringify([call.threadId, call.connectionId]);
        const used = threadTools.get(threadKey) ?? {
          threadId: call.threadId,
          connectionId: call.connectionId,
          tools: new Set<string>(),
        };
        used.tools.add(tool);
        threadTools.set(threadKey, used);
      }
      pendingCalls += 1;
      later();
    },
    recordSignInFailure(connectionId, kind) {
      db.prepare(
        "INSERT INTO usage_sign_in_failures (connection_id, day, kind, count) VALUES (?, ?, ?, 1) ON CONFLICT (connection_id, day, kind) DO UPDATE SET count = count + 1",
      ).run(connectionId, dayOf(now()), kind);
    },
    recordList(connectionId, kind, count, bytes) {
      db.prepare(
        "INSERT OR REPLACE INTO usage_lists (connection_id, kind, count, bytes, at) VALUES (?, ?, ?, ?, ?)",
      ).run(connectionId, kind, count, bytes, now());
    },
    summary,
    summaries() {
      flush();
      return db
        .prepare(
          "SELECT connection_id AS connectionId, SUM(calls) AS calls, SUM(error + failed + timed_out) AS errors FROM usage_days WHERE day >= ? GROUP BY connection_id ORDER BY connection_id",
        )
        .all(dayOf(now()) - USAGE_DAYS_SHOWN + 1)
        .flatMap((row) => {
          const parsed = usageLineSchema.safeParse(row);
          return parsed.success ? [parsed.data] : [];
        });
    },
    exposureMode: mode,
    setExposureMode(connectionId, next) {
      db.prepare(
        "INSERT OR REPLACE INTO connection_exposure (connection_id, mode, updated_at) VALUES (?, ?, ?)",
      ).run(connectionId, next, now());
    },
    exposureFor,
    forget(connectionId) {
      flush();
      for (const table of USAGE_TABLES) {
        db.prepare("DELETE FROM " + table + " WHERE connection_id = ?").run(
          connectionId,
        );
      }
    },
    forgetThread(threadId) {
      flush();
      touched.delete(threadId);
      db.prepare("DELETE FROM thread_connections WHERE thread_id = ?").run(
        threadId,
      );
    },
    flush,
    close() {
      if (closed) return;
      try {
        flush();
      } finally {
        closed = true;
      }
    },
  };
}
