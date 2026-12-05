import type { RetryAvailability } from "./retry-contract.js";
import type { PluginTurnFailedEvent } from "@get-bb/plugin-sdk";

export const RESET_BUFFER_MS = 15_000;

export const RESET_JITTER_MS = 30_000;

export const DEFAULT_MAXIMUM_WAIT_MS = 6 * 60 * 60 * 1_000;

export const OVERLOAD_RETRY_BASE_MS = 5_000;

export const UNAVAILABLE_RETRY_BASE_MS = 60_000;

export const MAX_RETRY_ATTEMPTS = 5;

export type RetryDeclineReason =
  | "not-retryable"
  | "no-rate-limit-state"
  | "not-resettable"
  | "beyond-maximum-wait"
  | "attempts-exhausted"
  | "pool-unavailable";

export type RetryDecision =
  | { kind: "decline"; reason: RetryDeclineReason }
  | {
      kind: "retry";
      sendAt: number;
      reason:
        | "Rate limited"
        | "Provider overloaded"
        | "Provider unavailable"
        | "Retrying Codex startup";
    };

export interface RetryPolicyInput {
  failure: PluginTurnFailedEvent;
  availability: RetryAvailability;
  maximumWaitMs: number | null;
  now: number;
  random: number;
}

export function blockedWindowResetAtMs(
  rateLimits: NonNullable<PluginTurnFailedEvent["rateLimits"]>,
): number | null {
  const blocked = rateLimits.windows.filter(
    (window) => window.status === "blocked",
  );
  const relevant = blocked.length > 0 ? blocked : rateLimits.windows;
  const resets = relevant.flatMap((window) =>
    window.resetsAtMs === null ? [] : [window.resetsAtMs],
  );
  return resets.length === 0 ? null : Math.max(...resets);
}

export function sendAtMs(args: {
  resetsAtMs: number;
  now: number;
  random: number;
}): number {
  const base = Math.max(args.resetsAtMs, args.now);
  return base + RESET_BUFFER_MS + Math.floor(args.random * RESET_JITTER_MS);
}

export function backoffSendAtMs(args: {
  baseMs: number;
  attemptNumber: number;
  now: number;
  random: number;
}): number {
  const delay = args.baseMs * 2 ** (args.attemptNumber - 1);
  return args.now + delay + Math.floor(args.random * delay);
}

const UNAVAILABLE_HTTP_STATUS_CODES = new Set([500, 502, 503, 504]);

const UNAVAILABLE_CATEGORIES = new Set<
  NonNullable<PluginTurnFailedEvent["errorInfo"]>["category"]
>(["connection-failed", "internal", "stream-disconnected"]);

export function isUnavailableFailure(failure: PluginTurnFailedEvent): boolean {
  const errorInfo = failure.errorInfo;
  if (errorInfo === null) return false;
  return (
    UNAVAILABLE_CATEGORIES.has(errorInfo.category) ||
    (errorInfo.httpStatusCode !== null &&
      UNAVAILABLE_HTTP_STATUS_CODES.has(errorInfo.httpStatusCode))
  );
}

export function isRateLimitFailure(failure: PluginTurnFailedEvent): boolean {
  return (
    failure.errorInfo?.category === "rate-limit" ||
    failure.errorInfo?.httpStatusCode === 429
  );
}

export function decideRetry(input: RetryPolicyInput): RetryDecision {
  const { failure } = input;
  if (failure.errorInfo?.providerCode === "codex_thread_start_timeout") {
    if (failure.inputAccepted || failure.turnId !== null) {
      return { kind: "decline", reason: "not-retryable" };
    }
    if (failure.attemptNumber !== 1) {
      return { kind: "decline", reason: "attempts-exhausted" };
    }
    return {
      kind: "retry",
      sendAt: backoffSendAtMs({
        baseMs: OVERLOAD_RETRY_BASE_MS,
        attemptNumber: 1,
        now: input.now,
        random: input.random,
      }),
      reason: "Retrying Codex startup",
    };
  }
  if (failure.attemptNumber >= MAX_RETRY_ATTEMPTS) {
    return { kind: "decline", reason: "attempts-exhausted" };
  }
  if (failure.errorInfo?.category === "overloaded") {
    return {
      kind: "retry",
      sendAt: backoffSendAtMs({
        baseMs: OVERLOAD_RETRY_BASE_MS,
        attemptNumber: failure.attemptNumber,
        now: input.now,
        random: input.random,
      }),
      reason: "Provider overloaded",
    };
  }
  if (!isRateLimitFailure(failure)) {
    if (!isUnavailableFailure(failure))
      return { kind: "decline", reason: "not-retryable" };
    return {
      kind: "retry",
      sendAt: backoffSendAtMs({
        baseMs: UNAVAILABLE_RETRY_BASE_MS,
        attemptNumber: failure.attemptNumber,
        now: input.now,
        random: input.random,
      }),
      reason: "Provider unavailable",
    };
  }
  if (input.availability.kind !== "not-routed") {
    if (input.availability.kind === "unavailable")
      return { kind: "decline", reason: "pool-unavailable" };
    const resetsAtMs =
      input.availability.kind === "ready"
        ? input.now
        : input.availability.retryAt;
    if (
      input.maximumWaitMs !== null &&
      resetsAtMs - input.now > input.maximumWaitMs
    )
      return { kind: "decline", reason: "beyond-maximum-wait" };
    return {
      kind: "retry",
      sendAt: sendAtMs({ resetsAtMs, now: input.now, random: input.random }),
      reason: "Rate limited",
    };
  }
  const rateLimits = failure.rateLimits;
  if (rateLimits === null || rateLimits.status !== "blocked") {
    return { kind: "decline", reason: "no-rate-limit-state" };
  }
  const resetsAtMs = blockedWindowResetAtMs(rateLimits);
  if (rateLimits.kind !== "subscription-window" || resetsAtMs === null) {
    return { kind: "decline", reason: "not-resettable" };
  }
  if (
    input.maximumWaitMs !== null &&
    resetsAtMs - input.now > input.maximumWaitMs
  ) {
    return { kind: "decline", reason: "beyond-maximum-wait" };
  }
  return {
    kind: "retry",
    sendAt: sendAtMs({
      resetsAtMs,
      now: input.now,
      random: input.random,
    }),
    reason: "Rate limited",
  };
}
