import * as v from "valibot";
import { defineService, event } from "./contract.js";
import { thread } from "./lifecycle-events.js";
import { queued } from "./message-lifecycle.js";

const text = v.nullable(v.string());
const id = v.pipe(v.string(), v.nonEmpty());
const limits = v.picklist(["allowed", "warning", "blocked", "unknown"]);
const failed = event(
  v.object({
    threadId: id,
    requestId: id,
    turnId: text,
    attemptNumber: v.pipe(v.number(), v.integer(), v.minValue(1)),
    inputAccepted: v.boolean(),
    originPluginId: text,
    errorInfo: v.nullable(
      v.object({
        category: v.picklist([
          "active-turn-not-steerable",
          "bad-request",
          "connection-failed",
          "context-window-exceeded",
          "billing",
          "budget-exceeded",
          "internal",
          "max-output-tokens",
          "max-turns",
          "overloaded",
          "policy",
          "rate-limit",
          "sandbox",
          "stream-disconnected",
          "structured-output-retries",
          "thread-rollback-failed",
          "too-many-failed-attempts",
          "unauthorized",
          "unknown",
        ]),
        providerCode: text,
        httpStatusCode: v.nullable(v.number()),
      }),
    ),
    rateLimits: v.nullable(
      v.object({
        providerId: id,
        status: limits,
        kind: v.picklist([
          "subscription-window",
          "credits",
          "spend-control",
          "unknown",
        ]),
        windows: v.array(
          v.object({
            providerKey: text,
            label: text,
            status: limits,
            resetsAtMs: v.nullable(
              v.pipe(v.number(), v.integer(), v.minValue(0)),
            ),
          }),
        ),
        reachedReason: text,
        overageStatus: v.nullable(
          v.picklist(["allowed", "warning", "rejected", "unavailable"]),
        ),
        overageReason: text,
      }),
    ),
  }),
);
export const TurnLifecycle = defineService("threads/turns", {
  failed,
  settled: event(
    v.variant("outcome", [
      v.object({
        outcome: v.literal("completed"),
        thread,
        lastAssistantText: text,
      }),
      v.object({ outcome: v.literal("failed"), thread, error: text }),
      v.object({ outcome: v.literal("cancelled"), thread, entry: queued }),
      v.object({ outcome: v.literal("archived"), thread }),
      v.object({ outcome: v.literal("deleted"), thread }),
    ]),
  ),
});
