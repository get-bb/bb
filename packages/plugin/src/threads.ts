import * as v from "valibot";
import { defineService, event, method, hook } from "./contract.js";

const identifier = v.pipe(v.string(), v.nonEmpty());
const lifecycle = event(v.object({ threadId: identifier }));
const epoch = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const attempt = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const turnFailure = v.object({
  threadId: identifier,
  requestId: identifier,
  attemptNumber: attempt,
  errorInfo: v.nullable(
    v.object({ category: identifier, httpStatusCode: v.nullable(v.number()) }),
  ),
  rateLimits: v.nullable(
    v.object({
      kind: identifier,
      status: identifier,
      windows: v.array(
        v.object({ status: identifier, resetsAtMs: v.nullable(epoch) }),
      ),
    }),
  ),
});
const queuedTarget = { id: identifier, input: identifier };
const retries = v.array(
  v.object({
    id: identifier,
    threadId: identifier,
    sendAt: v.nullable(epoch),
    reason: v.string(),
  }),
);
const receipt = {
  ok: v.literal(true),
  turnRequestId: identifier,
  attempt: v.pipe(v.number(), v.safeInteger(), v.minValue(2)),
};
export const Threads = defineService(
  "threads",
  {
    listRunning: method({
      output: v.array(
        v.object({ id: identifier, hostId: v.nullable(identifier) }),
      ),
    }),
    recheckQueue: method({ output: v.null() }),
    beforeDispatch: hook({
      input: v.object({
        attempt: v.picklist(["start-turn", "join-turn"]),
        thread: v.object({ id: identifier, status: v.string() }),
        host: v.nullable(v.object({ id: identifier, name: v.string() })),
      }),
      output: v.variant("action", [
        v.strictObject({ action: v.literal("proceed") }),
        v.strictObject({
          action: v.literal("wait"),
          reason: v.pipe(v.string(), v.nonEmpty(), v.maxLength(200)),
          recheckAt: v.optional(
            v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
          ),
        }),
        v.strictObject({
          action: v.literal("reject"),
          message: v.pipe(v.string(), v.nonEmpty()),
        }),
      ]),
    }),
    idle: lifecycle,
    failed: lifecycle,
    archived: lifecycle,
    deleted: lifecycle,
    origin: method({
      id: identifier,
      output: v.object({
        environmentId: v.nullable(identifier),
        providerId: identifier,
      }),
    }),
    lifecycle: method({
      id: identifier,
      output: v.nullable(
        v.object({
          status: v.picklist([
            "pending",
            "idle",
            "starting",
            "active",
            "stopping",
            "error",
          ]),
          archivedAt: v.nullable(epoch),
          deletedAt: v.nullable(epoch),
        }),
      ),
    }),
    latestRequest: method({
      id: identifier,
      output: v.nullable(
        v.object({
          requestId: identifier,
          retryOfRequestId: v.optional(identifier),
        }),
      ),
    }),
    turnFailed: event(turnFailure),
    retry: method({
      id: identifier,
      input: v.strictObject({
        turnRequestId: identifier,
        sendAt: v.optional(epoch),
        reason: v.optional(v.pipe(v.string(), v.nonEmpty(), v.maxLength(200))),
      }),
      output: v.variant("delivery", [
        v.object({ ...receipt, delivery: v.literal("sent") }),
        v.object({
          ...receipt,
          delivery: v.literal("queued"),
          queuedMessageId: identifier,
          sendAt: v.nullable(epoch),
        }),
      ]),
    }),
    listQueuedRetries: method({ output: retries }),
    queuedRetries: method({ id: identifier, output: retries }),
    sendQueued: method({
      ...queuedTarget,
      output: v.object({ delivery: v.picklist(["sent", "queued"]) }),
    }),
    cancelQueued: method({ ...queuedTarget, output: v.null() }),
  },
  { version: "1.3.0" },
);
