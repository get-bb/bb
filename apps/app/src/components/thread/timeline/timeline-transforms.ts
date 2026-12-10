import type {
  PluginTimelineTransformEntry,
  PluginTimelineTransformRow,
  PluginTimelineTransformRowKind,
  PluginTimelineTransformContext,
} from "@get-bb/plugin-sdk";
import type { ThreadTimelineViewRow, TimelineGroupRow } from "@bb/thread-view";
import type { PluginTimelineTransformSlot } from "@/lib/plugin-slots";
import {
  isPluginSlotCrashed,
  markPluginSlotCrashed,
} from "@/components/plugin/PluginSlotMount";

type DescriptorMap = WeakMap<ThreadTimelineViewRow, PluginTimelineTransformRow>;

const descriptorByRow: DescriptorMap = new WeakMap();

function listRowKind(
  row: ThreadTimelineViewRow,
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
    case "bundle-summary":
    case "step-summary":
      return "summary";
    case "turn":
      return "turn";
    case "group":
      return "group";
  }
}

function describeRow(row: ThreadTimelineViewRow): PluginTimelineTransformRow {
  const cached = descriptorByRow.get(row);
  if (cached !== undefined) return cached;
  const descriptor: PluginTimelineTransformRow = Object.freeze({
    id: row.id,
    turnId: row.turnId,
    kind: listRowKind(row),
    workKind: row.kind === "work" ? row.workKind : null,
    toolName:
      row.kind === "work" && row.workKind === "tool" ? row.toolName : null,
    status: row.kind === "conversation" ? null : row.status,
    text:
      row.kind === "conversation"
        ? row.text
        : row.kind === "group"
          ? row.label
          : null,
    startedAt: row.startedAt,
  });
  descriptorByRow.set(row, descriptor);
  return descriptor;
}

const SLOT_KIND = "timelineTransform";

class TransformContractError extends Error {}

function groupStatus(
  children: readonly ThreadTimelineViewRow[],
): TimelineGroupRow["status"] {
  for (const child of children) {
    if (child.kind !== "conversation" && child.status === "pending") {
      return "pending";
    }
  }
  return "completed";
}

