import type {
  PluginTimelineActivityIntent,
  PluginTimelineTransformContext,
  PluginTimelineTransformEntry,
  PluginTimelineTransformGroup,
  PluginTimelineTransformGroupStyle,
  PluginTimelineTransformRegistration,
  PluginTimelineTransformRow,
  PluginTimelineTransformRowKind,
} from "@get-bb/plugin-sdk";
import type {
  TimelineActivityIntent,
  TimelineRowStatus,
} from "@bb/server-contract";
import { assertNever } from "./assert-never.js";
import { parseSentThreadMessage } from "./tool-call-parsing.js";
import {
  getTimelineActivityIntentDetailDedupeKey,
  hasTimelineExplorationIntent,
  timelineRowActivityIntents,
} from "./timeline-activity-intents.js";
import type {
  ThreadTimelineViewRow,
  TimelineViewWorkRow,
  TimelineWorkSummaryChild,
  TimelineWorkSummaryRow,
} from "./timeline-view.js";

export interface TimelineTransform extends PluginTimelineTransformRegistration {
  pluginId: string;
}

export type TimelineTransformListContext = Omit<
  PluginTimelineTransformContext,
  "rows"
>;

export type TimelineTransformErrorHandler = (
  transform: TimelineTransform,
  error: Error,
) => void;

class TimelineTransformContractError extends Error {}

const descriptorByRow = new WeakMap<
  ThreadTimelineViewRow,
  PluginTimelineTransformEntry
>();

function describedRowKind(
  row: Exclude<ThreadTimelineViewRow, TimelineWorkSummaryRow>,
): PluginTimelineTransformRowKind {
  switch (row.kind) {
    case "conversation":
      return row.role === "user" ? "user-message" : "assistant-message";
    case "work":
      return "work";
    case "system":
      return row.systemKind === "operation" && row.operationKind === "reasoning"
        ? "reasoning"
        : "system";
    case "turn":
      return "turn";
  }
}

function describedWorkKind(row: TimelineViewWorkRow): string {
  if (row.workKind === "command" && parseSentThreadMessage(row) !== null) {
    return "thread-message";
  }
  if (row.workKind === "delegation" && row.toolArgs !== undefined) {
    return "tool";
  }
  return row.workKind;
}

function describedToolName(row: ThreadTimelineViewRow): string | null {
  if (row.kind !== "work") return null;
  if (row.workKind === "tool") return row.toolName;
  if (row.workKind === "delegation" && row.toolArgs !== undefined) {
    return row.toolName;
  }
  return null;
}

function describedIntent(
  intent: TimelineActivityIntent,
): PluginTimelineActivityIntent {
  switch (intent.type) {
    case "read":
      return Object.freeze({ type: "read", path: intent.path });
    case "list_files":
      return Object.freeze({ type: "list", path: intent.path });
    case "search":
      return Object.freeze({
        type: "search",
        query: intent.query,
        path: intent.path,
      });
    case "unknown":
      return Object.freeze({ type: "other" });
    default:
      return assertNever(intent);
  }
}

function describedIntents(
  row: ThreadTimelineViewRow,
): readonly PluginTimelineActivityIntent[] {
  if (
    row.kind !== "work" ||
    (row.workKind !== "command" &&
      row.workKind !== "file-read" &&
      row.workKind !== "search")
  ) {
    return Object.freeze([]);
  }
  return Object.freeze(timelineRowActivityIntents(row).map(describedIntent));
}

function groupStyle(
  row: TimelineWorkSummaryRow,
): PluginTimelineTransformGroupStyle {
  if (row.kind === "step-summary") return "step";
  return row.rollUp === true ? "rollup" : "bundle";
}

function describeRow(row: ThreadTimelineViewRow): PluginTimelineTransformEntry {
  const cached = descriptorByRow.get(row);
  if (cached !== undefined) return cached;
  let descriptor: PluginTimelineTransformEntry;
  if (row.kind === "step-summary" || row.kind === "bundle-summary") {
    descriptor = Object.freeze({
      kind: "group",
      id: row.id,
      label: row.label,
      style: groupStyle(row),
      rows: Object.freeze(row.children.map(describeRow)),
    });
  } else {
    const workKind = row.kind === "work" ? describedWorkKind(row) : null;
    descriptor = Object.freeze({
      id: row.id,
      turnId: row.turnId,
      kind: describedRowKind(row),
      workKind,
      toolName: describedToolName(row),
      status: row.kind === "conversation" ? null : row.status,
      queued:
        row.kind === "conversation" &&
        row.role === "user" &&
        row.turnRequest.status === "pending",
      text: row.kind === "conversation" ? row.text : null,
      intents: describedIntents(row),
      startedAt: row.startedAt,
    } satisfies PluginTimelineTransformRow);
  }
  descriptorByRow.set(row, descriptor);
  return descriptor;
}

