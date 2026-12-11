import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Tool } from "@modelcontextprotocol/client";
import { z } from "zod";
import { canonicalJson, digestOf } from "./proposal.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const TOOL_REVIEW_MIGRATIONS = [
  `CREATE TABLE tool_review_state (
    connection_id TEXT PRIMARY KEY,
    baselined_at INTEGER,
    baseline_reason TEXT NOT NULL,
    review INTEGER NOT NULL DEFAULT 1
  ) STRICT`,
  `INSERT INTO tool_review_state (connection_id, baselined_at, baseline_reason, review)
    SELECT id, NULL, 'upgrade', 1 FROM connections`,
  `CREATE TABLE tool_reviews (
    connection_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    digest TEXT NOT NULL,
    definition TEXT,
    size INTEGER NOT NULL,
    approved_at INTEGER NOT NULL,
    approved_by TEXT NOT NULL,
    PRIMARY KEY (connection_id, tool)
  ) STRICT`,
  `CREATE TABLE tool_changes (
    connection_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    kind TEXT NOT NULL,
    digest TEXT NOT NULL,
    definition TEXT,
    size INTEGER NOT NULL,
    first_seen_at INTEGER NOT NULL,
    kept_hidden_at INTEGER,
    PRIMARY KEY (connection_id, tool)
  ) STRICT`,
  `CREATE TABLE tool_change_notices (
    thread_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    posted_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, connection_id, fingerprint)
  ) STRICT`,
];

export const DEFINITION_MAX_BYTES = 64 * 1024;

const REVIEWED_FIELDS = [
  "title",
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
  "execution",
] as const;

export const heldKindSchema = z.enum(["new", "changed"]);
export type HeldKind = z.infer<typeof heldKindSchema>;
export type BaselineReason = "add" | "upgrade" | "address";
export type ToolDefinition = Record<string, unknown>;

export interface ReviewTarget {
  id: string;
  slug: string;
  name: string;
}

export interface ToolReviewResult {
  hidden: ReadonlyMap<string, HeldKind>;
  changed: boolean;
}

export interface ToolChange {
  tool: string;
  kind: HeldKind;
  digest: string;
  before: ToolDefinition | null;
  beforeSize: number | null;
  after: ToolDefinition | null;
  size: number;
  firstSeenAt: number;
  keptHidden: boolean;
}

export interface ReviewPick {
  tool: string;
  digest: string;
}

export type ReviewDecision = "approve" | "keep-hidden";

export interface ToolReview {
  observe(
    target: ReviewTarget,
    tools: readonly Tool[],
    complete: boolean,
  ): ToolReviewResult;
  changes(connectionId: string): ToolChange[];
  held(connectionIds: readonly string[]): Map<string, Map<string, HeldKind>>;
  reviewing(connectionId: string): boolean;
  mayCallUnlisted(connectionId: string, tool: string): boolean;
  decide(
    connectionId: string,
    decision: ReviewDecision,
    picks: readonly ReviewPick[] | null,
    by: string,
  ): string[];
  setReviewing(connectionId: string, on: boolean, by: string): boolean;
  rebaseline(connectionId: string, reason: BaselineReason): void;
  forget(connectionId: string): void;
  noticeOnce(threadId: string, connectionId: string): boolean;
}

export interface ToolReviewDependencies {
  db: Database;
  log(event: string, detail?: Record<string, unknown>): void;
  onChanged?(): void;
  now?: () => number;
}

export function waitingLine(group: {
  name: string;
  tools: readonly string[];
}): string {
  const count =
    group.tools.length === 1 ? "1 tool" : `${group.tools.length} tools`;
  return `${count} of ${group.name} (${group.tools.join(", ")}) wait for review: the server added or changed them since a person last approved its tools, so bb hides them. A person must review them in Settings → MCP connections → ${group.name} → Tools before an agent can call them.`;
}

const NOTHING_HELD: ReadonlyMap<string, HeldKind> = new Map();

export function reviewedDefinition(tool: Tool): ToolDefinition {
  const source: Record<string, unknown> = { ...tool };
  const picked: ToolDefinition = {};
  for (const field of REVIEWED_FIELDS) {
    if (source[field] !== undefined) picked[field] = source[field];
  }
  return picked;
}

