import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { resolveExposure } from "./usage.js";
import type { ConnectionUsage, ExposureMode } from "./usage.js";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const SUGGESTION_MIN_THREADS = 5;
export const FEW_TOOLS_MIN = 10;
export const FEW_TOOLS_SHARE = 0.2;
export const MOST_THREADS_SHARE = 0.5;
export const DISMISSED_FOR_MS = 30 * 24 * 60 * 60_000;

export const SUGGESTION_MIGRATIONS = [
  `CREATE TABLE usage_dismissals (
    connection_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    until INTEGER NOT NULL,
    PRIMARY KEY (connection_id, kind)
  ) STRICT`,
];

const countSchema = z.number().int().nonnegative();

export const suggestionKindSchema = z.enum(["on_demand", "listed"]);
export type SuggestionKind = z.infer<typeof suggestionKindSchema>;

export const suggestionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("on_demand"),
    used: countSchema,
    tools: countSchema,
    threads: countSchema,
  }),
  z.strictObject({
    kind: z.literal("listed"),
    called: countSchema,
    threads: countSchema,
  }),
]);
export type Suggestion = z.infer<typeof suggestionSchema>;

export function suggestionFor(
  usage: ConnectionUsage,
  mode: ExposureMode,
): Suggestion | null {
  const tools = usage.lists.tools?.count ?? null;
  if (tools === null) return null;
  const next = resolveExposure(mode, tools);
  const { threads } = usage;
  if (
    next === "listed" &&
    tools >= FEW_TOOLS_MIN &&
    threads.listed >= SUGGESTION_MIN_THREADS &&
    usage.toolsUsed <= Math.floor(tools * FEW_TOOLS_SHARE)
  ) {
    return {
      kind: "on_demand",
      used: usage.toolsUsed,
      tools,
      threads: threads.listed,
    };
  }
  if (
    next === "on_demand" &&
    threads.onDemand >= SUGGESTION_MIN_THREADS &&
    threads.onDemandCalled >= threads.onDemand * MOST_THREADS_SHARE
  ) {
    return {
      kind: "listed",
      called: threads.onDemandCalled,
      threads: threads.onDemand,
    };
  }
  return null;
}

export interface Suggestions {
  of(
    connectionId: string,
    usage: ConnectionUsage,
    mode: ExposureMode,
  ): Suggestion | null;
  dismiss(connectionId: string, kind: SuggestionKind): void;
  forget(connectionId: string): void;
}

export function createSuggestions(
  db: Database,
  options: { now?: () => number } = {},
): Suggestions {
  const now = options.now ?? Date.now;
  const dismissed = (connectionId: string, kind: SuggestionKind): boolean => {
    const row = z
      .object({ until: z.number() })
      .safeParse(
        db
          .prepare(
            "SELECT until FROM usage_dismissals WHERE connection_id = ? AND kind = ?",
          )
          .get(connectionId, kind),
      );
    return row.success && row.data.until > now();
  };
  return {
    of(connectionId, usage, mode) {
      const suggestion = suggestionFor(usage, mode);
      return suggestion === null || dismissed(connectionId, suggestion.kind)
        ? null
        : suggestion;
    },
    dismiss(connectionId, kind) {
      db.prepare(
        "INSERT OR REPLACE INTO usage_dismissals (connection_id, kind, until) VALUES (?, ?, ?)",
      ).run(connectionId, kind, now() + DISMISSED_FOR_MS);
    },
    forget(connectionId) {
      db.prepare("DELETE FROM usage_dismissals WHERE connection_id = ?").run(
        connectionId,
      );
    },
  };
}