function mergeTimelineStatus(
  left: TimelineRowStatus,
  right: TimelineRowStatus,
): TimelineRowStatus {
  if (left === "error" || right === "error") {
    return "error";
  }
  if (left === "pending" || right === "pending") {
    return "pending";
  }
  if (left === "interrupted" || right === "interrupted") {
    return "interrupted";
  }
  return "completed";
}

function dedupeFoldChildIntents(
  children: readonly TimelineWorkSummaryChild[],
): TimelineWorkSummaryChild[] {
  let lastEmittedKey: string | null = null;
  const out: TimelineWorkSummaryChild[] = [];
  for (const child of children) {
    if (child.kind !== "work") {
      lastEmittedKey = null;
      out.push(child);
      continue;
    }
    if (child.workKind === "file-read" || child.workKind === "search") {
      const [intent] = timelineRowActivityIntents(child);
      const key = intent
        ? getTimelineActivityIntentDetailDedupeKey(intent)
        : null;
      if (key !== null && key === lastEmittedKey) {
        continue;
      }
      lastEmittedKey = key;
      out.push(child);
      continue;
    }
    if (child.workKind !== "command" || child.activityIntents.length === 0) {
      lastEmittedKey = null;
      out.push(child);
      continue;
    }
    const wasExploration = hasTimelineExplorationIntent(child);
    const filtered: TimelineActivityIntent[] = [];
    for (const intent of child.activityIntents) {
      if (intent.type === "unknown") {
        filtered.push(intent);
        continue;
      }
      const key = getTimelineActivityIntentDetailDedupeKey(intent);
      if (key !== null && key === lastEmittedKey) {
        continue;
      }
      filtered.push(intent);
      lastEmittedKey = key;
    }
    if (filtered.length === child.activityIntents.length) {
      out.push(child);
      continue;
    }
    if (
      wasExploration &&
      !filtered.some((intent) => intent.type !== "unknown")
    ) {
      continue;
    }
    out.push({ ...child, activityIntents: filtered });
  }
  return out;
}

function foldTurnId(
  children: readonly TimelineWorkSummaryChild[],
): string | null {
  let turnId: string | null = null;
  for (const child of children) {
    if (child.turnId === null) continue;
    if (turnId === null) {
      turnId = child.turnId;
    } else if (turnId !== child.turnId) {
      return null;
    }
  }
  return turnId;
}

function sameRows(
  previous: readonly ThreadTimelineViewRow[],
  next: readonly ThreadTimelineViewRow[],
): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

interface CachedFold {
  id: string;
  label: string | null;
  style: PluginTimelineTransformGroupStyle;
  children: readonly TimelineWorkSummaryChild[];
  row: TimelineWorkSummaryRow;
}

const foldByFirstChild = new WeakMap<ThreadTimelineViewRow, CachedFold>();
const closedStepWork = new WeakMap<TimelineViewWorkRow, TimelineViewWorkRow>();

function isFoldRow(row: ThreadTimelineViewRow): row is TimelineWorkSummaryRow {
  return row.kind === "step-summary" || row.kind === "bundle-summary";
}

function buildFoldRow(
  id: string,
  label: string | null,
  style: PluginTimelineTransformGroupStyle,
  children: readonly TimelineWorkSummaryChild[],
): TimelineWorkSummaryRow {
  const first = children[0]!;
  const cached = foldByFirstChild.get(first);
  if (
    cached !== undefined &&
    cached.id === id &&
    cached.label === label &&
    cached.style === style &&
    sameRows(cached.children, children)
  ) {
    return cached.row;
  }
  const shown = dedupeFoldChildIntents(children);
  let status: TimelineRowStatus = "completed";
  let sourceSeqStart = first.sourceSeqStart;
  let sourceSeqEnd = first.sourceSeqEnd;
  let startedAt = first.startedAt;
  let createdAt = first.createdAt;
  for (const child of shown) {
    if (child.status !== null) {
      status = mergeTimelineStatus(status, child.status);
    }
    sourceSeqStart = Math.min(sourceSeqStart, child.sourceSeqStart);
    sourceSeqEnd = Math.max(sourceSeqEnd, child.sourceSeqEnd);
    startedAt = Math.min(startedAt, child.startedAt);
    createdAt = Math.max(createdAt, child.createdAt);
  }
  const base = {
    id,
    label,
    status,
    children: shown,
    threadId: first.threadId,
    turnId: foldTurnId(shown),
    sourceSeqStart,
    sourceSeqEnd,
    startedAt,
    createdAt,
  };
  const row: TimelineWorkSummaryRow =
    style === "step"
      ? { ...base, kind: "step-summary" }
      : style === "rollup"
        ? { ...base, kind: "bundle-summary", rollUp: true }
        : { ...base, kind: "bundle-summary" };
  foldByFirstChild.set(first, { id, label, style, children, row });
  return row;
}

function closedStepWorkRow(row: TimelineViewWorkRow): TimelineViewWorkRow {
  const cached = closedStepWork.get(row);
  if (cached !== undefined) return cached;
  const closed: TimelineViewWorkRow = { ...row, inClosedStep: true };
  closedStepWork.set(row, closed);
  return closed;
}

