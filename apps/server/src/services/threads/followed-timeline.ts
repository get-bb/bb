import type { StoredEventRow } from "@bb/db";
import type { ThreadEvent } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import {
  ThreadTimelineProjector,
  type ThreadEventWithMeta,
  type ThreadTimelineLiveStatus,
  type ThreadTimelineProjectorOptions,
} from "@bb/thread-view";
import { finishedCall, finishedCallOutput } from "./finished-call-output.js";
import { TIMELINE_DEFERRED_CONTENT_MIN_CHARS } from "./timeline-deferred-content.js";
import { outputLeftOutAt, type OutputRetention } from "./timeline-row-view.js";
import { withRowMeta } from "./timeline-selection-decode.js";
import { parseStoredEvent } from "./thread-data.js";

export class FollowedTimeline {
  readonly retentionByCallId = new Map<string, OutputRetention>();
  private readonly projector: ThreadTimelineProjector;
  private keptChars = 0;

  constructor(
    options: Omit<
      ThreadTimelineProjectorOptions,
      "includeNestedRows" | "omitSettledDelegationChildRows"
    >,
  ) {
    this.projector = new ThreadTimelineProjector({
      ...options,
      includeNestedRows: true,
      omitSettledDelegationChildRows: false,
    });
  }

  get size(): number {
    return this.keptChars;
  }

  append(rows: readonly StoredEventRow[]): boolean {
    return this.projector.append(
      rows.map((row): ThreadEventWithMeta => {
        this.keptChars += row.data.length;
        return withRowMeta(
          row,
          this.withoutLongOutput(row, parseStoredEvent(row)),
        );
      }),
    );
  }

  setThreadStatus(
    status: ThreadTimelineProjectorOptions["threadStatus"],
  ): void {
    this.projector.setThreadStatus(status);
  }

  rows(): readonly TimelineRow[] {
    return this.projector.rows();
  }

  liveStatus(): ThreadTimelineLiveStatus {
    return this.projector.liveStatus();
  }

  private withoutLongOutput(
    row: StoredEventRow,
    event: ThreadEvent,
  ): ThreadEvent {
    const item = finishedCall(event);
    if (item === null || event.type !== "item/completed") return event;
    const truncation =
      item.type === "commandExecution"
        ? item.truncation?.aggregatedOutput
        : item.truncation?.result;
    if (truncation !== undefined) {
      this.retentionByCallId.set(item.id, {
        expiresAt: truncation.truncatedAt,
        totalChars: truncation.originalLength,
      });
    }
    if (row.data.length <= TIMELINE_DEFERRED_CONTENT_MIN_CHARS) return event;
    const length = finishedCallOutput(item)?.length ?? 0;
    if (length <= TIMELINE_DEFERRED_CONTENT_MIN_CHARS) return event;
    this.keptChars -= Math.min(length, row.data.length);
    const output = outputLeftOutAt(row.sequence);
    return {
      ...event,
      item:
        item.type === "commandExecution"
          ? { ...item, aggregatedOutput: output }
          : { ...item, result: output },
    };
  }
}
