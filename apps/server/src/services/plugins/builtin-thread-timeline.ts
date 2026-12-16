import { z } from "zod";
import {
  threadHeadStateResponseSchema,
  timelinePaginationCursorSchema,
  threadTimelineResponseSchema,
  threadTimelineReadResponseSchema,
  timelineTurnSummaryDetailsResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadHead,
  ThreadTimeline,
  type TimelineQuery,
  type HeadState,
  type TimelinePage,
  type TimelineDelta,
  type TurnDetails,
} from "@get-bb/plugin/thread-timeline";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { THREAD_TIMELINE_SEGMENT_LIMIT_MAX } from "../threads/timeline.js";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const flag = z.boolean().optional();
const sequence = z.number().int().nonnegative();
const query = z
  .strictObject({
    before: timelinePaginationCursorSchema.optional(),
    includeNestedRows: flag,
    segmentLimit: z
      .number()
      .int()
      .positive()
      .max(THREAD_TIMELINE_SEGMENT_LIMIT_MAX)
      .optional(),
    deferContent: flag,
  })
  .optional();
const detail = z.strictObject({
  turnId: id,
  sourceSeqStart: sequence,
  sourceSeqEnd: sequence,
  beforeCursor: id.optional(),
  itemId: id.optional(),
  deferContent: flag,
});
const current: z.ZodType<HeadState> = threadHeadStateResponseSchema;
const page: z.ZodType<TimelinePage> = threadTimelineResponseSchema;
const changes: z.ZodType<TimelinePage | TimelineDelta> =
  threadTimelineReadResponseSchema;
const details: z.ZodType<TurnDetails> =
  timelineTurnSummaryDetailsResponseSchema;
function windowQuery({ before, ...query }: TimelineQuery = {}) {
  return before
    ? {
        ...query,
        beforeAnchorId: before.anchorId,
        beforeAnchorSeq: before.anchorSeq,
      }
    : query;
}
type Threads = PluginBbSdk["threads"];
export function builtinThreadTimeline(api: (caller: ServiceCaller) => Threads) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ThreadHead), {
      current: read(
        z.tuple([id]),
        (threads, [threadId], signal) =>
          threads.experimental_headState({ threadId, signal }),
        current,
      ),
    }),
    builtinSource(describeService(ThreadTimeline), {
      page: read(
        z.tuple([id, query]),
        (threads, [threadId, input], signal) =>
          threads.timeline({ threadId, ...windowQuery(input), signal }),
        page,
      ),
      changes: read(
        z.tuple([id, id, query]),
        (threads, [threadId, afterTag, input], signal) =>
          threads.timeline({
            threadId,
            afterTag,
            ...windowQuery(input),
            signal,
          }),
        changes,
      ),
      details: read(
        z.tuple([id, detail]),
        (threads, [threadId, input], signal) =>
          threads.timelineTurnSummaryDetails({ threadId, ...input, signal }),
        details,
      ),
    }),
  ];
}