export function toolDigest(tool: Tool): string {
  return digestOf({ name: tool.name, ...reviewedDefinition(tool) });
}

function storedDefinition(tool: Tool): { text: string | null; size: number } {
  const text = canonicalJson(reviewedDefinition(tool));
  const size = Buffer.byteLength(text);
  return size > DEFINITION_MAX_BYTES ? { text: null, size } : { text, size };
}

const definitionSchema = z.record(z.string(), z.unknown());

function parsedDefinition(text: string | null): ToolDefinition | null {
  if (text === null) return null;
  try {
    const parsed = definitionSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const stateSchema = z
  .object({
    baselined_at: z.number().nullable(),
    baseline_reason: z.string(),
    review: z.number(),
  })
  .optional();
const approvedSchema = z.array(
  z.object({ tool: z.string(), digest: z.string() }),
);
const pendingSchema = z.array(
  z.object({
    tool: z.string(),
    kind: heldKindSchema,
    digest: z.string(),
    definition: z.string().nullable(),
    size: z.number(),
    first_seen_at: z.number(),
    kept_hidden_at: z.number().nullable(),
  }),
);
const heldSchema = z.array(
  z.object({
    connection_id: z.string(),
    tool: z.string(),
    kind: heldKindSchema,
  }),
);
const beforeSchema = z.array(
  z.object({
    tool: z.string(),
    definition: z.string().nullable(),
    size: z.number(),
  }),
);

export function createToolReview(deps: ToolReviewDependencies): ToolReview {
  const { db, log } = deps;
  const now = deps.now ?? Date.now;
  let version = 0;
  const seen = new WeakMap<
    readonly Tool[],
    {
      version: number;
      connectionId: string;
      hidden: ReadonlyMap<string, HeldKind>;
    }
  >();
  const bump = (): void => {
    version += 1;
  };

  const stateOf = (connectionId: string) =>
    stateSchema.parse(
      db
        .prepare(
          "SELECT baselined_at, baseline_reason, review FROM tool_review_state WHERE connection_id = ?",
        )
        .get(connectionId),
    );

  const approve = (
    connectionId: string,
    tool: Tool,
    by: string,
    at: number,
  ): void => {
    const { text, size } = storedDefinition(tool);
    db.prepare(
      `INSERT INTO tool_reviews (connection_id, tool, digest, definition, size, approved_at, approved_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (connection_id, tool) DO UPDATE SET
         digest = excluded.digest, definition = excluded.definition, size = excluded.size,
         approved_at = excluded.approved_at, approved_by = excluded.approved_by`,
    ).run(connectionId, tool.name, toolDigest(tool), text, size, at, by);
  };

  const pendingRows = (connectionId: string) =>
    pendingSchema.parse(
      db
        .prepare(
          `SELECT tool, kind, digest, definition, size, first_seen_at, kept_hidden_at
           FROM tool_changes WHERE connection_id = ? ORDER BY tool`,
        )
        .all(connectionId),
    );

  const baseline = (
    target: ReviewTarget,
    tools: readonly Tool[],
    reason: string,
  ): void => {
    const at = now();
    db.transaction(() => {
      db.prepare("DELETE FROM tool_reviews WHERE connection_id = ?").run(
        target.id,
      );
      db.prepare("DELETE FROM tool_changes WHERE connection_id = ?").run(
        target.id,
      );
      for (const tool of tools) approve(target.id, tool, reason, at);
      db.prepare(
        "UPDATE tool_review_state SET baselined_at = ? WHERE connection_id = ?",
      ).run(at, target.id);
    })();
    log("tool-review-baseline", {
      slug: target.slug,
      reason,
      tools: tools.length,
    });
  };

  const observe = (
    target: ReviewTarget,
    tools: readonly Tool[],
    complete: boolean,
  ): ToolReviewResult => {
    const memo = seen.get(tools);
    if (
      memo !== undefined &&
      memo.version === version &&
      memo.connectionId === target.id
    ) {
      return { hidden: memo.hidden, changed: false };
    }
    let state = stateOf(target.id);
    if (state === undefined) {
      db.prepare(
        `INSERT INTO tool_review_state (connection_id, baselined_at, baseline_reason, review)
         VALUES (?, NULL, 'add', 1) ON CONFLICT (connection_id) DO NOTHING`,
      ).run(target.id);
      state = stateOf(target.id);
    }
    if (state === undefined) return { hidden: NOTHING_HELD, changed: false };
    if (state.baselined_at === null) {
      if (!complete) return { hidden: NOTHING_HELD, changed: false };
      baseline(target, tools, state.baseline_reason);
      bump();
      seen.set(tools, {
        version,
        connectionId: target.id,
        hidden: NOTHING_HELD,
      });
      return { hidden: NOTHING_HELD, changed: false };
    }
    const reviewOn = state.review !== 0;
    const approved = new Map(
      approvedSchema
        .parse(
          db
            .prepare(
              "SELECT tool, digest FROM tool_reviews WHERE connection_id = ?",
            )
            .all(target.id),
        )
        .map((row) => [row.tool, row.digest]),
    );
    const pending = new Map(
      pendingRows(target.id).map((row) => [row.tool, row]),
    );
    const hidden = new Map<string, HeldKind>();
    const fresh: { tool: string; kind: HeldKind }[] = [];
    const automatic: string[] = [];
    let changed = false;
    const at = now();
    const listed = new Set<string>();
    db.transaction(() => {
      for (const tool of tools) {
        listed.add(tool.name);
        const digest = toolDigest(tool);
        const known = approved.get(tool.name);
        const waiting = pending.get(tool.name);
        if (known === digest) {
          if (waiting !== undefined) {
            db.prepare(
              "DELETE FROM tool_changes WHERE connection_id = ? AND tool = ?",
            ).run(target.id, tool.name);
            changed = true;
          }
          continue;
        }
        if (!reviewOn) {
          approve(target.id, tool, "auto", at);
          db.prepare(
            "DELETE FROM tool_changes WHERE connection_id = ? AND tool = ?",
          ).run(target.id, tool.name);
          automatic.push(tool.name);
          continue;
        }
        const kind: HeldKind = known === undefined ? "new" : "changed";
        hidden.set(tool.name, kind);
        if (waiting?.digest === digest && waiting.kind === kind) continue;
        const { text, size } = storedDefinition(tool);
        db.prepare(
          `INSERT INTO tool_changes (connection_id, tool, kind, digest, definition, size, first_seen_at, kept_hidden_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (connection_id, tool) DO UPDATE SET
             kind = excluded.kind, digest = excluded.digest, definition = excluded.definition,
             size = excluded.size, first_seen_at = excluded.first_seen_at, kept_hidden_at = NULL`,
        ).run(target.id, tool.name, kind, digest, text, size, at);
        fresh.push({ tool: tool.name, kind });
        changed = true;
      }
      if (complete) {
        for (const name of pending.keys()) {
          if (listed.has(name)) continue;
          db.prepare(
            "DELETE FROM tool_changes WHERE connection_id = ? AND tool = ?",
          ).run(target.id, name);
          changed = true;
        }
      }
    })();
    for (const entry of fresh) {
      log("tool-change-pending", { slug: target.slug, ...entry });
    }
    if (automatic.length > 0) {
      log("tool-change-auto-approved", {
        slug: target.slug,
        tools: automatic,
      });
    }
    if (changed || automatic.length > 0) bump();
    seen.set(tools, { version, connectionId: target.id, hidden });
    if (changed) deps.onChanged?.();
    return { hidden, changed };
  };

  const decide = (
    connectionId: string,
    decision: ReviewDecision,
    picks: readonly ReviewPick[] | null,
    by: string,
  ): string[] => {
    const rows = pendingRows(connectionId).filter(
      (row) =>
        picks === null ||
        picks.some(
          (pick) => pick.tool === row.tool && pick.digest === row.digest,
        ),
    );
    if (rows.length === 0) return [];
    const at = now();
    db.transaction(() => {
      for (const row of rows) {
        if (decision === "approve") {
          db.prepare(
            `INSERT INTO tool_reviews (connection_id, tool, digest, definition, size, approved_at, approved_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (connection_id, tool) DO UPDATE SET
               digest = excluded.digest, definition = excluded.definition, size = excluded.size,
               approved_at = excluded.approved_at, approved_by = excluded.approved_by`,
          ).run(
            connectionId,
            row.tool,
            row.digest,
            row.definition,
            row.size,
            at,
            by,
          );
          db.prepare(
            "DELETE FROM tool_changes WHERE connection_id = ? AND tool = ?",
          ).run(connectionId, row.tool);
        } else {
          db.prepare(
            "UPDATE tool_changes SET kept_hidden_at = ? WHERE connection_id = ? AND tool = ?",
          ).run(at, connectionId, row.tool);
        }
      }
    })();
    const tools = rows.map((row) => row.tool);
    log(
      decision === "approve"
        ? "tool-change-approved"
        : "tool-change-kept-hidden",
      { connectionId, tools, by },
    );
    bump();
    deps.onChanged?.();
    return tools;
  };

  return {
    observe,
    changes(connectionId) {
      const before = new Map(
        beforeSchema
          .parse(
            db
              .prepare(
                "SELECT tool, definition, size FROM tool_reviews WHERE connection_id = ?",
              )
              .all(connectionId),
          )
          .map((row) => [row.tool, row]),
      );
      return pendingRows(connectionId).map((row) => {
        const old = row.kind === "changed" ? before.get(row.tool) : undefined;
        return {
          tool: row.tool,
          kind: row.kind,
          digest: row.digest,
          before: parsedDefinition(old?.definition ?? null),
          beforeSize: old?.size ?? null,
          after: parsedDefinition(row.definition),
          size: row.size,
          firstSeenAt: row.first_seen_at,
          keptHidden: row.kept_hidden_at !== null,
        };
      });
    },
    held(connectionIds) {
      const found = new Map<string, Map<string, HeldKind>>();
      if (connectionIds.length === 0) return found;
      const rows = heldSchema.parse(
        db
          .prepare(
            `SELECT connection_id, tool, kind FROM tool_changes
             WHERE connection_id IN (${connectionIds.map(() => "?").join(", ")})`,
          )
          .all(...connectionIds),
      );
      for (const row of rows) {
        const tools =
          found.get(row.connection_id) ?? new Map<string, HeldKind>();
        tools.set(row.tool, row.kind);
        found.set(row.connection_id, tools);
      }
      return found;
    },
    reviewing(connectionId) {
      return stateOf(connectionId)?.review !== 0;
    },
    mayCallUnlisted(connectionId, tool) {
      if (stateOf(connectionId)?.review === 0) return true;
      return (
        db
          .prepare(
            "SELECT 1 FROM tool_reviews WHERE connection_id = ? AND tool = ?",
          )
          .get(connectionId, tool) !== undefined
      );
    },
    decide,
    setReviewing(connectionId, on, by) {
      const result = db
        .prepare(
          `INSERT INTO tool_review_state (connection_id, baselined_at, baseline_reason, review)
           VALUES (?, NULL, 'add', ?)
           ON CONFLICT (connection_id) DO UPDATE SET review = excluded.review
           WHERE review != excluded.review`,
        )
        .run(connectionId, on ? 1 : 0);
      if (result.changes === 0) return false;
      log("tool-review-switched", { connectionId, on, by });
      if (!on) {
        const pending = pendingRows(connectionId);
        if (pending.length > 0) {
          decide(connectionId, "approve", null, by);
          return true;
        }
      }
      bump();
      deps.onChanged?.();
      return true;
    },
    rebaseline(connectionId, reason) {
      db.prepare(
        `INSERT INTO tool_review_state (connection_id, baselined_at, baseline_reason, review)
         VALUES (?, NULL, ?, 1)
         ON CONFLICT (connection_id) DO UPDATE SET baselined_at = NULL, baseline_reason = excluded.baseline_reason`,
      ).run(connectionId, reason);
      db.prepare("DELETE FROM tool_changes WHERE connection_id = ?").run(
        connectionId,
      );
      bump();
    },
    forget(connectionId) {
      for (const table of [
        "tool_review_state",
        "tool_reviews",
        "tool_changes",
        "tool_change_notices",
      ]) {
        db.prepare(`DELETE FROM ${table} WHERE connection_id = ?`).run(
          connectionId,
        );
      }
      bump();
    },
    noticeOnce(threadId, connectionId) {
      const fingerprint = digestOf(
        pendingRows(connectionId).map((row) => [row.tool, row.digest]),
      );
      return (
        db
          .prepare(
            `INSERT INTO tool_change_notices (thread_id, connection_id, fingerprint, posted_at)
             VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
          .run(threadId, connectionId, fingerprint, now()).changes > 0
      );
    },
  };
}