function isGroupStyle(
  value: unknown,
): value is PluginTimelineTransformGroupStyle {
  return value === "step" || value === "bundle" || value === "rollup";
}

interface IndexedInput {
  positionByEntry: Map<PluginTimelineTransformEntry, number>;
  rows: ThreadTimelineViewRow[];
  ends: number[];
}

function indexInput(
  entries: readonly PluginTimelineTransformEntry[],
  rows: readonly ThreadTimelineViewRow[],
  input: IndexedInput,
): void {
  for (let index = 0; index < rows.length; index += 1) {
    const entry = entries[index]!;
    const row = rows[index]!;
    const position = input.rows.length;
    input.positionByEntry.set(entry, position);
    input.rows.push(row);
    input.ends.push(position + 1);
    if (entry.kind === "group" && isFoldRow(row)) {
      indexInput(entry.rows, row.children, input);
      input.ends[position] = input.rows.length;
    }
  }
}

class EntryResolver {
  private readonly used: Uint8Array;
  private readonly groupIds = new Set<string>();

  constructor(
    private readonly transform: TimelineTransform,
    private readonly input: IndexedInput,
  ) {
    this.used = new Uint8Array(input.rows.length);
  }

  resolve(entry: PluginTimelineTransformEntry): ThreadTimelineViewRow {
    const position = this.input.positionByEntry.get(entry);
    if (position !== undefined) {
      const end = this.input.ends[position]!;
      for (let claimed = position; claimed < end; claimed += 1) {
        if (this.used[claimed] === 1) {
          throw new TimelineTransformContractError(
            `returned ${JSON.stringify(entry.id)} twice`,
          );
        }
        this.used[claimed] = 1;
      }
      return this.input.rows[position]!;
    }
    if (entry.kind !== "group") {
      throw new TimelineTransformContractError(
        `returned a row it was not given (id ${JSON.stringify(entry.id)})`,
      );
    }
    return this.resolveGroup(entry);
  }

  private resolveGroup(
    group: PluginTimelineTransformGroup,
  ): ThreadTimelineViewRow {
    const groupId = group.id;
    if (typeof groupId !== "string" || groupId.length === 0) {
      throw new TimelineTransformContractError(
        "returned a group without an id",
      );
    }
    if (this.groupIds.has(groupId)) {
      throw new TimelineTransformContractError(
        `returned group ${JSON.stringify(groupId)} twice`,
      );
    }
    this.groupIds.add(groupId);
    if (!Array.isArray(group.rows) || group.rows.length === 0) {
      throw new TimelineTransformContractError(
        `returned group ${JSON.stringify(groupId)} with no rows`,
      );
    }
    const label = group.label ?? null;
    if (label !== null && typeof label !== "string") {
      throw new TimelineTransformContractError(
        `returned group ${JSON.stringify(groupId)} with a label that is not a string`,
      );
    }
    const style = group.style ?? "step";
    if (!isGroupStyle(style)) {
      throw new TimelineTransformContractError(
        `returned group ${JSON.stringify(groupId)} with an unknown style`,
      );
    }
    const children: TimelineWorkSummaryChild[] = [];
    for (const entry of group.rows) {
      const child = this.resolve(entry);
      if (child.kind === "conversation") {
        throw new TimelineTransformContractError(
          `put a message in group ${JSON.stringify(groupId)}`,
        );
      }
      children.push(child);
    }
    const only = children.length === 1 ? children[0]! : null;
    if (style === "step" && only?.kind === "work") {
      return closedStepWorkRow(only);
    }
    return buildFoldRow(
      `${this.transform.pluginId}/${this.transform.id}:${groupId}`,
      label,
      style,
      children,
    );
  }
}

function runTransform(
  transform: TimelineTransform,
  rows: ThreadTimelineViewRow[],
  context: TimelineTransformListContext,
): ThreadTimelineViewRow[] {
  const entries = rows.map(describeRow);
  const output = transform.transform({ ...context, rows: entries });
  if (output === undefined) return rows;
  if (!Array.isArray(output)) {
    throw new TimelineTransformContractError(
      "returned something other than an array or undefined",
    );
  }
  const input: IndexedInput = {
    positionByEntry: new Map(),
    rows: [],
    ends: [],
  };
  indexInput(entries, rows, input);
  const resolver = new EntryResolver(transform, input);
  const resolved = output.map((entry) => resolver.resolve(entry));
  return sameRows(rows, resolved) ? rows : resolved;
}

export function applyTimelineTransforms(
  rows: ThreadTimelineViewRow[],
  transforms: readonly TimelineTransform[],
  context: TimelineTransformListContext,
  onError: TimelineTransformErrorHandler,
): ThreadTimelineViewRow[] {
  let result = rows;
  for (const transform of transforms) {
    try {
      result = runTransform(transform, result, context);
    } catch (error) {
      onError(
        transform,
        error instanceof TimelineTransformContractError
          ? new Error(`timeline transform ${error.message}`)
          : error instanceof Error
            ? error
            : new Error(String(error)),
      );
    }
  }
  return result;
}
