import type {
  PluginTimelineTransformContext,
  PluginTimelineTransformEntry,
  PluginTimelineTransformGroupStyle,
  PluginTimelineTransformRow,
} from "@get-bb/plugin-sdk";

export function foldTimelineWork({
  activeTurnDisplay,
  rows,
  running,
  scope,
}: PluginTimelineTransformContext): PluginTimelineTransformEntry[] {
  const rollUp =
    scope === "top-level" && running && activeTurnDisplay === "rollup";
  const closed = scope !== "top-level" && !running;
  let stepEnd = rows.length;
  if (rollUp) {
    while (stepEnd > 0 && isQueuedMessage(rows[stepEnd - 1]!)) {
      stepEnd -= 1;
    }
  }

  const out: PluginTimelineTransformEntry[] = [];
  let open: PluginTimelineTransformRow[] = [];
  for (const entry of rows.slice(0, stepEnd)) {
    if (isFoldable(entry)) {
      open.push(entry);
      continue;
    }
    if (endsStep(entry)) {
      out.push(...closeStep(open));
    } else {
      out.push(...foldLikeWork(open));
    }
    open = [];
    out.push(entry);
  }
  if (closed) {
    out.push(...closeStep(open));
  } else if (rollUp) {
    out.push(...rollUpStep(open), ...rows.slice(stepEnd));
  } else {
    out.push(...foldLikeWork(open));
  }
  return out;
}

const UNFOLDED_WORK_KINDS: ReadonlySet<string | null> = new Set([
  "approval",
  "question",
  "workflow",
  "thread-message",
]);

function isFoldable(
  entry: PluginTimelineTransformEntry,
): entry is PluginTimelineTransformRow {
  if (entry.kind === "reasoning") return entry.status === "completed";
  return entry.kind === "work" && !UNFOLDED_WORK_KINDS.has(entry.workKind);
}

function isQueuedMessage(entry: PluginTimelineTransformEntry): boolean {
  return entry.kind === "user-message" && entry.queued;
}

function endsStep(entry: PluginTimelineTransformEntry): boolean {
  return (
    entry.kind === "assistant-message" ||
    (entry.kind === "user-message" && !entry.queued)
  );
}

function hasWork(rows: readonly PluginTimelineTransformRow[]): boolean {
  return rows.some((row) => row.kind === "work");
}

function group(
  rows: PluginTimelineTransformRow[],
  style: PluginTimelineTransformGroupStyle,
): PluginTimelineTransformEntry {
  return { kind: "group", id: rows[0]!.id, style, rows };
}

function closeStep(
  open: PluginTimelineTransformRow[],
): PluginTimelineTransformEntry[] {
  if (open.length === 0) return [];
  if (!hasWork(open)) return open;
  return [group(open, "step")];
}

function rollUpStep(
  open: PluginTimelineTransformRow[],
): PluginTimelineTransformEntry[] {
  if (!hasWork(open)) return open;
  return [group(open, "rollup")];
}

function workConcept(row: PluginTimelineTransformRow): string | null {
  switch (row.workKind) {
    case "command":
      return row.intents.some((intent) => intent.type !== "other")
        ? "exploration"
        : "command";
    case "file-read":
    case "search":
      return "exploration";
    case "web-search":
    case "web-fetch":
      return "web";
    case "form":
      return "tool";
    default:
      return row.workKind;
  }
}

function foldLikeWork(
  open: PluginTimelineTransformRow[],
): PluginTimelineTransformEntry[] {
  const runs: { concept: string | null; rows: PluginTimelineTransformRow[] }[] =
    [];
  const leadingThoughts: PluginTimelineTransformRow[] = [];
  for (const row of open) {
    const last = runs.at(-1);
    if (row.kind !== "work") {
      if (last) last.rows.push(row);
      else leadingThoughts.push(row);
      continue;
    }
    const concept = workConcept(row);
    if (last && last.concept === concept) {
      last.rows.push(row);
    } else {
      runs.push({ concept, rows: [...leadingThoughts.splice(0), row] });
    }
  }
  const out: PluginTimelineTransformEntry[] = [...leadingThoughts];
  for (const run of runs) {
    out.push(run.rows.length === 1 ? run.rows[0]! : group(run.rows, "bundle"));
  }
  return out;
}