function groupTurnId(
  children: readonly ThreadTimelineViewRow[],
): string | null {
  for (const child of children) {
    if (child.turnId !== null) return child.turnId;
  }
  return null;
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

function containsConversation(rows: readonly ThreadTimelineViewRow[]): boolean {
  for (const row of rows) {
    if (row.kind === "conversation") return true;
    if (row.kind === "group" && containsConversation(row.children)) {
      return true;
    }
  }
  return false;
}

const groupByFirstChild = new WeakMap<
  ThreadTimelineViewRow,
  TimelineGroupRow
>();

function resolveEntries(
  slot: PluginTimelineTransformSlot,
  entries: readonly PluginTimelineTransformEntry[],
  rowByDescriptor: ReadonlyMap<
    PluginTimelineTransformRow,
    ThreadTimelineViewRow
  >,
): ThreadTimelineViewRow[] {
  const groupIds = new Set<string>();
  const used = new Set<PluginTimelineTransformRow>();
  const take = (entry: PluginTimelineTransformRow): ThreadTimelineViewRow => {
    const row = rowByDescriptor.get(entry);
    if (row === undefined) {
      throw new TransformContractError(
        `returned a row it was not given (id ${JSON.stringify(entry.id)})`,
      );
    }
    if (used.has(entry)) {
      throw new TransformContractError(
        `returned row ${JSON.stringify(entry.id)} twice`,
      );
    }
    used.add(entry);
    return row;
  };
  const result: ThreadTimelineViewRow[] = [];
  for (const entry of entries) {
    if (!("rows" in entry)) {
      result.push(take(entry));
      continue;
    }
    const group = entry;
    if (typeof group.id !== "string" || group.id.length === 0) {
      throw new TransformContractError("returned a group without an id");
    }
    if (groupIds.has(group.id)) {
      throw new TransformContractError(
        `returned group ${JSON.stringify(group.id)} twice`,
      );
    }
    if (!Array.isArray(group.rows) || group.rows.length === 0) {
      throw new TransformContractError(
        `returned group ${JSON.stringify(group.id)} with no rows`,
      );
    }
    const children = group.rows.map(take);
    if (containsConversation(children)) {
      throw new TransformContractError(
        `put a message in group ${JSON.stringify(group.id)}`,
      );
    }
    const label = String(group.label);
    const status = groupStatus(children);
    groupIds.add(group.id);
    const id = `${slot.pluginId}/${slot.id}:${group.id}`;
    const first = children[0]!;
    const previous = groupByFirstChild.get(first);
    const row: TimelineGroupRow =
      previous !== undefined &&
      previous.id === id &&
      previous.label === label &&
      previous.status === status &&
      sameRows(previous.children, children)
        ? previous
        : {
            kind: "group",
            id,
            owner: slot.pluginId,
            label,
            status,
            children,
            threadId: first.threadId,
            turnId: groupTurnId(children),
            startedAt: first.startedAt,
            createdAt: first.createdAt,
            sourceSeqStart: Math.min(
              ...children.map((child) => child.sourceSeqStart),
            ),
            sourceSeqEnd: Math.max(
              ...children.map((child) => child.sourceSeqEnd),
            ),
          };
    groupByFirstChild.set(first, row);
    result.push(row);
  }
  return result;
}

type TimelineTransformListContext = Omit<
  PluginTimelineTransformContext,
  "rows"
>;

function runTransform(
  slot: PluginTimelineTransformSlot,
  rows: readonly ThreadTimelineViewRow[],
  context: TimelineTransformListContext,
): readonly ThreadTimelineViewRow[] {
  const descriptors: PluginTimelineTransformRow[] = new Array(rows.length);
  const rowByDescriptor = new Map<
    PluginTimelineTransformRow,
    ThreadTimelineViewRow
  >();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const descriptor = describeRow(row);
    descriptors[index] = descriptor;
    rowByDescriptor.set(descriptor, row);
  }
  const entries = slot.transform({ ...context, rows: descriptors });
  if (entries === undefined) return rows;
  if (!Array.isArray(entries)) {
    throw new TransformContractError(
      "returned something other than an array or undefined",
    );
  }
  const resolved = resolveEntries(slot, entries, rowByDescriptor);
  return sameRows(rows, resolved) ? rows : resolved;
}

interface CachedResult {
  slots: readonly PluginTimelineTransformSlot[];
  contextKey: string;
  result: readonly ThreadTimelineViewRow[];
}

const resultByInput = new WeakMap<
  readonly ThreadTimelineViewRow[],
  CachedResult
>();

export function applyTimelineTransforms(
  rows: readonly ThreadTimelineViewRow[],
  slots: readonly PluginTimelineTransformSlot[],
  context: TimelineTransformListContext,
): readonly ThreadTimelineViewRow[] {
  if (slots.length === 0) return rows;
  const contextKey = [
    context.thread.id,
    context.thread.providerId ?? "",
    context.scope,
    context.running,
  ].join("\u0000");
  const cached = resultByInput.get(rows);
  if (
    cached !== undefined &&
    cached.slots === slots &&
    cached.contextKey === contextKey
  ) {
    return cached.result;
  }
  let result = rows;
  for (const slot of slots) {
    if (isPluginSlotCrashed(slot.pluginId, SLOT_KIND, slot.id)) {
      continue;
    }
    try {
      result = runTransform(slot, result, context);
    } catch (error) {
      markPluginSlotCrashed(
        slot.pluginId,
        SLOT_KIND,
        slot.id,
        error instanceof TransformContractError
          ? new Error(`timeline transform ${error.message}`)
          : error instanceof Error
            ? error
            : new Error(String(error)),
      );
    }
  }
  resultByInput.set(rows, { slots, contextKey, result });
  return result;
}
